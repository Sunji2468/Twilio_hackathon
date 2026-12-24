import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../server/app';
import { freshDb } from './helpers';
import { getDb } from '../server/db/connection';

const app = createApp();
const uid = () => crypto.randomUUID();
const userId = async (email: string) => (await getDb().prepare('SELECT id FROM rescuerelay_users WHERE email = ?').get(email) as { id: number }).id;

beforeEach(async () => { await freshDb(null); });

describe('HTTP API', () => {
  it('returns consistent validation errors', async () => {
    const r = await request(app).post('/api/voice/incoming-call').send({ eventId: 'x' });
    expect(r.status).toBe(400);
    expect(r.body.error).toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(r.body.error.details.length).toBeGreaterThan(0);
    const nf = await request(app).get('/api/voice/donations/999');
    expect(nf.status).toBe(404);
    expect(nf.body.error.code).toBe('NOT_FOUND');
  });

  it('runs the whole late-night scenario through the voice routes', async () => {
    const s = await request(app).post('/api/simulator/late-night-scenario').expect(201);
    const id = s.body.donationId as number;
    expect(s.body.status).toBe('awaiting_match');
    expect(s.body.quantities.offered).toBe(45);

    const eligible = (await request(app).get(`/api/voice/donations/${id}/eligible-organizations`).expect(200)).body.organizations;
    expect(eligible.map((o: { name: string }) => o.name).sort()).toEqual(['Helping Hands Network', 'Night Outreach Collective', 'Westside Community Kitchen']);
    expect(JSON.stringify(eligible)).not.toMatch(/555-/); // no phone numbers in eligibility results

    const run = await request(app).post(`/api/simulator/donations/${id}/auto-run`).send({}).expect(200);
    expect(run.body.status.status).toBe('matched');
    expect(run.body.status.quantities).toMatchObject({ offered: 45, reserved: 0, confirmed: 45, available: 0, collected: 0 });

    // Restaurant sees details with confirmation codes; organizations only their own.
    const asRestaurant = await request(app).get(`/api/donations/${id}`).set('x-demo-user', String(await userId('restaurant1@rescuerelay.example'))).expect(200);
    expect(asRestaurant.body.reservations.length).toBe(2);
    expect(asRestaurant.body.reservations.every((r: { confirmationCode: string }) => r.confirmationCode)).toBe(true);
    const asOtherRestaurant = await request(app).get(`/api/donations/${id}`).set('x-demo-user', String(await userId('restaurant2@rescuerelay.example')));
    expect(asOtherRestaurant.status).toBe(403);

    await request(app).post(`/api/simulator/donations/${id}/complete-pickups`).expect(200);
    const final = await request(app).get(`/api/voice/donations/${id}`).expect(200);
    expect(final.body.status).toBe('completed');
    expect(final.body.quantities.collected).toBe(45);
  });

  it('is idempotent over HTTP and exposes contact details only to consenting, verified organizations', async () => {
    const body = { eventId: uid(), callerNumber: '(704) 555-0111', simulated: true };
    const a = await request(app).post('/api/voice/incoming-call').send(body).expect(201);
    const b = await request(app).post('/api/voice/incoming-call').send(body).expect(200);
    expect(b.body.duplicate).toBe(true);
    expect(b.body.callId).toBe(a.body.callId);

    const consent = await getDb().prepare('SELECT id FROM rescuerelay_organizations WHERE auto_call_consent = 0').get() as { id: number };
    expect((await request(app).get(`/api/voice/organizations/${consent.id}/contact`)).status).toBe(409);
    const ok = await getDb().prepare(`SELECT id FROM rescuerelay_organizations WHERE auto_call_consent = 1 AND verification_status = 'verified' LIMIT 1`).get() as { id: number };
    expect((await request(app).get(`/api/voice/organizations/${ok.id}/contact`)).body.phone).toMatch(/555/);
  });

  it('enforces the optional voice API token', async () => {
    const { config } = await import('../server/config');
    config.voiceApiToken = 'secret-token';
    try {
      expect((await request(app).get('/api/voice/donations/1')).status).toBe(401);
      expect((await request(app).get('/api/voice/donations/1').set('authorization', 'Bearer secret-token')).status).not.toBe(401);
    } finally { config.voiceApiToken = ''; }
  });

  it('keeps private phone numbers out of public and organization-facing responses', async () => {
    const orgs = await request(app).get('/api/organizations').expect(200);
    expect(JSON.stringify(orgs.body)).not.toMatch(/\(704\) 555-02/);
    const stats = await request(app).get('/api/public/stats').expect(200);
    expect(stats.body.demonstrationData).toBe(true);
  });
});

describe('static hosting', () => {
  it('serves the SPA shell for client routes when a build exists', async () => {
    const fs = await import('node:fs'); const path = await import('node:path');
    const dist = path.resolve('dist');
    const had = fs.existsSync(path.join(dist, 'index.html'));
    if (!had) { fs.mkdirSync(dist, { recursive: true }); fs.writeFileSync(path.join(dist, 'index.html'), '<html>spa</html>'); }
    try {
      const r = await request(createApp()).get('/app/donations/1');
      expect(r.status).toBe(200);
      expect(r.text).toMatch(/html/);
      expect((await request(createApp()).get('/api/nope')).status).toBe(404);
    } finally { if (!had) fs.rmSync(dist, { recursive: true, force: true }); }
  });
});

describe('API responses contain real data, never unresolved promises', () => {
  const noPlaceholders = (body: unknown) => expect(JSON.stringify(body)).not.toMatch(/\[\{\}|,\{\}[,\]]/); // a Promise serializes as {}
  it('returns fully populated lists for every role after a scenario has run', async () => {
    const s = await request(app).post('/api/simulator/late-night-scenario').expect(201);
    const asAdmin = String(await userId('admin@rescuerelay.example'));
    const asRestaurant = String(await userId('restaurant1@rescuerelay.example'));
    const asOrg = String(await userId('org3@rescuerelay.example')); // Westside Community Kitchen, eligible for the scenario
    const did = s.body.donationId as number;
    const everyone = [
      '/api/session/users', '/api/clock', '/api/config', '/api/public/stats', '/api/donations', `/api/donations/${did}`, '/api/pickups', '/api/organizations', '/api/organizations/3',
      '/api/restaurants', '/api/restaurants/1', '/api/calls', '/api/activity?limit=20', '/api/analytics', '/api/notifications', `/api/donations/${did}/tracking`,
    ];
    for (const path of everyone) {
      for (const who of [asAdmin, asRestaurant, asOrg]) {
        const r = await request(app).get(path).set('x-demo-user', who);
        // Permission and not-found answers are fine. Crashes and unresolved promises are not.
        expect([200, 403, 404], `${path} as user ${who} returned ${r.status}`).toContain(r.status);
        noPlaceholders(r.body);
      }
    }
    const list = await request(app).get('/api/donations').set('x-demo-user', asRestaurant).expect(200);
    expect(list.body.donations.length).toBeGreaterThan(0);
    for (const d of list.body.donations) { expect(typeof d.id).toBe('number'); expect(Array.isArray(d.items)).toBe(true); expect(d.items.length).toBeGreaterThan(0); }
    const dash = await request(app).get('/api/organizations/3/dashboard').set('x-demo-user', asOrg).expect(200);
    noPlaceholders(dash.body);
    const offers = [...dash.body.incoming, ...dash.body.opportunities];
    expect(offers.some((o: { id: number }) => o.id === s.body.donationId)).toBe(true);
    for (const o of offers) { expect(typeof o.id).toBe('number'); expect(Array.isArray(o.items)).toBe(true); }
  });
});
