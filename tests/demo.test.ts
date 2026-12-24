import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { config } from '../server/config';
import { getDb } from '../server/db/connection';
import { ANCHOR } from '../server/db/seed';
import { ensureSandboxAccounts, identifyCaller, sandboxAccount } from '../server/services/accountService';
import { now } from '../server/services/clock';
import { cleanupSandbox } from '../server/services/maintenance';
import { settleOrchestrations } from '../server/voice/agent/orchestrator';
import { callsTool, says, startSession, waitFor } from './fakes';
import { freshDb } from './helpers';

beforeEach(async () => {
  await freshDb();
  await ensureSandboxAccounts(ANCHOR);
  Object.assign(config.voiceAgent, { speakingCharsPerSecond: 1_000_000, hangupGraceMs: 0, silenceSeconds: 30, silenceGraceSeconds: 30, farewellMs: 30_000, noteDelayMs: 20, simulationStepMs: 0, outboundMode: 'simulated', maxToolRounds: 10 });
});
afterEach(async () => { await settleOrchestrations(); });

const q = async (sql: string, ...a: unknown[]) => getDb().prepare(sql).all(...a);

describe('sandbox accounts', () => {
  it('are created once, verified, flagged, open around the clock, and unreachable by phone number', async () => {
    await ensureSandboxAccounts(ANCHOR); await ensureSandboxAccounts(ANCHOR); // idempotent
    expect(await q('SELECT name, verification_status FROM rescuerelay_restaurants WHERE is_sandbox = 1')).toEqual([{ name: 'Demo Kitchen (sandbox)', verification_status: 'verified' }]);
    const orgs = await q('SELECT id FROM rescuerelay_organizations WHERE is_sandbox = 1');
    expect(orgs).toHaveLength(2);
    expect((await getDb().prepare('SELECT COUNT(*) c FROM rescuerelay_organization_availability WHERE organization_id = ? AND open_minute = 0 AND close_minute = 1440').get(orgs[0].id))!.c).toBe(7);
    expect(await q('SELECT 1 FROM rescuerelay_account_phones WHERE restaurant_id IN (SELECT id FROM rescuerelay_restaurants WHERE is_sandbox = 1)')).toHaveLength(0);
    expect(await identifyCaller('+10000000001')).toEqual({ kind: 'unknown' });
    expect(await sandboxAccount('restaurant')).toMatchObject({ name: 'Demo Kitchen (sandbox)' });
  });
});

describe('demo line: an unregistered caller picks a role', () => {
  const chicken = { name: 'Chicken and rice', category: 'prepared_meals', quantity: 30, unit: 'meals', storageMethod: 'hot_held', allergenStatus: 'none' };

  it('continues as the sandbox restaurant with new instructions and tools, then registers a sandbox donation', async () => {
    const h = await startSession([
      callsTool('choose_role', { role: 'restaurant' }), says('Great, this is a demo. What food do you have?'),
      callsTool('update_donation_draft', { items: [chicken], deadline: { time: '23:50' } }), callsTool('read_back_summary', {}), says('Is that right?'),
      callsTool('submit_donation', { callerConfirmed: true }), says('Registered.'),
    ], { realFlow: true, claims: { flow: 'demo_router', accountType: null, accountId: null }, fallback: says('Noted.') });
    await h.prompt('I am a restaurant');
    await waitFor(() => h.ws.spoken().includes('this is a demo'));
    const sandbox = (await sandboxAccount('restaurant'))!;
    expect(await getDb().prepare('SELECT party_type, restaurant_id, party_name, account_type, account_id FROM rescuerelay_voice_calls WHERE id = ?').get(h.claims.callId))
      .toMatchObject({ party_type: 'restaurant', restaurant_id: sandbox.id, party_name: 'Demo Kitchen (sandbox)', account_type: 'restaurant', account_id: sandbox.id });
    // The model's second request already has the restaurant instructions and tools.
    expect(h.llm.requests[0].tools.map((t) => t.name)).toEqual(['choose_role', 'end_call']);
    expect(h.llm.requests[1].messages[0]).toMatchObject({ role: 'system' });
    expect((h.llm.requests[1].messages[0] as { content: string }).content).toContain('PUBLIC DEMO LINE');
    expect(h.llm.requests[1].tools.map((t) => t.name)).toContain('submit_donation');
    await h.prompt('thirty meals of chicken and rice until ten to midnight');
    await waitFor(() => h.ws.spoken().includes('Is that right'));
    await h.prompt('yes');
    await waitFor(() => h.ws.spoken().includes('Registered'));
    await settleOrchestrations();
    const d = (await q(`SELECT * FROM rescuerelay_donations WHERE source = 'voice'`))[0];
    expect(d).toMatchObject({ restaurant_id: sandbox.id, is_sandbox: 1, total_quantity: 30 });
    // Whatever the time of day, the open-all-hours sandbox organizations take it.
    expect((await q('SELECT 1 FROM rescuerelay_reservations WHERE donation_id = ?', d.id)).length).toBeGreaterThan(0);
  });

  it('refuses to switch role twice', async () => {
    const h = await startSession([callsTool('choose_role', { role: 'restaurant' }), callsTool('choose_role', { role: 'organization' }), says('Okay.')], { realFlow: true, claims: { flow: 'demo_router', accountType: null, accountId: null } });
    await h.prompt('restaurant');
    await waitFor(() => h.ws.spoken().includes('Okay'));
    const results = h.llm.requests.at(-1)!.messages.filter((m) => m.role === 'tool').map((m) => JSON.parse(m.content as string));
    expect(results[0]).toMatchObject({ ok: true });
    // after the first switch the session is a restaurant flow, so the role tool is not even offered
    expect(results[1]).toMatchObject({ error: 'Unknown tool "choose_role".' });
  });
});

