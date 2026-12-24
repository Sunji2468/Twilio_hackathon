import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { getDb, tx } from '../db/connection';
import { config } from '../config';
import { AppError, badRequest, conflict, forbidden, notFound } from '../domain/errors';
import { eventBus, logActivity } from './activity';
import { cancelPickup, updatePickupStatus } from './pickupService';
import { nowIso } from './clock';
import type { Actor, Row } from './types';
import type { Viewer } from './queries';
import { computeTrackState, straightLineMeters, type GpsDeviceState, type SessionStatus, type TrackPosition, type VehicleTrack } from '../../shared/tracking';
import { chooseRoutingProvider, RoutingService, type RoutingProvider } from './routing';
import type { RescueEvent } from '../../shared/events';

/**
 * PickupTrackingService: opt-in live location for one pickup assignment.
 *
 * - A pickup link carries a 256-bit random token; only its SHA-256 hash is stored.
 * - One open session per pickup. Issuing a new link revokes the previous one.
 * - Positions are accepted only while the collector has consented and the pickup is active.
 * - Only a short trail is kept, and it is deleted after the session ends (config.tracking).
 * - Location never enters the public activity stream; updates go to `trackingBus`, consumed by
 *   authorized viewers only.
 * Tracking uses real wall-clock time (`trackingClock`), not the demo clock.
 */
export const trackingClock = { now: (): number => Date.now() };
const iso = (ms = trackingClock.now()) => new Date(ms).toISOString();

export interface TrackingUpdate { track: VehicleTrack; restaurantId: number; organizationId: number; donationId: number }
export const trackingBus = new EventEmitter();
trackingBus.setMaxListeners(500);

/**
 * Driving routes (Google Routes API or the labeled mock, see server/services/routing). Results arrive asynchronously
 * and are published as ordinary track updates. Routes are requested only while the pickup is heading to the restaurant.
 */
const routingChoice = chooseRoutingProvider(config.routing);
if (routingChoice.warning) console.warn(`routing: ${routingChoice.warning}`);
export const routingService = new RoutingService(routingChoice.provider, config.routing, () => trackingClock.now(), (id) => publish(id));
/** Replaces the routing provider (tests, or switching configuration at runtime). Clears cached routes. */
export const setRoutingProvider = (p: RoutingProvider | null) => routingService.setProvider(p);
const ROUTABLE_PICKUP = ['confirmed', 'preparing', 'en_route'];

const ACTIVE_PICKUP = ['confirmed', 'preparing', 'en_route', 'arrived', 'food_collected'];
const OPEN: SessionStatus[] = ['created', 'active', 'paused', 'stopped'];
const TOKEN_PREFIX = 'rrp_';
export const hashToken = (token: string) => crypto.createHash('sha256').update(token, 'utf8').digest('hex');

async function pickupRow(pickupId: number): Promise<Row> {
  const p = await getDb().prepare(`SELECT p.*, r.quantity, d.restaurant_id, d.ref donation_ref, d.pickup_deadline, d.pickup_address, d.pickup_instructions, d.special_handling,
      d.contact_name, d.contact_phone, d.status donation_status, d.is_simulated, d.tracking_unit, rest.name restaurant_name, rest.lat rlat, rest.lon rlon, o.name org_name
    FROM rescuerelay_pickups p JOIN rescuerelay_reservations r ON r.id = p.reservation_id JOIN rescuerelay_donations d ON d.id = p.donation_id
    JOIN rescuerelay_restaurants rest ON rest.id = d.restaurant_id JOIN rescuerelay_organizations o ON o.id = p.organization_id WHERE p.id = ?`).get(pickupId) as Row | undefined;
  if (!p) throw notFound('Pickup');
  return p;
}
const sessionRow = async (id: number) => await getDb().prepare('SELECT * FROM rescuerelay_tracking_sessions WHERE id = ?').get(id) as Row;

// ---------------------------------------------------------------- issuing links

export interface IssuedLink { sessionId: number; token: string; path: string; expiresAt: string }

