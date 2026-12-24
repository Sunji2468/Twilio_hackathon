import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../server/app';
import { getDb } from '../server/db/connection';
import { createDonation } from '../server/services/donationService';
import { hitLimit } from '../server/services/voiceRate';
import { formatLog } from '../server/voice/log';
import { loadFlow } from '../server/voice/agent/flows';
import { toolParameters } from '../server/voice/agent/llm';
import { requestOutboundCall } from '../server/services/voiceOps';
import { donationInput, freshDb, orgId, restaurantId } from './helpers';

beforeEach(async () => { await freshDb(); });

describe('database-backed rate limits', () => {
  it('allows up to the limit in a window, then refuses, per key', async () => {
    const t = 1_800_000_000_000;
    for (let i = 0; i < 3; i++) expect(await hitLimit('k1', 3, 3600_000, t)).toBe(true);
    expect(await hitLimit('k1', 3, 3600_000, t)).toBe(false);
    expect(await hitLimit('k2', 3, 3600_000, t)).toBe(true); // another caller is unaffected
  });
  it('starts again in the next window', async () => {
    const t = 1_800_000_000_000;
    for (let i = 0; i < 4; i++) await hitLimit('k3', 3, 3600_000, t);
    expect(await hitLimit('k3', 3, 3600_000, t + 3600_000)).toBe(true);
  });
  it('counts concurrent calls without losing any', async () => {
    const t = 1_800_000_000_000;
    const r = await Promise.all(Array.from({ length: 10 }, () => hitLimit('k4', 4, 3600_000, t)));
    expect(r.filter(Boolean)).toHaveLength(4);
  });
  it('is kept in the database, so a restart does not reset it', async () => {
    await hitLimit('k5', 1, 3600_000);
    const rows = await getDb().prepare(`SELECT count FROM rescuerelay_voice_rate WHERE key = 'k5'`).all();
    expect(rows).toHaveLength(1);
  });
});

describe('what the model is allowed to choose', () => {
  const FORBIDDEN = /(^|_)ids?$|phone|url|donationid|organizationid|restaurantid|callid|accountid|e164|email/i;
  it('no tool, in any flow, takes an id, phone number, address or url as input', async () => {
    const d = await createDonation(await donationInput(), { source: 'manual', actorLabel: 'test', simulated: false });
    const org = await orgId('Night Outreach');
    await requireOrgMatch(d, org);
    const flows = [
      await loadFlow({ cs: 'x', flow: 'restaurant_intake', callId: 1, accountType: 'restaurant', accountId: await restaurantId(), exp: 0 }),
      await loadFlow({ cs: 'x', flow: 'org_claim', callId: 1, accountType: 'organization', accountId: org, exp: 0 }),
      await loadFlow({ cs: 'x', flow: 'org_outbound', callId: 1, accountType: 'organization', accountId: org, donationId: d, exp: 0 }),
      await loadFlow({ cs: 'x', flow: 'demo_router', callId: 1, accountType: null, accountId: null, exp: 0 }),
    ];
    const names: string[] = [];
    const walk = (o: unknown) => { if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) { if (k === 'properties') names.push(...Object.keys(v as object)); walk(v); } };
    for (const f of flows) for (const tool of f.tools) walk(toolParameters(tool.schema as never));
    expect(names.length).toBeGreaterThan(10);
    expect(names.filter((n) => FORBIDDEN.test(n))).toEqual([]);
  });
  it('never puts the street address, contact person or caller number into any system prompt', async () => {
    const d = await createDonation(await donationInput(), { source: 'manual', actorLabel: 'test', simulated: false });
    const org = await orgId('Night Outreach');
    await requireOrgMatch(d, org);
    const claim = await loadFlow({ cs: 'x', flow: 'org_claim', callId: 1, accountType: 'organization', accountId: org, exp: 0 });
    const out = await loadFlow({ cs: 'x', flow: 'org_outbound', callId: 1, accountType: 'organization', accountId: org, donationId: d, exp: 0 });
    for (const f of [claim, out]) expect(f.systemPrompt).not.toMatch(/412 Maple|Dana Whitfield|555-0111|704/);
  });
});

async function requireOrgMatch(donationId: number, org: number) {
  const m = await getDb().prepare('SELECT eligible FROM rescuerelay_donation_matches WHERE donation_id = ? AND organization_id = ?').get(donationId, org);
  expect(m?.eligible).toBe(1);
  await requestOutboundCall({ eventId: `sec-${donationId}`, donationId, organizationId: org }).catch(() => undefined);
}

describe('log masking', () => {
  it('masks phone numbers wherever they appear, and hides tokens and transcripts', () => {
    const line = formatLog('x', { from: '+17045550111', message: 'could not call (704) 555-0201 or +17045550204', token: 'abc.def', transcript: 'forty meals', callSid: 'CA123' });
    expect(line).not.toMatch(/7045550111|555-0201|7045550204|forty meals|abc\.def/);
    expect(line).toContain('***0111');
    expect(line).toContain('callSid=CA123');
  });
  it('masks a signed relay token that ends up inside another value', () => {
    const tok = 'eyJjcyI6IkNBMSIsImZsb3ciOiJvcmcifQ.' + 'a'.repeat(43);
    expect(formatLog('x', { url: `wss://h/twilio/relay?token=${tok}` })).not.toContain(tok);
  });
});

describe('what the web API shows other accounts', () => {
  const app = createApp();
  const digits = (s: string) => s.replace(/\D/g, '').slice(-10);
  it('shows an organization no other account\'s phone number', async () => {
    const s = await request(app).post('/api/simulator/late-night-scenario').expect(201);
    const uid = (await getDb().prepare('SELECT id FROM rescuerelay_users WHERE email = ?').get('org3@rescuerelay.example'))!.id;
    const own = await getDb().prepare('SELECT phone FROM rescuerelay_organizations WHERE id = 3').get();
    const all = [...(await getDb().prepare('SELECT phone FROM rescuerelay_restaurants').all()), ...(await getDb().prepare('SELECT phone FROM rescuerelay_organizations WHERE id <> 3').all())].map((r) => digits(r.phone));
    const paths = ['/api/donations', `/api/donations/${s.body.donationId}`, '/api/organizations', '/api/restaurants', '/api/calls', '/api/activity?limit=50', '/api/notifications', '/api/organizations/3/dashboard', '/api/pickups'];
    const leaks: string[] = [];
    for (const path of paths) {
      const r = await request(app).get(path).set('x-demo-user', String(uid));
      const text = JSON.stringify(r.body).replace(/\D/g, ' ');
      for (const n of all) if (n !== digits(own!.phone) && JSON.stringify(r.body).replace(/\D/g, '').includes(n)) leaks.push(`${path} shows ${n}`);
      void text;
    }
    expect(leaks).toEqual([]);
  });
});
