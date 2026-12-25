import { routingService } from '../services/trackingService';
import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { getDb } from '../db/connection';
import { config } from '../config';
import { AppError, forbidden, notFound } from '../domain/errors';
import { eventBus } from '../services/activity';
import type { RescueEvent } from '../../shared/events';
import { computeAnalytics } from '../services/analytics';
import { RANGE_KEYS, resolveRange, type RangeKey } from '../services/impactRange';
import { getClock, now } from '../services/clock';
import { kickOffMatching } from '../voice/agent/orchestrator';
import { approveReview, cancelDonation, createDonation, rematchDonation, updateDonation } from '../services/donationService';
import { sweep } from '../services/maintenance';
import { getOrganization, listOrganizations, setVerification, updateOrganization } from '../services/orgService';
import { cancelPickup, confirmHandover, confirmPickup, listPickups, simulateContactRecipient, updatePickupStatus, updatePickupEta } from '../services/pickupService';
import * as q from '../services/queries';
import { recordOrganizationResponse, requestOutboundCall } from '../services/voiceOps';
import { isAdminSession } from '../adminAuth';
import { userIdFromRequest } from '../userAuth';
import { idParam, parse, requireRole, wrap, demoUsersEnabled } from '../http';
import { DonationSchema, OrgResponseSchema } from '../schemas';
import { ORG_TYPES, TRANSPORT_MODES, VERIFICATION_STATUSES, FOOD_CATEGORIES } from '../../shared/domain';
import { rowToEvent } from '../services/activity';
import type { Row } from '../services/types';

export const coreRouter = Router();
const eid = () => crypto.randomUUID();

// ---- Session / clock ----
coreRouter.get('/session/users', wrap(async (_req, res) => {
  // Someone who really signed in sees only themselves, in every mode.
  const sid = userIdFromRequest(_req);
  const me = sid ? (await getDb().prepare('SELECT id, name, role, restaurant_id, organization_id FROM rescuerelay_users WHERE id = ?').get(sid) as Row | undefined) : undefined;
  if (me) return res.json({ users: [{ id: me.id, name: me.name, role: me.role, restaurantId: me.restaurant_id, organizationId: me.organization_id }], demoMode: false, signedIn: true });
  if (!demoUsersEnabled()) {
    const admin = isAdminSession(_req);
    return res.json({ users: admin ? [{ id: -1, name: 'Administrator', role: 'admin', restaurantId: null, organizationId: null }] : [], demoMode: false, signedIn: admin, adminSignedIn: admin });
  }
  const users = await getDb().prepare('SELECT id, name, role, restaurant_id, organization_id FROM rescuerelay_users ORDER BY role, id').all() as Row[];
  res.json({ users: users.map((u) => ({ id: u.id, name: u.name, role: u.role, restaurantId: u.restaurant_id, organizationId: u.organization_id })) });
}));
coreRouter.get('/clock', wrap((_req, res) => res.json(getClock())));
coreRouter.get('/config', wrap((_req, res) => res.json({
  timezone: config.timezone, radiiMiles: config.matching.radiiMiles, weights: config.matching.weights, reservationTtlMinutes: config.reservationTtlMinutes,
  assumedAverageSpeedMph: config.matching.assumedAverageSpeedMph, placeholderPhoneNumber: config.placeholderPhoneNumber, simulation: true,
  tracking: { staleAfterMs: config.tracking.staleAfterMs, sendIntervalMs: config.tracking.sendIntervalMs, routingProvider: routingService.providerId, routingSimulated: routingService.simulated },
})));

// ---- Public landing data (aggregate, no private data) ----
coreRouter.get('/public/stats', wrap(async (_req, res) => {
  const a = await computeAnalytics();
  res.json({ demonstrationData: true, totalDonations: a.totalDonations, completedRescues: a.completedRescues, mealsRecorded: a.recorded.mealsCollected,
    activeRestaurants: a.activeRestaurants, activeOrganizations: a.activeOrganizations, successRate: a.successRate, phone: config.placeholderPhoneNumber });
}));

