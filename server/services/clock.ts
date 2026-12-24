import { getDb } from '../db/connection';
/**
 * Configurable demo clock. All business logic reads time from here so the late-night scenario
 * can run at any real time of day. Modes: real time, running demo time, or frozen demo time.
 *
 * `now()` is synchronous and used everywhere (including pure domain code), so the clock state is kept in memory
 * and written through to the `settings` table. `loadClock()` restores it at startup. The app runs as one process,
 * so memory is the source of truth while it is running.
 */
export interface ClockState { mode: 'real' | 'demo'; frozen: boolean; now: string; realNow: string }
interface Mem { mode: 'real' | 'demo'; frozen: boolean; anchorDemo: string | null; anchorReal: number | null }
const fresh = (): Mem => ({ mode: 'real', frozen: false, anchorDemo: null, anchorReal: null });
let mem: Mem = fresh();
async function setSetting(key: string, value: string) {
  await getDb().prepare('INSERT INTO rescuerelay_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
}
/** Restores the clock from the database. Call once at startup, after the database is connected and seeded. */
export async function loadClock(): Promise<void> {
  const rows = await getDb().prepare(`SELECT key, value FROM rescuerelay_settings WHERE key LIKE 'clock_%'`).all();
  const m = new Map(rows.map((r) => [r.key as string, r.value as string]));
  mem = {
    mode: m.get('clock_mode') === 'demo' ? 'demo' : 'real',
    frozen: m.get('clock_frozen') === '1',
    anchorDemo: m.get('clock_anchor_demo') ?? null,
    anchorReal: m.has('clock_anchor_real') ? Number(m.get('clock_anchor_real')) : null,
  };
}
/** Resets the in-memory clock (used by tests after the database is cleared). */
export function resetClockMemory(): void { mem = fresh(); }
export function now(): Date {
  if (mem.mode !== 'demo') return new Date();
  const anchor = new Date(mem.anchorDemo ?? new Date().toISOString()).getTime();
  if (mem.frozen) return new Date(anchor);
  const realAnchor = mem.anchorReal ?? Date.now();
  return new Date(anchor + (Date.now() - realAnchor));
}
export const nowIso = () => now().toISOString();
export function getClock(): ClockState {
  return { mode: mem.mode, frozen: mem.frozen, now: nowIso(), realNow: new Date().toISOString() };
}
export async function setClock(opts: { mode: 'real' | 'demo'; time?: string; frozen?: boolean }): Promise<ClockState> {
  if (opts.mode === 'demo') {
    mem = { mode: 'demo', anchorDemo: opts.time ?? nowIso(), anchorReal: Date.now(), frozen: !!opts.frozen };
    await setSetting('clock_mode', 'demo');
    await setSetting('clock_anchor_demo', mem.anchorDemo!);
    await setSetting('clock_anchor_real', String(mem.anchorReal));
    await setSetting('clock_frozen', mem.frozen ? '1' : '0');
  } else {
    mem = { ...fresh() };
    await setSetting('clock_mode', 'real');
  }
  return getClock();
}
export async function advanceClock(minutes: number): Promise<ClockState> {
  const cur = getClock();
  const next = new Date(now().getTime() + minutes * 60_000).toISOString();
  return setClock({ mode: 'demo', time: next, frozen: cur.mode === 'demo' ? cur.frozen : false });
}
