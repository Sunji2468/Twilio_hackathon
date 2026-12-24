import crypto from 'node:crypto';
import { getDb, tx } from '../db/connection';
import { badRequest, conflict, notFound } from '../domain/errors';
import { DECLINE_REASON_LABELS } from '../../shared/domain';
import { getVoiceService } from '../voice';
import type { DonationInput, OrgResponseInput } from '../schemas';
import { logActivity } from './activity';
import { createCall, getCall, updateCall } from './callService';
import { createDonation } from './donationService';
import { advanceMatching } from './matchingService';
import { quantities } from './quantities';
import { cancelPickup, confirmPickup } from './pickupService';
import { reserveQuantity } from './reservationService';
import { nowIso } from './clock';
import { VOICE_AGENT, type Actor, type Row } from './types';

/**
 * The operations a voice agent (real or mock) may perform. Every mutating operation is
 * idempotent on `eventId`: a repeated callback returns the stored result with duplicate=true
 * and changes nothing, so retries cannot create duplicate donations, calls, or reservations.
 */
export interface OpResult<T> { duplicate: boolean; result: T }

export function idempotent<T>(eventId: string, operation: string, fn: () => T): OpResult<T> {
  return tx(() => {
    const db = getDb();
    const prior = db.prepare('SELECT operation, result FROM rescuerelay_processed_events WHERE event_id = ?').get(eventId) as Row | undefined;
    if (prior) {
      if (prior.operation !== operation) throw conflict('EVENT_ID_REUSED', `eventId "${eventId}" was already used for "${prior.operation}".`);
      return { duplicate: true, result: JSON.parse(prior.result) as T };
    }
    const result = fn();
    db.prepare('INSERT INTO rescuerelay_processed_events (event_id, operation, result, created_at) VALUES (?,?,?,?)').run(eventId, operation, JSON.stringify(result ?? null), nowIso());
    return { duplicate: false, result };
  });
}

const digits = (s: string) => s.replace(/\D/g, '').slice(-10);

export function receiveIncomingCall(i: { eventId: string; callerNumber: string; restaurantId?: number; externalCallId?: string; simulated: boolean }) {
  return idempotent(i.eventId, 'incoming_call', () => {
    const db = getDb();
    const rest = i.restaurantId
      ? (db.prepare('SELECT id, name FROM rescuerelay_restaurants WHERE id = ?').get(i.restaurantId) as Row | undefined)
      : (db.prepare('SELECT id, name, phone FROM rescuerelay_restaurants').all() as Row[]).find((r) => digits(r.phone) === digits(i.callerNumber));
    const callId = createCall({
      direction: 'inbound', partyType: 'restaurant', restaurantId: rest?.id ?? null, partyName: rest?.name ?? 'Unrecognized caller',
      status: 'in_progress', simulated: i.simulated, provider: i.simulated ? 'mock' : 'twilio', externalCallId: i.externalCallId ?? null,
    });
    logActivity({ donationId: null, type: 'call.inbound_received', actor: 'Voice agent', simulated: i.simulated,
      message: `Restaurant call received from ${rest?.name ?? 'an unrecognized caller'}.`, data: { callId, restaurantId: rest?.id ?? null } });
    return { callId, restaurantId: rest?.id ?? null, restaurantName: rest?.name ?? null };
  });
}

export function completeConversation(callId: number, i: { eventId: string; summary?: string; structuredResponse?: Record<string, unknown> }) {
  return idempotent(i.eventId, 'conversation_completed', () => {
    const c = updateCall(callId, { status: 'completed', summary: i.summary, structuredResponse: i.structuredResponse }, { eventId: i.eventId, type: 'conversation.completed' });
    return { callId, status: c.status };
  });
}

export function createDonationFromCall(i: { eventId: string; callId?: number; donation: DonationInput; simulated: boolean }) {
  return idempotent(i.eventId, 'create_donation', () => {
    if (i.callId) getCall(i.callId);
    const id = createDonation(i.donation, { source: i.simulated ? 'voice_simulated' : 'voice', eventId: i.eventId, callId: i.callId ?? null, simulated: i.simulated, actorLabel: 'Voice agent' });
    if (i.callId) updateCall(i.callId, { status: 'completed', summary: `Donation ${donationRef(id)} registered.`, donationId: id }, { eventId: null, type: 'conversation.completed' });
    return getDonationStatus(id);
  });
}

const donationRef = (id: number) => (getDb().prepare('SELECT ref FROM rescuerelay_donations WHERE id = ?').get(id) as Row).ref as string;