/** Issues a new pickup link (revoking any open one). The token is returned once and never stored in plain text. */
export function issuePickupLink(pickupId: number, issuedBy: string, opts: { simulated?: boolean } = {}): Promise<IssuedLink> {
  return tx(async () => {
    const p = await pickupRow(pickupId);
    if (!ACTIVE_PICKUP.includes(p.status) && p.status !== 'awaiting_confirmation') throw conflict('PICKUP_NOT_ACTIVE', `Pickup is ${p.status}; no tracking link can be issued.`);
    const db = getDb(), t = iso();
    await db.prepare(`UPDATE rescuerelay_tracking_sessions SET status='closed', close_reason='Replaced by a new pickup link', closed_at=?, updated_at=? WHERE pickup_id = ? AND status IN ('created','active','paused','stopped')`).run(t, t, pickupId);
    const token = TOKEN_PREFIX + crypto.randomBytes(32).toString('base64url');
    const expiresAt = iso(trackingClock.now() + config.tracking.linkTtlMinutes * 60_000);
    const sessionId = await db.prepare(`INSERT INTO rescuerelay_tracking_sessions (pickup_id, donation_id, organization_id, token_hash, status, simulated, issued_by, expires_at, created_at, updated_at)
      VALUES (?,?,?,?, 'created', ?,?,?,?,?)`).insert(pickupId, p.donation_id, p.organization_id, hashToken(token), opts.simulated ? 1 : 0, issuedBy, expiresAt, t, t);
    await logActivity({ donationId: p.donation_id, type: 'tracking.link_issued', actor: issuedBy, simulated: !!p.is_simulated,
      message: `Pickup link issued for ${p.org_name}${opts.simulated ? ' (GPS simulator)' : ''}. Location is shared only if the collector opts in.`, data: { pickupId, sessionId, organizationId: p.organization_id } });
    await publish(sessionId);
    return { sessionId, token, path: `/collect#${token}`, expiresAt };
  });
}

// ---------------------------------------------------------------- collector authentication

export interface CollectorContext { session: Row; pickup: Row; actor: Actor }

/** Resolves a bearer token to its session. Throws 401 for unknown/expired tokens and 410 for ended pickups. */
export async function authenticateCollector(token: string | undefined): Promise<CollectorContext> {
  if (!token || !token.startsWith(TOKEN_PREFIX) || token.length < 40 || token.length > 80) throw new AppError(401, 'INVALID_TOKEN', 'This pickup link is not valid.');
  const s = await getDb().prepare('SELECT * FROM rescuerelay_tracking_sessions WHERE token_hash = ?').get(hashToken(token)) as Row | undefined;
  if (!s) throw new AppError(401, 'INVALID_TOKEN', 'This pickup link is not valid.');
  if (s.status === 'expired' || Date.parse(s.expires_at) <= trackingClock.now()) {
    if (s.status !== 'expired' && s.status !== 'closed') await closeSession(s.id, 'Pickup link expired', 'expired');
    throw new AppError(401, 'TOKEN_EXPIRED', 'This pickup link has expired. Ask the coordinator for a new one.');
  }
  if (s.status === 'closed') throw new AppError(410, 'SESSION_CLOSED', s.close_reason ?? 'This pickup has ended.', { reason: s.close_reason });
  const pickup = await pickupRow(s.pickup_id);
  // Defence in depth: never keep collecting if the pickup ended without an event reaching us.
  if (!ACTIVE_PICKUP.includes(pickup.status) && pickup.status !== 'awaiting_confirmation') {
    await closeSession(s.id, `Pickup is ${pickup.status}`);
    throw new AppError(410, 'SESSION_CLOSED', `This pickup is ${pickup.status}; location sharing has ended.`);
  }
  return { session: s, pickup, actor: { role: 'organization', label: `${pickup.org_name} collector`, organizationId: pickup.organization_id } };
}

/** Developer GPS simulator only: builds a collector context from a session id without a token. */
export async function simulatorContext(sessionId: number): Promise<CollectorContext> {
  const s = await sessionRow(sessionId);
  if (!s) throw notFound('Tracking session');
  if (!s.simulated) throw forbidden('The GPS simulator can only drive simulated sessions.');
  if (!OPEN.includes(s.status)) throw new AppError(410, 'SESSION_CLOSED', s.close_reason ?? 'This tracking session has ended.');
  const pickup = await pickupRow(s.pickup_id);
  return { session: s, pickup, actor: { role: 'organization', label: `${pickup.org_name} collector (simulated)`, organizationId: pickup.organization_id } };
}