// ---- Live events (SSE) ----
coreRouter.get('/events', (req, res) => {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.flushHeaders();
  res.write('retry: 3000\n\n');
  const viewer = req.viewer;
  // Filtering may query the database, so events are written through a per-connection chain to keep their order.
  let chain: Promise<void> = Promise.resolve();
  const send = (ev: RescueEvent) => {
    chain = chain.then(async () => { const out = await q.eventForViewer(viewer, ev); if (out && !res.writableEnded) res.write(`id: ${ev.id}\nevent: rescue\ndata: ${JSON.stringify(out)}\n\n`); })
      .catch((e) => console.error('event filter failed', e));
  };
  eventBus.on('event', send);
  const hb = setInterval(() => res.write(': keep-alive\n\n'), 20_000);
  req.on('close', () => { clearInterval(hb); eventBus.off('event', send); });
});

// ---- Donations ----
/** Scoped data needs a signed-in (demo) user. Anonymous visitors only get public aggregate pages. */
function requireDemoUser(req: import('express').Request): undefined {
  if (req.viewer.role === 'public') throw forbidden('Choose a demo user to view this information.');
  return undefined;
}
coreRouter.get('/donations', wrap(async (req, res) => {
  requireDemoUser(req);
  await sweep();
  const status = typeof req.query.status === 'string' ? req.query.status : undefined;
  res.json({ donations: await q.listDonations(req.viewer, { status }) });
}));

async function assertCanViewDonation(req: import('express').Request, id: number) {
  const d = await getDb().prepare('SELECT restaurant_id FROM rescuerelay_donations WHERE id = ?').get(id) as Row | undefined;
  if (!d) throw notFound('Donation');
  const v = req.viewer;
  if (v.role === 'restaurant' && v.restaurantId !== d.restaurant_id) throw forbidden('This donation belongs to another restaurant.');
  if (v.role === 'organization' && !await getDb().prepare('SELECT 1 FROM rescuerelay_donation_matches WHERE donation_id = ? AND organization_id = ?').get(id, v.organizationId)) throw forbidden('This donation was not offered to your organization.');
  if (v.role === 'public') throw forbidden('Choose a demo user to view donations.');
}

coreRouter.get('/donations/:id', wrap(async (req, res) => {
  await sweep();
  const id = idParam(req);
  await assertCanViewDonation(req, id);
  res.json(await q.donationDetail(id, req.viewer));
}));

coreRouter.post('/donations', wrap(async (req, res) => {
  requireRole(req, 'restaurant', 'admin');
  const input = parse(DonationSchema, req.body);
  if (req.viewer.role === 'restaurant' && input.restaurantId !== req.viewer.restaurantId) throw forbidden('You can only create donations for your own restaurant.');
  const live = config.voiceAgent.outboundMode === 'live';
  const id = await createDonation(input, { source: 'manual', actorLabel: req.actor.label, simulated: !live });
  // On the deployed site a signed-in restaurant's donation starts contacting organizations right away (simulated or live, as configured).
  if (req.viewer.role === 'restaurant' && !demoUsersEnabled()) void kickOffMatching(id);
  res.status(201).json(await q.donationDetail(id, req.viewer));
}));

