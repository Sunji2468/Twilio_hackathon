import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { bearingDegrees, decodePolyline, pathMeters, projectOntoPath, remainingPath, type LatLon } from '../shared/routeGeometry';
import { mockRoute, MockRoutingProvider } from '../server/services/routing/mockRoutingProvider';
import { buildRoutesRequestBody, classifyRoutesError, GoogleRoutingProvider, parseDurationSeconds, parseRoutesResponse, ROUTES_ENDPOINT, ROUTES_FIELD_MASK } from '../server/services/routing/googleRoutingProvider';
import { RoutingService, type RoutingSettings } from '../server/services/routing/routingService';
import { chooseRoutingProvider, RoutingError, type ComputedRoute, type RouteRequest, type RoutingProvider } from '../server/services/routing';
import { createApp } from '../server/app';
import { getDb } from '../server/db/connection';
import { createDonation } from '../server/services/donationService';
import { recordOrganizationResponse } from '../server/services/voiceOps';
import { confirmPickup } from '../server/services/pickupService';
import { routingService, setRoutingProvider, trackingClock } from '../server/services/trackingService';
import { resetCollectLimits } from '../server/routes/collect';
import { SYSTEM, type Row } from '../server/services/types';
import { donationInput, freshDb, LATE_NIGHT, minutesAfter, orgId } from './helpers';

describe('route geometry', () => {
  it('decodes Google encoded polylines', () => {
    // Google's documented example.
    expect(decodePolyline('_p~iF~ps|U_ulLnnqC_mqNvxq`@')).toEqual([[38.5, -120.2], [40.7, -120.95], [43.252, -126.453]]);
    expect(() => decodePolyline('_p~iF~ps|U_')).toThrow();
  });
  it('projects onto a path and measures what is left', () => {
    const path: LatLon[] = [[35.2, -80.85], [35.21, -80.85], [35.21, -80.84]];
    const total = pathMeters(path);
    const p = projectOntoPath(path, [35.205, -80.8502]);
    expect(p.index).toBe(0);
    expect(p.offsetMeters).toBeGreaterThan(10); expect(p.offsetMeters).toBeLessThan(25);
    expect(p.alongMeters + p.remainingMeters).toBeCloseTo(total, 0);
    const rest = remainingPath(path, p);
    expect(rest[0]).toEqual(p.point); expect(rest.slice(1)).toEqual(path.slice(1));
    expect(projectOntoPath(path, [35.21, -80.84]).remainingMeters).toBeCloseTo(0, 3);
  });
  it('computes compass bearings', () => {
    expect(bearingDegrees([35, -80], [35.01, -80])).toBeCloseTo(0, 3);
    expect(bearingDegrees([35, -80], [35, -79.99])).toBeCloseTo(90, 1);
    expect(bearingDegrees([35, -80], [34.99, -80])).toBeCloseTo(180, 3);
  });
});

describe('MockRoutingProvider', () => {
  it('returns a labeled simulated street-grid route ending at the destination', async () => {
    const p = new MockRoutingProvider();
    expect(p).toMatchObject({ id: 'mock', simulated: true });
    const r = await p.computeRoute({ origin: { lat: 35.25, lon: -80.82 }, destination: { lat: 35.215, lon: -80.845 } }, new AbortController().signal);
    expect(r.geometry[0]).toEqual([35.25, -80.82]); expect(r.geometry.at(-1)).toEqual([35.215, -80.845]);
    expect(r.geometry.length).toBeGreaterThan(2);
    expect(r.distanceMeters).toBe(Math.round(pathMeters(r.geometry)));
    expect(r.durationSeconds).toBeGreaterThan(r.distanceMeters / 20);
  });
  it('handles an origin at the destination', () => {
    const r = mockRoute({ origin: { lat: 35.2, lon: -80.8 }, destination: { lat: 35.2, lon: -80.8 } });
    expect(r.geometry.length).toBeGreaterThanOrEqual(2); expect(r.distanceMeters).toBe(0);
  });
});

