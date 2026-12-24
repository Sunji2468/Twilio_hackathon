/**
 * Local wall-clock time helpers. A language model is unreliable with UTC offsets, so the voice agent works in local
 * time ("21:00") and this module converts to exact instants for the database.
 */

/** Minutes the zone is ahead of UTC at the given instant (negative in the Americas). Handles daylight saving time. */
export function zoneOffsetMinutes(at: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(at);
  const get = (t: string) => Number(parts.find((p) => p.type === t)!.value);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return Math.round((asUtc - Math.floor(at.getTime() / 1000) * 1000) / 60_000);
}

export interface LocalParts { year: number; month: number; day: number; hour: number; minute: number }

/** Year, month, day, hour and minute on the wall clock in `timeZone`. */
export function localDateParts(at: Date, timeZone: string): LocalParts {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(at);
  const get = (t: string) => Number(parts.find((p) => p.type === t)!.value);
  return { year: get('year'), month: get('month'), day: get('day'), hour: get('hour'), minute: get('minute') };
}

/** The instant at which the wall clock in `timeZone` shows this date and time. */
export function zonedToInstant(p: LocalParts, timeZone: string): Date {
  const naive = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
  let instant = naive - zoneOffsetMinutes(new Date(naive), timeZone) * 60_000;
  // The offset at the resulting instant can differ across a daylight saving change, so settle once more.
  instant = naive - zoneOffsetMinutes(new Date(instant), timeZone) * 60_000;
  return new Date(instant);
}

const TIME_RE = /^([01]?\d|2[0-3]):([0-5]\d)$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Turns "21:00" (24-hour, local) and an optional "YYYY-MM-DD" into an ISO instant. Without a date, the next time the
 * clock shows that time: "by 9" at 8 pm means tonight, "by 1:00" at 11 pm means after midnight. With direction
 * 'previous' it is the most recent such time instead ("cooked at 5" said at 11 pm means 5 pm today).
 * Returns null when the input is not a valid time.
 */
export function resolveLocalTime(time: string, date: string | undefined, now: Date, timeZone: string, direction: 'next' | 'previous' = 'next'): string | null {
  const t = TIME_RE.exec(time.trim());
  if (!t) return null;
  const hour = Number(t[1]), minute = Number(t[2]);
  if (date) {
    const d = DATE_RE.exec(date.trim());
    if (!d) return null;
    const instant = zonedToInstant({ year: Number(d[1]), month: Number(d[2]), day: Number(d[3]), hour, minute }, timeZone);
    return Number.isNaN(instant.getTime()) ? null : instant.toISOString();
  }
  const today = localDateParts(now, timeZone);
  let instant = zonedToInstant({ ...today, hour, minute }, timeZone);
  if (direction === 'next' && instant.getTime() <= now.getTime()) {
    const tomorrow = localDateParts(new Date(now.getTime() + 24 * 3_600_000), timeZone);
    instant = zonedToInstant({ ...tomorrow, hour, minute }, timeZone);
  } else if (direction === 'previous' && instant.getTime() > now.getTime()) {
    const yesterday = localDateParts(new Date(now.getTime() - 24 * 3_600_000), timeZone);
    instant = zonedToInstant({ ...yesterday, hour, minute }, timeZone);
  }
  return instant.toISOString();
}

/** "Tuesday, December 29, 2026, 7:42 PM" for prompts. */
export function describeLocalNow(now: Date, timeZone: string): string {
  const s = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true }).format(now);
  return `${s} (${timeZone})`;
}

/** "9:00 PM" for speech and confirmations. */
export function speakLocalTime(instant: Date | string, timeZone: string): string {
  return new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date(instant));
}
