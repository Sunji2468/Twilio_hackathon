import http from 'node:http';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../server/app';
import { getDb } from '../server/db/connection';
import { createDonation } from '../server/services/donationService';
import { recordOrganizationResponse } from '../server/services/voiceOps';
import { confirmPickup, updatePickupStatus } from '../server/services/pickupService';
import { sweep } from '../server/services/maintenance';
import { cancelDonation } from '../server/services/donationService';
import { trackingClock, hashToken, setRoutingProvider } from '../server/services/trackingService';
import { MockRoutingProvider } from '../server/services/routing';
import { resetCollectLimits } from '../server/routes/collect';
import { advanceClock } from '../server/services/clock';
import { config } from '../server/config';
import { computeTrackState } from '../shared/tracking';
import { SYSTEM, type Row } from '../server/services/types';
import { donationInput, freshDb, LATE_NIGHT, minutesAfter, orgId, restaurantId } from './helpers';

const app = createApp();
let now = Date.parse('2025-01-15T04:05:00.000Z');
const realNow = trackingClock.now;
const tick = (ms: number) => { now += ms; };
const userFor = async (col: 'restaurant_id' | 'organization_id', id: number) => String((await getDb().prepare(`SELECT id FROM rescuerelay_users WHERE ${col} = ?`).get(id) as Row).id);
const admin = async () => String((await getDb().prepare(`SELECT id FROM rescuerelay_users WHERE role='admin'`).get() as Row).id);
const one = async (sql: string, ...a: unknown[]) => await getDb().prepare(sql).get(...a) as Row;
let n = 0; const eid = () => `trk-${++n}-${Math.random().toString(16).slice(2)}`;

/** A confirmed pickup for one organization of the late-night donation. */
async function confirmedPickup(org: string, qty: number, donationId?: number) {
  const id = donationId ?? await createDonation(await donationInput(), { source: 'manual', actorLabel: 't' });
  const r = await recordOrganizationResponse({ eventId: eid(), donationId: id, organizationId: await orgId(org), outcome: 'accepted', quantity: qty, handlingConfirmed: true, estimatedPickupAt: minutesAfter(LATE_NIGHT, 30), channel: 'dashboard' } as never);
  await confirmPickup(r.result.pickupId!, SYSTEM);
  return { donationId: id, pickupId: r.result.pickupId!, orgId: await orgId(org), code: r.result.confirmationCode! };
}
async function link(pickupId: number, org: number) {
  const r = await request(app).post(`/api/pickups/${pickupId}/tracking-link`).set('x-demo-user', await userFor('organization_id', org)).expect(201);
  return r.body as { token: string; path: string; sessionId: number; expiresAt: string };
}
const collector = (token: string) => ({
  get: (p: string) => request(app).get(`/api/collect${p}`).set('authorization', `Bearer ${token}`),
  post: (p: string, body: object = {}) => request(app).post(`/api/collect${p}`).set('authorization', `Bearer ${token}`).send(body),
});
const fix = (lat = 35.2179, lon = -80.8436, extra: object = {}) => ({ lat, lon, accuracy: 9, heading: 90, speed: 6.2, timestamp: now, ...extra });

beforeEach(async () => { await freshDb(); now = Date.parse('2025-01-15T04:05:00.000Z'); trackingClock.now = () => now; resetCollectLimits(); });
afterEach(() => { trackingClock.now = realNow; });

