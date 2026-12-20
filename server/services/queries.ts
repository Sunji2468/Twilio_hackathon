import { getDb } from '../db/connection';
import { notFound } from '../domain/errors';
import { callToDto } from './callService';
import { rowToEvent } from './activity';
import { quantities } from './quantities';
import { now } from './clock';
import type { Row } from './types';

export interface Viewer { role: 'restaurant' | 'organization' | 'admin' | 'public'; restaurantId?: number | null; organizationId?: number | null }

export const maskPhone = (p: string) => p.replace(/\d(?=\d{2})/g, '•');

export async function donationSummary(d: Row): Promise<Row> {
  const q = await quantities(d.id);
  const db = getDb();
  const items = await db.prepare('SELECT name, category, quantity, unit FROM rescuerelay_donation_items WHERE donation_id = ?').all(d.id) as Row[];
  const rest = await db.prepare('SELECT name FROM rescuerelay_restaurants WHERE id = ?').get(d.restaurant_id) as Row;
  const contacted = (await db.prepare(`SELECT COUNT(*) c FROM rescuerelay_donation_matches WHERE donation_id = ? AND call_status != 'not_called'`).get(d.id) as Row).c;
  return {
    id: d.id, ref: d.ref, restaurantId: d.restaurant_id, restaurantName: rest.name, status: d.status, source: d.source, simulated: !!d.is_simulated,
    trackingUnit: d.tracking_unit, quantities: q, pickupWindowStart: d.pickup_window_start ?? null, pickupDeadline: d.pickup_deadline, createdAt: d.created_at, completedAt: d.completed_at,
    items: items.map((i) => ({ name: i.name, category: i.category, quantity: i.quantity, unit: i.unit })),
    unmatchedReason: d.unmatched_reason, cancelReason: d.cancel_reason, reviewReasons: JSON.parse(d.review_reasons), warnings: JSON.parse(d.warnings), organizationsContacted: contacted,
  };
}

export async function listDonations(viewer: Viewer, filter: { status?: string; restaurantId?: number } = {}): Promise<Row[]> {
  const where: string[] = []; const args: unknown[] = [];
  if (viewer.role === 'restaurant') { where.push('d.restaurant_id = ?'); args.push(viewer.restaurantId); }
  else if (filter.restaurantId) { where.push('d.restaurant_id = ?'); args.push(filter.restaurantId); }
  if (viewer.role === 'organization') { where.push('EXISTS (SELECT 1 FROM rescuerelay_donation_matches m WHERE m.donation_id = d.id AND m.organization_id = ? AND m.eligible = 1)'); args.push(viewer.organizationId); }
  if (filter.status) { where.push('d.status = ?'); args.push(filter.status); }
  const rows = await getDb().prepare(`SELECT d.* FROM rescuerelay_donations d ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY d.created_at DESC, d.id DESC`).all(...args) as Row[];
  return Promise.all(rows.map((r) => donationSummary(r)));
}

