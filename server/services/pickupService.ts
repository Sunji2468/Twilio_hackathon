import { getDb, tx } from '../db/connection';
import { conflict, forbidden, notFound, badRequest } from '../domain/errors';
import { PICKUP_STATUS_LABELS, type PickupStatus } from '../../shared/domain';
import { logActivity, notify } from './activity';
import { now, nowIso } from './clock';
import { quantities, recomputeStatus } from './quantities';
import { releaseReservation, confirmReservation } from './reservationService';
import { advanceMatching } from './matchingService';
import type { Actor, Row } from './types';

/** Recipient-controlled steps. Confirmation and handover belong to the restaurant. */
const NEXT: Record<string, PickupStatus[]> = {
  confirmed: ['preparing', 'en_route'],
  preparing: ['en_route'],
  en_route: ['arrived'],
  arrived: ['food_collected'],
};

async function loadPickup(id: number): Promise<Row> {
  const p = await getDb().prepare(`SELECT p.*, r.quantity, r.status rstatus, d.restaurant_id, d.is_simulated sim, d.pickup_deadline, o.name org_name
    FROM rescuerelay_pickups p JOIN rescuerelay_reservations r ON r.id = p.reservation_id JOIN rescuerelay_donations d ON d.id = p.donation_id JOIN rescuerelay_organizations o ON o.id = p.organization_id WHERE p.id = ?`).get(id) as Row | undefined;
  if (!p) throw notFound('Pickup');
  return p;
}

const ownsAsOrg = (a: Actor, p: Row) => a.role === 'admin' || a.role === 'system' || a.role === 'voice_agent' || (a.role === 'organization' && a.organizationId === p.organization_id);
const ownsAsRestaurant = (a: Actor, p: Row) => a.role === 'admin' || a.role === 'system' || a.role === 'voice_agent' || (a.role === 'restaurant' && a.restaurantId === p.restaurant_id);

/** Restaurant confirms the accepted pickup. */
export async function confirmPickup(pickupId: number, actor: Actor): Promise<Row> {
  const p = await loadPickup(pickupId);
  if (!ownsAsRestaurant(actor, p)) throw forbidden('Only the donating restaurant can confirm this pickup.');
  await confirmReservation(p.reservation_id, actor.label);
  return loadPickup(pickupId);
}

/** Recipient progress update (preparing, en route, arrived, food collected). */
export function updatePickupStatus(pickupId: number, status: PickupStatus, actor: Actor): Promise<Row> {
  return tx(async () => {
    const p = await loadPickup(pickupId);
    if (!ownsAsOrg(actor, p)) throw forbidden('Only the assigned organization can update this pickup.');
    if (!(NEXT[p.status] ?? []).includes(status)) throw conflict('INVALID_TRANSITION', `Cannot move a pickup from "${PICKUP_STATUS_LABELS[p.status as PickupStatus]}" to "${PICKUP_STATUS_LABELS[status]}".`);
    const t = nowIso();
    await getDb().prepare('UPDATE rescuerelay_pickups SET status=?, updated_at=? WHERE id=?').run(status, t, pickupId);
    await logActivity({ donationId: p.donation_id, type: 'pickup.status_changed', actor: actor.label, simulated: !!p.sim,
      message: `${p.org_name}: ${PICKUP_STATUS_LABELS[status]}.`,
      data: { organizationId: p.organization_id, pickupId, status, locationSource: 'status_event_only' } });
    return loadPickup(pickupId);
  });
}

export function cancelPickup(pickupId: number, reason: string, actor: Actor): Promise<Row> {
  return tx(async () => {
    const p = await loadPickup(pickupId);
    if (!ownsAsOrg(actor, p) && !ownsAsRestaurant(actor, p)) throw forbidden();
    if (!reason.trim()) throw badRequest('REASON_REQUIRED', 'A cancellation reason is required.');
    if (['completed', 'cancelled', 'food_collected'].includes(p.status)) throw conflict('INVALID_TRANSITION', `Pickup is already ${PICKUP_STATUS_LABELS[p.status as PickupStatus]}.`);
    await releaseReservation(p.reservation_id, { reason: `${actor.label}: ${reason}`, actorLabel: actor.label, eventType: 'pickup.cancelled' });
    return loadPickup(pickupId);
  });
}