const EditSchema = z.object({
  contactName: z.string().trim().min(1).max(100).refine((v) => /\p{L}/u.test(v), 'Enter a person\'s name').optional(),
  contactPhone: z.string().trim().min(7).max(30).optional(),
  pickupInstructions: z.string().trim().max(500).nullable().optional(), specialHandling: z.string().trim().max(500).nullable().optional(),
  pickupWindowStart: z.string().datetime().nullable().optional(), pickupDeadline: z.string().datetime().optional(),
}).strict().refine((v) => Object.keys(v).length > 0, 'Nothing to change');
coreRouter.patch('/donations/:id', wrap(async (req, res) => {
  requireRole(req, 'restaurant', 'admin');
  const id = idParam(req);
  await assertCanViewDonation(req, id);
  await updateDonation(id, parse(EditSchema, req.body), req.actor.label);
  res.json(await q.donationDetail(id, req.viewer));
}));
coreRouter.post('/donations/:id/approve-review', wrap(async (req, res) => {
  requireRole(req, 'admin');
  await approveReview(idParam(req), req.actor.label, parse(z.object({ note: z.string().max(300).optional() }), req.body ?? {}).note);
  // A donation a restaurant phoned in is held for review before any organization is contacted; contact starts now.
  const src = await getDb().prepare('SELECT source FROM rescuerelay_donations WHERE id = ?').get(idParam(req));
  if (src?.source === 'voice') void kickOffMatching(idParam(req));
  res.json(await q.donationDetail(idParam(req), req.viewer));
}));
coreRouter.post('/donations/:id/cancel', wrap(async (req, res) => {
  requireRole(req, 'restaurant', 'admin');
  const id = idParam(req);
  await assertCanViewDonation(req, id);
  await cancelDonation(id, parse(z.object({ reason: z.string().trim().min(1).max(300) }), req.body).reason, req.actor.label);
  res.json(await q.donationDetail(id, req.viewer));
}));
coreRouter.post('/donations/:id/rematch', wrap(async (req, res) => {
  requireRole(req, 'admin');
  const id = idParam(req);
  const r = await rematchDonation(id, req.actor.label, parse(z.object({ expand: z.boolean().default(true) }), req.body ?? {}).expand);
  res.json({ summary: r, donation: await q.donationDetail(id, req.viewer) });
}));
coreRouter.post('/donations/:id/contact-next', wrap(async (req, res) => {
  requireRole(req, 'admin');
  const id = idParam(req);
  const next = await getDb().prepare(`SELECT organization_id FROM rescuerelay_donation_matches WHERE donation_id = ? AND eligible = 1 AND call_status = 'not_called' ORDER BY rank LIMIT 1`).get(id) as Row | undefined;
  if (!next) throw new AppError(409, 'NO_CONTACTABLE_ORGANIZATION', 'There are no eligible organizations left to contact.');
  const r = await requestOutboundCall({ eventId: eid(), donationId: id, organizationId: next.organization_id });
  res.status(201).json(r.result);
}));
coreRouter.post('/donations/:id/respond', wrap(async (req, res) => {
  requireRole(req, 'organization', 'admin');
  const id = idParam(req);
  const input = parse(OrgResponseSchema, { ...req.body, donationId: id, channel: 'dashboard', organizationId: req.viewer.role === 'organization' ? req.viewer.organizationId : req.body?.organizationId });
  const org = await getDb().prepare('SELECT name FROM rescuerelay_organizations WHERE id = ?').get(input.organizationId) as Row | undefined;
  if (!org) throw notFound('Organization');
  const r = await recordOrganizationResponse(input, org.name);
  res.status(r.duplicate ? 200 : 201).json({ duplicate: r.duplicate, ...r.result });
}));

