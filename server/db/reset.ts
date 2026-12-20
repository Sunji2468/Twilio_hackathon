import { getDb, tx } from './connection';
import { resetClockMemory } from '../services/clock';
import { seedDatabase } from './seed';

/** Child tables first. Only RescueRelay tables (rescuerelay_ prefix, rescuerelay schema) are touched. */
const TABLES = ['tracking_positions', 'tracking_sessions', 'notifications', 'activity_logs', 'processed_events', 'call_events', 'pickups', 'reservations', 'donation_matches',
  'donation_items', 'donations', 'voice_calls', 'account_phones', 'voice_rate', 'users', 'organization_food_preferences', 'organization_availability', 'organizations', 'restaurants', 'settings'];

/** Deletes all application data (identities restart at 1) without reseeding. */
export async function clearDatabase(): Promise<void> {
  await getDb().exec(`TRUNCATE ${TABLES.map((t) => `rescuerelay_${t}`).join(', ')} RESTART IDENTITY CASCADE`);
  resetClockMemory();
}

/**
 * Wipes ALL application data (including any real, non-simulated records) and re-seeds. Used by the simulator's
 * "Reset demo data" action and tests. To remove only demo-created records, use resetDemoRecords (resetDemo.ts).
 */
export async function resetDatabase(): Promise<void> {
  await tx(async () => { await clearDatabase(); });
  await seedDatabase();
}
