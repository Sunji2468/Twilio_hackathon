import { config } from '../config';
import { getDb, tx } from '../db/connection';
import { conflict, notFound } from '../domain/errors';
import { evaluateOrganizations, type MatchEvaluation, type OrgCandidate } from '../domain/matching';
import { nowIso, now } from './clock';
import { loadOrgCandidates } from './matchingService';
import { quantities } from './quantities';
import type { Row } from './types';

/**
 * Organizations calling in to find food (pull), as the counterpart of the system calling them (push).
 * Both end in the same reservation, so food can never be promised twice.
 *
 * Privacy: an offer carries the restaurant's NAME and a rounded distance, never its street address, contact person or
 * coordinates. Those are released only after a reservation succeeds (see `pickupDetails`).
 */
export interface Offer {
  donationId: number;
  restaurantName: string;
  distanceMiles: number;
  items: { name: string; quantity: number; unit: string; category: string; storageMethod: string; allergenStatus: string; allergens: string[] }[];
  available: number;
  trackingUnit: string;
  windowStartIso: string | null;
  deadlineIso: string;
  specialHandling: string | null;
}

const OPEN = ['awaiting_match', 'partially_matched', 'unmatched'];

/** The organization as a matching candidate, with its own radius as the search radius. Calls consent is not needed to call us. */
async function candidate(orgId: number): Promise<OrgCandidate> {
  const c = (await loadOrgCandidates()).find((o) => o.id === orgId);
  if (!c) throw notFound('Organization');
  return c;
}

const lenient = () => ({ ...config, matching: { ...config.matching, requireCallConsent: false } });

async function evaluateOne(d: Row, items: Row[], org: OrgCandidate, available: number): Promise<MatchEvaluation | undefined> {
  return evaluateOrganizations(
    { lat: d.lat, lon: d.lon, deadline: new Date(d.pickup_deadline), availableQuantity: Math.max(1, available), items: items as never },
    [org], { now: now(), radiusMiles: org.max_radius_miles, config: lenient(), timeZone: config.timezone },
  )[0];
}

/** Open donations this organization is eligible for within its own radius, closest first. */
export async function listOpenOffers(orgId: number): Promise<Offer[]> {
  const db = getDb();
  const org = await candidate(orgId);
  if (org.verification_status !== 'verified') return [];
  const rows = await db.prepare(`SELECT d.*, r.name restaurant_name FROM rescuerelay_donations d JOIN rescuerelay_restaurants r ON r.id = d.restaurant_id
    WHERE d.status IN ('awaiting_match','partially_matched','unmatched') AND d.pickup_deadline > ? ORDER BY d.created_at`).all(nowIso()) as Row[];
  const holding = new Set((await db.prepare(`SELECT donation_id FROM rescuerelay_reservations WHERE organization_id = ? AND status IN ('reserved','confirmed')`).all(orgId)).map((r) => r.donation_id as number));
  const out: Offer[] = [];
  for (const d of rows) {
    if (holding.has(d.id)) continue;
    const q = await quantities(d.id);
    if (q.available <= 0) continue;
    const items = await db.prepare('SELECT * FROM rescuerelay_donation_items WHERE donation_id = ? ORDER BY id').all(d.id) as Row[];
    const ev = await evaluateOne(d, items, org, q.available);
    if (!ev?.eligible) continue;
    out.push({
      donationId: d.id, restaurantName: d.restaurant_name, distanceMiles: Math.round(ev.distanceMiles * 10) / 10,
      items: items.map((i) => ({ name: i.name, quantity: i.quantity, unit: i.unit, category: i.category, storageMethod: i.storage_method, allergenStatus: i.allergen_status, allergens: JSON.parse(i.allergens) })),
      available: q.available, trackingUnit: d.tracking_unit, windowStartIso: d.pickup_window_start ?? null, deadlineIso: d.pickup_deadline, specialHandling: d.special_handling ?? null,
    });
  }
  return out.sort((a, b) => a.distanceMiles - b.distanceMiles || a.donationId - b.donationId);
}

