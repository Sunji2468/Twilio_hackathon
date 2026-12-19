import type { Db } from './connection';
import { seedDatabase } from './seed';

const TABLES = ['notifications', 'activity_logs', 'processed_events', 'call_events', 'pickups', 'reservations', 'donation_matches', 'donation_items',
  'donations', 'voice_calls', 'users', 'organization_food_preferences', 'organization_availability', 'organizations', 'restaurants', 'settings'];

/** Wipes all application data and re-seeds. Used by the demo "Reset demo data" action and tests. */
export function resetDatabase(db: Db): void {
  db.pragma('foreign_keys = OFF');
  db.transaction(() => {
    for (const t of TABLES) db.prepare(`DELETE FROM ${t}`).run();
    db.prepare(`DELETE FROM sqlite_sequence WHERE name != 'schema_migrations'`).run();
  })();
  db.pragma('foreign_keys = ON');
  seedDatabase(db);
}
