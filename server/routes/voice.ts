import { Router } from 'express';
import { config } from '../config';
import { AppError } from '../domain/errors';
import { idParam, parse, wrap } from '../http';
import * as schemas from '../schemas';
import * as ops from '../services/voiceOps';

/**
 * Internal operations for the voice agent. A future Twilio integration calls ONLY these routes.
 * Every mutating route requires a unique `eventId` and is idempotent (see API_CONTRACT.md).
 */
export const voiceRouter = Router();

voiceRouter.use((req, _res, next) => {
  if (config.voiceApiToken && req.header('authorization') !== `Bearer ${config.voiceApiToken}`) return next(new AppError(401, 'UNAUTHORIZED', 'Invalid or missing voice API token'));
  next();
});

const out = (res: import('express').Response, r: { duplicate: boolean; result: unknown }, created = false) =>
  res.status(r.duplicate ? 200 : created ? 201 : 200).json({ duplicate: r.duplicate, ...(r.result as object) });

voiceRouter.post('/incoming-call', wrap((req, res) => out(res, ops.receiveIncomingCall(parse(schemas.IncomingCallSchema, req.body)), true)));
voiceRouter.post('/calls/:id/conversation-completed', wrap((req, res) => out(res, ops.completeConversation(idParam(req), parse(schemas.CallConversationSchema, req.body)))));
voiceRouter.post('/donations', wrap((req, res) => out(res, ops.createDonationFromCall(parse(schemas.VoiceDonationSchema, req.body)), true)));
voiceRouter.get('/donations/:id', wrap((req, res) => res.json(ops.getDonationStatus(idParam(req)))));
voiceRouter.get('/donations/:id/eligible-organizations', wrap((req, res) => res.json({ organizations: ops.listEligibleOrganizations(idParam(req)) })));
voiceRouter.get('/organizations/:id/contact', wrap((req, res) => res.json(ops.getOrganizationContact(idParam(req)))));
voiceRouter.post('/calls/outbound', wrap(async (req, res) => out(res, await ops.requestOutboundCall(parse(schemas.OutboundCallSchema, req.body)), true)));
voiceRouter.post('/calls/:id/status', wrap((req, res) => out(res, ops.updateCallStatus(idParam(req), parse(schemas.CallStatusSchema, req.body)))));
voiceRouter.post('/calls/:id/summary', wrap((req, res) => out(res, ops.addCallSummary(idParam(req), parse(schemas.CallSummarySchema, req.body)))));
voiceRouter.post('/responses', wrap((req, res) => out(res, ops.recordOrganizationResponse(parse(schemas.OrgResponseSchema, req.body)))));
voiceRouter.post('/pickups/confirm', wrap((req, res) => out(res, ops.confirmPickupOp(parse(schemas.PickupActionSchema, req.body)))));
voiceRouter.post('/pickups/cancel', wrap((req, res) => out(res, ops.cancelPickupOp(parse(schemas.CancelPickupSchema, req.body)))));