describe('sandbox cleanup', () => {
  it('deletes old demo donations and their calls, and leaves everything else alone', async () => {
    const sandbox = (await sandboxAccount('restaurant'))!;
    const mk = async (restaurantId: number, sandboxFlag: number, createdAt: string) => {
      const callId = await getDb().prepare(`INSERT INTO rescuerelay_voice_calls (direction, party_type, restaurant_id, party_name, status, started_at, is_simulated, provider) VALUES ('inbound','restaurant',?,'x','completed',?,0,'twilio')`).insert(restaurantId, createdAt);
      const id = await getDb().prepare(`INSERT INTO rescuerelay_donations (restaurant_id, contact_name, contact_phone, pickup_address, lat, lon, source, status, total_quantity, pickup_deadline, created_at, updated_at, is_sandbox, call_id)
        VALUES (?, 'c', 'p', 'a', 35.2, -80.8, 'voice', 'awaiting_match', 10, ?, ?, ?, ?, ?)`).insert(restaurantId, createdAt, createdAt, createdAt, sandboxFlag, callId);
      await getDb().prepare('UPDATE rescuerelay_voice_calls SET donation_id = ? WHERE id = ?').run(id, callId);
      await getDb().prepare(`INSERT INTO rescuerelay_donation_items (donation_id, name, category, quantity, unit) VALUES (?, 'food', 'other', 1, 'meals')`).run(id);
      return { id, callId };
    };
    const longAgo = new Date(now().getTime() - 48 * 3_600_000).toISOString(); // the app clock, which tests freeze
    const recent = new Date(now().getTime() - 1 * 3_600_000).toISOString();
    const oldDemo = await mk(sandbox.id, 1, longAgo);
    const newDemo = await mk(sandbox.id, 1, recent);
    const oldReal = await mk(1, 0, longAgo);
    const removed = await cleanupSandbox(24);
    expect(removed).toBe(1);
    expect(await q('SELECT id FROM rescuerelay_donations WHERE id IN (?,?,?) ORDER BY id', oldDemo.id, newDemo.id, oldReal.id)).toEqual([{ id: newDemo.id }, { id: oldReal.id }]);
    expect(await q('SELECT id FROM rescuerelay_voice_calls WHERE id = ?', oldDemo.callId)).toHaveLength(0);
    expect(await q('SELECT id FROM rescuerelay_donation_items WHERE donation_id = ?', oldDemo.id)).toHaveLength(0);
    expect(await q('SELECT id FROM rescuerelay_voice_calls WHERE id IN (?,?)', newDemo.callId, oldReal.callId)).toHaveLength(2);
  });
});
