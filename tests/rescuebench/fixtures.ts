/**
 * RescueBench fixture: one fictional restaurant and a set of fictional recipient organizations, each built to
 * exercise one matching rule. Every name carries the "[RescueBench]" prefix and "(fictional)" suffix so these
 * records can never be mistaken for real partners or real results.
 *
 * The fixture replaces all application data in the CURRENT schema. The test setup (tests/setup.ts) gives every
 * test file its own throwaway schema in the local test database, so dev data is never touched.
 */
import { getDb, tx } from '../../server/db/connection';
import { clearDatabase } from '../../server/db/reset';
import { setClock } from '../../server/services/clock';
import type { DonationInput } from '../../server/schemas';
import type { Actor } from '../../server/services/types';

/** Tuesday 2025-01-14, 11:02 PM in America/New_York (04:02 UTC on Jan 15): after most pantries close. */
export const BENCH_NOW = '2025-01-15T04:02:00.000Z';
export const RESTAURANT = { name: '[RescueBench] Night Shift Kitchen (fictional)', lat: 35.2200, lon: -80.8400 };
const MILE_LAT = 1 / 69; // degrees of latitude per statute mile (close enough for fixture placement)
const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];

export type OrgKey = 'lateOwl' | 'afterHours' | 'daytime' | 'produceOnly' | 'noVan' | 'shortRange' | 'coldOnly';
interface OrgSpec {
  key: OrgKey; name: string; miles: number; purpose: string;
  hours: { open: number; close: number }; afterHours?: boolean; categories: string[];
  capacity: number; transport?: 'own_vehicle' | 'volunteer_drivers' | 'none'; maxRadius?: number;
  hot?: boolean; fridge?: boolean; dry?: boolean; responseMinutes?: number;
}
/** What each organization is for, and therefore whether it should be eligible for a hot prepared-meals donation at 11:02 PM. */
export const ORGS: OrgSpec[] = [
  { key: 'lateOwl', name: '[RescueBench] Late Owl Shelter (fictional)', miles: 1.5, purpose: 'Open overnight (8 PM–6 AM): eligible late at night',
    hours: { open: 20 * 60, close: 6 * 60 }, categories: ['prepared_meals', 'produce'], capacity: 30, hot: true, fridge: true },
  { key: 'afterHours', name: '[RescueBench] After-Hours Collective (fictional)', miles: 2.5, purpose: 'Closed at night but offers after-hours pickup: eligible',
    hours: { open: 9 * 60, close: 17 * 60 }, afterHours: true, categories: ['prepared_meals'], capacity: 25, hot: true },
  { key: 'daytime', name: '[RescueBench] Daytime Pantry (fictional)', miles: 1.0, purpose: 'Closed at night, no after-hours pickup: excluded CLOSED',
    hours: { open: 9 * 60, close: 17 * 60 }, categories: ['prepared_meals', 'produce'], capacity: 100, hot: true, fridge: true },
  { key: 'produceOnly', name: '[RescueBench] Produce Co-op (fictional)', miles: 2.0, purpose: 'Accepts produce only: excluded CATEGORY_NOT_ACCEPTED for meals',
    hours: { open: 0, close: 24 * 60 }, categories: ['produce'], capacity: 80, fridge: true, dry: true },
  { key: 'noVan', name: '[RescueBench] No-Van Mission (fictional)', miles: 1.2, purpose: 'Has no transport: excluded NO_TRANSPORT',
    hours: { open: 0, close: 24 * 60 }, categories: ['prepared_meals'], capacity: 50, transport: 'none', hot: true },
  { key: 'shortRange', name: '[RescueBench] Short-Range Kitchen (fictional)', miles: 3.0, purpose: 'Travels at most 1 mile: excluded OUT_OF_RADIUS',
    hours: { open: 0, close: 24 * 60 }, categories: ['prepared_meals'], capacity: 50, maxRadius: 1, hot: true },
  { key: 'coldOnly', name: '[RescueBench] Cold-Storage Pantry (fictional)', miles: 1.8, purpose: 'No hot holding: excluded STORAGE_INCOMPATIBLE for hot food',
    hours: { open: 0, close: 24 * 60 }, categories: ['prepared_meals'], capacity: 50, fridge: true },
];
/** Organizations that must be eligible for the standard hot-meals donation. Everything else must be excluded. */
export const EXPECTED_ELIGIBLE_FOR_HOT_MEALS: OrgKey[] = ['lateOwl', 'afterHours'];
export const EXPECTED_EXCLUSION: Partial<Record<OrgKey, string>> = {
  daytime: 'CLOSED', produceOnly: 'CATEGORY_NOT_ACCEPTED', noVan: 'NO_TRANSPORT', shortRange: 'OUT_OF_RADIUS', coldOnly: 'STORAGE_INCOMPATIBLE',
};