// ---------------------------------------------------------------- collector actions

async function setSession(id: number, patch: Record<string, unknown>) {
  const keys = Object.keys(patch);
  await getDb().prepare(`UPDATE rescuerelay_tracking_sessions SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`).run(...keys.map((k) => patch[k] as never), iso(), id);
}
async function lifecycle(ctx: CollectorContext, type: 'tracking.started' | 'tracking.paused' | 'tracking.resumed' | 'tracking.stopped' | 'tracking.gps_unavailable', message: string) {
  await logActivity({ donationId: ctx.pickup.donation_id, type, actor: ctx.actor.label, simulated: !!ctx.pickup.is_simulated, message, data: { pickupId: ctx.pickup.id, sessionId: ctx.session.id } });
}

/**
 * Collector starts the pickup. Sharing location is voluntary: with `shareLocation: true` the collector consents and
 * sharing becomes active; with `false` the pickup starts with sharing off and can be turned on later.
 * Moves the pickup to "en route" when it was confirmed.
 */
export async function startTracking(ctx: CollectorContext, shareLocation: boolean | undefined): Promise<void> {
  if (typeof shareLocation !== 'boolean') throw badRequest('CONSENT_REQUIRED', 'Choose whether to share your location (consent: true or false).');
  if (ctx.pickup.status === 'awaiting_confirmation') throw conflict('AWAITING_CONFIRMATION', 'The restaurant has not confirmed this pickup yet.');
  await tx(async () => {
    if (['confirmed', 'preparing'].includes(ctx.pickup.status)) await updatePickupStatus(ctx.pickup.id, 'en_route', ctx.actor);
    if (shareLocation) {
      await setSession(ctx.session.id, { status: 'active', consent_at: ctx.session.consent_at ?? iso(), started_at: ctx.session.started_at ?? iso(), gps_state: null });
      await lifecycle(ctx, 'tracking.started', `${ctx.pickup.org_name} is on the way and agreed to share location.`);
    } else if (ctx.session.status === 'created') {
      await setSession(ctx.session.id, { status: 'stopped', started_at: iso() });
      await lifecycle(ctx, 'tracking.stopped', `${ctx.pickup.org_name} is on the way without sharing location.`);
    }
  });
  await publish(ctx.session.id);
}

export async function setSharing(ctx: CollectorContext, action: 'pause' | 'resume' | 'stop'): Promise<void> {
  if (!ctx.session.consent_at) throw conflict('NO_CONSENT', 'Location sharing needs the collector’s consent first (start with consent: true).');
  const next = { pause: 'paused', resume: 'active', stop: 'stopped' }[action];
  if (ctx.session.status === next) return;
  await setSession(ctx.session.id, { status: next });
  await lifecycle(ctx, action === 'pause' ? 'tracking.paused' : action === 'resume' ? 'tracking.resumed' : 'tracking.stopped',
    `${ctx.pickup.org_name} ${action === 'pause' ? 'paused' : action === 'resume' ? 'resumed' : 'stopped'} location sharing.`);
  await publish(ctx.session.id);
}

const GPS_STATES: GpsDeviceState[] = ['ok', 'denied', 'unavailable', 'timeout', 'low_accuracy', 'hidden', 'offline'];
export async function reportGpsState(ctx: CollectorContext, state: string): Promise<void> {
  if (!GPS_STATES.includes(state as GpsDeviceState)) throw badRequest('INVALID_GPS_STATE', `gpsState must be one of ${GPS_STATES.join(', ')}.`);
  if (ctx.session.gps_state === state) return;
  await setSession(ctx.session.id, { gps_state: state });
  // Consent in the app is not the same as the device granting location; record when the device refuses.
  // Transient states (unavailable, timeout, offline) show only in the tracking panel to keep the log readable.
  if (state === 'denied')
    await lifecycle(ctx, 'tracking.gps_unavailable', `${ctx.pickup.org_name}: location permission was denied on the collector's device. No location is being shared.`);
  await publish(ctx.session.id);
}

export interface PositionInput { lat: number; lon: number; accuracy: number; heading?: number | null; speed?: number | null; timestamp: number }

