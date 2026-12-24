import { getDb } from '../server/db/connection';
import { clearDatabase } from '../server/db/reset';
import { seedDatabase } from '../server/db/seed';
import { setClock } from '../server/services/clock';
import type { DonationInput } from '../server/schemas';
import type { Row } from '../server/services/types';

/** Tue 2025-01-14 23:02 America/New_York */
export const LATE_NIGHT = '2025-01-15T04:02:00.000Z';

export async function freshDb(clock: string | null = LATE_NIGHT) {
  await clearDatabase();
  await seedDatabase();
  if (clock) await setClock({ mode: 'demo', time: clock, frozen: true });
  return getDb();
}
export const restaurantId = async (name = 'Maple Street Kitchen') => (await getDb().prepare('SELECT id FROM rescuerelay_restaurants WHERE name = ?').get(name) as Row).id as number;
export const orgId = async (name: string) => (await getDb().prepare('SELECT id FROM rescuerelay_organizations WHERE name LIKE ?').get(`%${name}%`) as Row).id as number;
export const minutesAfter = (iso: string, m: number) => new Date(new Date(iso).getTime() + m * 60_000).toISOString();

export async function donationInput(over: Partial<DonationInput> = {}, itemOver: Record<string, unknown> = {}): Promise<DonationInput> {
  const rid = over.restaurantId ?? await restaurantId();
  return {
    restaurantId: rid, contactName: 'Dana Whitfield', contactPhone: '(704) 555-0111', pickupAddress: '412 Maple St (fictional)',
    pickupDeadline: minutesAfter(LATE_NIGHT, 58),
    items: [{ name: 'Roasted chicken with rice', category: 'prepared_meals', quantity: 45, unit: 'meals', servings: 45, packaging: 'trays', preparedAt: minutesAfter(LATE_NIGHT, -60),
      storageMethod: 'hot_held', handlingHistory: 'Held hot (test)', allergenStatus: 'none', allergens: [], ...itemOver }] as DonationInput['items'],
    ...over,
  };
}
