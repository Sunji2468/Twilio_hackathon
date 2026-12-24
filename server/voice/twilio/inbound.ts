import { config } from '../../config';
import { getDb, tx } from '../../db/connection';
import { normalizePhone } from '../../domain/phone';
import { identifyCaller } from '../../services/accountService';
import { logActivity } from '../../services/activity';
import { createCall } from '../../services/callService';
import { RateLimiter } from '../../services/rateLimit';
import { getClock, setClock } from '../../services/clock';
import { greetingFor } from '../agent/flows';
import { vlog } from '../log';
import { signRelayToken, type FlowName } from './signature';
import { relayTwiml, sayAndHangup, toWebSocketUrl } from './twiml';

/** In-memory limits (per process). Replaced by database-backed counters in the abuse-protection phase. */
let callerLimiter = new RateLimiter(config.voiceAgent.inboundPerCallerPerHour, 60 * 60_000);
let dailyLimiter = new RateLimiter(config.voiceAgent.inboundPerDay, 24 * 60 * 60_000);
export function resetInboundLimits(): void {
  callerLimiter = new RateLimiter(config.voiceAgent.inboundPerCallerPerHour, 60 * 60_000);
  dailyLimiter = new RateLimiter(config.voiceAgent.inboundPerDay, 24 * 60 * 60_000);
}

const GREETING_TOO_BUSY = 'Thanks for calling RescueRelay. We are getting a lot of calls right now. Please try again a little later. Goodbye.';
const GREETING_NOT_REGISTERED = 'Thanks for calling RescueRelay. This number is not registered with us yet. Please register your restaurant or organization on our website, and call again once it is approved. Goodbye.';

interface OpenCall { callSid: string; from: string | null; partyType: 'restaurant' | 'organization'; accountId: number | null; partyName: string; status: string; failureReason?: string }

/** Creates the call record for a Twilio call, once. A repeated webhook delivery returns the same record. */
export async function openTwilioCall(c: OpenCall): Promise<number> {
  return tx(async () => {
    const db = getDb();
    const existing = await db.prepare('SELECT id FROM rescuerelay_voice_calls WHERE external_call_id = ?').get(c.callSid);
    if (existing) return existing.id as number;
    const id = await createCall({
      direction: 'inbound', partyType: c.partyType, restaurantId: c.partyType === 'restaurant' ? c.accountId : null,
      organizationId: c.partyType === 'organization' ? c.accountId : null, partyName: c.partyName, status: c.status,
      simulated: false, provider: 'twilio', externalCallId: c.callSid,
    });
    await db.prepare('UPDATE rescuerelay_voice_calls SET caller_e164 = ?, account_type = ?, account_id = ?, failure_reason = COALESCE(?, failure_reason) WHERE id = ?')
      .run(normalizePhone(c.from), c.accountId ? c.partyType : null, c.accountId, c.failureReason ?? null, id);
    await logActivity({ donationId: null, type: 'call.inbound_received', actor: 'Voice agent', simulated: false,
      message: `${c.partyType === 'restaurant' ? 'Restaurant' : 'Organization'} call received from ${c.accountId ? c.partyName : 'an unrecognized caller'}.`,
      data: { callId: id, [c.partyType === 'restaurant' ? 'restaurantId' : 'organizationId']: c.accountId } });
    return id;
  });
}

/**
 * Decides what to do with an incoming call and returns the TwiML that answers it.
 * The caller is identified by the number they call from. Caller ID can be spoofed, so nothing sensitive is spoken here.
 */
export async function answerInboundCall(p: { callSid: string; from: string | undefined }): Promise<string> {
  const sid = p.callSid;
  if (!callerLimiter.hit(normalizePhone(p.from) ?? 'unknown') || !dailyLimiter.hit('all')) {
    vlog('inbound.rate_limited', { callSid: sid, from: p.from });
    return sayAndHangup(GREETING_TOO_BUSY);
  }
  const caller = await identifyCaller(p.from);
  vlog('inbound', { callSid: sid, from: p.from, kind: caller.kind });

  if (caller.kind === 'unapproved') {
    await openTwilioCall({ callSid: sid, from: p.from ?? null, partyType: caller.accountType, accountId: caller.accountId, partyName: caller.name, status: 'failed', failureReason: `Account ${caller.status}` });
    return sayAndHangup(caller.status === 'pending'
      ? `Thanks for calling RescueRelay. The account for ${caller.name} is still waiting for approval, so I can't take your call yet. Please try again once an administrator has approved it. Goodbye.`
      : `Thanks for calling RescueRelay. The account for ${caller.name} was not approved. Please contact the RescueRelay team. Goodbye.`);
  }
  if (caller.kind === 'unknown' && !config.voiceAgent.demoPublicMode) {
    await openTwilioCall({ callSid: sid, from: p.from ?? null, partyType: 'restaurant', accountId: null, partyName: 'Unrecognized caller', status: 'failed', failureReason: 'Number not registered' });
    return sayAndHangup(GREETING_NOT_REGISTERED);
  }

  let flow: FlowName, greeting: string, accountType: 'restaurant' | 'organization' | null = null, accountId: number | null = null;
  let partyType: 'restaurant' | 'organization' = 'restaurant', partyName = 'Unrecognized caller';
  if (caller.kind === 'restaurant') {
    flow = 'restaurant_intake'; accountType = 'restaurant'; accountId = caller.restaurantId; partyName = caller.name;
    greeting = greetingFor(flow, { name: caller.name, contactName: caller.contactName });
  } else if (caller.kind === 'organization') {
    flow = 'org_claim'; accountType = 'organization'; accountId = caller.organizationId; partyType = 'organization'; partyName = caller.name;
    greeting = greetingFor(flow, { name: caller.name });
  } else {
    flow = 'demo_router';
    greeting = greetingFor(flow, { name: '' });
  }

  // Real calls need real time (deadlines, "tonight"). A demo clock left on by the simulator is switched back.
  if (getClock().mode === 'demo') { vlog('clock.reset_to_real', { callSid: sid }); await setClock({ mode: 'real' }); }
  const callId = await openTwilioCall({ callSid: sid, from: p.from ?? null, partyType, accountId, partyName, status: 'initiated' });
  const token = signRelayToken({ cs: sid, flow, callId, accountType, accountId }, config.twilio.authToken);
  const wsUrl = `${toWebSocketUrl(config.twilio.publicBaseUrl)}/twilio/relay?token=${token}`;
  return relayTwiml({ wsUrl, greeting, parameters: { flow } });
}