/**
 * Marks the donation as being discussed with this organization, so the system does not also call it about the same
 * food. Creates the match record when the organization found the donation by calling in.
 */
export async function holdForClaim(donationId: number, orgId: number): Promise<void> {
  await tx(async () => {
    const db = getDb();
    const d = await db.prepare('SELECT * FROM rescuerelay_donations WHERE id = ?').get(donationId) as Row | undefined;
    if (!d || !OPEN.includes(d.status) || new Date(d.pickup_deadline) <= now()) throw conflict('DONATION_CLOSED', 'That donation is no longer open.');
    const q = await quantities(donationId);
    if (q.available <= 0) throw conflict('INSUFFICIENT_AVAILABLE', 'All of that food has already been taken.', { available: 0 });
    const org = await candidate(orgId);
    const items = await db.prepare('SELECT category, storage_method, allergen_status FROM rescuerelay_donation_items WHERE donation_id = ?').all(donationId) as Row[];
    const ev = await evaluateOne(d, items, org, q.available);
    if (!ev?.eligible) throw conflict('ORGANIZATION_NOT_ELIGIBLE', 'This organization cannot take that donation.');
    const m = await db.prepare('SELECT id, call_status FROM rescuerelay_donation_matches WHERE donation_id = ? AND organization_id = ?').get(donationId, orgId) as Row | undefined;
    const t = nowIso();
    if (!m) {
      await db.prepare(`INSERT INTO rescuerelay_donation_matches (donation_id, organization_id, eligible, rank, score, score_breakdown, distance_miles, estimated_arrival, exclusion_codes, explanation, call_status, search_radius_miles, created_at, updated_at)
        VALUES (?,?,1,NULL,?,?,?,?,'[]',?, 'answered', ?, ?, ?)`).run(donationId, orgId, ev.score, ev.breakdown ? JSON.stringify(ev.breakdown) : null, ev.distanceMiles, ev.estimatedArrival, `Found by the organization calling in. ${ev.explanation}`, org.max_radius_miles, t, t);
      return;
    }
    if (m.call_status === 'calling') throw conflict('CALL_IN_PROGRESS', 'The system is calling this organization about that donation right now.');
    if (!['accepted', 'partial'].includes(m.call_status)) {
      await db.prepare(`UPDATE rescuerelay_donation_matches SET eligible = 1, call_status = 'answered', updated_at = ? WHERE id = ?`).run(t, m.id);
    }
  });
}

/** Puts a donation back in the queue if the organization walked away without taking it. */
export async function releaseClaimHold(donationId: number, orgId: number): Promise<void> {
  await tx(async () => {
    const db = getDb();
    const active = await db.prepare(`SELECT 1 FROM rescuerelay_reservations WHERE donation_id = ? AND organization_id = ? AND status IN ('reserved','confirmed')`).get(donationId, orgId);
    if (active) return;
    await db.prepare(`UPDATE rescuerelay_donation_matches SET call_status = 'not_called', updated_at = ? WHERE donation_id = ? AND organization_id = ? AND call_status = 'answered'`).run(nowIso(), donationId, orgId);
  });
}

export interface PickupDetails { restaurantName: string; address: string; contactName: string; instructions: string | null }
/** The street address and contact, released only after a successful reservation. */
export async function pickupDetails(donationId: number): Promise<PickupDetails> {
  const r = await getDb().prepare(`SELECT d.pickup_address, d.contact_name, d.pickup_instructions, r.name FROM rescuerelay_donations d JOIN rescuerelay_restaurants r ON r.id = d.restaurant_id WHERE d.id = ?`).get(donationId) as Row | undefined;
  if (!r) throw notFound('Donation');
  return { restaurantName: r.name, address: r.pickup_address, contactName: r.contact_name, instructions: r.pickup_instructions ?? null };
}