describe('pickup links', () => {
  it('lets only the assigned organization or an admin issue a link, and stores only a token hash', async () => {
    const p = await confirmedPickup('Night Outreach', 25);
    await request(app).post(`/api/pickups/${p.pickupId}/tracking-link`).set('x-demo-user', await userFor('restaurant_id', await restaurantId())).expect(403);
    await request(app).post(`/api/pickups/${p.pickupId}/tracking-link`).set('x-demo-user', await userFor('organization_id', await orgId('Helping Hands'))).expect(403);
    await request(app).post(`/api/pickups/${p.pickupId}/tracking-link`).expect(403);
    const l = await link(p.pickupId, p.orgId);
    expect(l.token).toMatch(/^rrp_[A-Za-z0-9_-]{43}$/);
    expect(l.path).toBe(`/collect#${l.token}`);
    const row = await one('SELECT * FROM rescuerelay_tracking_sessions WHERE id = ?', l.sessionId);
    expect(row.token_hash).toBe(hashToken(l.token));
    expect(JSON.stringify(row)).not.toContain(l.token);
    await request(app).post(`/api/pickups/${p.pickupId}/tracking-link`).set('x-demo-user', await admin()).expect(201);
  });
  it('revokes the previous link when a new one is issued', async () => {
    const p = await confirmedPickup('Night Outreach', 25);
    const a = await link(p.pickupId, p.orgId), b = await link(p.pickupId, p.orgId);
    await collector(a.token).get('/session').expect(410);
    await collector(b.token).get('/session').expect(200);
  });
  it('voice agent link is idempotent and never re-returns the token', async () => {
    const p = await confirmedPickup('Night Outreach', 25), e = eid();
    const first = await request(app).post('/api/voice/pickups/link').send({ eventId: e, pickupId: p.pickupId }).expect(201);
    const again = await request(app).post('/api/voice/pickups/link').send({ eventId: e, pickupId: p.pickupId }).expect(200);
    expect(first.body.token).toMatch(/^rrp_/); expect(first.body.delivery).toBe('not_sent');
    expect(again.body).toMatchObject({ duplicate: true, sessionId: first.body.sessionId, token: null });
    expect(JSON.stringify(await one('SELECT result FROM rescuerelay_processed_events WHERE event_id = ?', e))).not.toContain(first.body.token);
  });
});

describe('collector authentication', () => {
  it('rejects missing, malformed, unknown and guessed tokens', async () => {
    await request(app).get('/api/collect/session').expect(401);
    await collector('nope').get('/session').expect(401);
    await collector('rrp_' + 'A'.repeat(43)).get('/session').expect(401);
    // Guessing still fails while a real link exists for some pickup.
    const p = await confirmedPickup('Night Outreach', 25), real = await link(p.pickupId, p.orgId);
    await collector('rrp_' + 'B'.repeat(43)).get('/session').expect(401);
    await collector(real.token.slice(0, -1) + (real.token.endsWith('A') ? 'B' : 'A')).get('/session').expect(401);
  });
  it('rate-limits repeated invalid tokens from one address', async () => {
    for (let i = 0; i < config.tracking.authFailureLimit.max; i++) await collector('rrp_' + String(i).padEnd(43, 'x')).get('/session').expect(401);
    await collector('rrp_' + 'y'.repeat(43)).get('/session').expect(429);
    tick(config.tracking.authFailureLimit.windowMs + 1);
    await collector('rrp_' + 'z'.repeat(43)).get('/session').expect(401);
  });
  it('expires links after their TTL', async () => {
    const p = await confirmedPickup('Night Outreach', 25), l = await link(p.pickupId, p.orgId);
    tick(config.tracking.linkTtlMinutes * 60_000 + 1);
    const r = await collector(l.token).get('/session').expect(401);
    expect(r.body.error.code).toBe('TOKEN_EXPIRED');
    expect((await one('SELECT status FROM rescuerelay_tracking_sessions WHERE id = ?', l.sessionId)).status).toBe('expired');
  });
  it('a token only ever reaches its own pickup (multiple simultaneous pickups)', async () => {
    const a = await confirmedPickup('Night Outreach', 25), b = await confirmedPickup('Helping Hands', 20, a.donationId);
    const la = await link(a.pickupId, a.orgId), lb = await link(b.pickupId, b.orgId);
    expect((await collector(la.token).get('/session')).body.pickup.id).toBe(a.pickupId);
    expect((await collector(lb.token).get('/session')).body.pickup.id).toBe(b.pickupId);
    await collector(la.token).post('/start', { consent: true }).expect(200);
    await collector(lb.token).post('/start', { consent: true }).expect(200);
    await collector(la.token).post('/positions', fix(35.21, -80.84)).expect(202);
    tick(3000);
    await collector(lb.token).post('/positions', fix(35.23, -80.86)).expect(202);
    const tracks = (await request(app).get(`/api/donations/${a.donationId}/tracking`).set('x-demo-user', await userFor('restaurant_id', await restaurantId())).expect(200)).body.tracks;
    const byPickup = Object.fromEntries(tracks.map((t: { pickupId: number; position: { lat: number } }) => [t.pickupId, t.position.lat]));
    expect(byPickup).toEqual({ [a.pickupId]: 35.21, [b.pickupId]: 35.23 });
  });
});