/** The assigned organization tells the restaurant when it now expects to arrive. */
export function updatePickupEta(pickupId: number, eta: string, actor: Actor): Promise<Row> {
  return tx(async () => {
    const p = await loadPickup(pickupId);
    if (!ownsAsOrg(actor, p)) throw forbidden('Only the assigned organization can change the arrival time.');
    if (!['awaiting_confirmation', 'confirmed', 'preparing', 'en_route'].includes(p.status)) throw conflict('INVALID_TRANSITION', `The arrival time can no longer be changed (${PICKUP_STATUS_LABELS[p.status as PickupStatus]}).`);
    const d = await getDb().prepare('SELECT pickup_window_start, pickup_deadline FROM rescuerelay_donations WHERE id = ?').get(p.donation_id) as Row;
    if (new Date(eta) > new Date(d.pickup_deadline)) throw badRequest('ARRIVAL_AFTER_DEADLINE', 'That is after the pickup deadline. Choose an earlier time, or cancel the pickup.');
    if (d.pickup_window_start && new Date(eta) < new Date(d.pickup_window_start)) throw badRequest('ARRIVAL_BEFORE_WINDOW', 'Collection does not open until later. Choose a later time.');
    await getDb().prepare('UPDATE rescuerelay_pickups SET estimated_pickup_at=?, updated_at=? WHERE id=?').run(eta, nowIso(), pickupId);
    await logActivity({ donationId: p.donation_id, type: 'pickup.eta_changed', actor: actor.label, simulated: !!p.sim, message: `${p.org_name} now expects to arrive at the new time.`, data: { organizationId: p.organization_id, pickupId, estimatedPickupAt: eta } });
    return loadPickup(pickupId);
  });
}
/** Restaurant confirms the handover. Only this step records food as rescued. */
export function confirmHandover(pickupId: number, input: { code?: string; collectedQuantity?: number }, actor: Actor): Promise<Row> {
  return tx(async () => {
    const db = getDb();
    const p = await loadPickup(pickupId);
    if (!ownsAsRestaurant(actor, p)) throw forbidden('Only the donating restaurant can confirm handover.');
    if (!['arrived', 'food_collected'].includes(p.status)) throw conflict('NOT_READY_FOR_HANDOVER', 'The recipient must have arrived before handover can be confirmed.');
    if (actor.role !== 'admin' && actor.role !== 'system' && (input.code ?? '').trim().toUpperCase() !== p.confirmation_code) throw badRequest('INVALID_CODE', 'The pickup confirmation code does not match.');
    const qty = input.collectedQuantity ?? p.quantity;
    if (!Number.isInteger(qty) || qty < 1 || qty > p.quantity) throw badRequest('INVALID_QUANTITY', `Collected quantity must be between 1 and ${p.quantity}.`);
    const t = nowIso();
    await db.prepare(`UPDATE rescuerelay_reservations SET status='collected', collected_quantity=?, quantity=?, updated_at=? WHERE id=?`).run(qty, qty, t, p.reservation_id);
    await db.prepare(`UPDATE rescuerelay_pickups SET status='completed', handover_confirmed_at=?, updated_at=? WHERE id=?`).run(t, t, pickupId);
    await logActivity({ donationId: p.donation_id, type: 'pickup.handover_completed', actor: actor.label, simulated: !!p.sim,
      message: `Handover completed: ${p.org_name} collected ${qty} unit(s).`,
      data: { organizationId: p.organization_id, pickupId, collectedQuantity: qty, reservedQuantity: p.quantity } });
    await notify({ organizationId: p.organization_id }, p.donation_id, 'Handover recorded', `${qty} unit(s) recorded as collected.`);
    const status = await recomputeStatus(p.donation_id);
    if (['awaiting_match', 'partially_matched'].includes(status) && qty < p.quantity && new Date(p.pickup_deadline) > now()) {
      await logActivity({ donationId: p.donation_id, type: 'donation.reopened', actor: 'RescueRelay system', simulated: !!p.sim,
        message: `${p.quantity - qty} unit(s) were not collected and reopened for matching.`, data: { quantity: p.quantity - qty } });
      await advanceMatching(p.donation_id);
    }
    return loadPickup(pickupId);
  });
}

/** Simulated contact action. No call or SMS is sent. Requires confirmed pickup and recipient consent. */
export async function simulateContactRecipient(pickupId: number, actor: Actor): Promise<{ message: string; simulated: true }> {
  const p = await loadPickup(pickupId);
  if (!ownsAsRestaurant(actor, p)) throw forbidden();
  const org = await getDb().prepare('SELECT name, contact_consent FROM rescuerelay_organizations WHERE id = ?').get(p.organization_id) as Row;
  if (['awaiting_confirmation', 'cancelled'].includes(p.status)) throw conflict('NOT_CONFIRMED', 'Contact is available only after the pickup is confirmed.');
  if (!org.contact_consent) throw conflict('NO_CONSENT', `${org.name} has not consented to direct contact from restaurants.`);
  const message = `Simulated: a contact request was sent to ${org.name}. No real call or message was made.`;
  await logActivity({ donationId: p.donation_id, type: 'contact.simulated', actor: actor.label, simulated: true, message, data: { pickupId, organizationId: p.organization_id } });
  return { message, simulated: true };
}

export async function listPickups(filter: { organizationId?: number; restaurantId?: number; donationId?: number }): Promise<Row[]> {
  const where: string[] = []; const args: number[] = [];
  if (filter.organizationId) { where.push('p.organization_id = ?'); args.push(filter.organizationId); }
  if (filter.restaurantId) { where.push('d.restaurant_id = ?'); args.push(filter.restaurantId); }
  if (filter.donationId) { where.push('p.donation_id = ?'); args.push(filter.donationId); }
  return await getDb().prepare(`SELECT p.*, r.quantity, r.collected_quantity, r.status reservation_status, r.expires_at, d.ref donation_ref, d.pickup_address, d.pickup_instructions,
      d.pickup_deadline, d.is_simulated, rest.name restaurant_name, o.name organization_name, o.contact_consent
    FROM rescuerelay_pickups p JOIN rescuerelay_reservations r ON r.id = p.reservation_id JOIN rescuerelay_donations d ON d.id = p.donation_id
    JOIN rescuerelay_restaurants rest ON rest.id = d.restaurant_id JOIN rescuerelay_organizations o ON o.id = p.organization_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY p.id DESC`).all(...args) as Row[];
}

export { quantities };
