import { describe, expect, it } from 'vitest';
import { haversineMiles, offsetPoint } from '../server/domain/geo';
import { isOpenAt, localParts } from '../server/domain/availability';
import { evaluateOrganizations, type OrgCandidate } from '../server/domain/matching';
import { config } from '../server/config';

const TZ = 'America/New_York';
const at = (iso: string) => new Date(iso);

describe('distance calculations', () => {
  it('returns zero for identical points and ~69 miles per degree of latitude', () => {
    expect(haversineMiles(35, -80, 35, -80)).toBe(0);
    expect(haversineMiles(35, -80, 36, -80)).toBeCloseTo(69.1, 0);
  });
  it('offsetPoint produces the requested straight-line distance', () => {
    const p = offsetPoint(35.2, -80.8, 2.3, 290);
    expect(haversineMiles(35.2, -80.8, p.lat, p.lon)).toBeCloseTo(2.3, 2);
  });
});

describe('operating hours', () => {
  const day = [{ day_of_week: 2, open_minute: 9 * 60, close_minute: 17 * 60 }]; // Tuesday 9-5
  it('handles a same-day window', () => {
    expect(isOpenAt(day, at('2025-01-14T15:00:00Z'), TZ)).toBe(true); // Tue 10:00 local
    expect(isOpenAt(day, at('2025-01-14T23:00:00Z'), TZ)).toBe(false); // Tue 18:00 local
  });
  it('handles windows crossing midnight, including the following morning', () => {
    const night = [{ day_of_week: 2, open_minute: 20 * 60, close_minute: 6 * 60 }]; // Tue 8PM -> Wed 6AM
    expect(isOpenAt(night, at('2025-01-15T04:02:00Z'), TZ)).toBe(true); // Tue 11:02 PM
    expect(isOpenAt(night, at('2025-01-15T09:00:00Z'), TZ)).toBe(true); // Wed 4:00 AM
    expect(isOpenAt(night, at('2025-01-15T12:00:00Z'), TZ)).toBe(false); // Wed 7:00 AM
    expect(isOpenAt(night, at('2025-01-14T20:00:00Z'), TZ)).toBe(false); // Tue 3 PM
  });
  it('treats close=1440 as midnight', () => {
    const w = [{ day_of_week: 2, open_minute: 600, close_minute: 1440 }];
    expect(isOpenAt(w, at('2025-01-15T04:59:00Z'), TZ)).toBe(true);
    expect(localParts(at('2025-01-15T05:00:00Z'), TZ).day).toBe(3);
    expect(isOpenAt(w, at('2025-01-15T05:00:00Z'), TZ)).toBe(false);
  });
});

const base: OrgCandidate = {
  id: 1, name: 'Org', lat: 35.2, lon: -80.8, verification_status: 'verified', after_hours: 0, auto_call_consent: 1, max_capacity: 50, current_need: 50, max_radius_miles: 10,
  transport: 'own_vehicle', storage_refrigerated: 1, storage_freezer: 0, storage_hot_holding: 1, storage_dry: 1, requires_allergen_info: 0, currently_available: 1, response_minutes: 10,
  windows: [{ day_of_week: 2, open_minute: 0, close_minute: 1440 }], categories: ['prepared_meals'], committed: 0,
};
const nowD = at('2025-01-15T04:02:00Z');
const donation = { lat: 35.2, lon: -80.8, deadline: at('2025-01-15T05:00:00Z'), availableQuantity: 40, items: [{ category: 'prepared_meals', storage_method: 'hot_held', allergen_status: 'none' }] };
const ctx = { now: nowD, radiusMiles: 5, config, timeZone: TZ };
const near = { ...base, lat: 35.21, lon: -80.8 };
const run = (o: Partial<OrgCandidate>, d = donation) => evaluateOrganizations(d, [{ ...near, ...o }], ctx)[0];

describe('matching eligibility', () => {
  it('accepts a compatible organization and explains why', () => {
    const r = run({});
    expect(r.eligible).toBe(true);
    expect(r.explanation).toMatch(/miles away/);
    expect(r.explanation).toMatch(/straight-line/);
    expect(r.score).toBeGreaterThan(0);
  });
  it.each([
    ['category', { categories: ['produce'] }, 'CATEGORY_NOT_ACCEPTED'],
    ['capacity', { committed: 50 }, 'NO_CAPACITY'],
    ['storage', { storage_hot_holding: 0 }, 'STORAGE_INCOMPATIBLE'],
    ['transport', { transport: 'none' }, 'NO_TRANSPORT'],
    ['consent', { auto_call_consent: 0 }, 'NO_CALL_CONSENT'],
    ['verification', { verification_status: 'pending' }, 'NOT_VERIFIED'],
    ['availability toggle', { currently_available: 0 }, 'MARKED_UNAVAILABLE'],
    ['closed', { windows: [{ day_of_week: 2, open_minute: 420, close_minute: 1200 }] }, 'CLOSED'],
    ['allergen requirement', { requires_allergen_info: 1 }, 'ALLERGEN_INFO_REQUIRED'],
  ] as const)('excludes on %s', (_n, patch, code) => {
    const d = code === 'ALLERGEN_INFO_REQUIRED' ? { ...donation, items: [{ ...donation.items[0], allergen_status: 'unknown' }] } : donation;
    const r = run(patch as Partial<OrgCandidate>, d);
    expect(r.eligible).toBe(false);
    expect(r.exclusionCodes).toContain(code);
    expect(r.score).toBeNull();
  });
  it('allows a closed organization that offers after-hours pickup', () => {
    expect(run({ windows: [{ day_of_week: 2, open_minute: 420, close_minute: 1200 }], after_hours: 1 }).eligible).toBe(true);
  });
  it('excludes organizations that cannot arrive before the pickup deadline', () => {
    const r = run({ response_minutes: 90 });
    expect(r.exclusionCodes).toContain('CANNOT_MEET_DEADLINE');
  });
  it('does not let a high score override incompatible handling', () => {
    const r = run({ current_need: 100, storage_hot_holding: 0 });
    expect(r.eligible).toBe(false);
    expect(r.score).toBeNull();
  });
  it('omits organizations outside the search radius and ranks by score', () => {
    const far = { ...base, id: 2, lat: 35.4, lon: -80.8 };
    const closer = { ...base, id: 3, lat: 35.205, lon: -80.8 };
    const out = evaluateOrganizations(donation, [far, near, closer], ctx);
    expect(out.map((o) => o.organizationId)).not.toContain(2);
    expect(out[0].organizationId).toBe(3);
    expect(out[0].rank).toBe(1);
  });
  it('weights sum to one', () => {
    expect(Object.values(config.matching.weights).reduce((a, b) => a + b, 0)).toBeCloseTo(1);
  });
});