export interface Bench { restaurantId: number; org: Record<OrgKey, number>; restaurantActor: Actor; orgActor: (k: OrgKey) => Actor }

export async function buildFixture(): Promise<Bench> {
  await clearDatabase();
  const db = getDb();
  const t = BENCH_NOW;
  const bench = await tx(async () => {
    await db.prepare("INSERT INTO rescuerelay_settings (key, value) VALUES ('clock_mode', 'real') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
    const restaurantId = await db.prepare(`INSERT INTO rescuerelay_restaurants (name, contact_name, phone, email, address, lat, lon, created_at, verification_status)
      VALUES (?,?,?,?,?,?,?,?,'verified')`).insert(RESTAURANT.name, 'Bench Operator', '(704) 555-0190', 'kitchen@rescuebench.example', '1 Benchmark Way (fictional)', RESTAURANT.lat, RESTAURANT.lon, t);
    const org = {} as Record<OrgKey, number>;
    for (const [i, o] of ORGS.entries()) {
      const id = await db.prepare(`INSERT INTO rescuerelay_organizations (name, org_type, address, lat, lon, contact_name, phone, email, verification_status, after_hours, auto_call_consent, contact_consent,
        max_capacity, current_need, max_radius_miles, transport, storage_refrigerated, storage_freezer, storage_hot_holding, storage_dry, requires_allergen_info, currently_available,
        response_minutes, sim_behavior, sim_accept_quantity, created_at) VALUES (?,?,?,?,?,?,?,?,'verified',?,1,1,?,50,?,?,?,0,?,?,0,1,?,'accept',0,?)`).insert(
        o.name, 'shelter', `${10 + i} Fixture St (fictional)`, RESTAURANT.lat + o.miles * MILE_LAT, RESTAURANT.lon, 'Bench Contact', `(704) 555-02${String(i).padStart(2, '0')}`, `org${i}@rescuebench.example`,
        o.afterHours ? 1 : 0, o.capacity, o.maxRadius ?? 15, o.transport ?? 'own_vehicle', o.fridge ? 1 : 0, o.hot ? 1 : 0, o.dry ? 1 : 0, o.responseMinutes ?? 10, t);
      for (const c of o.categories) await db.prepare('INSERT INTO rescuerelay_organization_food_preferences (organization_id, category) VALUES (?,?)').run(id, c);
      for (const d of ALL_DAYS) await db.prepare('INSERT INTO rescuerelay_organization_availability (organization_id, day_of_week, open_minute, close_minute) VALUES (?,?,?,?)').run(id, d, o.hours.open, o.hours.close);
      org[o.key] = id;
    }
    return { restaurantId, org };
  });
  await setClock({ mode: 'demo', time: BENCH_NOW, frozen: true });
  return {
    ...bench,
    restaurantActor: { role: 'restaurant', label: 'Bench Operator', restaurantId: bench.restaurantId },
    orgActor: (k) => ({ role: 'organization', label: `${ORGS.find((o) => o.key === k)!.name} collector`, organizationId: bench.org[k] }),
  };
}

/** A hot prepared-meals donation, `meals` portions, pickup deadline `deadlineMin` minutes after BENCH_NOW. */
export function hotMeals(b: Bench, meals = 40, deadlineMin = 90, over: Partial<DonationInput['items'][number]> = {}): DonationInput {
  return {
    restaurantId: b.restaurantId, contactName: 'Bench Operator', contactPhone: '(704) 555-0190', pickupAddress: '1 Benchmark Way (fictional)',
    pickupDeadline: new Date(Date.parse(BENCH_NOW) + deadlineMin * 60_000).toISOString(),
    items: [{ name: '[RescueBench] Hot chicken and rice trays', category: 'prepared_meals', quantity: meals, unit: 'meals', servings: meals, packaging: 'trays',
      preparedAt: new Date(Date.parse(BENCH_NOW) - 60 * 60_000).toISOString(), storageMethod: 'hot_held', handlingHistory: 'Held hot at 140°F (fictional)',
      allergenStatus: 'none', allergens: [], ...over }] as DonationInput['items'],
  };
}
