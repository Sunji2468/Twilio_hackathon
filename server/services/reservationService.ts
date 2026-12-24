import crypto from 'node:crypto';
import { getDb, tx } from '../db/connection';
import { config } from '../config';
import { conflict, notFound, badRequest } from '../domain/errors';
import { logActivity, notify } from './activity';
import { now, nowIso } from './clock';
import { quantities, recomputeStatus } from './quantities';
import { advanceMatching } from './matchingService';
import type { Row } from './types';

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no look-alike characters

async function uniqueCode(): Promise<string> {
  const db = getDb();
  for (let i = 0; i < 20; i++) {
    const code = Array.from(crypto.randomBytes(6), (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
    if (!await db.prepare('SELECT 1 FROM rescuerelay_pickups WHERE confirmation_code = ?').get(code)) return code;
  }
  throw new Error('Could not generate a unique confirmation code');
}

export interface ReserveInput {
  donationId: number; organizationId: number; quantity: number;
  estimatedPickupAt?: string | null; pickupContact?: string | null;
  eventId?: string | null; callId?: number | null; simulated?: boolean; actorLabel: string;
}
export interface ReserveResult { reservationId: number; pickupId: number; confirmationCode: string; outcome: 'accepted' | 'partial'; availableAfter: number }

/** Atomically reserves quantity. The IMMEDIATE transaction prevents two organizations claiming the same food. */
export function reserveQuantity(i: ReserveInput): Promise<ReserveResult> {
  return tx(async () => {
    const db = getDb();
    if (i.eventId) {
      const existing = await db.prepare('SELECT r.id, p.id pid, p.confirmation_code code, r.quantity FROM rescuerelay_reservations r JOIN rescuerelay_pickups p ON p.reservation_id = r.id WHERE r.event_id = ?').get(i.eventId) as Row | undefined;
      if (existing) return { reservationId: existing.id, pickupId: existing.pid, confirmationCode: existing.code, outcome: 'accepted' as const, availableAfter: (await quantities(i.donationId)).available };
    }
    const d = await db.prepare('SELECT * FROM rescuerelay_donations WHERE id = ?').get(i.donationId) as Row | undefined;
    if (!d) throw notFound('Donation');
    if (d.status === 'needs_review') throw conflict('DONATION_UNDER_REVIEW', 'This donation is awaiting manual review and cannot be reserved yet.');
    if (!['awaiting_match', 'partially_matched', 'unmatched'].includes(d.status)) throw conflict('DONATION_CLOSED', `Donation is ${d.status} and cannot accept reservations.`);
    if (new Date(d.pickup_deadline) <= now()) throw conflict('DONATION_EXPIRED', 'The pickup deadline has passed.');
    if (!Number.isInteger(i.quantity) || i.quantity <= 0) throw badRequest('INVALID_QUANTITY', 'Quantity must be a positive whole number.');

    const match = await db.prepare('SELECT * FROM rescuerelay_donation_matches WHERE donation_id = ? AND organization_id = ?').get(i.donationId, i.organizationId) as Row | undefined;
    if (!match || !match.eligible) throw conflict('ORGANIZATION_NOT_ELIGIBLE', 'This organization is not eligible for this donation.');
    const dup = await db.prepare(`SELECT 1 FROM rescuerelay_reservations WHERE donation_id = ? AND organization_id = ? AND status IN ('reserved','confirmed')`).get(i.donationId, i.organizationId);
    if (dup) throw conflict('ALREADY_RESERVED', 'This organization already holds an active reservation for this donation.');

    const q = await quantities(i.donationId);
    if (i.quantity > q.available) throw conflict('INSUFFICIENT_AVAILABLE', `Only ${q.available} unit(s) remain available.`, { available: q.available });
    const org = await db.prepare('SELECT * FROM rescuerelay_organizations WHERE id = ?').get(i.organizationId) as Row;
    if (org.verification_status !== 'verified') throw conflict('ACCOUNT_NOT_APPROVED', 'This organization account has not been approved yet.');
    const committed = (await db.prepare(`SELECT COALESCE(SUM(quantity),0) c FROM rescuerelay_reservations WHERE organization_id = ? AND status IN ('reserved','confirmed')`).get(i.organizationId) as Row).c;
    if (i.quantity > org.max_capacity - committed) throw conflict('EXCEEDS_ORG_CAPACITY', `Organization capacity allows ${Math.max(0, org.max_capacity - committed)} more unit(s).`, { capacity: org.max_capacity - committed });

    const t = nowIso();
    const expires = new Date(now().getTime() + config.reservationTtlMinutes * 60_000).toISOString();
    const reservationId = await db.prepare(`INSERT INTO rescuerelay_reservations (donation_id, organization_id, quantity, status, expires_at, event_id, created_at, updated_at) VALUES (?,?,?,'reserved',?,?,?,?)`)
      .insert(i.donationId, i.organizationId, i.quantity, expires, i.eventId ?? null, t, t);
    const code = await uniqueCode();
    const pickupId = await db.prepare(`INSERT INTO rescuerelay_pickups (reservation_id, donation_id, organization_id, status, confirmation_code, estimated_pickup_at, pickup_contact, created_at, updated_at)
      VALUES (?,?,?,'awaiting_confirmation',?,?,?,?,?)`).insert(reservationId, i.donationId, i.organizationId, code, i.estimatedPickupAt ?? match.estimated_arrival, i.pickupContact ?? org.contact_name, t, t);

    const outcome = i.quantity < q.available ? 'partial' : 'accepted';
    await db.prepare('UPDATE rescuerelay_donation_matches SET call_status = ?, accepted_quantity = ?, response_reason = NULL, updated_at = ? WHERE id = ?').run(outcome, i.quantity, t, match.id);
    if (!d.first_match_at) await db.prepare('UPDATE rescuerelay_donations SET first_match_at = ? WHERE id = ?').run(t, i.donationId);
    await recomputeStatus(i.donationId);

    await logActivity({ donationId: i.donationId, type: 'reservation.created', actor: i.actorLabel, simulated: !!d.is_simulated,
      message: `${org.name} reserved ${i.quantity} unit(s). Awaiting restaurant confirmation.`,
      data: { organizationId: i.organizationId, reservationId, quantity: i.quantity, expiresAt: expires, estimatedPickupAt: i.estimatedPickupAt ?? match.estimated_arrival } });
    await notify({ restaurantId: d.restaurant_id }, i.donationId, 'Organization accepted', `${org.name} will take ${i.quantity} unit(s).`);
    return { reservationId, pickupId, confirmationCode: code, outcome, availableAfter: (await quantities(i.donationId)).available };
  });
}

export function confirmReservation(reservationId: number, actorLabel: string): Promise<Row> {
  return tx(async () => {
    const db = getDb();
    const r = await db.prepare('SELECT r.*, d.is_simulated sim FROM rescuerelay_reservations r JOIN rescuerelay_donations d ON d.id = r.donation_id WHERE r.id = ?').get(reservationId) as Row | undefined;
    if (!r) throw notFound('Reservation');
    if (r.status === 'confirmed') return r;
    if (r.status !== 'reserved') throw conflict('RESERVATION_NOT_PENDING', `Reservation is ${r.status}.`);
    const t = nowIso();
    await db.prepare(`UPDATE rescuerelay_reservations SET status='confirmed', expires_at=NULL, updated_at=? WHERE id=?`).run(t, reservationId);
    await db.prepare(`UPDATE rescuerelay_pickups SET status='confirmed', updated_at=? WHERE reservation_id=?`).run(t, reservationId);
    await recomputeStatus(r.donation_id);
    const org = await db.prepare('SELECT name FROM rescuerelay_organizations WHERE id = ?').get(r.organization_id) as Row;
    await logActivity({ donationId: r.donation_id, type: 'reservation.confirmed', actor: actorLabel, simulated: !!r.sim,
      message: `Pickup assignment confirmed for ${org.name}: ${r.quantity} unit(s).`, data: { organizationId: r.organization_id, reservationId, quantity: r.quantity } });
    await notify({ organizationId: r.organization_id }, r.donation_id, 'Pickup confirmed', `Restaurant confirmed your pickup of ${r.quantity} unit(s).`);
    return await db.prepare('SELECT * FROM rescuerelay_reservations WHERE id = ?').get(reservationId) as Row;
  });
}

/** Releases a reservation, reopens the quantity, and triggers reassignment when the donation is still open. */
export async function releaseReservation(reservationId: number, opts: { reason: string; status?: 'released' | 'expired'; actorLabel: string; eventType?: 'reservation.released' | 'reservation.expired' | 'pickup.cancelled' }): Promise<void> {
  await tx(async () => {
    const db = getDb();
    const r = await db.prepare('SELECT r.*, d.is_simulated sim, d.status dstatus FROM rescuerelay_reservations r JOIN rescuerelay_donations d ON d.id = r.donation_id WHERE r.id = ?').get(reservationId) as Row | undefined;
    if (!r) throw notFound('Reservation');
    if (!['reserved', 'confirmed'].includes(r.status)) throw conflict('RESERVATION_NOT_ACTIVE', `Reservation is already ${r.status}.`);
    const t = nowIso();
    const status = opts.status ?? 'released';
    await db.prepare('UPDATE rescuerelay_reservations SET status=?, release_reason=?, updated_at=? WHERE id=?').run(status, opts.reason, t, reservationId);
    await db.prepare(`UPDATE rescuerelay_pickups SET status='cancelled', cancel_reason=?, updated_at=? WHERE reservation_id=?`).run(opts.reason, t, reservationId);
    await db.prepare(`UPDATE rescuerelay_donation_matches SET call_status='declined', response_reason=?, accepted_quantity=NULL, updated_at=? WHERE donation_id=? AND organization_id=?`)
      .run(opts.reason, t, r.donation_id, r.organization_id);
    const org = await db.prepare('SELECT name FROM rescuerelay_organizations WHERE id = ?').get(r.organization_id) as Row;
    await logActivity({ donationId: r.donation_id, type: opts.eventType ?? (status === 'expired' ? 'reservation.expired' : 'reservation.released'), actor: opts.actorLabel, simulated: !!r.sim,
      message: `${org.name}'s reservation of ${r.quantity} unit(s) ${status === 'expired' ? 'expired' : 'was released'}: ${opts.reason}.`,
      data: { organizationId: r.organization_id, reservationId, quantity: r.quantity, reason: opts.reason } });
    const prev = r.dstatus;
    const next = await recomputeStatus(r.donation_id);
    if (['awaiting_match', 'partially_matched'].includes(next) && new Date((await db.prepare('SELECT pickup_deadline p FROM rescuerelay_donations WHERE id=?').get(r.donation_id) as Row).p) > now()) {
      await logActivity({ donationId: r.donation_id, type: 'donation.reopened', actor: 'RescueRelay system', simulated: !!r.sim,
        message: `${r.quantity} unit(s) reopened for matching.`, data: { quantity: r.quantity, previousStatus: prev } });
      await advanceMatching(r.donation_id);
    }
  });
}
