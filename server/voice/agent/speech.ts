import { localDateParts, speakLocalTime } from '../../domain/localTime';

/** Distances and time windows phrased for a voice. Written here so the model reads them, not invents them. */
export function speakMiles(miles: number): string {
  if (miles < 0.3) return 'less than a quarter mile away';
  const quarters = Math.round(miles * 4) / 4;
  const whole = Math.floor(quarters);
  const frac = quarters - whole;
  const word = (n: number) => ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'][n] ?? String(n);
  if (frac === 0) return `about ${word(whole)} ${whole === 1 ? 'mile' : 'miles'} away`;
  const f = frac === 0.25 ? 'a quarter' : frac === 0.5 ? 'a half' : 'three quarters';
  if (whole === 0) return `about ${frac === 0.5 ? 'half a mile' : `${f} of a mile`} away`;
  return `about ${word(whole)} and ${f} miles away`;
}

function dayWord(iso: string, now: Date, tz: string): string {
  const a = localDateParts(new Date(iso), tz), b = localDateParts(now, tz);
  const days = Math.round((Date.UTC(a.year, a.month - 1, a.day) - Date.UTC(b.year, b.month - 1, b.day)) / 86_400_000);
  if (days === 0) return '';
  if (days === 1) return ' tomorrow';
  return ` on ${new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'long' }).format(new Date(iso))}`;
}

/** "from now until 9:30 PM" or "from 8:00 PM until 9:30 PM tomorrow". */
export function speakWindow(startIso: string | null, deadlineIso: string, now: Date, tz: string): string {
  const startsLater = startIso && new Date(startIso).getTime() > now.getTime() + 5 * 60_000;
  const from = startsLater ? `from ${speakLocalTime(startIso!, tz)}${dayWord(startIso!, now, tz)}` : 'from now';
  return `${from} until ${speakLocalTime(deadlineIso, tz)}${dayWord(deadlineIso, now, tz)}`;
}