describe('consent and positions', () => {
  it('requires explicit consent and a confirmed pickup before any location is accepted', async () => {
    const p = await confirmedPickup('Night Outreach', 25), l = await link(p.pickupId, p.orgId), c = collector(l.token);
    await c.post('/positions', fix()).expect(409);
    await c.post('/start', {}).expect(400);
    const started = await c.post('/start', { consent: true }).expect(200);
    expect(started.body.sessionStatus).toBe('active');
    expect(started.body.pickup.status).toBe('en_route');
    await c.post('/positions', fix()).expect(202);
  });
  it('makes sharing voluntary: the pickup can start without location, and sharing can be turned on later', async () => {
    const p = await confirmedPickup('Night Outreach', 25), l = await link(p.pickupId, p.orgId), c = collector(l.token);
    const r = await c.post('/start', { consent: false }).expect(200);
    expect(r.body).toMatchObject({ sessionStatus: 'stopped', consentAt: null, pickup: { status: 'en_route' } });
    await c.post('/positions', fix()).expect(409);
    await c.post('/resume').expect(409);
    await c.post('/start', { consent: true }).expect(200);
    await c.post('/positions', fix()).expect(202);
  });
  it('refuses to start while the restaurant has not confirmed', async () => {
    const id = await createDonation(await donationInput(), { source: 'manual', actorLabel: 't' });
    const r = await recordOrganizationResponse({ eventId: eid(), donationId: id, organizationId: await orgId('Night Outreach'), outcome: 'accepted', quantity: 10, handlingConfirmed: true, estimatedPickupAt: minutesAfter(LATE_NIGHT, 30), channel: 'dashboard' } as never);
    const l = await link(r.result.pickupId!, await orgId('Night Outreach'));
    expect((await collector(l.token).post('/start', { consent: true }).expect(409)).body.error.code).toBe('AWAITING_CONFIRMATION');
  });
  it.each([
    ['latitude out of range', { lat: 91 }], ['longitude out of range', { lon: 181 }], ['null island', { lat: 0, lon: 0 }],
    ['non-positive accuracy', { accuracy: 0 }], ['unusably coarse accuracy', { accuracy: 5000 }], ['bad heading', { heading: 360 }],
    ['impossible speed', { speed: 200 }], ['future timestamp', { timestamp: Date.parse('2025-01-15T04:10:00Z') }], ['stale timestamp', { timestamp: Date.parse('2025-01-15T03:30:00Z') }],
  ])('rejects %s', async (_n, bad) => {
    const p = await confirmedPickup('Night Outreach', 25), l = await link(p.pickupId, p.orgId), c = collector(l.token);
    await c.post('/start', { consent: true }).expect(200);
    const r = await c.post('/positions', { ...fix(), ...bad });
    expect(r.status).toBe(400);
  });
  it('rejects unknown fields and string coordinates', async () => {
    const p = await confirmedPickup('Night Outreach', 25), l = await link(p.pickupId, p.orgId), c = collector(l.token);
    await c.post('/start', { consent: true }).expect(200);
    await c.post('/positions', { ...fix(), lat: '35.2' }).expect(400);
    await c.post('/positions', { ...fix(), owner: 'x' }).expect(400);
  });
  it('throttles updates that arrive too fast and rejects out-of-order readings', async () => {
    const p = await confirmedPickup('Night Outreach', 25), l = await link(p.pickupId, p.orgId), c = collector(l.token);
    await c.post('/start', { consent: true }).expect(200);
    await c.post('/positions', fix()).expect(202);
    const r = await c.post('/positions', fix()).expect(429);
    expect(r.body.error.details.retryAfterMs).toBeGreaterThan(0);
    tick(config.tracking.minServerIntervalMs);
    await c.post('/positions', fix(35.22, -80.84, { timestamp: now - 60_000 })).expect(400);
  });
  it('keeps only a short trail', async () => {
    const p = await confirmedPickup('Night Outreach', 25), l = await link(p.pickupId, p.orgId), c = collector(l.token);
    await c.post('/start', { consent: true }).expect(200);
    for (let i = 0; i < config.tracking.maxTrailPoints + 8; i++) { await c.post('/positions', fix(35.2 + i / 1e4)).expect(202); tick(config.tracking.minServerIntervalMs); }
    expect((await one('SELECT COUNT(*) c FROM rescuerelay_tracking_positions WHERE session_id = ?', l.sessionId)).c).toBe(config.tracking.maxTrailPoints);
  });
  it('stops accepting positions when paused or stopped, and resumes on request', async () => {
    const p = await confirmedPickup('Night Outreach', 25), l = await link(p.pickupId, p.orgId), c = collector(l.token);
    await c.post('/start', { consent: true }).expect(200);
    await c.post('/pause').expect(200); await c.post('/positions', fix()).expect(409);
    await c.post('/resume').expect(200); await c.post('/positions', fix()).expect(202);
    tick(3000); await c.post('/stop').expect(200); await c.post('/positions', fix()).expect(409);
  });
});

