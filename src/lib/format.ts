import { DONATION_STATUS_LABELS, PICKUP_STATUS_LABELS, type DonationStatus, type MatchCallStatus, type PickupStatus } from '../../shared/domain';

let TZ = 'America/New_York';
export const setTimeZone = (tz: string) => { TZ = tz; };

export const fmtTime = (iso: string | null | undefined) => iso ? new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit' }).format(new Date(iso)) : '—';
export const fmtDateTime = (iso: string | null | undefined) => iso ? new Intl.DateTimeFormat('en-US', { timeZone: TZ, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(iso)) : '—';
export const fmtDate = (iso: string) => new Intl.DateTimeFormat('en-US', { timeZone: TZ, month: 'short', day: 'numeric' }).format(new Date(iso));

export function fmtRemaining(deadlineIso: string, now: Date): { text: string; urgent: boolean; passed: boolean } {
  const ms = new Date(deadlineIso).getTime() - now.getTime();
  if (ms <= 0) return { text: 'Deadline passed', urgent: true, passed: true };
  const m = Math.floor(ms / 60000); const s = Math.floor((ms % 60000) / 1000);
  const text = m >= 120 ? `${Math.floor(m / 60)}h ${m % 60}m` : m >= 1 ? `${m}m ${String(s).padStart(2, '0')}s` : `${s}s`;
  return { text, urgent: m < 60, passed: false };
}

export const fmtMinute = (m: number) => { const h = Math.floor(m / 60) % 24; return `${h % 12 === 0 ? 12 : h % 12}:${String(m % 60).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'}`; };
export const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const unitLabel = (u: 'meals' | 'units') => (u === 'meals' ? 'meals' : 'units');
export const titleCase = (s: string) => s.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());

export type Tone = 'green' | 'amber' | 'blue' | 'red' | 'ember' | 'neutral';
export const donationTone = (s: DonationStatus): Tone => ({
  needs_review: 'amber', awaiting_match: 'amber', partially_matched: 'blue', matched: 'blue', completed: 'green', partially_completed: 'green',
  unmatched: 'ember', expired: 'red', cancelled: 'red',
} as Record<DonationStatus, Tone>)[s];
export const pickupTone = (s: PickupStatus): Tone => ({
  awaiting_confirmation: 'amber', confirmed: 'green', preparing: 'blue', en_route: 'blue', arrived: 'blue', food_collected: 'blue', completed: 'green', cancelled: 'red',
} as Record<PickupStatus, Tone>)[s];
export const callTone = (s: MatchCallStatus | string): Tone => ({
  not_called: 'neutral', calling: 'blue', answered: 'blue', no_answer: 'amber', declined: 'red', accepted: 'green', partial: 'green', callback_requested: 'amber', skipped: 'neutral',
  initiated: 'blue', ringing: 'blue', in_progress: 'blue', completed: 'green', failed: 'red',
} as Record<string, Tone>)[s] ?? 'neutral';
export const donationLabel = (s: DonationStatus) => DONATION_STATUS_LABELS[s];
export const pickupLabel = (s: PickupStatus) => PICKUP_STATUS_LABELS[s];
export const callLabel = (s: string) => ({ not_called: 'Not contacted', calling: 'Calling', answered: 'On call', no_answer: 'No answer', declined: 'Declined', accepted: 'Accepted', partial: 'Partial accept',
  callback_requested: 'Callback requested', skipped: 'Skipped', initiated: 'Initiated', ringing: 'Ringing', in_progress: 'In progress', completed: 'Completed', failed: 'Failed' } as Record<string, string>)[s] ?? titleCase(s);

export const EXCLUSION_LABELS: Record<string, string> = {
  OUT_OF_RADIUS: 'Beyond its travel radius', NOT_VERIFIED: 'Not verified', MARKED_UNAVAILABLE: 'Marked unavailable', CLOSED: 'Closed', CATEGORY_NOT_ACCEPTED: 'Category not accepted',
  NO_CAPACITY: 'No capacity', STORAGE_INCOMPATIBLE: 'Storage incompatible', ALLERGEN_INFO_REQUIRED: 'Needs allergen info', CANNOT_MEET_DEADLINE: 'Cannot meet deadline',
  NO_TRANSPORT: 'No transportation', NO_CALL_CONSENT: 'No call consent',
};

/** An ISO instant as the value a datetime-local input expects, in the browser's own time zone. */
export function toLocalInput(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