/** Validates and stores one reading. Throws 400 for invalid data, 409 if sharing is not active, 429 if too frequent. */
export async function submitPosition(ctx: CollectorContext, input: PositionInput, source: 'gps' | 'simulated' = 'gps'): Promise<{ acceptedAt: string; nextInMs: number }> {
  const s = ctx.session, now = trackingClock.now(), c = config.tracking;
  if (s.status !== 'active') throw conflict('SHARING_NOT_ACTIVE', s.status === 'created' ? 'Start the pickup and agree to share location first.' : `Location sharing is ${s.status}.`);
  const bad = (msg: string) => badRequest('INVALID_POSITION', msg);
  if (!Number.isFinite(input.lat) || input.lat < -90 || input.lat > 90) throw bad('lat must be between -90 and 90.');
  if (!Number.isFinite(input.lon) || input.lon < -180 || input.lon > 180) throw bad('lon must be between -180 and 180.');
  if (input.lat === 0 && input.lon === 0) throw bad('0,0 is not a plausible pickup location.');
  if (!Number.isFinite(input.accuracy) || input.accuracy <= 0) throw bad('accuracy must be a positive number of metres.');
  if (input.accuracy > c.maxAccuracyMeters) throw bad(`accuracy ${Math.round(input.accuracy)} m is too coarse to use (limit ${c.maxAccuracyMeters} m).`);
  if (input.heading != null && (!Number.isFinite(input.heading) || input.heading < 0 || input.heading >= 360)) throw bad('heading must be between 0 and 360.');
  if (input.speed != null && (!Number.isFinite(input.speed) || input.speed < 0 || input.speed > 90)) throw bad('speed must be between 0 and 90 m/s.');
  if (!Number.isFinite(input.timestamp)) throw bad('timestamp must be milliseconds since the epoch.');
  if (input.timestamp > now + c.maxClockSkewMs) throw bad('timestamp is in the future.');
  if (input.timestamp < now - c.maxReadingAgeMs) throw bad('timestamp is too old to be a current location.');
  const last = await getDb().prepare('SELECT recorded_at, received_at FROM rescuerelay_tracking_positions WHERE session_id = ? ORDER BY id DESC LIMIT 1').get(s.id) as Row | undefined;
  if (last && now - Date.parse(last.received_at) < c.minServerIntervalMs) throw new AppError(429, 'TOO_FREQUENT', 'Location updates are arriving too quickly.', { retryAfterMs: c.minServerIntervalMs - (now - Date.parse(last.received_at)) });
  if (last && input.timestamp < Date.parse(last.recorded_at)) throw bad('timestamp is older than the previous reading.');
  const recordedAt = iso(input.timestamp), receivedAt = iso(now);
  await tx(async () => {
    const db = getDb();
    await db.prepare(`INSERT INTO rescuerelay_tracking_positions (session_id, lat, lon, accuracy_m, heading, speed_mps, recorded_at, received_at, source) VALUES (?,?,?,?,?,?,?,?,?)`)
      .run(s.id, input.lat, input.lon, input.accuracy, input.heading ?? null, input.speed ?? null, recordedAt, receivedAt, source);
    await db.prepare(`DELETE FROM rescuerelay_tracking_positions WHERE session_id = ? AND id NOT IN (SELECT id FROM rescuerelay_tracking_positions WHERE session_id = ? ORDER BY id DESC LIMIT ?)`).run(s.id, s.id, c.maxTrailPoints);
    await setSession(s.id, { last_position_at: receivedAt, gps_state: input.accuracy > 100 ? 'low_accuracy' : 'ok' });
  });
  if (ROUTABLE_PICKUP.includes(ctx.pickup.status))
    await routingService.observe(s.id, { lat: input.lat, lon: input.lon, accuracyM: input.accuracy, heading: input.heading ?? null, receivedAt }, { lat: ctx.pickup.rlat, lon: ctx.pickup.rlon });
  await publish(s.id);
  return { acceptedAt: receivedAt, nextInMs: c.sendIntervalMs };
}

/** Collector marks arrival or collection through the existing pickup status workflow. */
export async function collectorStatus(ctx: CollectorContext, status: 'arrived' | 'food_collected'): Promise<Row> {
  const p = await updatePickupStatus(ctx.pickup.id, status, ctx.actor);
  await publish(ctx.session.id);
  return p;
}

