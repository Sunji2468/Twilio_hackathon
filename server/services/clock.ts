import { getDb } from '../db/connection';

/**
 * Configurable demo clock. All business logic reads time from here so the late-night scenario
 * can run at any real time of day. Modes: real time, running demo time, or frozen demo time.
 */
export interface ClockState { mode: 'real' | 'demo'; frozen: boolean; now: string; realNow: string }

function getSetting(key: string): string | undefined {
  return (getDb().prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined)?.value;
}
function setSetting(key: string, value: string) {
  getDb().prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
}

export function now(): Date {
  const mode = getSetting('clock_mode');
  if (mode !== 'demo') return new Date();
  const anchor = new Date(getSetting('clock_anchor_demo') ?? new Date().toISOString()).getTime();
  if (getSetting('clock_frozen') === '1') return new Date(anchor);
  const realAnchor = Number(getSetting('clock_anchor_real') ?? Date.now());
  return new Date(anchor + (Date.now() - realAnchor));
}
export const nowIso = () => now().toISOString();

export function getClock(): ClockState {
  return {
    mode: getSetting('clock_mode') === 'demo' ? 'demo' : 'real',
    frozen: getSetting('clock_frozen') === '1',
    now: nowIso(),
    realNow: new Date().toISOString(),
  };
}

export function setClock(opts: { mode: 'real' | 'demo'; time?: string; frozen?: boolean }): ClockState {
  setSetting('clock_mode', opts.mode);
  if (opts.mode === 'demo') {
    setSetting('clock_anchor_demo', opts.time ?? nowIso());
    setSetting('clock_anchor_real', String(Date.now()));
    setSetting('clock_frozen', opts.frozen ? '1' : '0');
  }
  return getClock();
}

export function advanceClock(minutes: number): ClockState {
  const cur = getClock();
  const next = new Date(now().getTime() + minutes * 60_000).toISOString();
  return setClock({ mode: 'demo', time: next, frozen: cur.mode === 'demo' ? cur.frozen : false });
}
