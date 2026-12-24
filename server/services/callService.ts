import { getDb } from '../db/connection';
import { nowIso } from './clock';
import { notFound } from '../domain/errors';
import type { Row } from './types';

export interface NewCall {
  donationId?: number | null; direction: 'inbound' | 'outbound'; partyType: 'restaurant' | 'organization';
  restaurantId?: number | null; organizationId?: number | null; partyName: string; status: string;
  simulated: boolean; provider: string; externalCallId?: string | null;
}
export interface CallPatch {
  status?: string; summary?: string; structuredResponse?: unknown; acceptedQuantity?: number | null;
  estimatedPickupAt?: string | null; failureReason?: string | null; donationId?: number | null;
}
const ENDED = ['completed', 'no_answer', 'declined', 'failed', 'callback_requested'];

export function createCall(c: NewCall): Promise<number> {
  return getDb().prepare(`INSERT INTO rescuerelay_voice_calls (external_call_id, donation_id, direction, party_type, restaurant_id, organization_id, party_name, status, started_at, is_simulated, provider)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`).insert(c.externalCallId ?? null, c.donationId ?? null, c.direction, c.partyType, c.restaurantId ?? null, c.organizationId ?? null, c.partyName, c.status, nowIso(), c.simulated ? 1 : 0, c.provider);
}

export async function getCall(id: number): Promise<Row> {
  const c = await getDb().prepare('SELECT * FROM rescuerelay_voice_calls WHERE id = ?').get(id) as Row | undefined;
  if (!c) throw notFound('Call');
  return c;
}

export async function updateCall(id: number, p: CallPatch, event?: { eventId?: string | null; type: string }): Promise<Row> {
  const db = getDb();
  const c = await getCall(id);
  const t = nowIso();
  const status = p.status ?? c.status;
  await db.prepare(`UPDATE rescuerelay_voice_calls SET status=?, summary=COALESCE(?, summary), structured_response=COALESCE(?, structured_response),
    accepted_quantity=COALESCE(?, accepted_quantity), estimated_pickup_at=COALESCE(?, estimated_pickup_at), failure_reason=COALESCE(?, failure_reason),
    donation_id=COALESCE(?, donation_id), ended_at=CASE WHEN ? = 1 AND ended_at IS NULL THEN ? ELSE ended_at END WHERE id=?`)
    .run(status, p.summary ?? null, p.structuredResponse === undefined ? null : JSON.stringify(p.structuredResponse), p.acceptedQuantity ?? null,
      p.estimatedPickupAt ?? null, p.failureReason ?? null, p.donationId ?? null, ENDED.includes(status) ? 1 : 0, t, id);
  if (event) {
    await db.prepare('INSERT INTO rescuerelay_call_events (call_id, event_id, type, payload, created_at) VALUES (?,?,?,?,?)')
      .run(id, event.eventId ?? null, event.type, JSON.stringify(p), t);
  }
  return getCall(id);
}

export function callToDto(c: Row, canSeeNumbers = false): Row {
  return {
    id: c.id, donationId: c.donation_id, direction: c.direction, partyType: c.party_type, partyName: c.party_name,
    restaurantId: c.restaurant_id, organizationId: c.organization_id, status: c.status, startedAt: c.started_at, endedAt: c.ended_at,
    summary: c.summary, structuredResponse: c.structured_response ? JSON.parse(c.structured_response) : null,
    acceptedQuantity: c.accepted_quantity, estimatedPickupAt: c.estimated_pickup_at, failureReason: c.failure_reason,
    simulated: !!c.is_simulated, provider: c.provider, ...(canSeeNumbers ? { externalCallId: c.external_call_id } : {}),
  };
}