/** Collector reports a delay: updates the stated ETA (not a route-based estimate). */
export async function reportDelay(ctx: CollectorContext, minutes: number, note?: string): Promise<string> {
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 240) throw badRequest('INVALID_DELAY', 'Delay must be 1 to 240 minutes.');
  const base = Math.max(Date.parse(ctx.pickup.estimated_pickup_at ?? nowIso()), Date.parse(nowIso()));
  const eta = new Date(base + minutes * 60_000).toISOString();
  await tx(async () => {
    await getDb().prepare('UPDATE rescuerelay_pickups SET estimated_pickup_at = ?, updated_at = ? WHERE id = ?').run(eta, nowIso(), ctx.pickup.id);
    await logActivity({ donationId: ctx.pickup.donation_id, type: 'tracking.delay_reported', actor: ctx.actor.label, simulated: !!ctx.pickup.is_simulated,
      message: `${ctx.pickup.org_name} reported a ${minutes} min delay.${note ? ` Note: ${note}` : ''}`, data: { pickupId: ctx.pickup.id, minutes, statedEta: eta } });
  });
  await publish(ctx.session.id);
  return eta;
}

export async function collectorCancel(ctx: CollectorContext, reason: string): Promise<void> {
  await cancelPickup(ctx.pickup.id, reason, ctx.actor); // closes the session through the pickup.cancelled event
}

// ---------------------------------------------------------------- closing and retention

export async function closeSession(sessionId: number, reason: string, status: 'closed' | 'expired' = 'closed'): Promise<void> {
  const s = await sessionRow(sessionId);
  if (!s || !OPEN.includes(s.status)) return;
  await setSession(sessionId, { status, close_reason: reason, closed_at: iso() });
  routingService.forget(sessionId);
  const donation = await getDb().prepare('SELECT is_simulated FROM rescuerelay_donations WHERE id = ?').get(s.donation_id) as Row | undefined;
  await logActivity({ donationId: s.donation_id, type: 'tracking.ended', actor: 'RescueRelay system', simulated: !!donation?.is_simulated,
    message: `Location sharing ended: ${reason}.`, data: { pickupId: s.pickup_id, sessionId } });
  await publish(sessionId);
}
const closeWhere = async (where: string, arg: number, reason: string) => {
  for (const r of await getDb().prepare(`SELECT id FROM rescuerelay_tracking_sessions WHERE ${where} AND status IN ('created','active','paused','stopped')`).all(arg) as Row[]) await closeSession(r.id, reason);
};
export const closeForPickup = (pickupId: number, reason: string) => closeWhere('pickup_id = ?', pickupId, reason);
export const closeForDonation = (donationId: number, reason: string) => closeWhere('donation_id = ?', donationId, reason);

/** Expires links past their TTL and deletes positions of sessions that ended longer ago than the retention period. */
export async function sweepTracking(): Promise<{ expired: number; purgedPositions: number }> {
  const now = iso(), db = getDb();
  let expired = 0;
  for (const r of await db.prepare(`SELECT id FROM rescuerelay_tracking_sessions WHERE status IN ('created','active','paused','stopped') AND expires_at <= ?`).all(now) as Row[]) { await closeSession(r.id, 'Pickup link expired', 'expired'); expired++; }
  const cutoff = iso(trackingClock.now() - config.tracking.retentionMinutesAfterClose * 60_000);
  const purged = (await db.prepare(`DELETE FROM rescuerelay_tracking_positions WHERE session_id IN (SELECT id FROM rescuerelay_tracking_sessions WHERE status IN ('closed','expired') AND closed_at <= ?)`).run(cutoff)).changes;
  return { expired, purgedPositions: purged };
}