export function listEligibleOrganizations(donationId: number) {
  const rows = getDb().prepare(`SELECT m.*, o.name, o.org_type FROM rescuerelay_donation_matches m JOIN rescuerelay_organizations o ON o.id = m.organization_id
    WHERE m.donation_id = ? AND m.eligible = 1 ORDER BY m.rank`).all(donationId) as Row[];
  return rows.map((m) => ({ organizationId: m.organization_id, name: m.name, orgType: m.org_type, rank: m.rank, score: m.score, distanceMiles: Math.round(m.distance_miles * 10) / 10,
    estimatedArrival: m.estimated_arrival, callStatus: m.call_status, explanation: m.explanation, distanceNote: 'Straight-line estimate, not driving distance' }));
}

/** Server-side only. Phone numbers are released only for organizations that consented to automated calls. */
export function getOrganizationContact(organizationId: number) {
  const o = getDb().prepare('SELECT id, name, contact_name, phone, auto_call_consent, verification_status FROM rescuerelay_organizations WHERE id = ?').get(organizationId) as Row | undefined;
  if (!o) throw notFound('Organization');
  if (!o.auto_call_consent) throw conflict('NO_CALL_CONSENT', 'Organization has not consented to automated calls.');
  if (o.verification_status !== 'verified') throw conflict('NOT_VERIFIED', 'Organization is not verified.');
  return { organizationId: o.id, name: o.name, contactName: o.contact_name, phone: o.phone };
}

const inflight = new Map<string, Promise<OpResult<{ callId: number; simulated: boolean }>>>();

export function requestOutboundCall(i: { eventId: string; donationId: number; organizationId: number }): Promise<OpResult<{ callId: number; simulated: boolean }>> {
  const db = getDb();
  const prior = db.prepare('SELECT operation, result FROM rescuerelay_processed_events WHERE event_id = ?').get(i.eventId) as Row | undefined;
  if (prior) return Promise.resolve({ duplicate: true, result: JSON.parse(prior.result) });
  const running = inflight.get(i.eventId);
  if (running) return running.then((r) => ({ duplicate: true, result: r.result }));

  const m = db.prepare('SELECT * FROM rescuerelay_donation_matches WHERE donation_id = ? AND organization_id = ?').get(i.donationId, i.organizationId) as Row | undefined;
  const d = db.prepare('SELECT status FROM rescuerelay_donations WHERE id = ?').get(i.donationId) as Row | undefined;
  if (!d) throw notFound('Donation');
  if (!m || !m.eligible) throw conflict('ORGANIZATION_NOT_ELIGIBLE', 'Organization is not eligible for this donation.');
  if (!['awaiting_match', 'partially_matched', 'unmatched'].includes(d.status)) throw conflict('DONATION_CLOSED', `Donation is ${d.status}; calls cannot be placed.`);
  if (m.call_status === 'calling' || m.call_status === 'answered') throw conflict('CALL_IN_PROGRESS', 'A call to this organization is already in progress.');
  const contact = getOrganizationContact(i.organizationId);
  // Claim the slot synchronously so concurrent requests cannot place a second call.
  db.prepare(`UPDATE rescuerelay_donation_matches SET call_status='calling', updated_at=? WHERE id=?`).run(nowIso(), m.id);

  const p = getVoiceService()
    .requestOutboundCall({ donationId: i.donationId, organizationId: i.organizationId, organizationName: contact.name, toNumber: contact.phone, requestId: crypto.randomUUID().slice(0, 8) })
    .then((r) => idempotent(i.eventId, 'request_outbound_call', () => {
      db.prepare(`UPDATE rescuerelay_donation_matches SET last_call_id=?, response_reason=NULL, updated_at=? WHERE id=?`).run(r.callId, nowIso(), m.id);
      logActivity({ donationId: i.donationId, type: 'call.outbound_initiated', actor: 'Voice agent', simulated: r.simulated,
        message: `Calling ${contact.name}${r.simulated ? ' (simulated call)' : ''}.`, data: { callId: r.callId, organizationId: i.organizationId } });
      return { callId: r.callId, simulated: r.simulated };
    }))
    .catch((e) => {
      db.prepare(`UPDATE rescuerelay_donation_matches SET call_status='not_called', updated_at=? WHERE id=?`).run(nowIso(), m.id);
      throw e;
    })
    .finally(() => inflight.delete(i.eventId));
  inflight.set(i.eventId, p);
  return p;
}

