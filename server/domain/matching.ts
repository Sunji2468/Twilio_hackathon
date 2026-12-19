import type { ExclusionCode } from '../../shared/domain';
import { haversineMiles } from './geo';
import { formatMinute, isOpenAt, type HoursWindow } from './availability';
import type { AppConfig } from '../config';

export interface OrgCandidate {
  id: number; name: string; lat: number; lon: number; verification_status: string;
  after_hours: number; auto_call_consent: number; max_capacity: number; current_need: number;
  max_radius_miles: number; transport: string; storage_refrigerated: number; storage_freezer: number;
  storage_hot_holding: number; storage_dry: number; requires_allergen_info: number;
  currently_available: number; response_minutes: number;
  windows: HoursWindow[]; categories: string[];
  /** Units already reserved/confirmed (not yet collected) for other donations. */
  committed: number;
}
export interface MatchItemFacts { category: string; storage_method: string; allergen_status: string }
export interface MatchDonationFacts {
  lat: number; lon: number; deadline: Date; availableQuantity: number; items: MatchItemFacts[];
}
export interface MatchContext { now: Date; radiusMiles: number; config: AppConfig; timeZone: string }

export interface ScoreBreakdown { distance: number; deadline: number; capacity: number; availability: number; need: number }
export interface MatchEvaluation {
  organizationId: number; organizationName: string; distanceMiles: number; eligible: boolean;
  exclusionCodes: ExclusionCode[]; score: number | null; breakdown: ScoreBreakdown | null;
  estimatedArrival: string; availableCapacity: number; explanation: string; rank: number | null;
}

const EXCLUSION_TEXT: Record<ExclusionCode, string> = {
  OUT_OF_RADIUS: 'is beyond its own maximum travel radius',
  NOT_VERIFIED: 'has not been verified',
  MARKED_UNAVAILABLE: 'has marked itself unavailable',
  CLOSED: 'is closed at the estimated arrival time and does not offer after-hours pickup',
  CATEGORY_NOT_ACCEPTED: 'does not accept one or more of the listed food categories',
  NO_CAPACITY: 'has no available capacity',
  STORAGE_INCOMPATIBLE: 'lacks the storage required for one or more items',
  ALLERGEN_INFO_REQUIRED: 'requires allergen information that was not provided',
  CANNOT_MEET_DEADLINE: 'cannot arrive before the pickup deadline',
  NO_TRANSPORT: 'has no transportation available',
  NO_CALL_CONSENT: 'has not consented to automated donation calls',
};

const STORAGE_CAPABILITY: Record<string, keyof OrgCandidate | null> = {
  hot_held: 'storage_hot_holding', refrigerated: 'storage_refrigerated', frozen: 'storage_freezer',
  room_temperature: 'storage_dry', unknown: null,
};

const clamp01 = (n: number) => Math.max(0, Math.min(1, n));
const round1 = (n: number) => Math.round(n * 10) / 10;

export function evaluateOrganizations(d: MatchDonationFacts, orgs: OrgCandidate[], ctx: MatchContext): MatchEvaluation[] {
  const { config, now, radiusMiles, timeZone } = ctx;
  const out: MatchEvaluation[] = [];

  for (const o of orgs) {
    const distance = haversineMiles(d.lat, d.lon, o.lat, o.lon);
    if (distance > radiusMiles) continue; // outside the current search radius: not evaluated or shown

    const travelMin = (distance / config.matching.assumedAverageSpeedMph) * 60;
    const arrival = new Date(now.getTime() + (o.response_minutes + travelMin) * 60_000);
    const availableCapacity = Math.max(0, o.max_capacity - o.committed);
    const openAtArrival = isOpenAt(o.windows, arrival, timeZone);
    const openNow = isOpenAt(o.windows, now, timeZone);
    const codes: ExclusionCode[] = [];

    // Mandatory eligibility. Scores are computed only if every check passes.
    if (distance > o.max_radius_miles) codes.push('OUT_OF_RADIUS');
    if (config.matching.requireVerifiedOrganizations && o.verification_status !== 'verified') codes.push('NOT_VERIFIED');
    if (!o.currently_available) codes.push('MARKED_UNAVAILABLE');
    if (!openAtArrival && !o.after_hours) codes.push('CLOSED');
    if (d.items.some((i) => !o.categories.includes(i.category))) codes.push('CATEGORY_NOT_ACCEPTED');
    if (availableCapacity <= 0) codes.push('NO_CAPACITY');
    if (d.items.some((i) => { const cap = STORAGE_CAPABILITY[i.storage_method]; return cap ? !o[cap] : false; })) codes.push('STORAGE_INCOMPATIBLE');
    if (o.requires_allergen_info && d.items.some((i) => i.allergen_status === 'unknown')) codes.push('ALLERGEN_INFO_REQUIRED');
    if (arrival.getTime() > d.deadline.getTime()) codes.push('CANNOT_MEET_DEADLINE');
    if (o.transport === 'none') codes.push('NO_TRANSPORT');
    if (config.matching.requireCallConsent && !o.auto_call_consent) codes.push('NO_CALL_CONSENT');

    const miles = round1(distance);
    const base = { organizationId: o.id, organizationName: o.name, distanceMiles: distance, estimatedArrival: arrival.toISOString(), availableCapacity };

    if (codes.length) {
      out.push({ ...base, eligible: false, exclusionCodes: codes, score: null, breakdown: null, rank: null,
        explanation: `Excluded: this organization is approximately ${miles} miles away (straight-line, simulated) and ${codes.map((c) => EXCLUSION_TEXT[c]).join('; ')}.` });
      continue;
    }

    const w = config.matching.weights;
    const window = d.deadline.getTime() - now.getTime();
    const breakdown: ScoreBreakdown = {
      distance: clamp01(1 - distance / radiusMiles),
      deadline: window > 0 ? clamp01((d.deadline.getTime() - arrival.getTime()) / window) : 0,
      capacity: d.availableQuantity > 0 ? clamp01(availableCapacity / d.availableQuantity) : 0,
      availability: openNow ? 1 : 0.6,
      need: clamp01(o.current_need / 100),
    };
    const score = Math.round(100 * (w.distance * breakdown.distance + w.deadline * breakdown.deadline + w.capacity * breakdown.capacity
      + w.availability * breakdown.availability + w.need * breakdown.need));

    const parts = [`approximately ${miles} miles away (straight-line, simulated)`, 'accepts the listed food categories',
      availableCapacity >= d.availableQuantity ? 'has sufficient capacity' : `has capacity for up to ${availableCapacity} units`,
      openNow ? 'is currently open' : 'is available for after-hours pickup'];
    out.push({ ...base, eligible: true, exclusionCodes: [], score, breakdown, rank: null,
      explanation: `This organization is ${parts.join(', ')}. Estimated arrival ${formatMinute(minuteOf(arrival, timeZone))} (planning estimate, not a guarantee).` });
  }

  const eligible = out.filter((e) => e.eligible).sort((a, b) => (b.score! - a.score!) || (a.distanceMiles - b.distanceMiles) || (a.organizationId - b.organizationId));
  eligible.forEach((e, i) => (e.rank = i + 1));
  const rest = out.filter((e) => !e.eligible).sort((a, b) => a.distanceMiles - b.distanceMiles);
  return [...eligible, ...rest];
}

function minuteOf(date: Date, tz: string): number {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(date);
  return Number(p.find((x) => x.type === 'hour')!.value) * 60 + Number(p.find((x) => x.type === 'minute')!.value);
}
