import express, { Router } from 'express';
import { config, isTwilioConfigured } from '../config';
import { vlog } from '../voice/log';
import { isValidTwilioRequest } from '../voice/twilio/signature';
import { answerInboundCall } from '../voice/twilio/inbound';
import { sayAndHangup } from '../voice/twilio/twiml';
import { answerOutboundCall, applyCallStatus } from '../voice/twilio/outbound';

/**
 * Twilio webhooks. Mounted at /twilio, outside /api. Every request must carry a valid X-Twilio-Signature for the
 * public URL, otherwise it is rejected before any work is done.
 */
export const twilioRouter = Router();
twilioRouter.use(express.urlencoded({ extended: false, limit: '64kb' }));

twilioRouter.use((req, res, next) => {
  if (!isTwilioConfigured()) return void res.status(503).type('text/plain').send('The voice line is not configured.');
  const url = `${config.twilio.publicBaseUrl}${req.originalUrl}`;
  if (!isValidTwilioRequest(config.twilio.authToken, req.header('x-twilio-signature'), url, req.body ?? {})) {
    vlog('webhook.rejected', { path: req.path });
    return void res.status(403).type('text/plain').send('Invalid signature.');
  }
  next();
});

const xml = (res: express.Response, body: string) => res.status(200).type('text/xml').send(body);

twilioRouter.post('/voice', async (req, res) => {
  try {
    const callSid = String(req.body?.CallSid ?? '');
    if (!callSid) return xml(res, sayAndHangup('Sorry, we could not connect your call.'));
    xml(res, await answerInboundCall({ callSid, from: typeof req.body?.From === 'string' ? req.body.From : undefined }));
  } catch (e) {
    console.error('voice webhook failed', (e as Error).message);
    xml(res, sayAndHangup('Sorry, RescueRelay ran into a problem. Please try again in a moment. Goodbye.'));
  }
});

twilioRouter.post('/voice/outbound', async (req, res) => {
  try {
    const callId = Number(req.query.callId);
    const callSid = String(req.body?.CallSid ?? '');
    if (!Number.isInteger(callId) || !callSid) return xml(res, sayAndHangup('Sorry, this call cannot continue. Goodbye.'));
    xml(res, await answerOutboundCall({ callId, callSid }));
  } catch (e) {
    console.error('outbound webhook failed', (e as Error).message);
    xml(res, sayAndHangup('Sorry, RescueRelay ran into a problem. Goodbye.'));
  }
});

twilioRouter.post('/status', async (req, res) => {
  try {
    const callId = Number(req.query.callId);
    if (Number.isInteger(callId)) {
      await applyCallStatus({ callId, callSid: String(req.body?.CallSid ?? ''), callStatus: String(req.body?.CallStatus ?? ''), sequence: req.body?.SequenceNumber ? String(req.body.SequenceNumber) : undefined });
    }
  } catch (e) {
    console.error('status webhook failed', (e as Error).message);
  }
  res.status(204).end();
});