export function updateCallStatus(callId: number, i: { eventId: string; status: 'ringing' | 'in_progress' | 'no_answer' | 'failed' | 'completed'; reason?: string }) {
  return idempotent(i.eventId, 'call_status', () => {
    const c = getCall(callId);
    const db = getDb();
    updateCall(callId, { status: i.status, failureReason: i.reason ?? null }, { eventId: i.eventId, type: `status.${i.status}` });
    if (c.direction === 'outbound' && c.donation_id && c.organization_id) {
      const sim = !!c.is_simulated;
      const match = (s: string, r?: string) => db.prepare(`UPDATE rescuerelay_donation_matches SET call_status=?, response_reason=COALESCE(?, response_reason), updated_at=? WHERE donation_id=? AND organization_id=?`).run(s, r ?? null, nowIso(), c.donation_id, c.organization_id);
      if (i.status === 'ringing') logActivity({ donationId: c.donation_id, type: 'call.ringing', actor: 'Voice agent', simulated: sim, message: `${c.party_name} is ringing.`, data: { callId } });
      if (i.status === 'in_progress') { match('answered'); logActivity({ donationId: c.donation_id, type: 'call.answered', actor: 'Voice agent', simulated: sim, message: `${c.party_name} answered.`, data: { callId } }); }
      if (i.status === 'no_answer' || i.status === 'failed') {
        match('no_answer', i.reason ?? 'No answer');
        logActivity({ donationId: c.donation_id, type: i.status === 'failed' ? 'call.failed' : 'call.no_answer', actor: 'Voice agent', simulated: sim,
          message: `${c.party_name} ${i.status === 'failed' ? 'could not be reached' : 'did not answer'}.${i.reason ? ' ' + i.reason : ''}`, data: { callId, reason: i.reason ?? null } });
        advanceMatching(c.donation_id);
      }
    }
    return { callId, status: i.status };
  });
}

export function addCallSummary(callId: number, i: { eventId: string; summary: string; structuredResponse?: Record<string, unknown> }) {
  return idempotent(i.eventId, 'call_summary', () => {
    const c = updateCall(callId, { summary: i.summary, structuredResponse: i.structuredResponse }, { eventId: i.eventId, type: 'summary.added' });
    logActivity({ donationId: c.donation_id ?? null, type: 'call.summary_added', actor: 'Voice agent', simulated: !!c.is_simulated, message: `Call summary added for ${c.party_name}.`, data: { callId } });
    return { callId };
  });
}

export interface OrgResponseResult { outcome: string; reservationId?: number; pickupId?: number; confirmationCode?: string; acceptedQuantity?: number; availableAfter: number }