describe('viewing location', () => {
  it('shows location only to the restaurant, the assigned organization and admins', async () => {
    const p = await confirmedPickup('Night Outreach', 25), l = await link(p.pickupId, p.orgId), c = collector(l.token);
    await c.post('/start', { consent: true }).expect(200); await c.post('/positions', fix()).expect(202);
    for (const u of [await userFor('restaurant_id', await restaurantId()), await userFor('organization_id', p.orgId), await admin()])
      expect((await request(app).get(`/api/pickups/${p.pickupId}/tracking`).set('x-demo-user', u).expect(200)).body.track.position.lat).toBe(35.2179);
    await request(app).get(`/api/pickups/${p.pickupId}/tracking`).set('x-demo-user', await userFor('restaurant_id', await restaurantId('Queen City Bakehouse'))).expect(403);
    await request(app).get(`/api/pickups/${p.pickupId}/tracking`).set('x-demo-user', await userFor('organization_id', await orgId('Helping Hands'))).expect(403);
    await request(app).get(`/api/pickups/${p.pickupId}/tracking`).expect(403);
    await request(app).get(`/api/donations/${p.donationId}/tracking`).set('x-demo-user', await userFor('restaurant_id', await restaurantId('Queen City Bakehouse'))).expect(403);
  });
  it('never puts coordinates on the public activity stream', async () => {
    const p = await confirmedPickup('Night Outreach', 25), l = await link(p.pickupId, p.orgId), c = collector(l.token);
    await c.post('/start', { consent: true }).expect(200); await c.post('/positions', fix(35.2179123, -80.8436456)).expect(202);
    const logs = JSON.stringify(await getDb().prepare('SELECT * FROM rescuerelay_activity_logs').all());
    expect(logs).not.toContain('35.2179123'); expect(logs).not.toContain('-80.8436456');
    expect(logs).toContain('tracking.started');
  });
  it('reports live, stale, unavailable and simulated states', async () => {
    const p = await confirmedPickup('Night Outreach', 25), l = await link(p.pickupId, p.orgId), c = collector(l.token);
    const view = async () => (await request(app).get(`/api/pickups/${p.pickupId}/tracking`).set('x-demo-user', await admin())).body.track;
    const state = async () => computeTrackState(await view(), now, config.tracking.staleAfterMs).state;
    expect(await state()).toBe('not_started');
    await c.post('/start', { consent: true }).expect(200);
    expect(await state()).toBe('unavailable');
    await c.post('/positions', fix()).expect(202);
    expect(await state()).toBe('live');
    tick(config.tracking.staleAfterMs + 1000);
    expect(await state()).toBe('stale');
    await c.post('/gps-state', { state: 'denied' }).expect(200);
    expect(await state()).toBe('unavailable');
    const sim = await confirmedPickup('Helping Hands', 20, p.donationId);
    const s = await request(app).post(`/api/simulator/pickups/${sim.pickupId}/gps/start`).expect(201);
    await request(app).post(`/api/simulator/tracking/${s.body.sessionId}/position`).send({ lat: 35.22, lon: -80.85 }).expect(202);
    const simTrack = (await request(app).get(`/api/pickups/${sim.pickupId}/tracking`).set('x-demo-user', await admin())).body.track;
    expect(computeTrackState(simTrack, now, config.tracking.staleAfterMs).state).toBe('simulated');
    expect(simTrack.position.source).toBe('simulated');
    // The simulator cannot drive a real (non-simulated) session.
    await request(app).post(`/api/simulator/tracking/${l.sessionId}/position`).send({ lat: 35.22, lon: -80.85 }).expect(403);
  });
  it('provides straight-line distance only and no route ETA without a routing provider', async () => {
    setRoutingProvider(null);
    try {
      const p = await confirmedPickup('Night Outreach', 25), l = await link(p.pickupId, p.orgId), c = collector(l.token);
      await c.post('/start', { consent: true }).expect(200); await c.post('/positions', fix()).expect(202);
      const t = (await request(app).get(`/api/pickups/${p.pickupId}/tracking`).set('x-demo-user', await admin())).body.track;
      expect(t.route).toBeNull(); expect(t.routeStatus.state).toBe('disabled'); expect(t.straightLineMeters).toBeGreaterThan(0); expect(t.statedEta).toBeTruthy();
    } finally { setRoutingProvider(new MockRoutingProvider()); }
  });
});

