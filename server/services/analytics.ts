import { getDb } from '../db/connection';
import { config } from '../config';
import { localParts } from '../domain/availability';
import { CATEGORY_LABELS, type FoodCategory } from '../../shared/domain';
import { now } from './clock';
import { inRange, localDay, otherUnitLabel, rangeJson, resolveRange, type ImpactRange } from './impactRange';
import type { Row } from './types';

/**
 * Definitions (also shown in the UI):
 * - Rescued quantity: only handovers confirmed by the restaurant (reservations.status = 'collected'). Matched or reserved food is never counted.
 * - Meals rescued: that quantity, for donations tracked in meals/servings/portions. Food measured in kilograms, trays, boxes or mixed
 *   units is never converted to meals; it is reported separately, by unit when the whole donation uses one unit.
 * - Estimated meals: kept for compatibility. It equals the recorded meals (no environmental or nutrition model).
 * - Donations completed: `completed` donations out of all donations created in the period except cancelled ones. A partially
 *   completed donation is never counted as completed; it is reported on its own.
 * - Success rate: donations with at least one confirmed handover / donations that ended as completed, partially completed, expired or unmatched. Cancelled donations are excluded.
 *
 * Range: a donation belongs to the period in which it was created. Every figure below is computed from the donations in the range
 * (their handovers, matches and items), so the numbers always agree with each other. Days are calendar days in the app time zone.
 */
