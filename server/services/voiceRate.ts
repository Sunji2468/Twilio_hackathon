import { getDb } from '../db/connection';

/**
 * Rate limits kept in the database, so they survive a restart and hold if the app runs twice. Each key has a counter
 * per fixed time window. Uses real time, never the demo clock.
 */
export async function hitLimit(key: string, max: number, windowMs: number, nowMs = Date.now()): Promise<boolean> {
  const start = new Date(Math.floor(nowMs / windowMs) * windowMs).toISOString();
  const row = await getDb().prepare(`INSERT INTO rescuerelay_voice_rate (key, window_start, count) VALUES (?, ?::timestamptz, 1)
    ON CONFLICT (key, window_start) DO UPDATE SET count = rescuerelay_voice_rate.count + 1 RETURNING count`).get(key, start);
  return Number(row?.count ?? 1) <= max;
}

/** Removes counters older than two days. Called from the hourly maintenance tick. */
export async function pruneLimits(nowMs = Date.now()): Promise<void> {
  await getDb().prepare('DELETE FROM rescuerelay_voice_rate WHERE window_start < ?::timestamptz').run(new Date(nowMs - 2 * 24 * 3600_000).toISOString());
}