describe('GoogleRoutingProvider', () => {
  const req: RouteRequest = { origin: { lat: 35.25, lon: -80.82, heading: 271.6 }, destination: { lat: 35.215, lon: -80.845 } };
  const ok = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  it('sends a DRIVE computeRoutes request with the key header and a minimal field mask', async () => {
    let seen: { url: string; init: RequestInit } | null = null;
    const fetchImpl = (async (url: string, init: RequestInit) => { seen = { url, init }; return ok({ routes: [{ distanceMeters: 772, duration: '165s', polyline: { encodedPolyline: 'ipkcFfichVnP@j@BLoFVwM{E?' } }] }); }) as unknown as typeof fetch;
    const r = await new GoogleRoutingProvider({ apiKey: 'test-key', fetchImpl }).computeRoute(req, new AbortController().signal);
    expect(seen!.url).toBe(ROUTES_ENDPOINT);
    const h = seen!.init.headers as Record<string, string>;
    expect(h['X-Goog-Api-Key']).toBe('test-key'); expect(h['X-Goog-FieldMask']).toBe(ROUTES_FIELD_MASK);
    const body = JSON.parse(seen!.init.body as string);
    expect(body).toMatchObject({ travelMode: 'DRIVE', routingPreference: 'TRAFFIC_AWARE', origin: { location: { latLng: { latitude: 35.25, longitude: -80.82 }, heading: 272 } } });
    expect(r).toMatchObject({ distanceMeters: 772, durationSeconds: 165 });
    expect(r.geometry.length).toBeGreaterThan(2);
  });
  it('omits heading when unknown', () => {
    expect(buildRoutesRequestBody({ ...req, origin: { lat: 1, lon: 2, heading: null } }).origin.location).not.toHaveProperty('heading');
  });
  it('parses durations and rejects malformed responses', () => {
    expect(parseDurationSeconds('165s')).toBe(165); expect(parseDurationSeconds('12.5s')).toBe(12.5); expect(parseDurationSeconds('5m')).toBeNull();
    expect(() => parseRoutesResponse({})).toThrow(/no driving route/);
    expect(() => parseRoutesResponse({ routes: [] })).toThrow(/no driving route/);
    expect(() => parseRoutesResponse({ routes: [{ duration: '10s' }] })).toThrow(RoutingError);
    expect(() => parseRoutesResponse({ routes: [{ duration: '10s', distanceMeters: 5, polyline: { encodedPolyline: '_p~iF~ps|U_' } }] })).toThrow(/unreadable/);
  });
  it('classifies Google errors without exposing the key', async () => {
    expect(classifyRoutesError(403, { error: { status: 'PERMISSION_DENIED' } }).kind).toBe('auth');
    expect(classifyRoutesError(429, { error: { status: 'RESOURCE_EXHAUSTED' } }).kind).toBe('quota');
    expect(classifyRoutesError(400, {}).kind).toBe('invalid_request');
    expect(classifyRoutesError(503, {}).kind).toBe('network');
    const fetchImpl = (async () => ok({ error: { code: 403, status: 'PERMISSION_DENIED', message: 'API key not valid' } }, 403)) as unknown as typeof fetch;
    const err = await new GoogleRoutingProvider({ apiKey: 'secret-key-123', fetchImpl }).computeRoute(req, new AbortController().signal).catch((e) => e);
    expect(err).toBeInstanceOf(RoutingError); expect(err.kind).toBe('auth'); expect(err.message).not.toContain('secret-key-123');
  });
  it('times out', async () => {
    const fetchImpl = ((_u: string, init: RequestInit) => new Promise((_r, rej) => init.signal!.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError'))))) as unknown as typeof fetch;
    const err = await new GoogleRoutingProvider({ apiKey: 'k', fetchImpl, timeoutMs: 20 }).computeRoute(req, new AbortController().signal).catch((e) => e);
    expect(err.kind).toBe('timeout');
  });
});

describe('chooseRoutingProvider', () => {
  it('uses Google only with a real key, otherwise the labeled mock', () => {
    expect(chooseRoutingProvider({ provider: '', googleApiKey: 'abc', timeoutMs: 1 }).provider?.id).toBe('google');
    expect(chooseRoutingProvider({ provider: '', googleApiKey: '', timeoutMs: 1 }).provider?.id).toBe('mock');
    const fallback = chooseRoutingProvider({ provider: 'google', googleApiKey: 'your-key-here', timeoutMs: 1 });
    expect(fallback.provider?.id).toBe('mock'); expect(fallback.warning).toMatch(/simulated/);
    expect(chooseRoutingProvider({ provider: 'none', googleApiKey: 'abc', timeoutMs: 1 }).provider).toBeNull();
    expect(chooseRoutingProvider({ provider: 'mock', googleApiKey: 'abc', timeoutMs: 1 }).provider?.id).toBe('mock');
  });
});

/** A provider whose responses the test controls. Routes are a straight north-south line to the destination. */
class FakeProvider implements RoutingProvider {
  readonly id = 'google' as const; readonly simulated = false;
  calls: RouteRequest[] = []; fail: RoutingError | null = null;
  async computeRoute(r: RouteRequest): Promise<ComputedRoute> {
    this.calls.push(r);
    if (this.fail) throw this.fail;
    const geometry: LatLon[] = [[r.origin.lat, r.origin.lon], [r.destination.lat, r.origin.lon], [r.destination.lat, r.destination.lon]];
    return { geometry, distanceMeters: Math.round(pathMeters(geometry) * 1.1), durationSeconds: 600 };
  }
}
describe('RoutingService', () => {
  const settings: RoutingSettings = { deviationMeters: 75, offRouteReadings: 2, minRecalcIntervalMs: 30_000, maxRecalcsPerSession: 2, maxRequestsPerMinute: 60, maxAccuracyForDeviationM: 100 };
  const dest = { lat: 35.2, lon: -80.85 };
  let t = 1_700_000_000_000, provider: FakeProvider, svc: RoutingService, changes: number[];
  const at = (lat: number, lon = -80.85, accuracyM = 10) => ({ lat, lon, accuracyM, heading: 180, receivedAt: new Date(t).toISOString() });
  beforeEach(() => { t = 1_700_000_000_000; provider = new FakeProvider(); changes = []; svc = new RoutingService(provider, settings, () => t, (id) => changes.push(id)); });
  it('requests a route on the first position and derives remaining distance and ETA', async () => {
    expect(svc.view(1, null, true).status.state).toBe('waiting');
    svc.observe(1, at(35.22), dest);
    expect(svc.view(1, at(35.22), true).status.state).toBe('pending');
    await svc.idle();
    expect(provider.calls).toHaveLength(1); expect(provider.calls[0].origin.heading).toBe(180);
    const start = svc.view(1, at(35.22), true);
    expect(start.status).toMatchObject({ state: 'ok', provider: 'google', simulated: false });
    expect(start.route!.remainingSeconds).toBe(600); expect(start.route!.remainingMeters).toBe(start.route!.distanceMeters);
    t += 60_000;
    const halfway = svc.view(1, at(35.21), true).route!;
    expect(halfway.remainingSeconds).toBe(300);
    expect(halfway.remainingMeters).toBeCloseTo(start.route!.distanceMeters / 2, -1);
    expect(Date.parse(halfway.etaAt)).toBe(t + 300_000);
    expect(halfway.geometry[0]).toEqual([35.21, -80.85]);
    expect(halfway.offRoute).toBe(false);
    expect(changes.length).toBeGreaterThanOrEqual(2);
  });
  it('detects deviation and recalculates only after consecutive off-route readings and the cooldown', async () => {
    svc.observe(1, at(35.22), dest); await svc.idle();
    const off = (lat: number) => at(lat, -80.845); // ~450 m east of the route
    t += 5_000; svc.observe(1, off(35.218), dest); await svc.idle();
    expect(provider.calls).toHaveLength(1); // one off-route reading is not enough
    t += 5_000; svc.observe(1, off(35.217), dest); await svc.idle();
    expect(provider.calls).toHaveLength(1); // cooldown (30 s) not over yet
    expect(svc.view(1, off(35.217), true).route!.offRoute).toBe(true);
    t += 30_000; svc.observe(1, off(35.216), dest); await svc.idle();
    expect(provider.calls).toHaveLength(2);
    const v = svc.view(1, off(35.216), true);
    expect(v.route!.recalculations).toBe(1); expect(v.route!.offRoute).toBe(false); expect(v.route!.deviationMeters).toBeLessThan(5);
  });
  it('ignores inaccurate readings for deviation and stops at the recalculation limit', async () => {
    svc.observe(1, at(35.22), dest); await svc.idle();
    for (let k = 0; k < 4; k++) { t += 31_000; svc.observe(1, at(35.218, -80.84, 500), dest); }
    await svc.idle();
    expect(provider.calls).toHaveLength(1);
    let lon = -80.84;
    for (let k = 0; k < 10; k++) { t += 31_000; lon += 0.006; svc.observe(1, at(35.218, lon), dest); await svc.idle(); }
    expect(provider.calls).toHaveLength(1 + settings.maxRecalcsPerSession);
    expect(svc.view(1, at(35.218, lon + 0.006), true).status.state).toBe('limit_reached');
  });
  it('keeps the previous route when a recalculation fails, and reports errors without a route', async () => {
    provider.fail = new RoutingError('quota', 'Routes API quota exceeded.');
    svc.observe(1, at(35.22), dest); await svc.idle();
    expect(svc.view(1, at(35.22), true)).toMatchObject({ route: null, status: { state: 'error', message: 'Routes API quota exceeded.' } });
    t += 10_000; svc.observe(1, at(35.22), dest); await svc.idle();
    expect(provider.calls).toHaveLength(1); // retry waits for the cooldown
    provider.fail = null; t += 30_000; svc.observe(1, at(35.22), dest); await svc.idle();
    expect(svc.view(1, at(35.22), true).status.state).toBe('ok');
    provider.fail = new RoutingError('network', 'down.');
    for (let k = 0; k < 2; k++) { t += 31_000; svc.observe(1, at(35.218, -80.84), dest); await svc.idle(); }
    const v = svc.view(1, at(35.218, -80.84), true);
    expect(v.route).not.toBeNull(); expect(v.status.message).toMatch(/Showing the previous route/);
  });
  it('keeps separate routes per session and discards them when a session ends', async () => {
    svc.observe(1, at(35.22), dest); svc.observe(2, at(35.23, -80.86), dest); await svc.idle();
    expect(svc.view(1, at(35.22), true).route!.geometry[0]).toEqual([35.22, -80.85]);
    expect(svc.view(2, at(35.23, -80.86), true).route!.geometry[0]).toEqual([35.23, -80.86]);
    svc.forget(1);
    expect(svc.view(1, at(35.22), true).route).toBeNull();
    expect(svc.view(2, at(35.23, -80.86), true).route).not.toBeNull();
    expect(svc.view(2, at(35.23, -80.86), false)).toMatchObject({ route: null, status: { state: 'not_applicable' } });
  });
  it('enforces a global request budget', async () => {
    const tight = new RoutingService(provider, { ...settings, maxRequestsPerMinute: 2 }, () => t);
    for (let id = 1; id <= 4; id++) tight.observe(id, at(35.22), dest);
    await tight.idle();
    expect(provider.calls).toHaveLength(2);
    expect(tight.view(3, at(35.22), true).status.message).toMatch(/limited/);
  });
  it('reports a disabled state without a provider', () => {
    expect(new RoutingService(null, settings, () => t).view(1, at(35.22), true).status).toMatchObject({ state: 'disabled', provider: 'none' });
  });
});

describe('routes through the tracking API', () => {
  const app = createApp();
  let now = Date.parse('2025-01-15T04:05:00.000Z');
  const realNow = trackingClock.now;
  const admin = async () => String((await getDb().prepare(`SELECT id FROM rescuerelay_users WHERE role='admin'`).get() as Row).id);
  const orgUser = async (id: number) => String((await getDb().prepare('SELECT id FROM rescuerelay_users WHERE organization_id = ?').get(id) as Row).id);
  beforeEach(async () => { await freshDb(); now = Date.parse('2025-01-15T04:05:00.000Z'); trackingClock.now = () => now; resetCollectLimits(); setRoutingProvider(new MockRoutingProvider()); });
  afterEach(() => { trackingClock.now = realNow; });
  async function startedPickup(org: string, qty: number, donationId?: number) {
    const id = donationId ?? await createDonation(await donationInput(), { source: 'manual', actorLabel: 't' });
    const r = await recordOrganizationResponse({ eventId: `rt-${Math.random()}`, donationId: id, organizationId: await orgId(org), outcome: 'accepted', quantity: qty, handlingConfirmed: true, estimatedPickupAt: minutesAfter(LATE_NIGHT, 30), channel: 'dashboard' } as never);
    await confirmPickup(r.result.pickupId!, SYSTEM);
    const l = (await request(app).post(`/api/pickups/${r.result.pickupId}/tracking-link`).set('x-demo-user', await orgUser(await orgId(org))).expect(201)).body;
    const c = (p: string, body: object = {}) => request(app).post(`/api/collect${p}`).set('authorization', `Bearer ${l.token}`).send(body);
    await c('/start', { consent: true }).expect(200);
    return { donationId: id, pickupId: r.result.pickupId as number, code: r.result.confirmationCode as string, c };
  }
  const track = async (pickupId: number) => (await request(app).get(`/api/pickups/${pickupId}/tracking`).set('x-demo-user', await admin())).body.track;
  it('returns a simulated mock route separate from the stated ETA and straight-line distance', async () => {
    const a = await startedPickup('Night Outreach', 25);
    expect((await track(a.pickupId)).routeStatus.state).toBe('waiting');
    await a.c('/positions', { lat: 35.25, lon: -80.82, accuracy: 9, heading: 200, timestamp: now }).expect(202);
    await routingService.idle();
    const t = await track(a.pickupId);
    expect(t.routeStatus).toMatchObject({ state: 'ok', provider: 'mock', simulated: true });
    expect(t.route).toMatchObject({ provider: 'mock', simulated: true, recalculations: 0, offRoute: false });
    expect(t.route.remainingMeters).toBeGreaterThan(t.straightLineMeters);
    expect(t.route.etaAt).not.toBe(t.statedEta);
    expect(t.route.geometry.at(-1)).toEqual([t.destination.lat, t.destination.lon]);
  });
  it('keeps separate routes for simultaneous pickups and drops the route at arrival', async () => {
    const a = await startedPickup('Night Outreach', 25);
    const b = await startedPickup('Helping Hands', 20, a.donationId);
    await a.c('/positions', { lat: 35.25, lon: -80.82, accuracy: 9, timestamp: now }).expect(202);
    await b.c('/positions', { lat: 35.19, lon: -80.88, accuracy: 9, timestamp: now }).expect(202);
    await routingService.idle();
    const tracks = (await request(app).get(`/api/donations/${a.donationId}/tracking`).set('x-demo-user', await admin())).body.tracks;
    expect(tracks).toHaveLength(2);
    expect(tracks[0].route.geometry[0]).not.toEqual(tracks[1].route.geometry[0]);
    await a.c('/arrived').expect(200);
    expect(await track(a.pickupId)).toMatchObject({ route: null, routeStatus: { state: 'not_applicable' } });
  });
  it('never exposes a routing key through the public config', async () => {
    const cfg = (await request(app).get('/api/config')).body;
    expect(cfg.tracking).toMatchObject({ routingProvider: 'mock', routingSimulated: true });
    expect(JSON.stringify(cfg)).not.toMatch(/key/i);
  });
});
