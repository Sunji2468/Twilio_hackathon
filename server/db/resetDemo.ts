import { getDb, tx } from './connection';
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
export async function resetDemoRecords({ dryRun = false } = {}): Promise<DemoResetCounts> {
  return tx(async () => {
    const db = getDb();
    const donationIds = (await db.prepare(`SELECT id FROM rescuerelay_donations WHERE is_simulated = 1 AND source != 'seed'`).all()).map((r) => Number(r.id));
    const callIds = (await db.prepare(`SELECT id FROM rescuerelay_voice_calls WHERE is_simulated = 1 AND (donation_id IS NULL OR donation_id IN (SELECT id FROM rescuerelay_donations WHERE is_simulated = 1 AND source != 'seed'))`).all()).map((r) => Number(r.id));
    const inList = (ids: number[]) => (ids.length ? ids.join(',') : 'NULL'); // integers from the database only
    const D = inList(donationIds), C = inList(callIds);
    const count = async (sql: string) => Number((await db.prepare(sql).get())?.n ?? 0);
    // Idempotency results are JSON text; rows that are not valid JSON are left alone.
    const dSet = new Set(donationIds), cSet = new Set(callIds);
    const events = (await db.prepare('SELECT event_id, result FROM rescuerelay_processed_events').all()).filter((r) => {
      try { const v = JSON.parse(String(r.result)) as { donationId?: unknown; callId?: unknown }; return dSet.has(Number(v?.donationId)) || cSet.has(Number(v?.callId)); } catch { return false; }
    }).map((r) => String(r.event_id));
    const DEMO_ACTIVITY = `donation_id IN (${D}) OR (donation_id IS NULL AND is_simulated = 1 AND type IN ('clock.changed','system.reset'))`;
    const counts: DemoResetCounts = {
      donations: donationIds.length,
      calls: callIds.length,
      trackingSessions: await count(`SELECT COUNT(*)::int n FROM rescuerelay_tracking_sessions WHERE donation_id IN (${D})`),
      activity: await count(`SELECT COUNT(*)::int n FROM rescuerelay_activity_logs WHERE ${DEMO_ACTIVITY}`),
      processedEvents: events.length,
    };
    if (dryRun) return counts;
    const run = (sql: string, ...args: unknown[]) => db.prepare(sql).run(...args);
    // Children first. donations.call_id and donation_matches.last_call_id point back at voice_calls, so those links
    // are cleared before calls and donations are removed.
    if (events.length) await run(`DELETE FROM rescuerelay_processed_events WHERE event_id IN (${events.map(() => '?').join(',')})`, ...events);
    await run(`DELETE FROM rescuerelay_tracking_positions WHERE session_id IN (SELECT id FROM rescuerelay_tracking_sessions WHERE donation_id IN (${D}))`);
    await run(`DELETE FROM rescuerelay_tracking_sessions WHERE donation_id IN (${D})`);
    await run(`DELETE FROM rescuerelay_notifications WHERE donation_id IN (${D})`);
    await run(`DELETE FROM rescuerelay_activity_logs WHERE ${DEMO_ACTIVITY}`);
    await run(`DELETE FROM rescuerelay_pickups WHERE donation_id IN (${D})`);
    await run(`DELETE FROM rescuerelay_reservations WHERE donation_id IN (${D})`);
    await run(`DELETE FROM rescuerelay_donation_matches WHERE donation_id IN (${D})`);
    await run(`DELETE FROM rescuerelay_donation_items WHERE donation_id IN (${D})`);
    await run(`UPDATE rescuerelay_donation_matches SET last_call_id = NULL WHERE last_call_id IN (${C})`); // kept (seeded or real) matches
    await run(`UPDATE rescuerelay_donations SET call_id = NULL WHERE call_id IN (${C})`);
    await run(`UPDATE rescuerelay_voice_calls SET donation_id = NULL WHERE donation_id IN (${D}) AND id NOT IN (${C})`); // a real call that referenced a demo donation keeps its record
    await run(`DELETE FROM rescuerelay_call_events WHERE call_id IN (${C})`);
    await run(`DELETE FROM rescuerelay_voice_calls WHERE id IN (${C})`);
    await run(`DELETE FROM rescuerelay_donations WHERE id IN (${D})`);
    return counts;
  });
}