/** Pickup lifecycle events end location collection automatically. */
async function onRescueEvent(ev: RescueEvent) {
  try {
    const d = ev.data as Record<string, number | undefined>;
    switch (ev.type) {
      case 'pickup.handover_completed': if (d.pickupId) await closeForPickup(d.pickupId, 'Handover confirmed'); break;
      case 'pickup.cancelled': case 'reservation.released': case 'reservation.expired': {
        const p = d.reservationId ? await getDb().prepare('SELECT id FROM rescuerelay_pickups WHERE reservation_id = ?').get(d.reservationId) as Row | undefined : undefined;
        if (p) await closeForPickup(p.id, ev.type === 'pickup.cancelled' ? 'Pickup cancelled' : ev.type === 'reservation.expired' ? 'Reservation expired' : 'Reservation released');
        break;
      }
      case 'donation.completed': case 'donation.partially_completed': case 'donation.expired': case 'donation.cancelled':
        if (ev.donationId) await closeForDonation(ev.donationId, ev.type.replace('donation.', 'Donation ').replace('_', ' '));
        break;
    }
  } catch (err) { console.error('tracking: failed to process event', ev.type, err); }
}
eventBus.on('event', onRescueEvent);

// ---------------------------------------------------------------- viewing

/** Restaurant owner, assigned organization and administrators only. */
export function canViewPickup(viewer: Viewer, p: { restaurant_id: number; organization_id: number }): boolean {
  return viewer.role === 'admin' || (viewer.role === 'restaurant' && viewer.restaurantId === p.restaurant_id)
    || (viewer.role === 'organization' && viewer.organizationId === p.organization_id);
}

export async function trackView(sessionId: number): Promise<TrackingUpdate | null> {
  const s = await sessionRow(sessionId); if (!s) return null;
  const p = await pickupRow(s.pickup_id);
  const rows = await getDb().prepare('SELECT * FROM rescuerelay_tracking_positions WHERE session_id = ? ORDER BY id').all(sessionId) as Row[];
  const last = rows[rows.length - 1];
  const position: TrackPosition | null = last ? { lat: last.lat, lon: last.lon, accuracyM: last.accuracy_m, heading: last.heading, speedMps: last.speed_mps, recordedAt: last.recorded_at, receivedAt: last.received_at, source: last.source } : null;
  const ended = ['closed', 'expired'].includes(s.status);
  const destination = { lat: p.rlat, lon: p.rlon };
  const routed = routingService.view(sessionId, !ended && position ? { lat: position.lat, lon: position.lon, accuracyM: position.accuracyM, heading: position.heading, receivedAt: position.receivedAt } : null,
    !ended && ['active', 'paused', 'stopped'].includes(s.status) && ROUTABLE_PICKUP.includes(p.status));
  const track: VehicleTrack = {
    pickupId: p.id, sessionId, donationId: p.donation_id, organizationId: p.organization_id, organizationName: p.org_name,
    pickupStatus: p.status, sessionStatus: s.status, gpsState: s.gps_state, simulated: !!s.simulated, consentAt: s.consent_at, endedReason: ended ? s.close_reason : null,
    position: ended ? null : position, trail: ended ? [] : rows.map((r) => [r.lat, r.lon, r.received_at]),
    statedEta: p.estimated_pickup_at, route: routed.route, routeStatus: routed.status,
    straightLineMeters: !ended && position ? Math.round(straightLineMeters(position.lat, position.lon, destination.lat, destination.lon)) : null,
    destination, serverNow: iso(),
  };
  return { track, restaurantId: p.restaurant_id, organizationId: p.organization_id, donationId: p.donation_id };
}
async function publish(sessionId: number) { const u = await trackView(sessionId); if (u) trackingBus.emit('update', u); }

/** Latest session per pickup of a donation, filtered to what the viewer may see. */
export async function tracksForDonation(donationId: number, viewer: Viewer): Promise<VehicleTrack[]> {
  const d = await getDb().prepare('SELECT restaurant_id FROM rescuerelay_donations WHERE id = ?').get(donationId) as Row | undefined;
  if (!d) throw notFound('Donation');
  const rows = await getDb().prepare(`SELECT s.id, s.organization_id FROM rescuerelay_tracking_sessions s WHERE s.donation_id = ? AND s.id = (SELECT MAX(id) FROM rescuerelay_tracking_sessions WHERE pickup_id = s.pickup_id)`).all(donationId) as Row[];
  const visible = rows.filter((r) => canViewPickup(viewer, { restaurant_id: d.restaurant_id, organization_id: r.organization_id }));
  if (rows.length && !visible.length && viewer.role !== 'admin' && !(viewer.role === 'restaurant' && viewer.restaurantId === d.restaurant_id)) throw forbidden('You are not part of this pickup.');
  return Promise.all(visible.map(async (r) => (await trackView(r.id))!.track));
}

