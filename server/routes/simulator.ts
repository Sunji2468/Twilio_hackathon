import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { getDb } from '../db/connection';
import { resetDatabase } from '../db/reset';
import { resetDemoRecords } from '../db/resetDemo';
import { localParts } from '../domain/availability';
import { config } from '../config';
import { idParam, parse, wrap } from '../http';
import { advanceClock, getClock, now, setClock } from '../services/clock';
import { logActivity } from '../services/activity';
import { completeConversation, createDonationFromCall, getDonationStatus, receiveIncomingCall } from '../services/voiceOps';
import { runAutoSimulation, runPickupCompletion } from '../voice/SimulationDriver';
import { SYSTEM, type Row } from '../services/types';
import { donationDetail, listDonations } from '../services/queries';
import { confirmHandover, updatePickupStatus } from '../services/pickupService';
import { sweep } from '../services/maintenance';
import { issuePickupLink, routingService, simulatorContext, startTracking, submitPosition, trackingClock } from '../services/trackingService';

/** Developer-only helpers. Everything here is labeled simulated and uses the same operations the voice agent uses. */
export const simulatorRouter = Router();
const eid = () => crypto.randomUUID();

/** Builds today's local 11:02 PM as a UTC instant. */
function lateNight(): Date {
  const n = new Date();
  const lp = localParts(n, config.timezone);
  let guess = new Date(n.getTime() + (23 * 60 + 2 - lp.minute) * 60_000);
  const g = localParts(guess, config.timezone);
  guess = new Date(guess.getTime() + (23 * 60 + 2 - g.minute) * 60_000);
  return guess;
}

simulatorRouter.post('/late-night-scenario', wrap(async (_req, res) => {
  const db = getDb();
  const t = lateNight();
  await setClock({ mode: 'demo', time: t.toISOString(), frozen: true });
  await logActivity({ donationId: null, type: 'clock.changed', actor: 'Simulator', simulated: true, message: 'Demo clock set to 11:02 PM (frozen).', data: { now: t.toISOString() } });
  const rest = await db.prepare(`SELECT * FROM rescuerelay_restaurants WHERE name = 'Maple Street Kitchen'`).get() as Row;
  const prepared = new Date(t.getTime() - 60 * 60_000).toISOString();
  const call = await receiveIncomingCall({ eventId: eid(), callerNumber: rest.phone, restaurantId: rest.id, simulated: true });
  const donation = await createDonationFromCall({
    eventId: eid(), callId: call.result.callId, simulated: true,
    donation: {
      restaurantId: rest.id, contactName: rest.contact_name, contactPhone: rest.phone, pickupAddress: rest.address,
      pickupDeadline: new Date(t.getTime() + 58 * 60_000).toISOString(),
      items: [
        { name: 'Roasted chicken with rice', category: 'prepared_meals', quantity: 30, unit: 'meals', servings: 30, packaging: 'trays', preparedAt: prepared, storageMethod: 'hot_held',
          handlingHistory: 'Held hot in warming cabinet since service (fictional demo data)', allergenStatus: 'listed', allergens: ['milk'] },
        { name: 'Vegetable stew', category: 'prepared_meals', quantity: 15, unit: 'meals', servings: 15, packaging: 'containers', preparedAt: prepared, storageMethod: 'hot_held',
          handlingHistory: 'Held hot in warming cabinet since service (fictional demo data)', allergenStatus: 'none', allergens: [] },
      ],
      pickupInstructions: 'Use the rear kitchen door. Ask for the closing manager.', specialHandling: null, notes: 'Late-night demonstration scenario',
    },
  });
  void completeConversation;
  res.status(201).json({ ...donation.result, clock: getClock() });
}));

simulatorRouter.post('/donations/:id/auto-run', wrap(async (req, res) => {
  const id = idParam(req);
  const r = await runAutoSimulation(id, parse(z.object({ stepMinutes: z.number().int().min(0).max(30).optional() }), req.body ?? {}));
  res.json({ ...r, status: await getDonationStatus(id) });
}));