/** Accept, partially accept, decline, or request a callback. Used by voice callbacks and the organization dashboard. */
export function recordOrganizationResponse(i: OrgResponseInput, actorLabel = 'Voice agent'): OpResult<OrgResponseResult> {
  return idempotent(i.eventId, 'org_response', () => {
    const db = getDb();
    const d = db.prepare('SELECT * FROM rescuerelay_donations WHERE id = ?').get(i.donationId) as Row | undefined;
    if (!d) throw notFound('Donation');
    const org = db.prepare('SELECT * FROM rescuerelay_organizations WHERE id = ?').get(i.organizationId) as Row | undefined;
    if (!org) throw notFound('Organization');
    const sim = !!d.is_simulated;
    const match = db.prepare('SELECT * FROM rescuerelay_donation_matches WHERE donation_id = ? AND organization_id = ?').get(i.donationId, i.organizationId) as Row | undefined;
    if (!match) throw conflict('ORGANIZATION_NOT_ELIGIBLE', 'Organization was not matched to this donation.');
    const callId = i.callId ?? match.last_call_id ?? undefined;
    const finishCall = (status: string, extra: Record<string, unknown> = {}) => {
      if (!callId) return;
      updateCall(callId, { status, structuredResponse: { outcome: i.outcome, ...extra }, summary: (extra.summary as string) ?? undefined,
        acceptedQuantity: (extra.acceptedQuantity as number) ?? null, estimatedPickupAt: i.estimatedPickupAt ?? null, failureReason: (extra.failureReason as string) ?? null },
        { eventId: i.eventId, type: `response.${i.outcome}` });
    };

    if (i.outcome === 'accepted' || i.outcome === 'partial') {
      const r = reserveQuantity({ donationId: i.donationId, organizationId: i.organizationId, quantity: i.quantity!, estimatedPickupAt: i.estimatedPickupAt, pickupContact: i.pickupContact,
        eventId: i.eventId, callId: callId ?? null, simulated: sim, actorLabel });
      db.prepare('UPDATE rescuerelay_donation_matches SET last_call_id = COALESCE(?, last_call_id) WHERE id = ?').run(callId ?? null, match.id);
      const eta = i.estimatedPickupAt ?? '';
      finishCall('completed', { acceptedQuantity: i.quantity, summary: `${org.name} ${r.outcome === 'partial' ? 'partially accepted' : 'accepted'} ${i.quantity} unit(s).`, handlingConfirmed: true, pickupContact: i.pickupContact ?? null, estimatedPickupAt: eta });
      logActivity({ donationId: i.donationId, type: r.outcome === 'partial' ? 'call.partial_accepted' : 'call.accepted', actor: actorLabel, simulated: sim,
        message: `${org.name} ${r.outcome === 'partial' ? 'accepted part of the donation' : 'accepted'}: ${i.quantity} unit(s).`,
        data: { organizationId: i.organizationId, callId: callId ?? null, quantity: i.quantity, estimatedPickupAt: i.estimatedPickupAt ?? null, channel: i.channel } });
      const q = quantities(i.donationId);
      if (q.available > 0) advanceMatching(i.donationId);
      return { outcome: r.outcome, reservationId: r.reservationId, pickupId: r.pickupId, confirmationCode: r.confirmationCode, acceptedQuantity: i.quantity, availableAfter: q.available };
    }

    if (i.outcome === 'declined') {
      const reason = i.declineReason ? DECLINE_REASON_LABELS[i.declineReason] : (i.note ?? 'No reason given');
      db.prepare(`UPDATE rescuerelay_donation_matches SET call_status='declined', response_reason=?, updated_at=? WHERE id=?`).run(reason, nowIso(), match.id);
      finishCall('declined', { failureReason: reason, declineReason: i.declineReason ?? null, summary: `${org.name} declined: ${reason}.` });
      logActivity({ donationId: i.donationId, type: 'call.declined', actor: actorLabel, simulated: sim, message: `${org.name} declined: ${reason}.`,
        data: { organizationId: i.organizationId, callId: callId ?? null, reason, declineReason: i.declineReason ?? null, channel: i.channel } });
      advanceMatching(i.donationId);
      return { outcome: 'declined', availableAfter: quantities(i.donationId).available };
    }

    db.prepare(`UPDATE rescuerelay_donation_matches SET call_status='callback_requested', response_reason=?, updated_at=? WHERE id=?`).run(i.note ?? 'Callback requested', nowIso(), match.id);
    finishCall('callback_requested', { summary: `${org.name} asked for a callback.${i.note ? ' ' + i.note : ''}` });
    logActivity({ donationId: i.donationId, type: 'call.callback_requested', actor: actorLabel, simulated: sim, message: `${org.name} requested a callback.`, data: { organizationId: i.organizationId, callId: callId ?? null } });
    return { outcome: 'callback_requested', availableAfter: quantities(i.donationId).available };
  });
}

export function confirmPickupOp(i: { eventId: string; pickupId: number }, actor: Actor = VOICE_AGENT) {
  return idempotent(i.eventId, 'confirm_pickup', () => {
    const p = confirmPickup(i.pickupId, actor);
    return { pickupId: p.id, status: p.status, confirmationCode: p.confirmation_code };
  });
}

export function cancelPickupOp(i: { eventId: string; pickupId: number; reason: string }, actor: Actor = VOICE_AGENT) {
  return idempotent(i.eventId, 'cancel_pickup', () => {
    const p = cancelPickup(i.pickupId, i.reason, actor);
    return { pickupId: p.id, status: p.status };
  });
}

export function getDonationStatus(donationId: number) {
  const db = getDb();
  const d = db.prepare('SELECT * FROM rescuerelay_donations WHERE id = ?').get(donationId) as Row | undefined;
  if (!d) throw notFound('Donation');
  const matches = db.prepare('SELECT m.organization_id, o.name, m.call_status, m.accepted_quantity, m.eligible FROM rescuerelay_donation_matches m JOIN rescuerelay_organizations o ON o.id = m.organization_id WHERE m.donation_id = ? ORDER BY m.rank IS NULL, m.rank').all(donationId) as Row[];
  return {
    donationId: d.id, ref: d.ref, status: d.status, quantities: quantities(donationId), pickupDeadline: d.pickup_deadline, simulated: !!d.is_simulated,
    unmatchedReason: d.unmatched_reason, reviewReasons: JSON.parse(d.review_reasons) as string[],
    organizations: matches.map((m) => ({ organizationId: m.organization_id, name: m.name, eligible: !!m.eligible, callStatus: m.call_status, acceptedQuantity: m.accepted_quantity })),
  };
}

void badRequest;