describe('automatic termination and retention', () => {
  async function liveSession(org = 'Night Outreach', qty = 25) {
    const p = await confirmedPickup(org, qty), l = await link(p.pickupId, p.orgId), c = collector(l.token);
    await c.post('/start', { consent: true }).expect(200); await c.post('/positions', fix()).expect(202);
    return { p, l, c };
  }
  it('ends location collection after handover, and purges positions after the retention period', async () => {
    const { p, l, c } = await liveSession();
    await c.post('/arrived').expect(200);
    await c.post('/collected').expect(200);
    tick(3000); await c.post('/positions', fix()).expect(202); // still collecting until handover is confirmed
    await request(app).post(`/api/pickups/${p.pickupId}/handover`).set('x-demo-user', await userFor('restaurant_id', await restaurantId())).send({ code: p.code }).expect(200);
    expect(await one('SELECT status, close_reason FROM rescuerelay_tracking_sessions WHERE id = ?', l.sessionId)).toMatchObject({ status: 'closed', close_reason: 'Handover confirmed' });
    tick(3000);
    expect((await c.post('/positions', fix())).status).toBe(410);
    expect((await request(app).get(`/api/pickups/${p.pickupId}/tracking`).set('x-demo-user', await admin())).body.track.position).toBeNull();
    expect((await one('SELECT COUNT(*) c FROM rescuerelay_tracking_positions WHERE session_id = ?', l.sessionId)).c).toBeGreaterThan(0);
    tick(config.tracking.retentionMinutesAfterClose * 60_000 + 1); await sweep();
    expect((await one('SELECT COUNT(*) c FROM rescuerelay_tracking_positions WHERE session_id = ?', l.sessionId)).c).toBe(0);
  });
  it('arrival nearby is not treated as collection; handover still needs the restaurant', async () => {
    const { p, c } = await liveSession();
    await c.post('/arrived').expect(200);
    expect((await one('SELECT status FROM rescuerelay_pickups WHERE id = ?', p.pickupId)).status).toBe('arrived');
    expect((await one(`SELECT COALESCE(SUM(collected_quantity),0) q FROM rescuerelay_reservations WHERE donation_id = ?`, p.donationId)).q).toBe(0);
  });
  it('ends when the collector cancels, and reopens the food for others', async () => {
    const { p, l, c } = await liveSession();
    await c.post('/cancel', { reason: 'Van broke down' }).expect(200);
    expect((await one('SELECT status FROM rescuerelay_tracking_sessions WHERE id = ?', l.sessionId)).status).toBe('closed');
    expect((await one('SELECT status FROM rescuerelay_pickups WHERE id = ?', p.pickupId)).status).toBe('cancelled');
    expect((await c.get('/session')).status).toBe(410);
  });
  it('ends when the donation is cancelled or expires', async () => {
    const a = await liveSession();
    await cancelDonation(a.p.donationId, 'Closed early', 'Restaurant');
    expect((await one('SELECT status FROM rescuerelay_tracking_sessions WHERE id = ?', a.l.sessionId)).status).toBe('closed');
    const b = await liveSession('Helping Hands', 20);
    await advanceClock(70); await sweep();
    expect((await one('SELECT status FROM rescuerelay_tracking_sessions WHERE id = ?', b.l.sessionId)).status).toBe('closed');
  });
  it('records a delay as the stated ETA without inventing a route', async () => {
    const { p, c } = await liveSession();
    const before = (await one('SELECT estimated_pickup_at e FROM rescuerelay_pickups WHERE id = ?', p.pickupId)).e;
    const r = await c.post('/delay', { minutes: 10, note: 'Traffic on Central' }).expect(200);
    expect(Date.parse(r.body.statedEta)).toBeGreaterThan(Date.parse(before));
    await c.post('/delay', { minutes: 0 }).expect(400);
  });
  it('existing pickup workflow is unchanged when no tracking is used', async () => {
    const p = await confirmedPickup('Night Outreach', 25);
    for (const s of ['en_route', 'arrived', 'food_collected'] as const) await updatePickupStatus(p.pickupId, s, SYSTEM);
    expect((await one('SELECT COUNT(*) c FROM rescuerelay_tracking_sessions')).c).toBe(0);
  });
});

