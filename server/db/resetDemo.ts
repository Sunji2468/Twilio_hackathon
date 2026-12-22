import type { Db } from './connection';

export interface DemoResetCounts { donations: number; calls: number; trackingSessions: number; activity: number; processedEvents: number }
/**
 * Removes only demo-created records and keeps everything else:
 *
 * - Removed: donations with `is_simulated = 1` that were not part of the seed (`source != 'seed'`), with their items,
 *   matches, reservations, pickups, tracking sessions and positions, notifications and activity; simulated voice calls
 *   (`is_simulated = 1`) and their call events; idempotency records whose result points at a removed donation or call;
 *   simulator clock/reset log lines.
 * - Kept: restaurants, organizations, users, the seeded history, and every record with `is_simulated = 0`
 *   (for example donations and calls created by a real Twilio integration).
 * - ID sequences are not reset, so a removed pickup's ID (and any old pickup link) can never attach to a new pickup.
 *
 * `dryRun` reports what would be removed without changing anything.
 */
export function resetDemoRecords(db: Db, { dryRun = false } = {}): DemoResetCounts {
  const donationIds = (db.prepare(`SELECT id FROM donations WHERE is_simulated = 1 AND source != 'seed'`).all() as { id: number }[]).map((r) => r.id);
  const callIds = (db.prepare(`SELECT id FROM voice_calls WHERE is_simulated = 1 AND (donation_id IS NULL OR donation_id IN (SELECT id FROM donations WHERE is_simulated = 1 AND source != 'seed'))`).all() as { id: number }[]).map((r) => r.id);
  const inList = (ids: number[]) => (ids.length ? ids.join(',') : 'NULL'); // integers from the database only
  const D = inList(donationIds), C = inList(callIds);
  const count = (sql: string) => (db.prepare(sql).get() as { n: number }).n;
  const counts: DemoResetCounts = {
    donations: donationIds.length,
    calls: callIds.length,
    trackingSessions: count(`SELECT COUNT(*) n FROM tracking_sessions WHERE donation_id IN (${D})`),
    activity: count(`SELECT COUNT(*) n FROM activity_logs WHERE donation_id IN (${D}) OR (donation_id IS NULL AND is_simulated = 1 AND type IN ('clock.changed','system.reset'))`),
    processedEvents: count(`SELECT COUNT(*) n FROM processed_events WHERE json_valid(result) AND (json_extract(result,'$.donationId') IN (${D}) OR json_extract(result,'$.callId') IN (${C}))`),
  };
  if (dryRun) return counts;
  db.transaction(() => {
    const run = (sql: string) => db.prepare(sql).run();
    // Children first. donations.call_id and donation_matches.last_call_id point back at voice_calls, so those links
    // are cleared before calls and donations are removed.
    run(`DELETE FROM processed_events WHERE json_valid(result) AND (json_extract(result,'$.donationId') IN (${D}) OR json_extract(result,'$.callId') IN (${C}))`);
    run(`DELETE FROM tracking_positions WHERE session_id IN (SELECT id FROM tracking_sessions WHERE donation_id IN (${D}))`);
    run(`DELETE FROM tracking_sessions WHERE donation_id IN (${D})`);
    run(`DELETE FROM notifications WHERE donation_id IN (${D})`);
    run(`DELETE FROM activity_logs WHERE donation_id IN (${D}) OR (donation_id IS NULL AND is_simulated = 1 AND type IN ('clock.changed','system.reset'))`);
    run(`DELETE FROM pickups WHERE donation_id IN (${D})`);
    run(`DELETE FROM reservations WHERE donation_id IN (${D})`);
    run(`DELETE FROM donation_matches WHERE donation_id IN (${D})`);
    run(`DELETE FROM donation_items WHERE donation_id IN (${D})`);
    run(`UPDATE donation_matches SET last_call_id = NULL WHERE last_call_id IN (${C})`); // kept (seeded or real) matches
    run(`UPDATE donations SET call_id = NULL WHERE call_id IN (${C})`);
    run(`UPDATE voice_calls SET donation_id = NULL WHERE donation_id IN (${D}) AND id NOT IN (${C})`); // a real call that referenced a demo donation keeps its record
    run(`DELETE FROM call_events WHERE call_id IN (${C})`);
    run(`DELETE FROM voice_calls WHERE id IN (${C})`);
    run(`DELETE FROM donations WHERE id IN (${D})`);
  })();
  return counts;
}