simulatorRouter.post('/donations/:id/complete-pickups', wrap(async (req, res) => {
  const id = idParam(req);
  res.json({ ...await runPickupCompletion(id), status: await getDonationStatus(id) });
}));

simulatorRouter.get('/clock', wrap((_req, res) => res.json(getClock())));
simulatorRouter.post('/clock', wrap(async (req, res) => {
  const b = parse(z.object({ mode: z.enum(['real', 'demo']), time: z.string().datetime({ offset: true }).optional(), frozen: z.boolean().optional() }), req.body);
  const c = await setClock(b);
  await logActivity({ donationId: null, type: 'clock.changed', actor: 'Simulator', simulated: true, message: `Clock set to ${c.mode === 'demo' ? 'demo time' : 'real time'}.`, data: { now: c.now } });
  res.json(c);
}));
simulatorRouter.post('/clock/advance', wrap(async (req, res) => {
  const { minutes } = parse(z.object({ minutes: z.number().int().min(1).max(1440) }), req.body);
  const c = await advanceClock(minutes);
  await logActivity({ donationId: null, type: 'clock.changed', actor: 'Simulator', simulated: true, message: `Demo clock advanced ${minutes} minute(s).`, data: { now: c.now } });
  res.json(c);
}));

/** Full reset: wipes every record, real or simulated, and re-seeds. Development databases only. */
simulatorRouter.post('/reset', wrap(async (_req, res) => {
  await resetDatabase();
  routingService.reset();
  await logActivity({ donationId: null, type: 'system.reset', actor: 'Simulator', simulated: true, message: 'Demo data was reset.', data: {} });
  res.json({ ok: true, now: now().toISOString() });
}));

/** Removes only demo-created records (see server/db/resetDemo.ts). `{ "dryRun": true }` reports counts only. */
simulatorRouter.post('/reset-demo-records', wrap(async (req, res) => {
  const dryRun = (req.body as { dryRun?: unknown } | undefined)?.dryRun === true;
  const removed = await resetDemoRecords({ dryRun });
  if (!dryRun) { routingService.reset(); await logActivity({ donationId: null, type: 'system.reset', actor: 'Simulator', simulated: true, message: 'Demo-created records were removed.', data: {} }); }
  res.json({ dryRun, removed });
}));
const ADMIN = { role: 'admin' as const };

/** Admin-level read access for the developer tool, independent of the demo user. */
simulatorRouter.get('/donations', wrap(async (_req, res) => { await sweep(); res.json({ donations: await listDonations(ADMIN) }); }));
simulatorRouter.get('/donations/:id', wrap(async (req, res) => { await sweep(); res.json(await donationDetail(idParam(req), ADMIN)); }));

/** Moves a pickup forward as the simulated recipient/restaurant. Handover records the food as rescued. */
simulatorRouter.post('/pickups/:id/advance', wrap(async (req, res) => {
  const { to } = parse(z.object({ to: z.enum(['preparing', 'en_route', 'arrived', 'food_collected', 'handover']) }), req.body);
  const id = idParam(req);
  const p = to === 'handover' ? await confirmHandover(id, {}, SYSTEM) : await updatePickupStatus(id, to, SYSTEM);
  res.json({ pickupId: p.id, status: p.status });
}));

/**
 * GPS simulator (development only). Creates a session flagged `simulated`, starts it on the collector's behalf,
 * and accepts positions that are stored and displayed as "Simulated GPS", never as real GPS.
 */
simulatorRouter.post('/pickups/:id/gps/start', wrap(async (req, res) => {
  const link = await issuePickupLink(idParam(req), 'GPS simulator', { simulated: true });
  await startTracking(await simulatorContext(link.sessionId), true);
  res.status(201).json({ sessionId: link.sessionId, simulated: true });
}));
simulatorRouter.post('/tracking/:id/position', wrap(async (req, res) => {
  const b = parse(z.object({ lat: z.number(), lon: z.number(), accuracy: z.number().default(8), heading: z.number().nullable().optional(), speed: z.number().nullable().optional() }), req.body);
  res.status(202).json(await submitPosition(await simulatorContext(idParam(req)), { ...b, timestamp: trackingClock.now() }, 'simulated'));
}));
