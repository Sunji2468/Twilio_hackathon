export interface HoursWindow { day_of_week: number; open_minute: number; close_minute: number }

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** Local weekday (0=Sunday) and minutes since local midnight for `date` in `timeZone`. */
export function localParts(date: Date, timeZone: string): { day: number; minute: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(date);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '0';
  return { day: WEEKDAYS.indexOf(get('weekday')), minute: Number(get('hour')) * 60 + Number(get('minute')) };
}

/**
 * A window with close <= open crosses midnight (e.g. 20:00 -> 06:00). It belongs to the day it opens
 * on, and its after-midnight portion applies to the following day.
 */
export function isOpenAt(windows: HoursWindow[], date: Date, timeZone: string): boolean {
  const { day, minute } = localParts(date, timeZone);
  const prev = (day + 6) % 7;
  for (const w of windows) {
    const crosses = w.close_minute <= w.open_minute;
    if (w.day_of_week === day) {
      if (!crosses && minute >= w.open_minute && minute < w.close_minute) return true;
      if (crosses && minute >= w.open_minute) return true;
    }
    if (crosses && w.day_of_week === prev && minute < w.close_minute) return true;
  }
  return false;
}

export function formatMinute(m: number): string {
  const h = Math.floor(m / 60) % 24;
  const mm = m % 60;
  const suffix = h >= 12 ? 'PM' : 'AM';
  return `${h % 12 === 0 ? 12 : h % 12}:${String(mm).padStart(2, '0')} ${suffix}`;
}

/** "11:02 PM" in the given time zone. */
export function formatLocalTime(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: '2-digit' }).format(date);
}