export async function donationDetail(id: number, viewer: Viewer): Promise<Row> {
  const db = getDb();
  const d = await db.prepare('SELECT * FROM rescuerelay_donations WHERE id = ?').get(id) as Row | undefined;
  if (!d) throw notFound('Donation');
  const rest = await db.prepare('SELECT * FROM rescuerelay_restaurants WHERE id = ?').get(d.restaurant_id) as Row;
  const items = (await db.prepare('SELECT * FROM rescuerelay_donation_items WHERE donation_id = ? ORDER BY id').all(id) as Row[]).map((i) => ({
    id: i.id, name: i.name, description: i.description, category: i.category, quantity: i.quantity, unit: i.unit, servings: i.servings, packaging: i.packaging,
    preparedAt: i.prepared_at, storageMethod: i.storage_method, handlingHistory: i.handling_history, allergenStatus: i.allergen_status, allergens: JSON.parse(i.allergens),
  }));
  const matchRows = await db.prepare(`SELECT m.*, o.name, o.org_type, o.lat olat, o.lon olon, o.after_hours FROM rescuerelay_donation_matches m JOIN rescuerelay_organizations o ON o.id = m.organization_id
    WHERE m.donation_id = ? ORDER BY m.distance_miles`).all(id) as Row[];
  const resRows = await db.prepare(`SELECT r.*, p.id pickup_id, p.status pickup_status, p.confirmation_code, p.estimated_pickup_at, p.pickup_contact, p.cancel_reason, p.handover_confirmed_at, o.name org_name, o.contact_consent
    FROM rescuerelay_reservations r JOIN rescuerelay_pickups p ON p.reservation_id = r.id JOIN rescuerelay_organizations o ON o.id = r.organization_id WHERE r.donation_id = ? ORDER BY r.id`).all(id) as Row[];
  const isAdmin = viewer.role === 'admin';
  const isOwner = viewer.role === 'restaurant' && viewer.restaurantId === d.restaurant_id;

  // Letters follow distance order (A = nearest) so the UI can label organizations consistently.
  const matches = matchRows.map((m, idx) => ({
    organizationId: m.organization_id, label: String.fromCharCode(65 + idx), name: m.name, orgType: m.org_type, lat: m.olat, lon: m.olon,
    distanceMiles: Math.round(m.distance_miles * 10) / 10, eligible: !!m.eligible, rank: m.rank, score: m.score,
    scoreBreakdown: m.score_breakdown ? JSON.parse(m.score_breakdown) : null, exclusionCodes: JSON.parse(m.exclusion_codes), explanation: m.explanation,
    estimatedArrival: m.estimated_arrival, callStatus: m.call_status, responseReason: m.response_reason, acceptedQuantity: m.accepted_quantity, lastCallId: m.last_call_id,
    searchRadiusMiles: m.search_radius_miles,
  })).filter((m) => viewer.role !== 'organization' || m.organizationId === viewer.organizationId);

  const reservations = resRows
    .filter((r) => viewer.role !== 'organization' || r.organization_id === viewer.organizationId)
    .map((r) => {
      const seeCode = isAdmin || isOwner || (viewer.role === 'organization' && viewer.organizationId === r.organization_id);
      return {
        reservationId: r.id, organizationId: r.organization_id, organizationName: r.org_name, quantity: r.quantity, collectedQuantity: r.collected_quantity,
        status: r.status, expiresAt: r.expires_at, releaseReason: r.release_reason, pickupId: r.pickup_id, pickupStatus: r.pickup_status,
        confirmationCode: seeCode ? r.confirmation_code : null, estimatedPickupAt: r.estimated_pickup_at, pickupContact: r.pickup_contact,
        cancelReason: r.cancel_reason, handoverConfirmedAt: r.handover_confirmed_at, contactConsent: !!r.contact_consent,
      };
    });

  const seePhone = isAdmin || isOwner || (viewer.role === 'organization' && reservations.some((r) => ['confirmed', 'collected'].includes(r.status) && r.organizationId === viewer.organizationId));
  const calls = (await db.prepare('SELECT * FROM rescuerelay_voice_calls WHERE donation_id = ? ORDER BY id').all(id) as Row[])
    .filter((c) => viewer.role !== 'organization' || c.organization_id === viewer.organizationId).map((c) => callToDto(c, isAdmin));
  const activity = (await db.prepare('SELECT * FROM rescuerelay_activity_logs WHERE donation_id = ? ORDER BY id').all(id) as Row[]).map(rowToEvent);

  return {
    ...await donationSummary(d),
    restaurant: { id: rest.id, name: rest.name, address: seePhone || viewer.role !== 'organization' ? d.pickup_address : 'Shared after pickup is confirmed',
      lat: rest.lat, lon: rest.lon, contactName: d.contact_name, phone: seePhone ? d.contact_phone : maskPhone(d.contact_phone) },
    items, matches, reservations, calls, activity,
    pickupInstructions: d.pickup_instructions, specialHandling: d.special_handling, notes: d.notes, searchRadiusMiles: d.search_radius_miles,
    firstMatchAt: d.first_match_at, now: now().toISOString(), distanceNote: 'All distances are straight-line (Haversine) estimates on simulated coordinates, not driving distances.',
  };
}

