import { config } from '../../config';
import { getDb } from '../../db/connection';
import { getCall } from '../../services/callService';
import { updateCallStatus } from '../../services/voiceOps';
import { getClock, setClock } from '../../services/clock';
import { greetingFor } from '../agent/flows';
import { markNoResponse } from '../agent/orgTools';
import { vlog } from '../log';
import { signRelayToken } from './signature';
import { relayTwiml, sayAndHangup, toWebSocketUrl } from './twiml';

const TERMINAL = ['completed', 'no_answer', 'declined', 'failed', 'callback_requested'];

/** Twilio fetches this when the organization picks up. Only a call this system placed, with the matching CallSid, is answered. */
export async function answerOutboundCall(p: { callId: number; callSid: string }): Promise<string> {
  const c = await getCall(p.callId).catch(() => null);
  if (!c || c.direction !== 'outbound' || c.external_call_id !== p.callSid || !c.donation_id || !c.organization_id || TERMINAL.includes(c.status)) {
    vlog('outbound.rejected', { callId: p.callId, callSid: p.callSid });
    return sayAndHangup('Sorry, this call cannot continue. Goodbye.');
  }
  const org = await getDb().prepare('SELECT name FROM rescuerelay_organizations WHERE id = ?').get(c.organization_id);
  if (getClock().mode === 'demo') await setClock({ mode: 'real' });
  await updateCallStatus(p.callId, { eventId: `${p.callSid}:answered`, status: 'in_progress' });
  const greeting = greetingFor('org_outbound', { name: org?.name ?? 'your organization' });
  const token = signRelayToken({ cs: p.callSid, flow: 'org_outbound', callId: p.callId, accountType: 'organization', accountId: c.organization_id, donationId: c.donation_id }, config.twilio.authToken);
  return relayTwiml({ wsUrl: `${toWebSocketUrl(config.twilio.publicBaseUrl)}/twilio/relay?token=${token}`, greeting, parameters: { flow: 'org_outbound' } });
}

const MAP: Record<string, { status: 'ringing' | 'in_progress' | 'no_answer' | 'failed'; reason?: string } | 'completed' | undefined> = {
  ringing: { status: 'ringing' },
  'in-progress': { status: 'in_progress' },
  busy: { status: 'no_answer', reason: 'The line was busy.' },
  'no-answer': { status: 'no_answer', reason: 'No answer.' },
  failed: { status: 'failed', reason: 'The call could not be connected.' },
  canceled: { status: 'failed', reason: 'The call was cancelled.' },
  completed: 'completed',
};

/** Twilio call progress. Repeated or out-of-order deliveries are harmless: nothing changes once the match has an answer. */
export async function applyCallStatus(p: { callId: number; callSid: string; callStatus: string; sequence?: string }): Promise<void> {
  const m = MAP[p.callStatus];
  if (!m) return;
  const c = await getCall(p.callId).catch(() => null);
  if (!c || c.direction !== 'outbound' || c.external_call_id !== p.callSid || !c.donation_id || !c.organization_id) return;
  const match = await getDb().prepare('SELECT call_status FROM rescuerelay_donation_matches WHERE donation_id = ? AND organization_id = ?').get(c.donation_id, c.organization_id);
  if (!match || !['calling', 'answered'].includes(match.call_status) || TERMINAL.includes(c.status)) return;
  if (m === 'completed') {
    await markNoResponse({ callId: p.callId, donationId: c.donation_id, organizationId: c.organization_id, callSid: p.callSid, reason: 'The call ended without an answer.' });
    return;
  }
  if (m.status === 'ringing' && c.status !== 'initiated') return; // late "ringing" after the call was answered
  await updateCallStatus(p.callId, { eventId: `${p.callSid}:${p.callStatus}:${p.sequence ?? '0'}`, status: m.status, reason: m.reason });
}
