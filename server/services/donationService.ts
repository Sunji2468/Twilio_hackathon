import { getDb, tx } from '../db/connection';
import { badRequest, conflict, notFound } from '../domain/errors';
import { evaluateDonorRules } from '../domain/policy';
import { formatLocalTime } from '../domain/availability';
import { config } from '../config';
import { PORTION_UNITS } from '../../shared/domain';
import type { DonationInput } from '../schemas';
import { logActivity, notify } from './activity';
import { now, nowIso } from './clock';
import { runMatching } from './matchingService';
import { quantities } from './quantities';
import { releaseReservation } from './reservationService';
import type { Row } from './types';

export interface CreateCtx {
  source: 'manual' | 'voice' | 'voice_simulated' | 'seed';
  eventId?: string | null; callId?: number | null; simulated?: boolean; actorLabel: string;
}

const itemUnits = (i: DonationInput['items'][number]) => Math.round(i.servings ?? i.quantity);

export function createDonation(input: DonationInput, ctx: CreateCtx): Promise<number> {
  return tx(async () => {
    const db = getDb();
    const rest = await db.prepare('SELECT * FROM rescuerelay_restaurants WHERE id = ?').get(input.restaurantId) as Row | undefined;
    if (!rest) throw notFound('Restaurant');
    if (rest.verification_status !== 'verified') throw conflict('ACCOUNT_NOT_APPROVED', 'This restaurant account has not been approved yet.');
    const deadline = new Date(input.pickupDeadline);
    if (deadline <= now()) throw badRequest('DEADLINE_PASSED', 'The pickup deadline must be in the future.');
    const windowStart = input.pickupWindowStart ? new Date(input.pickupWindowStart) : null;
    if (windowStart && windowStart >= deadline) throw badRequest('INVALID_WINDOW', 'The pickup window must start before the deadline.');

    const findings = evaluateDonorRules({
      now: now(), pickupDeadline: deadline,
      items: input.items.map((i) => ({ name: i.name, unit: i.unit, servings: i.servings ?? null, storage_method: i.storageMethod,
        allergen_status: i.allergenStatus, prepared_at: i.preparedAt ?? null, handling_history: i.handlingHistory ?? null })),
    });
    const review = findings.filter((f) => f.severity === 'review').map((f) => f.message);
    const warnings = findings.filter((f) => f.severity === 'warn').map((f) => f.message);
    const total = input.items.reduce((s, i) => s + itemUnits(i), 0);
    const allMeals = input.items.every((i) => i.servings != null || PORTION_UNITS.includes(i.unit));
    const t = nowIso();
    const status = review.length ? 'needs_review' : 'awaiting_match';
    const simulated = ctx.simulated || ctx.source === 'voice_simulated';

    const id = await db.prepare(`INSERT INTO rescuerelay_donations (restaurant_id, contact_name, contact_phone, pickup_address, lat, lon, source, source_event_id, call_id, status,
      tracking_unit, total_quantity, pickup_window_start, pickup_deadline, special_handling, pickup_instructions, notes, review_reasons, warnings, is_simulated, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).insert(
      rest.id, input.contactName, input.contactPhone, input.pickupAddress, rest.lat, rest.lon, ctx.source, ctx.eventId ?? null, ctx.callId ?? null, status,
      allMeals ? 'meals' : 'units', total, windowStart ? windowStart.toISOString() : null, deadline.toISOString(), input.specialHandling ?? null, input.pickupInstructions ?? null, input.notes ?? null,
      JSON.stringify(review), JSON.stringify(warnings), simulated ? 1 : 0, t, t);
    await db.prepare('UPDATE rescuerelay_donations SET ref = ?, is_sandbox = ? WHERE id = ?').run(`RR-${1000 + id}`, rest.is_sandbox ? 1 : 0, id);

    const insItem = db.prepare(`INSERT INTO rescuerelay_donation_items (donation_id, name, description, category, quantity, unit, servings, packaging, prepared_at, storage_method,
      handling_history, allergen_status, allergens) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    for (const i of input.items) {
      await insItem.run(id, i.name, i.description ?? null, i.category, i.quantity, i.unit, i.servings ?? null, i.packaging, i.preparedAt ?? null, i.storageMethod,
        i.handlingHistory ?? null, i.allergenStatus, JSON.stringify(i.allergenStatus === 'listed' ? i.allergens : []));
    }

    if (ctx.callId) {
      await db.prepare('UPDATE rescuerelay_voice_calls SET donation_id = ? WHERE id = ?').run(id, ctx.callId);
      await db.prepare(`UPDATE rescuerelay_activity_logs SET donation_id = ? WHERE donation_id IS NULL AND type = 'call.inbound_received' AND (data::jsonb ->> 'callId') = ?`).run(id, String(ctx.callId));
    }
    await logActivity({ donationId: id, type: 'donation.created', actor: ctx.actorLabel, simulated,
      message: `Donation information collected: ${total} ${allMeals ? 'meals' : 'units'} registered for pickup before ${formatLocalTime(deadline, config.timezone)}.`,
      data: { source: ctx.source, totalQuantity: total, itemCount: input.items.length, warnings: warnings.length } });
    await notify({ restaurantId: rest.id }, id, 'Donation received', `RR-${1000 + id} registered with ${total} ${allMeals ? 'meals' : 'units'}.`);

    if (review.length) {
      await logActivity({ donationId: id, type: 'donation.needs_review', actor: 'RescueRelay rules', simulated,
        message: `Manual review required before recipients are contacted: ${review.join(' ')}`, data: { reasons: review } });
    } else {
      await runMatching(id);
    }
    return id;
  });
}

/** Operator approves a donation held for review. Recorded in the audit history. */
export async function approveReview(donationId: number, actorLabel: string, note?: string): Promise<void> {
  await tx(async () => {
    const db = getDb();
    const d = await db.prepare('SELECT * FROM rescuerelay_donations WHERE id = ?').get(donationId) as Row | undefined;
    if (!d) throw notFound('Donation');
    if (d.status !== 'needs_review') throw conflict('NOT_IN_REVIEW', 'This donation is not awaiting review.');
    await db.prepare(`UPDATE rescuerelay_donations SET status='awaiting_match', updated_at=? WHERE id=?`).run(nowIso(), donationId);
    await logActivity({ donationId, type: 'donation.review_approved', actor: actorLabel, simulated: !!d.is_simulated,
      message: `Operator approved the donation for matching.${note ? ' Note: ' + note : ''} Approval does not certify the food as safe.`, data: { note: note ?? null } });
    await runMatching(donationId);
  });
}

export async function cancelDonation(donationId: number, reason: string, actorLabel: string): Promise<void> {
  await tx(async () => {
    const db = getDb();
    const d = await db.prepare('SELECT * FROM rescuerelay_donations WHERE id = ?').get(donationId) as Row | undefined;
    if (!d) throw notFound('Donation');
    if (['completed', 'partially_completed', 'expired', 'cancelled'].includes(d.status)) throw conflict('ALREADY_CLOSED', `Donation is already ${d.status}.`);
    const active = await db.prepare(`SELECT id FROM rescuerelay_reservations WHERE donation_id = ? AND status IN ('reserved','confirmed')`).all(donationId) as Row[];
    await db.prepare(`UPDATE rescuerelay_donations SET status='cancelled', cancel_reason=?, updated_at=? WHERE id=?`).run(reason, nowIso(), donationId);
    for (const r of active) await releaseReservation(r.id, { reason: `Donation cancelled: ${reason}`, actorLabel, eventType: 'reservation.released' });
    await logActivity({ donationId, type: 'donation.cancelled', actor: actorLabel, simulated: !!d.is_simulated, message: `Donation cancelled: ${reason}`, data: { reason } });
  });
}

/** Operator-triggered re-run, optionally forcing a wider radius. */
export async function rematchDonation(donationId: number, actorLabel: string, expand: boolean) {
  const d = await getDb().prepare('SELECT * FROM rescuerelay_donations WHERE id = ?').get(donationId) as Row | undefined;
  if (!d) throw notFound('Donation');
  if (!['awaiting_match', 'partially_matched', 'unmatched'].includes(d.status)) throw conflict('NOT_MATCHABLE', `A donation that is ${d.status} cannot be re-matched.`);
  if (new Date(d.pickup_deadline) <= now()) throw conflict('DONATION_EXPIRED', 'The pickup deadline has passed.');
  if (d.status === 'unmatched') await getDb().prepare(`UPDATE rescuerelay_donations SET status='awaiting_match' WHERE id=?`).run(donationId);
  return runMatching(donationId, { expandFromCurrent: expand, actor: actorLabel });
}

export interface DonationEdit {
  contactName?: string; contactPhone?: string; pickupInstructions?: string | null; specialHandling?: string | null;
  pickupWindowStart?: string | null; pickupDeadline?: string;
}
const EDITABLE = ['needs_review', 'awaiting_match', 'partially_matched', 'matched', 'unmatched'];
/** The restaurant (or an administrator) changes pickup details of a donation that is still open. Everything is audited. */
export async function updateDonation(donationId: number, edit: DonationEdit, actorLabel: string): Promise<void> {
  let rematch = false;
  await tx(async () => {
    const db = getDb();
    const d = await db.prepare('SELECT * FROM rescuerelay_donations WHERE id = ?').get(donationId) as Row | undefined;
    if (!d) throw notFound('Donation');
    if (!EDITABLE.includes(d.status)) throw conflict('NOT_EDITABLE', `A donation that is ${d.status} can no longer be changed.`);
    const deadline = edit.pickupDeadline ?? d.pickup_deadline;
    const windowStart = edit.pickupWindowStart === undefined ? d.pickup_window_start : edit.pickupWindowStart;
    if (new Date(deadline) <= now()) throw badRequest('DEADLINE_PAST', 'The pickup deadline must be in the future.');
    if (windowStart && new Date(windowStart) >= new Date(deadline)) throw badRequest('WINDOW_AFTER_DEADLINE', 'The earliest pickup must be before the deadline.');
    if (edit.pickupDeadline && edit.pickupDeadline !== d.pickup_deadline) {
      const late = await db.prepare(`SELECT 1 FROM rescuerelay_pickups p JOIN rescuerelay_reservations r ON r.id = p.reservation_id
        WHERE p.donation_id = ? AND r.status IN ('reserved','confirmed') AND p.status NOT IN ('cancelled','completed') AND p.estimated_pickup_at IS NOT NULL AND p.estimated_pickup_at > ?`).get(donationId, deadline);
      if (late) throw conflict('DEADLINE_BEFORE_PICKUP', 'An organization has promised to arrive after that time. Cancel its pickup first or choose a later deadline.');
      rematch = ['awaiting_match', 'partially_matched', 'unmatched'].includes(d.status);
    }
    const next = {
      contact_name: edit.contactName ?? d.contact_name, contact_phone: edit.contactPhone ?? d.contact_phone,
      pickup_instructions: edit.pickupInstructions === undefined ? d.pickup_instructions : edit.pickupInstructions,
      special_handling: edit.specialHandling === undefined ? d.special_handling : edit.specialHandling,
    };
    await db.prepare('UPDATE rescuerelay_donations SET contact_name=?, contact_phone=?, pickup_instructions=?, special_handling=?, pickup_window_start=?, pickup_deadline=?, updated_at=? WHERE id=?')
      .run(next.contact_name, next.contact_phone, next.pickup_instructions ?? null, next.special_handling ?? null, windowStart ?? null, deadline, nowIso(), donationId);
    const changed = Object.keys(edit).filter((k) => (edit as Record<string, unknown>)[k] !== undefined);
    await logActivity({ donationId, type: 'donation.edited', actor: actorLabel, simulated: !!d.is_simulated, message: `Donation details changed: ${changed.join(', ')}.`, data: { fields: changed } });
  });
  if (rematch) await rematchDonation(donationId, actorLabel, false).catch(() => undefined); // organizations are re-evaluated against the new deadline
}
export { quantities };
