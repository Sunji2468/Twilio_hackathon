import twilio from 'twilio';
import { config } from '../config';
import { getDb } from '../db/connection';
import { AppError } from '../domain/errors';
import { normalizePhone } from '../domain/phone';
import { createCall, updateCall } from '../services/callService';
import { hitLimit } from '../services/voiceRate';
import { vlog } from './log';
import type { OutboundCallRequest, OutboundCallResult, VoiceService } from './VoiceService';

/** The part of the Twilio client this service uses. Tests pass a fake. */
export interface CallsApi {
  create(p: { to: string; from: string; url: string; method: 'POST'; statusCallback: string; statusCallbackMethod: 'POST'; statusCallbackEvent: string[]; timeout: number }): Promise<{ sid: string }>;
  cancel(sid: string): Promise<unknown>;
}

export const realCallsApi = (): CallsApi => {
  const client = twilio(config.twilio.accountSid, config.twilio.authToken);
  return { create: (p) => client.calls.create(p), cancel: (sid) => client.calls(sid).update({ status: 'completed' }) };
};

/** Places real outbound calls. Only numbers in OUTBOUND_ALLOWLIST can ever be dialled. */
export class TwilioVoiceService implements VoiceService {
  readonly provider = 'twilio';
  readonly simulated = false;
  constructor(private api: CallsApi = realCallsApi()) {}

  async requestOutboundCall(req: OutboundCallRequest): Promise<OutboundCallResult> {
    const to = normalizePhone(req.toNumber);
    const allowed = config.voiceAgent.outboundAllowlist.map((n) => normalizePhone(n)).filter(Boolean);
    if (!to) throw new AppError(422, 'INVALID_NUMBER', 'The organization has no valid phone number.');
    if (!allowed.includes(to)) throw new AppError(403, 'NOT_ALLOWLISTED', 'Live calls are only placed to numbers on the outbound allowlist.');
    if (!(await hitLimit('out:all', config.voiceAgent.outboundPerDay, 86_400_000))) throw new AppError(429, 'OUTBOUND_LIMIT', 'The daily limit for outbound calls has been reached.');
    const callId = await createCall({
      donationId: req.donationId, direction: 'outbound', partyType: 'organization', organizationId: req.organizationId,
      partyName: req.organizationName, status: 'initiated', simulated: false, provider: this.provider,
    });
    const base = config.twilio.publicBaseUrl;
    try {
      const c = await this.api.create({
        to, from: config.twilio.phoneNumber, url: `${base}/twilio/voice/outbound?callId=${callId}`, method: 'POST',
        statusCallback: `${base}/twilio/status?callId=${callId}`, statusCallbackMethod: 'POST',
        statusCallbackEvent: ['initiated', 'ringing', 'answered', 'completed'], timeout: 25,
      });
      await getDb().prepare('UPDATE rescuerelay_voice_calls SET external_call_id = ? WHERE id = ?').run(c.sid, callId);
      vlog('outbound.placed', { callId, callSid: c.sid });
      return { callId, externalCallId: c.sid, simulated: false };
    } catch (e) {
      await updateCall(callId, { status: 'failed', failureReason: 'Twilio could not place the call' }, { type: 'twilio.create_failed' });
      throw e;
    }
  }

  async cancelCall(callId: number): Promise<void> {
    const c = await getDb().prepare('SELECT external_call_id FROM rescuerelay_voice_calls WHERE id = ?').get(callId);
    if (c?.external_call_id) await this.api.cancel(c.external_call_id);
  }
}
