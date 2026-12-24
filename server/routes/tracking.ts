import { Router } from 'express';
import { z } from 'zod';
import { forbidden } from '../domain/errors';
import { idParam, parse, requireRole, wrap } from '../http';
import { getDb } from '../db/connection';
import * as tracking from '../services/trackingService';
import type { Row } from '../services/types';

/** Viewer and coordinator endpoints (demo-user authenticated). Location is never served publicly. */
export const trackingRouter = Router();
trackingRouter.use(['/pickups/:id/tracking', '/pickups/:id/tracking-link', '/donations/:id/tracking', '/tracking'], (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

/** Assigned organization or administrator issues the collector's pickup link. Returned once; only a hash is stored. */
trackingRouter.post('/pickups/:id/tracking-link', wrap(async (req, res) => {
  requireRole(req, 'organization', 'admin');
  const id = idParam(req);
  const p = await getDb().prepare('SELECT organization_id FROM rescuerelay_pickups WHERE id = ?').get(id) as Row | undefined;
  if (p && req.viewer.role === 'organization' && req.viewer.organizationId !== p.organization_id) throw forbidden('Only the assigned organization can issue this pickup link.');
  const link = await tracking.issuePickupLink(id, req.actor.label);
  res.status(201).json(link);
}));
trackingRouter.get('/pickups/:id/tracking', wrap(async (req, res) => res.json({ track: await tracking.trackForPickup(idParam(req), req.viewer) })));
trackingRouter.get('/donations/:id/tracking', wrap(async (req, res) => res.json({ tracks: await tracking.tracksForDonation(idParam(req), req.viewer) })));
trackingRouter.post('/tracking/stream-ticket', wrap(async (req, res) => {
  const { donationId } = parse(z.object({ donationId: z.number().int().positive() }), req.body);
  res.status(201).json(await tracking.issueStreamTicket(req.viewer, donationId));
}));

/** Authorised live stream for one donation: a snapshot, then per-pickup updates. */
trackingRouter.get('/tracking/stream', async (req, res, next) => {
  let auth: { viewer: import('../services/queries').Viewer; donationId: number };
  try { auth = tracking.redeemStreamTicket(typeof req.query.ticket === 'string' ? req.query.ticket : undefined); } catch (e) { return next(e); }
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.flushHeaders();
  res.write('retry: 3000\n\n');
  res.write(`event: snapshot\ndata: ${JSON.stringify({ tracks: await tracking.tracksForDonation(auth.donationId, auth.viewer) })}\n\n`);
  const send = (u: tracking.TrackingUpdate) => { if (tracking.canReceive(auth.viewer, auth.donationId, u)) res.write(`event: track\ndata: ${JSON.stringify(u.track)}\n\n`); };
  tracking.trackingBus.on('update', send);
  const hb = setInterval(() => res.write(`event: heartbeat\ndata: ${JSON.stringify({ serverNow: new Date(tracking.trackingClock.now()).toISOString() })}\n\n`), 15_000);
  req.on('close', () => { clearInterval(hb); tracking.trackingBus.off('update', send); });
});