describe('authorised live stream', () => {
  it('requires a single-use ticket and only delivers the viewer’s pickups', async () => {
    const a = await confirmedPickup('Night Outreach', 25), b = await confirmedPickup('Helping Hands', 20, a.donationId);
    const la = await link(a.pickupId, a.orgId), lb = await link(b.pickupId, b.orgId);
    await collector(la.token).post('/start', { consent: true }).expect(200);
    await collector(lb.token).post('/start', { consent: true }).expect(200);
    await request(app).get('/api/tracking/stream').expect(401);
    await request(app).post('/api/tracking/stream-ticket').set('x-demo-user', await userFor('restaurant_id', await restaurantId('Queen City Bakehouse'))).send({ donationId: a.donationId }).expect(403);
    const t = await request(app).post('/api/tracking/stream-ticket').set('x-demo-user', await userFor('organization_id', a.orgId)).send({ donationId: a.donationId }).expect(201);
    const server = app.listen(0); const port = (server.address() as { port: number }).port;
    const chunks: string[] = [];
    const req = http.get(`http://127.0.0.1:${port}/api/tracking/stream?ticket=${t.body.ticket}`, (res) => res.on('data', (d) => chunks.push(String(d))));
    await new Promise((r) => setTimeout(r, 150));
    await collector(la.token).post('/positions', fix(35.211)).expect(202);
    await collector(lb.token).post('/positions', fix(35.233)).expect(202);
    await new Promise((r) => setTimeout(r, 150));
    req.destroy(); server.close();
    const text = chunks.join('');
    expect(text).toContain('event: snapshot'); expect(text).toContain('35.211');
    expect(text).not.toContain('35.233'); // the other organization's vehicle is not visible to this organization
    const reuse = await request(app).get(`/api/tracking/stream?ticket=${t.body.ticket}`);
    expect(reuse.status).toBe(401);
  });
});