export async function computeAnalytics(restaurantId?: number, rangeInput?: ImpactRange): Promise<Row> {
  const db = getDb(), tz = config.timezone;
  const range = rangeInput ?? resolveRange({ key: 'all' }, now(), tz);
  const rf = restaurantId ? 'AND d.restaurant_id = ?' : '';
  const args = restaurantId ? [restaurantId] : [];
  const allDonations = await db.prepare(`SELECT d.* FROM rescuerelay_donations d WHERE 1=1 ${rf}`).all(...args) as Row[];
  const donations = allDonations.filter((d) => inRange(range, d.created_at));
  const ids = new Set<number>(donations.map((d) => d.id));
  const by = (s: string) => donations.filter((d) => d.status === s).length;
  const completed = by('completed'); const partial = by('partially_completed'); const expired = by('expired'); const unmatched = by('unmatched'); const cancelled = by('cancelled');

  // Confirmed handovers of the donations in range, with the time the restaurant confirmed each one.
  const handovers = (await db.prepare(`SELECT r.donation_id did, d.tracking_unit u, r.collected_quantity q, COALESCE(p.handover_confirmed_at, r.updated_at) at
    FROM rescuerelay_reservations r JOIN rescuerelay_donations d ON d.id = r.donation_id LEFT JOIN rescuerelay_pickups p ON p.reservation_id = r.id
    WHERE r.status = 'collected' ${rf}`).all(...args) as Row[]).filter((h) => ids.has(h.did));
  const sum = (rows: Row[]) => rows.reduce((s, h) => s + (h.q ?? 0), 0);
  const collectedMeals = sum(handovers.filter((h) => h.u === 'meals'));
  const otherHandovers = handovers.filter((h) => h.u !== 'meals');
  const collectedOther = sum(otherHandovers);

  // Food that is not counted as meals, kept in its own unit whenever the donation uses a single unit.
  const items = (await db.prepare(`SELECT i.donation_id did, i.category c, i.unit unit FROM rescuerelay_donation_items i JOIN rescuerelay_donations d ON d.id = i.donation_id WHERE 1=1 ${rf}`).all(...args) as Row[]).filter((i) => ids.has(i.did));
  const unitsOf = new Map<number, string[]>();
  for (const i of items) unitsOf.set(i.did, [...(unitsOf.get(i.did) ?? []), i.unit]);
  const otherByUnit = new Map<string, number>();
  for (const h of otherHandovers) { const label = otherUnitLabel(unitsOf.get(h.did) ?? []); otherByUnit.set(label, (otherByUnit.get(label) ?? 0) + (h.q ?? 0)); }
  const otherQuantities = [...otherByUnit].map(([unit, quantity]) => ({ unit, quantity })).filter((o) => o.quantity > 0).sort((a, b) => b.quantity - a.quantity);

  const avg = (rows: Row[], key: string) => (rows.length ? Math.round((rows.reduce((s, r) => s + r[key], 0) / rows.length) * 10) / 10 : null);
  const matchRows = donations.filter((d) => d.first_match_at).map((d) => ({ m: (new Date(d.first_match_at).getTime() - new Date(d.created_at).getTime()) / 60000 }));
  const pickupRows = (await db.prepare(`SELECT p.donation_id did, d.created_at c, p.handover_confirmed_at h FROM rescuerelay_pickups p JOIN rescuerelay_donations d ON d.id = p.donation_id WHERE p.status='completed' ${rf}`).all(...args) as Row[])
    .filter((r) => ids.has(r.did)).map((r) => ({ m: (new Date(r.h).getTime() - new Date(r.c).getTime()) / 60000 }));

  const catCounts = new Map<string, number>();
  for (const i of items) catCounts.set(i.c, (catCounts.get(i.c) ?? 0) + 1);
  const cats = [...catCounts].map(([c, n]) => ({ c, n })).sort((a, b) => b.n - a.n);
  const hourly = Array.from({ length: 24 }, (_, h) => ({ hour: h, label: `${h % 12 === 0 ? 12 : h % 12}${h < 12 ? 'a' : 'p'}`, donations: 0 }));
  for (const d of donations) hourly[Math.floor(localParts(new Date(d.created_at), tz).minute / 60)].donations++;

  const failures = new Map<string, number>();
  for (const d of donations.filter((x) => ['expired', 'unmatched', 'cancelled'].includes(x.status))) {
    const reason = d.status === 'cancelled' ? `Cancelled: ${d.cancel_reason ?? 'no reason given'}` : d.unmatched_reason ?? 'Deadline passed';
    const key = `${d.status}|${reason}`;
    failures.set(key, (failures.get(key) ?? 0) + 1);
  }

  // Meals rescued per calendar day (app time zone), by when the restaurant confirmed the handover. Only days with a recorded handover appear.
  const perDay = new Map<string, number>();
  for (const h of handovers.filter((x) => x.u === 'meals')) { const day = localDay(new Date(h.at), tz); perDay.set(day, (perDay.get(day) ?? 0) + (h.q ?? 0)); }
  const rescuedByDay = [...perDay].map(([day, meals]) => ({ day, meals })).sort((a, b) => (a.day < b.day ? -1 : 1));

  const terminal = completed + partial + expired + unmatched;
  const inProgress = donations.length - completed - partial - expired - unmatched - cancelled;
  return {
    totalDonations: donations.length, completedRescues: completed + partial,
    statusCounts: { completed, partiallyCompleted: partial, expired, unmatched, cancelled, active: inProgress },
    recorded: { mealsCollected: collectedMeals, otherUnitsCollected: collectedOther },
    estimated: { meals: collectedMeals, note: 'Estimated meals equal recorded servings from donations tracked in meals/servings. No environmental model is applied.' },
    activeRestaurants: restaurantId ? 1 : new Set(donations.map((d) => d.restaurant_id)).size,
    activeOrganizations: (await db.prepare(`SELECT COUNT(*) c FROM rescuerelay_organizations WHERE verification_status='verified' AND currently_available=1`).get() as Row).c,
    avgMatchingMinutes: avg(matchRows, 'm'), avgPickupMinutes: avg(pickupRows, 'm'),
    successRate: terminal ? Math.round(((completed + partial) / terminal) * 100) : null,
    categories: cats.map((c) => ({ category: c.c, label: CATEGORY_LABELS[c.c as FoodCategory] ?? c.c, count: c.n })),
    byHour: hourly,
    failures: [...failures.entries()].map(([k, count]) => { const [status, reason] = k.split('|'); return { status, reason, count }; }).sort((a, b) => b.count - a.count),
    dailyMeals: rescuedByDay,
    // The three figures the Impact page leads with, and the period they cover.
    range: rangeJson(range),
    headline: {
      mealsRescued: collectedMeals,
      otherQuantities,
      donations: { relevant: donations.length - cancelled, completed, partial, inProgress, unsuccessful: expired + unmatched, cancelled },
      avgMatchingMinutes: avg(matchRows, 'm'), matchedDonations: matchRows.length,
    },
    rescuedByDay,
    definitions: {
      rescued: 'Only handovers confirmed by the restaurant count as rescued. Matched or reserved food is never counted.',
      completed: 'Donations completed counts donations that were fully collected, out of all donations in the period except cancelled ones. Donations that were only partly collected are shown separately.',
      successRate: 'Donations with at least one confirmed handover divided by donations that ended as completed, partially completed, expired or unmatched. Cancelled donations are excluded.',
      matching: 'Average matching time is the time from the donation being created to the first organization reserving part of it.',
      period: 'A donation belongs to the period in which it was created; days are calendar days in the app time zone.',
      units: 'Food measured in kilograms, trays, boxes or mixed units is never converted into meals.',
      dataNote: 'Data in this build is seeded demonstration data and simulated activity.',
    },
  };
}
