import { getDb } from '../db/connection';
import { config } from '../config';
import { localParts } from '../domain/availability';
import { CATEGORY_LABELS, type FoodCategory } from '../../shared/domain';
import type { Row } from './types';

/**
 * Definitions (also shown in the UI):
 * - Rescued quantity: only handovers confirmed by the restaurant (reservations.status = 'collected'). Matched or reserved food is never counted.
 * - Estimated meals: rescued units from donations tracked in meals/servings. This is a count of recorded servings, not a nutrition or environmental model.
 * - Success rate: donations with at least one confirmed handover / donations that ended as completed, partially completed, expired or unmatched. Cancelled donations are excluded.
 */
export function computeAnalytics(restaurantId?: number): Row {
  const db = getDb();
  const rf = restaurantId ? 'AND d.restaurant_id = ?' : '';
  const args = restaurantId ? [restaurantId] : [];
  const donations = db.prepare(`SELECT d.* FROM donations d WHERE 1=1 ${rf}`).all(...args) as Row[];
  const by = (s: string) => donations.filter((d) => d.status === s).length;
  const completed = by('completed'); const partial = by('partially_completed'); const expired = by('expired'); const unmatched = by('unmatched'); const cancelled = by('cancelled');

  const collected = db.prepare(`SELECT d.tracking_unit u, COALESCE(SUM(r.collected_quantity),0) q FROM reservations r JOIN donations d ON d.id = r.donation_id
    WHERE r.status='collected' ${rf} GROUP BY d.tracking_unit`).all(...args) as Row[];
  const collectedMeals = collected.find((c) => c.u === 'meals')?.q ?? 0;
  const collectedOther = collected.find((c) => c.u === 'units')?.q ?? 0;

  const avg = (rows: Row[], key: string) => (rows.length ? Math.round((rows.reduce((s, r) => s + r[key], 0) / rows.length) * 10) / 10 : null);
  const matchRows = donations.filter((d) => d.first_match_at).map((d) => ({ m: (new Date(d.first_match_at).getTime() - new Date(d.created_at).getTime()) / 60000 }));
  const pickupRows = (db.prepare(`SELECT d.created_at c, p.handover_confirmed_at h FROM pickups p JOIN donations d ON d.id = p.donation_id WHERE p.status='completed' ${rf}`).all(...args) as Row[])
    .map((r) => ({ m: (new Date(r.h).getTime() - new Date(r.c).getTime()) / 60000 }));

  const cats = db.prepare(`SELECT i.category c, COUNT(*) n FROM donation_items i JOIN donations d ON d.id = i.donation_id WHERE 1=1 ${rf} GROUP BY i.category ORDER BY n DESC`).all(...args) as Row[];
  const hourly = Array.from({ length: 24 }, (_, h) => ({ hour: h, label: `${h % 12 === 0 ? 12 : h % 12}${h < 12 ? 'a' : 'p'}`, donations: 0 }));
  for (const d of donations) hourly[Math.floor(localParts(new Date(d.created_at), config.timezone).minute / 60)].donations++;

  const failures = new Map<string, number>();
  for (const d of donations.filter((x) => ['expired', 'unmatched', 'cancelled'].includes(x.status))) {
    const reason = d.status === 'cancelled' ? `Cancelled: ${d.cancel_reason ?? 'no reason given'}` : d.unmatched_reason ?? 'Deadline passed';
    const key = `${d.status}|${reason}`;
    failures.set(key, (failures.get(key) ?? 0) + 1);
  }

  // Meals per calendar day in the app time zone, by when the restaurant confirmed the handover
  // (not the row's last update time, and not the UTC date).
  const handovers = db.prepare(`SELECT COALESCE(p.handover_confirmed_at, r.updated_at) at, r.collected_quantity q FROM reservations r
    JOIN donations d ON d.id = r.donation_id LEFT JOIN pickups p ON p.reservation_id = r.id
    WHERE r.status='collected' AND d.tracking_unit='meals' ${rf}`).all(...args) as Row[];
  const dayOf = new Intl.DateTimeFormat('en-CA', { timeZone: config.timezone, year: 'numeric', month: '2-digit', day: '2-digit' });
  const perDay = new Map<string, number>();
  for (const h of handovers) { const day = dayOf.format(new Date(h.at)); perDay.set(day, (perDay.get(day) ?? 0) + (h.q ?? 0)); }
  const days = [...perDay].map(([day, q]) => ({ day, q })).sort((a, b) => (a.day < b.day ? 1 : -1)).slice(0, 14);

  const terminal = completed + partial + expired + unmatched;
  return {
    totalDonations: donations.length, completedRescues: completed + partial,
    statusCounts: { completed, partiallyCompleted: partial, expired, unmatched, cancelled, active: donations.length - completed - partial - expired - unmatched - cancelled },
    recorded: { mealsCollected: collectedMeals, otherUnitsCollected: collectedOther },
    estimated: { meals: collectedMeals, note: 'Estimated meals equal recorded servings from donations tracked in meals/servings. No environmental model is applied.' },
    activeRestaurants: restaurantId ? 1 : (db.prepare('SELECT COUNT(DISTINCT restaurant_id) c FROM donations').get() as Row).c,
    activeOrganizations: (db.prepare(`SELECT COUNT(*) c FROM organizations WHERE verification_status='verified' AND currently_available=1`).get() as Row).c,
    avgMatchingMinutes: avg(matchRows, 'm'), avgPickupMinutes: avg(pickupRows, 'm'),
    successRate: terminal ? Math.round(((completed + partial) / terminal) * 100) : null,
    categories: cats.map((c) => ({ category: c.c, label: CATEGORY_LABELS[c.c as FoodCategory] ?? c.c, count: c.n })),
    byHour: hourly,
    failures: [...failures.entries()].map(([k, count]) => { const [status, reason] = k.split('|'); return { status, reason, count }; }).sort((a, b) => b.count - a.count),
    dailyMeals: days.reverse().map((d) => ({ day: d.day, meals: d.q })),
    definitions: {
      rescued: 'Only handovers confirmed by the restaurant count as rescued. Matched or reserved food is never counted.',
      successRate: 'Donations with at least one confirmed handover divided by donations that ended as completed, partially completed, expired or unmatched. Cancelled donations are excluded.',
      dataNote: 'Data in this build is seeded demonstration data and simulated activity.',
    },
  };
}