export async function listCalls(viewer: Viewer, filter: { donationId?: number; limit?: number } = {}): Promise<Row[]> {
  const where: string[] = []; const args: unknown[] = [];
  if (filter.donationId) { where.push('c.donation_id = ?'); args.push(filter.donationId); }
  if (viewer.role === 'restaurant') { where.push('(c.restaurant_id = ? OR d.restaurant_id = ?)'); args.push(viewer.restaurantId, viewer.restaurantId); }
  if (viewer.role === 'organization') { where.push('c.organization_id = ?'); args.push(viewer.organizationId); }
  return (await getDb().prepare(`SELECT c.*, d.ref donation_ref FROM rescuerelay_voice_calls c LEFT JOIN rescuerelay_donations d ON d.id = c.donation_id ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY c.id DESC LIMIT ?`).all(...args, filter.limit ?? 200) as Row[]).map((c) => ({ ...callToDto(c, viewer.role === 'admin'), donationRef: c.donation_ref }));
}

/** Activity without a donation that every signed-in viewer receives (the UI uses these to refresh the demo clock). */
export const SYSTEM_EVENT_TYPES = ['clock.changed', 'system.reset'] as const;
export async function listActivity(viewer: Viewer, filter: { donationId?: number; limit?: number; sinceId?: number } = {}): Promise<Row[]> {
  const where: string[] = ['1=1']; const args: unknown[] = [];
  if (filter.donationId) { where.push('a.donation_id = ?'); args.push(filter.donationId); }
  if (filter.sinceId) { where.push('a.id > ?'); args.push(filter.sinceId); }
  // Entries without a donation: system events for everyone; otherwise only the party they name (for example an inbound call).
  const sys = `a.type IN (${SYSTEM_EVENT_TYPES.map((t) => `'${t}'`).join(',')})`;
  if (viewer.role === 'restaurant') { where.push(`(d.restaurant_id = ? OR (a.donation_id IS NULL AND (${sys} OR (a.data::jsonb ->> 'restaurantId') = CAST(? AS text))))`); args.push(viewer.restaurantId, viewer.restaurantId); }
  if (viewer.role === 'organization') { where.push(`((a.donation_id IS NULL AND (${sys} OR (a.data::jsonb ->> 'organizationId') = CAST(? AS text))) OR (a.donation_id IS NOT NULL AND EXISTS (SELECT 1 FROM rescuerelay_donation_matches m WHERE m.donation_id = a.donation_id AND m.organization_id = ?)))`); args.push(viewer.organizationId, viewer.organizationId); }
  return (await getDb().prepare(`SELECT a.*, d.ref donation_ref FROM rescuerelay_activity_logs a LEFT JOIN rescuerelay_donations d ON d.id = a.donation_id WHERE ${where.join(' AND ')} ORDER BY a.id DESC LIMIT ?`)
    .all(...args, filter.limit ?? 50) as Row[]).map((r) => ({ ...rowToEvent(r), donationRef: r.donation_ref }));
}

/**
 * What one viewer may receive from the live event stream (same rules as listActivity).
 * Anonymous viewers get only the event id, type and time, so public pages can refresh aggregate numbers
 * without seeing any donation, organization or message details.
 */
export async function eventForViewer<E extends { id: number; type: string; at: string; donationId: number | null; data?: unknown }>(viewer: Viewer, ev: E): Promise<E | Pick<E, 'id' | 'type' | 'at'> | null> {
  if (viewer.role === 'admin') return ev;
  if (viewer.role === 'public') return { id: ev.id, type: ev.type, at: ev.at };
  if (ev.donationId == null) {
    const d = (ev.data ?? {}) as { restaurantId?: number | null; organizationId?: number | null };
    if ((SYSTEM_EVENT_TYPES as readonly string[]).includes(ev.type)) return ev;
    if (viewer.role === 'restaurant') return d.restaurantId != null && d.restaurantId === viewer.restaurantId ? ev : null;
    return d.organizationId != null && d.organizationId === viewer.organizationId ? ev : null;
  }
  const db = getDb();
  if (viewer.role === 'restaurant') return (await db.prepare('SELECT 1 FROM rescuerelay_donations WHERE id = ? AND restaurant_id = ?').get(ev.donationId, viewer.restaurantId)) ? ev : null;
  return (await db.prepare('SELECT 1 FROM rescuerelay_donation_matches WHERE donation_id = ? AND organization_id = ?').get(ev.donationId, viewer.organizationId)) ? ev : null;
}