// ---- Pickups ----
coreRouter.get('/pickups', wrap(async (req, res) => {
  requireDemoUser(req);
  await sweep();
  const v = req.viewer;
  const rows = await listPickups({ organizationId: v.role === 'organization' ? v.organizationId ?? undefined : undefined, restaurantId: v.role === 'restaurant' ? v.restaurantId ?? undefined : undefined,
    donationId: req.query.donationId ? Number(req.query.donationId) : undefined });
  res.json({ pickups: rows.map((p) => {
    const orgHidden = v.role === 'organization' && ['awaiting_confirmation', 'cancelled'].includes(p.status);
    return {
      id: p.id, donationId: p.donation_id, donationRef: p.donation_ref, organizationId: p.organization_id, organizationName: p.organization_name, restaurantName: p.restaurant_name,
      status: p.status, quantity: p.quantity, collectedQuantity: p.collected_quantity, estimatedPickupAt: p.estimated_pickup_at, expiresAt: p.expires_at, simulated: !!p.is_simulated,
      updatedAt: p.updated_at, confirmationCode: p.status === 'cancelled' || p.status === 'completed' ? null : p.confirmation_code, pickupContact: p.pickup_contact, cancelReason: p.cancel_reason,
      contactConsent: !!p.contact_consent, pickupInstructions: orgHidden ? null : p.pickup_instructions, pickupAddress: orgHidden ? null : p.pickup_address,
    };
  }) });
}));
const pickupOut = (p: Row) => ({ id: p.id, status: p.status, donationId: p.donation_id });
coreRouter.post('/pickups/:id/confirm', wrap(async (req, res) => res.json(pickupOut(await confirmPickup(idParam(req), req.actor)))));
coreRouter.patch('/pickups/:id', wrap(async (req, res) => {
  const { estimatedPickupAt } = parse(z.object({ estimatedPickupAt: z.string().datetime() }).strict(), req.body);
  res.json(pickupOut(await updatePickupEta(idParam(req), estimatedPickupAt, req.actor)));
}));
coreRouter.post('/pickups/:id/status', wrap(async (req, res) => {
  const { status } = parse(z.object({ status: z.enum(['preparing', 'en_route', 'arrived', 'food_collected']) }), req.body);
  res.json(pickupOut(await updatePickupStatus(idParam(req), status, req.actor)));
}));
coreRouter.post('/pickups/:id/handover', wrap(async (req, res) => {
  const b = parse(z.object({ code: z.string().max(20).optional(), collectedQuantity: z.number().int().positive().optional() }), req.body ?? {});
  res.json(pickupOut(await confirmHandover(idParam(req), b, req.actor)));
}));
coreRouter.post('/pickups/:id/cancel', wrap(async (req, res) => res.json(pickupOut(await cancelPickup(idParam(req), parse(z.object({ reason: z.string().trim().min(1).max(300) }), req.body).reason, req.actor)))));
coreRouter.post('/pickups/:id/contact', wrap(async (req, res) => res.json(await simulateContactRecipient(idParam(req), req.actor))));

// ---- Organizations ----
coreRouter.get('/organizations', wrap(async (req, res) => {
  const v = req.viewer;
  res.json({ organizations: await listOrganizations({ q: typeof req.query.q === 'string' ? req.query.q : undefined, includeContactFor: v.role === 'admin' ? 'all' : v.role === 'organization' ? v.organizationId ?? undefined : undefined }) });
}));
coreRouter.get('/organizations/:id', wrap(async (req, res) => {
  const id = idParam(req); const v = req.viewer;
  res.json(await getOrganization(id, v.role === 'admin' || (v.role === 'organization' && v.organizationId === id)));
}));
const SettingsSchema = z.object({
  afterHours: z.boolean().optional(), autoCallConsent: z.boolean().optional(), contactConsent: z.boolean().optional(),
  maxCapacity: z.number().int().min(0).max(100000).optional(), currentNeed: z.number().int().min(0).max(100).optional(), maxRadiusMiles: z.number().min(0.5).max(100).optional(),
  transport: z.enum(TRANSPORT_MODES).optional(), requiresAllergenInfo: z.boolean().optional(), currentlyAvailable: z.boolean().optional(), responseMinutes: z.number().int().min(0).max(240).optional(),
  storage: z.object({ refrigerated: z.boolean().optional(), freezer: z.boolean().optional(), hotHolding: z.boolean().optional(), dry: z.boolean().optional() }).optional(),
  categories: z.array(z.enum(FOOD_CATEGORIES)).optional(),
  hours: z.array(z.object({ dayOfWeek: z.number().int().min(0).max(6), openMinute: z.number().int().min(0).max(1439), closeMinute: z.number().int().min(0).max(1440) })).max(21).optional(),
  contactName: z.string().max(100).optional(), phone: z.string().max(30).optional(), email: z.string().max(120).optional(),
}).strict();
coreRouter.patch('/organizations/:id', wrap(async (req, res) => {
  requireRole(req, 'organization', 'admin');
  const id = idParam(req);
  if (req.viewer.role === 'organization' && req.viewer.organizationId !== id) throw forbidden('You can only edit your own organization.');
  await updateOrganization(id, parse(SettingsSchema, req.body));
  res.json(await getOrganization(id, true));
}));
coreRouter.post('/organizations/:id/verification', wrap(async (req, res) => {
  requireRole(req, 'admin');
  await setVerification(idParam(req), parse(z.object({ status: z.enum(VERIFICATION_STATUSES) }), req.body).status, req.actor.label);
  res.json(await getOrganization(idParam(req), true));
}));
coreRouter.get('/organizations/:id/dashboard', wrap(async (req, res) => {
  await sweep();
  const id = idParam(req);
  if (req.viewer.role === 'organization' && req.viewer.organizationId !== id) throw forbidden();
  if (!['organization', 'admin'].includes(req.viewer.role)) throw forbidden();
  res.json({ organization: await getOrganization(id, true), ...await q.organizationDashboard(id) });
}));

