import { badRequest } from '../domain/errors';
/**
 * Date ranges for the Impact page. Days are calendar days in the app time zone (not UTC), so an 11:10 PM handover in
 * Charlotte belongs to that evening's date. `to` is an exclusive instant: the start of the day after the last day.
 */
export type RangeKey = '7d' | '30d' | '90d' | 'all' | 'custom';
export interface ImpactRange { key: RangeKey; from: Date | null; to: Date | null; fromDay: string | null; toDay: string | null; label: string }
export const RANGE_KEYS: RangeKey[] = ['7d', '30d', '90d', 'all', 'custom'];
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const MAX_CUSTOM_DAYS = 3660;

export function localDay(d: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}
const asUtcDay = (day: string) => { const m = DAY.exec(day)!; return Date.UTC(+m[1], +m[2] - 1, +m[3]); };
export function addDays(day: string, n: number): string { return new Date(asUtcDay(day) + n * 86_400_000).toISOString().slice(0, 10); }
/** Offset of `timeZone` from UTC at `at`, in ms (positive east of Greenwich). */
function offsetMs(at: Date, timeZone: string): number {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    .formatToParts(at).map((x) => [x.type, x.value]));
  const wall = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  return wall - Math.floor(at.getTime() / 1000) * 1000;
}
/** The instant a calendar day starts in `timeZone` (handles daylight-saving changes). */
export function startOfLocalDay(day: string, timeZone: string): Date {
  const wall = asUtcDay(day);
  const first = wall - offsetMs(new Date(wall), timeZone);
  return new Date(wall - offsetMs(new Date(first), timeZone));
}
function validDay(day: string | undefined, what: string): string {
  const m = day ? DAY.exec(day) : null;
  if (!m || new Date(asUtcDay(day!)).toISOString().slice(0, 10) !== day) throw badRequest('INVALID_RANGE', `${what} must be a date like 2025-01-31.`);
  return day!;
}
export function resolveRange(input: { key?: RangeKey; from?: string; to?: string }, now: Date, timeZone: string): ImpactRange {
  const key = input.key ?? 'all';
  if (key === 'all') return { key, from: null, to: null, fromDay: null, toDay: null, label: 'All time' };
  if (key === 'custom') {
    const fromDay = validDay(input.from, 'The start date'), toDay = validDay(input.to, 'The end date');
    if (fromDay > toDay) throw badRequest('INVALID_RANGE', 'The start date must not be after the end date.');
    if ((asUtcDay(toDay) - asUtcDay(fromDay)) / 86_400_000 > MAX_CUSTOM_DAYS) throw badRequest('INVALID_RANGE', 'Choose a range of at most ten years.');
    return { key, from: startOfLocalDay(fromDay, timeZone), to: startOfLocalDay(addDays(toDay, 1), timeZone), fromDay, toDay, label: `${fromDay} to ${toDay}` };
  }
  const days = key === '7d' ? 7 : key === '30d' ? 30 : 90;
  const toDay = localDay(now, timeZone), fromDay = addDays(toDay, -(days - 1));
  return { key, from: startOfLocalDay(fromDay, timeZone), to: startOfLocalDay(addDays(toDay, 1), timeZone), fromDay, toDay, label: `Last ${days} days` };
}
/** True when an ISO timestamp falls inside the range (always true for "all time"). */
export function inRange(range: ImpactRange, iso: string | null | undefined): boolean {
  if (!range.from && !range.to) return true;
  if (!iso) return false;
  const t = new Date(iso).getTime();
  return (!range.from || t >= range.from.getTime()) && (!range.to || t < range.to.getTime());
}
export const rangeJson = (r: ImpactRange) => ({ key: r.key, from: r.fromDay, to: r.toDay, label: r.label });

/**
 * Units for food that is not counted in meals. A donation's collected quantity is one number, so it can only be
 * attributed to a named unit when every item in the donation uses that unit; otherwise it is "mixed units".
 */
export function otherUnitLabel(itemUnits: string[]): string {
  const distinct = [...new Set(itemUnits)];
  return distinct.length === 1 ? distinct[0] : 'mixed';
}
