import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../server/app';
import { getDb } from '../server/db/connection';
import { createDonation } from '../server/services/donationService';
import { eventForViewer } from '../server/services/queries';
import type { Row } from '../server/services/types';
import { donationInput, freshDb, orgId, restaurantId } from './helpers';

const app = createApp();
const userFor = (col: 'restaurant_id' | 'organization_id', id: number) => String((getDb().prepare(`SELECT id FROM users WHERE ${col} = ?`).get(id) as Row).id);
const admin = () => String((getDb().prepare(`SELECT id FROM users WHERE role='admin'`).get() as Row).id);
const env = { ...process.env };
beforeEach(() => { freshDb(); });
afterEach(() => { process.env.NODE_ENV = env.NODE_ENV; process.env.DEMO_MODE = env.DEMO_MODE; process.env.VOICE_API_TOKEN = env.VOICE_API_TOKEN; if (env.DEMO_MODE === undefined) delete process.env.DEMO_MODE; if (env.VOICE_API_TOKEN === undefined) delete process.env.VOICE_API_TOKEN; });

describe('anonymous visitors', () => {
  it('cannot read scoped data (donations, pickups and their codes, calls, activity, notifications, analytics)', async () => {
    for (const p of ['/api/donations', '/api/pickups', '/api/calls', '/api/activity', '/api/notifications', '/api/analytics'])
      expect((await request(app).get(p)).status, p).toBe(403);
  });
  it('still get the public landing statistics and masked directory data', async () => {
    await request(app).get('/api/public/stats').expect(200);
    const list = (await request(app).get('/api/restaurants').expect(200)).body.restaurants;
    expect(list[0].phone).toMatch(/•/);
  });
});
describe('restaurant contact details', () => {
  it('are visible only to the restaurant itself and administrators', async () => {
    const rid = restaurantId();
    await request(app).get(`/api/restaurants/${rid}`).expect(403);
    await request(app).get(`/api/restaurants/${rid}`).set('x-demo-user', userFor('organization_id', orgId('Night Outreach'))).expect(403);
    await request(app).get(`/api/restaurants/${rid}`).set('x-demo-user', userFor('restaurant_id', restaurantId('Queen City Bakehouse'))).expect(403);
    expect((await request(app).get(`/api/restaurants/${rid}`).set('x-demo-user', userFor('restaurant_id', rid)).expect(200)).body.phone).not.toMatch(/•/);
    await request(app).get(`/api/restaurants/${rid}`).set('x-demo-user', admin()).expect(200);
  });
});
describe('live event stream filtering', () => {
  it('sends each viewer only the events it may see, and anonymous viewers no details', () => {
    const id = createDonation(donationInput(), { source: 'manual', actorLabel: 't' });
    const ev = { id: 1, type: 'donation.created', at: 'x', donationId: id, actor: 'a', message: 'Maple Street Kitchen registered 45 meals', data: { organizationId: 3 }, simulated: true };
    const own = { role: 'restaurant' as const, restaurantId: restaurantId() };
    const other = { role: 'restaurant' as const, restaurantId: restaurantId('Queen City Bakehouse') };
    expect(eventForViewer({ role: 'admin' }, ev)).toBe(ev);
    expect(eventForViewer(own, ev)).toBe(ev);
    expect(eventForViewer(other, ev)).toBeNull();
    const matched = (getDb().prepare('SELECT organization_id o FROM donation_matches WHERE donation_id = ? LIMIT 1').get(id) as Row).o;
    const unmatched = (getDb().prepare('SELECT id FROM organizations WHERE id NOT IN (SELECT organization_id FROM donation_matches WHERE donation_id = ?) LIMIT 1').get(id) as Row | undefined)?.id;
    expect(eventForViewer({ role: 'organization', organizationId: matched }, ev)).toBe(ev);
    if (unmatched) expect(eventForViewer({ role: 'organization', organizationId: unmatched }, ev)).toBeNull();
    expect(eventForViewer({ role: 'public' }, ev)).toEqual({ id: 1, type: 'donation.created', at: 'x' });
  });
  it('shows activity without a donation only to the party it names, except system events', async () => {
    const call = { id: 2, type: 'call.inbound_received', at: 'x', donationId: null, message: 'Restaurant call received from Maple Street Kitchen.', data: { restaurantId: restaurantId() } };
    expect(eventForViewer({ role: 'restaurant', restaurantId: restaurantId() }, call)).toBe(call);
    expect(eventForViewer({ role: 'restaurant', restaurantId: restaurantId('Queen City Bakehouse') }, call)).toBeNull();
    expect(eventForViewer({ role: 'organization', organizationId: orgId('Night Outreach') }, call)).toBeNull();
    const clock = { id: 3, type: 'clock.changed', at: 'x', donationId: null, data: {} };
    expect(eventForViewer({ role: 'organization', organizationId: orgId('Night Outreach') }, clock)).toBe(clock);
    // The same rule applies to the activity list.
    getDb().prepare(`INSERT INTO activity_logs (donation_id, type, actor, message, data, is_simulated, created_at) VALUES (NULL, 'call.inbound_received', 'Voice agent', 'Restaurant call received from Maple Street Kitchen.', ?, 1, ?)`).run(JSON.stringify({ restaurantId: restaurantId() }), new Date().toISOString());
    const list = async (u: string) => (await request(app).get('/api/activity?limit=200').set('x-demo-user', u).expect(200)).body.activity.filter((a: Row) => a.type === 'call.inbound_received' && a.donationId == null).length;
    expect(await list(userFor('restaurant_id', restaurantId()))).toBe(1);
    expect(await list(userFor('restaurant_id', restaurantId('Queen City Bakehouse')))).toBe(0);
    expect(await list(userFor('organization_id', orgId('Night Outreach')))).toBe(0);
  });
});
describe('production safeguards', () => {
  it('turns the demo user switcher off in production unless DEMO_MODE=true', async () => {
    process.env.NODE_ENV = 'production'; delete process.env.DEMO_MODE;
    expect((await request(app).get('/api/session/users').expect(200)).body.users).toEqual([]);
    await request(app).get('/api/donations').set('x-demo-user', admin()).expect(403);
    process.env.DEMO_MODE = 'true';
    await request(app).get('/api/donations').set('x-demo-user', admin()).expect(200);
  });
  it('disables the voice API in production without VOICE_API_TOKEN and checks the token when set', async () => {
    process.env.NODE_ENV = 'production'; delete process.env.VOICE_API_TOKEN;
    expect((await request(app).get('/api/voice/donations/1')).body.error.code).toBe('VOICE_API_DISABLED');
    process.env.VOICE_API_TOKEN = 'test-voice-token';
    await request(app).get('/api/voice/donations/1').expect(401);
    await request(app).get('/api/voice/donations/1').set('authorization', 'Bearer wrong-token-xxxx').expect(401);
    expect((await request(app).get('/api/voice/donations/1').set('authorization', 'Bearer test-voice-token')).status).not.toBe(401);
  });
  it('sends baseline security headers', async () => {
    const r = await request(app).get('/api/public/stats');
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.headers['referrer-policy']).toBe('no-referrer');
    expect(r.headers['x-frame-options']).toBe('DENY');
  });
});
