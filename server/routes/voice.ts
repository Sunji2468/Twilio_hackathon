import crypto from 'node:crypto';
import { Router } from 'express';
import { config } from '../config';
import { AppError } from '../domain/errors';
import { idParam, parse, wrap } from '../http';
import * as schemas from '../schemas';
import * as ops from '../services/voiceOps';
import { issuePickupLink } from '../services/trackingService';
import { z } from 'zod';

/**
 * Internal operations for the voice agent. A future Twilio integration calls ONLY these routes.
 * Every mutating route requires a unique `eventId` and is idempotent (see API_CONTRACT.md).
 */
export const voiceRouter = Router();

/**
 * Service authentication for the voice agent: `Authorization: Bearer <VOICE_API_TOKEN>`.
 * Without a token the routes are open, which is allowed only outside production. In production a missing token
 * disables the voice API (503) instead of leaving it open. Compared in constant time.
 */
export function voiceAuth(req: import('express').Request, _res: import('express').Response, next: import('express').NextFunction) {
  const token = process.env.VOICE_API_TOKEN || config.voiceApiToken; // an empty VOICE_API_TOKEN= line counts as unset
  if (!token) {
    if (process.env.NODE_ENV === 'production') return next(new AppError(503, 'VOICE_API_DISABLED', 'The voice API is disabled until VOICE_API_TOKEN is configured.'));
    return next();
  }
  const given = Buffer.from(req.header('authorization') ?? '', 'utf8'), expected = Buffer.from(`Bearer ${token}`, 'utf8');
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return next(new AppError(401, 'UNAUTHORIZED', 'Invalid or missing voice API token'));
  next();
}
voiceRouter.use(voiceAuth);

const out = (res: import('express').Response, r: { duplicate: boolean; result: unknown }, created = false) =>
  res.status(r.duplicate ? 200 : created ? 201 : 200).json({ duplicate: r.duplicate, ...(r.result as object) });

voiceRouter.post('/incoming-call', wrap(async (req, res) => out(res, await ops.receiveIncomingCall(parse(schemas.IncomingCallSchema, req.body)), true)));
voiceRouter.post('/calls/:id/conversation-completed', wrap(async (req, res) => out(res, await ops.completeConversation(idParam(req), parse(schemas.CallConversationSchema, req.body)))));
voiceRouter.post('/donations', wrap(async (req, res) => out(res, await ops.createDonationFromCall(parse(schemas.VoiceDonationSchema, req.body)), true)));
voiceRouter.get('/donations/:id', wrap(async (req, res) => res.json(await ops.getDonationStatus(idParam(req)))));
voiceRouter.get('/donations/:id/eligible-organizations', wrap(async (req, res) => res.json({ organizations: await ops.listEligibleOrganizations(idParam(req)) })));
voiceRouter.get('/organizations/:id/contact', wrap(async (req, res) => res.json(await ops.getOrganizationContact(idParam(req)))));
voiceRouter.post('/calls/outbound', wrap(async (req, res) => out(res, await ops.requestOutboundCall(parse(schemas.OutboundCallSchema, req.body)), true)));
voiceRouter.post('/calls/:id/status', wrap(async (req, res) => out(res, await ops.updateCallStatus(idParam(req), parse(schemas.CallStatusSchema, req.body)))));
voiceRouter.post('/calls/:id/summary', wrap(async (req, res) => out(res, await ops.addCallSummary(idParam(req), parse(schemas.CallSummarySchema, req.body)))));
voiceRouter.post('/responses', wrap(async (req, res) => out(res, await ops.recordOrganizationResponse(parse(schemas.OrgResponseSchema, req.body)))));
voiceRouter.post('/pickups/confirm', wrap(async (req, res) => out(res, await ops.confirmPickupOp(parse(schemas.PickupActionSchema, req.body)))));
voiceRouter.post('/pickups/cancel', wrap(async (req, res) => out(res, await ops.cancelPickupOp(parse(schemas.CancelPickupSchema, req.body)))));

/**
 * After an organization accepts, the voice agent requests the collector's pickup link (later sent by SMS with consent).
 * Idempotent on eventId. The token is returned only on the first call and is never stored; a repeated
 * callback returns the session id with `token: null`. Request a new eventId to issue a fresh link.
 */
voiceRouter.post('/pickups/link', wrap(async (req, res) => {
  const b = parse(z.object({ eventId: schemas.eventId, pickupId: z.number().int().positive() }), req.body);
  let issued: { token: string; path: string } | null = null;
  const r = await ops.idempotent(b.eventId, 'pickup_link', async () => {
    const link = await issuePickupLink(b.pickupId, 'Voice agent');
    issued = { token: link.token, path: link.path };
    return { sessionId: link.sessionId, expiresAt: link.expiresAt };
  });
  const first = issued as { token: string; path: string } | null;
  res.status(r.duplicate ? 200 : 201).json({ duplicate: r.duplicate, ...r.result, token: first?.token ?? null, path: first?.path ?? null,
    delivery: 'not_sent', note: 'SMS delivery is not implemented. Share the link only with the assigned collector.' });
}));