export async function trackForPickup(pickupId: number, viewer: Viewer): Promise<VehicleTrack | null> {
  const p = await pickupRow(pickupId);
  if (!canViewPickup(viewer, p as { restaurant_id: number; organization_id: number })) throw forbidden('Only the restaurant, the assigned organization and administrators can see this pickup’s location.');
  const s = await getDb().prepare('SELECT id FROM rescuerelay_tracking_sessions WHERE pickup_id = ? ORDER BY id DESC LIMIT 1').get(pickupId) as Row | undefined;
  return s ? (await trackView(s.id))!.track : null;
}

/** Collector-facing view: details of their own pickup, including the handover code they show the restaurant. */
export async function collectorView(ctx: CollectorContext) {
  const p = ctx.pickup, s = await sessionRow(ctx.session.id);
  const items = await getDb().prepare('SELECT name, quantity, unit, storage_method, allergen_status, allergens FROM rescuerelay_donation_items WHERE donation_id = ?').all(p.donation_id) as Row[];
  return {
    sessionId: s.id, sessionStatus: s.status as SessionStatus, consentAt: s.consent_at, simulated: !!s.simulated, expiresAt: s.expires_at,
    pickup: { id: p.id, status: p.status, quantity: p.quantity, unit: p.tracking_unit, confirmationCode: p.confirmation_code, estimatedPickupAt: p.estimated_pickup_at },
    organization: { id: p.organization_id, name: p.org_name },
    donation: { ref: p.donation_ref, pickupDeadline: p.pickup_deadline, pickupInstructions: p.pickup_instructions, specialHandling: p.special_handling, simulated: !!p.is_simulated },
    restaurant: { name: p.restaurant_name, address: p.pickup_address, contactName: p.contact_name, phone: p.contact_phone, lat: p.rlat, lon: p.rlon },
    items: items.map((i) => ({ name: i.name, quantity: i.quantity, unit: i.unit, storage: i.storage_method, allergenStatus: i.allergen_status, allergens: JSON.parse(i.allergens) })),
    settings: { sendIntervalMs: config.tracking.sendIntervalMs, staleAfterMs: config.tracking.staleAfterMs, maxAccuracyMeters: config.tracking.maxAccuracyMeters },
    state: computeTrackState({ sessionStatus: s.status, gpsState: s.gps_state, position: null, simulated: !!s.simulated }, trackingClock.now(), config.tracking.staleAfterMs),
  };
}

// ---------------------------------------------------------------- stream tickets (EventSource cannot send headers)

const tickets = new Map<string, { viewer: Viewer; donationId: number; expires: number }>();
export async function issueStreamTicket(viewer: Viewer, donationId: number): Promise<{ ticket: string; expiresInMs: number }> {
  await tracksForDonation(donationId, viewer); // authorization check
  if (viewer.role === 'public') throw forbidden('Choose a demo user to view pickup tracking.');
  const ticket = crypto.randomBytes(24).toString('base64url'), now = trackingClock.now();
  for (const [k, v] of tickets) if (v.expires < now) tickets.delete(k);
  tickets.set(ticket, { viewer, donationId, expires: now + config.tracking.streamTicketTtlMs });
  return { ticket, expiresInMs: config.tracking.streamTicketTtlMs };
}
/** Single use: a ticket is consumed when the stream opens. */
export function redeemStreamTicket(ticket: string | undefined): { viewer: Viewer; donationId: number } {
  const t = ticket ? tickets.get(ticket) : undefined;
  if (ticket) tickets.delete(ticket);
  if (!t || t.expires < trackingClock.now()) throw new AppError(401, 'INVALID_TICKET', 'Stream ticket is missing, used or expired.');
  return { viewer: t.viewer, donationId: t.donationId };
}
export function canReceive(viewer: Viewer, donationId: number, u: TrackingUpdate): boolean {
  return u.donationId === donationId && canViewPickup(viewer, { restaurant_id: u.restaurantId, organization_id: u.organizationId });
}