export async function listNotifications(viewer: Viewer): Promise<Row[]> {
  const where = viewer.role === 'restaurant' ? 'restaurant_id = ?' : viewer.role === 'organization' ? 'organization_id = ?' : '1=1';
  const args = viewer.role === 'restaurant' ? [viewer.restaurantId] : viewer.role === 'organization' ? [viewer.organizationId] : [];
  return await getDb().prepare(`SELECT * FROM rescuerelay_notifications WHERE ${where} ORDER BY id DESC LIMIT 30`).all(...args) as Row[];
}

/** Organization dashboard buckets. */
export async function organizationDashboard(orgId: number): Promise<Row> {
  const db = getDb();
  const incoming = await db.prepare(`SELECT d.*, m.call_status, m.estimated_arrival, m.distance_miles, m.explanation, m.score, m.rank FROM rescuerelay_donation_matches m JOIN rescuerelay_donations d ON d.id = m.donation_id
    WHERE m.organization_id = ? AND m.eligible = 1 AND d.status IN ('awaiting_match','partially_matched','unmatched') AND m.call_status IN ('calling','answered','callback_requested','not_called')
    ORDER BY (m.call_status = 'not_called'), d.pickup_deadline`).all(orgId) as Row[];
  const shape = async (r: Row) => ({ ...await donationSummary(r), callStatus: r.call_status, estimatedArrival: r.estimated_arrival, distanceMiles: Math.round(r.distance_miles * 10) / 10, explanation: r.explanation, score: r.score });
  const pickups = await db.prepare(`SELECT p.*, r.quantity, r.collected_quantity, r.expires_at, d.ref, d.pickup_deadline, d.pickup_instructions, d.pickup_address, d.is_simulated, rest.name restaurant_name
    FROM rescuerelay_pickups p JOIN rescuerelay_reservations r ON r.id = p.reservation_id JOIN rescuerelay_donations d ON d.id = p.donation_id JOIN rescuerelay_restaurants rest ON rest.id = d.restaurant_id
    WHERE p.organization_id = ? ORDER BY p.id DESC`).all(orgId) as Row[];
  const pk = (p: Row) => ({ pickupId: p.id, donationId: p.donation_id, donationRef: p.ref, restaurantName: p.restaurant_name, quantity: p.quantity, collectedQuantity: p.collected_quantity, status: p.status,
    confirmationCode: p.confirmation_code, estimatedPickupAt: p.estimated_pickup_at, pickupContact: p.pickup_contact, pickupDeadline: p.pickup_deadline, expiresAt: p.expires_at,
    pickupAddress: ['awaiting_confirmation', 'cancelled'].includes(p.status) ? 'Shared after restaurant confirms' : p.pickup_address,
    pickupInstructions: ['awaiting_confirmation', 'cancelled'].includes(p.status) ? null : p.pickup_instructions, simulated: !!p.is_simulated, cancelReason: p.cancel_reason, updatedAt: p.updated_at });
  return {
    incoming: await Promise.all(incoming.filter((r) => r.call_status !== 'not_called').map((r) => shape(r))),
    opportunities: await Promise.all(incoming.filter((r) => r.call_status === 'not_called').map((r) => shape(r))),
    accepted: pickups.filter((p) => p.status === 'awaiting_confirmation').map(pk),
    upcoming: pickups.filter((p) => ['confirmed', 'preparing', 'en_route', 'arrived', 'food_collected'].includes(p.status)).map(pk),
    completed: pickups.filter((p) => p.status === 'completed').map(pk),
    history: pickups.map(pk),
  };
}

export async function restaurantsList(): Promise<Row[]> {
  return (await getDb().prepare('SELECT * FROM rescuerelay_restaurants ORDER BY name').all() as Row[]).map((r) => ({ id: r.id, name: r.name, address: r.address, contactName: r.contact_name, phone: maskPhone(r.phone), active: !!r.active, lat: r.lat, lon: r.lon }));
}
export async function restaurantFull(id: number): Promise<Row> {
  const r = await getDb().prepare('SELECT * FROM rescuerelay_restaurants WHERE id = ?').get(id) as Row | undefined;
  if (!r) throw notFound('Restaurant');
  return { id: r.id, name: r.name, address: r.address, contactName: r.contact_name, phone: r.phone, email: r.email, lat: r.lat, lon: r.lon };
}