// ---- Restaurants, calls, activity, analytics, notifications ----
coreRouter.get('/restaurants', wrap(async (_req, res) => res.json({ restaurants: await q.restaurantsList() })));
coreRouter.get('/restaurants/:id', wrap(async (req, res) => {
  const id = idParam(req);
  // Full contact details: the restaurant itself and administrators only.
  if (!(req.viewer.role === 'admin' || (req.viewer.role === 'restaurant' && req.viewer.restaurantId === id))) throw forbidden('Restaurant contact details are visible only to the restaurant and administrators.');
  res.json(await q.restaurantFull(id));
}));
coreRouter.get('/calls', wrap(async (req, res) => requireDemoUser(req) ?? res.json({ calls: await q.listCalls(req.viewer, { donationId: req.query.donationId ? Number(req.query.donationId) : undefined }) })));
coreRouter.get('/activity', wrap(async (req, res) => requireDemoUser(req) ?? res.json({ activity: await q.listActivity(req.viewer, {
  donationId: req.query.donationId ? Number(req.query.donationId) : undefined, limit: req.query.limit ? Math.min(200, Number(req.query.limit)) : 50 }) })));
coreRouter.get('/analytics', wrap(async (req, res) => {
  requireDemoUser(req);
  if (req.viewer.role === 'organization') throw forbidden('Impact figures are for restaurants and administrators.');
  await sweep();
  const v = req.viewer;
  const rid = v.role === 'restaurant' ? v.restaurantId ?? undefined : req.query.restaurantId ? Number(req.query.restaurantId) : undefined;
  if (v.role === 'organization') throw forbidden('Platform analytics are available to restaurants (own data) and administrators.');
  // Optional period: ?range=7d|30d|90d|all|custom (custom needs ?from=YYYY-MM-DD&to=YYYY-MM-DD). No parameters means all time.
  const q = parse(z.object({ range: z.enum(RANGE_KEYS as [RangeKey, ...RangeKey[]]).optional(), from: z.string().max(10).optional(), to: z.string().max(10).optional() }), req.query);
  res.json(await computeAnalytics(rid, resolveRange({ key: q.range, from: q.from, to: q.to }, now(), config.timezone)));
}));
coreRouter.get('/notifications', wrap(async (req, res) => requireDemoUser(req) ?? res.json({ notifications: await q.listNotifications(req.viewer) })));
void ORG_TYPES; void rowToEvent;
