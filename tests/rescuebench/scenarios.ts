/**
 * RescueBench scenarios. Each scenario rebuilds the fictional fixture, drives the real services (the same code the
 * HTTP routes and voice agent call), and records named checks with expected and actual values plus measured metrics.
 * After every scenario an accounting audit re-derives quantities from the database and compares them with the
 * analytics service. Nothing here calls Twilio, OpenAI or any network service.
 */
import { performance } from 'node:perf_hooks';
import { getDb } from '../../server/db/connection';
import { config } from '../../server/config';
import { createDonation, cancelDonation } from '../../server/services/donationService';
import { quantities } from '../../server/services/quantities';
import { reserveQuantity } from '../../server/services/reservationService';
import { cancelPickup, confirmHandover, confirmPickup, updatePickupStatus } from '../../server/services/pickupService';
import { recordOrganizationResponse, requestOutboundCall, updateCallStatus } from '../../server/services/voiceOps';
import { advanceClock } from '../../server/services/clock';
import { sweep } from '../../server/services/maintenance';
import { computeAnalytics } from '../../server/services/analytics';
import { issuePickupLink, reportGpsState, simulatorContext, startTracking, submitPosition, trackView, trackingClock } from '../../server/services/trackingService';
import { computeTrackState } from '../../shared/tracking';
import { evaluateOrganizations, type OrgCandidate } from '../../server/domain/matching';
import { SYSTEM, type Row } from '../../server/services/types';
import type { DonationInput } from '../../server/schemas';
import { BENCH_NOW, EXPECTED_ELIGIBLE_FOR_HOT_MEALS, EXPECTED_EXCLUSION, ORGS, RESTAURANT, buildFixture, hotMeals, type Bench, type OrgKey } from './fixtures';

export interface Check { name: string; expected: unknown; actual: unknown; pass: boolean }
export interface ScenarioResult { id: string; title: string; checks: Check[]; metrics: Record<string, number | string>; durationMs: number; pass: boolean; error?: string }
type Ctx = { b: Bench; check: (name: string, expected: unknown, actual: unknown) => void; metric: (k: string, v: number | string) => void };

const json = (v: unknown) => JSON.stringify(v);
const one = async (sql: string, ...a: unknown[]) => await getDb().prepare(sql).get(...a) as Row;
const all = async (sql: string, ...a: unknown[]) => await getDb().prepare(sql).all(...a) as Row[];
const errCode = async (p: Promise<unknown>) => { try { await p; return 'OK'; } catch (e) { return (e as { code?: string }).code ?? String(e); } };
let seq = 0;
const eid = (s: string) => `bench-${s}-${++seq}`;
const eta = (min: number) => new Date(Date.parse(BENCH_NOW) + min * 60_000).toISOString();
const accept = (b: Bench, donationId: number, k: OrgKey, quantity: number, eventId = eid('accept')) =>
  recordOrganizationResponse({ eventId, donationId, organizationId: b.org[k], outcome: quantity ? 'accepted' : 'declined', quantity, handlingConfirmed: true, estimatedPickupAt: eta(30), channel: 'voice' });
const matchRows = (id: number) => all('SELECT organization_id, eligible, exclusion_codes, rank, call_status FROM rescuerelay_donation_matches WHERE donation_id = ?', id);
const keyOf = (b: Bench, orgId: number) => (Object.entries(b.org).find(([, v]) => v === orgId)?.[0] ?? `#${orgId}`) as OrgKey;
/** Drives a confirmed pickup to "arrived" as the organization would. */
async function arrive(b: Bench, pickupId: number, k: OrgKey) {
  await updatePickupStatus(pickupId, 'en_route', b.orgActor(k));
  await updatePickupStatus(pickupId, 'arrived', b.orgActor(k));
}
const codeOf = async (pickupId: number) => (await one('SELECT confirmation_code c FROM rescuerelay_pickups WHERE id = ?', pickupId)).c as string;

const SCENARIOS: { id: string; title: string; run: (c: Ctx) => Promise<void> }[] = [
  {
    id: 'late-night-availability', title: 'Late-night availability (11:02 PM)',
    async run({ b, check, metric }) {
      const t0 = performance.now();
      const id = await createDonation(hotMeals(b), { source: 'manual', actorLabel: 'bench' });
      metric('createAndMatchMs', Math.round(performance.now() - t0));
      const rows = await matchRows(id);
      const eligible = rows.filter((r) => r.eligible).map((r) => keyOf(b, r.organization_id)).sort();
      check('eligible set equals the organizations open now or offering after-hours pickup', [...EXPECTED_ELIGIBLE_FOR_HOT_MEALS].sort(), eligible);
      const daytime = rows.find((r) => r.organization_id === b.org.daytime);
      check('daytime pantry is excluded as CLOSED', true, !!daytime && !daytime.eligible && String(daytime.exclusion_codes).includes('CLOSED'));
      const top = rows.find((r) => r.rank === 1);
      check('overnight shelter (open now, nearer) ranks above the after-hours collective', 'lateOwl', top && keyOf(b, top.organization_id));
      check('donation is awaiting a match', 'awaiting_match', (await one('SELECT status FROM rescuerelay_donations WHERE id = ?', id)).status);
    },
  },
  {
    id: 'incompatible-categories', title: 'Incompatible food categories and storage',
    async run({ b, check }) {
      const meals = await createDonation(hotMeals(b), { source: 'manual', actorLabel: 'bench' });
      const rows = await matchRows(meals);
      for (const [k, code] of Object.entries(EXPECTED_EXCLUSION) as [OrgKey, string][]) {
        const r = rows.find((x) => x.organization_id === b.org[k]);
        check(`${k} excluded with ${code}`, true, !!r && !r.eligible && String(r.exclusion_codes).includes(code));
      }
      const greens = (servings?: number): DonationInput => ({ ...hotMeals(b), items: [{ ...hotMeals(b).items[0], name: '[RescueBench] Mixed greens', category: 'produce', unit: 'kg', servings, quantity: 12, storageMethod: 'refrigerated', handlingHistory: 'Refrigerated (fictional)' }] as DonationInput['items'] });
      const unknown = await createDonation(greens(undefined), { source: 'manual', actorLabel: 'bench' });
      check('12 kg with unknown servings is held for manual review and nobody is contacted', ['needs_review', 0],
        [(await one('SELECT status FROM rescuerelay_donations WHERE id = ?', unknown)).status, (await matchRows(unknown)).length]);
      const produce = await createDonation(greens(24), { source: 'manual', actorLabel: 'bench' });
      const pe = (await matchRows(produce)).filter((r) => r.eligible).map((r) => keyOf(b, r.organization_id)).sort();
      check('produce donation reaches the produce co-op and the overnight shelter only', ['lateOwl', 'produceOnly'], pe);
      check('reserving for an excluded organization is refused', 'ORGANIZATION_NOT_ELIGIBLE', await errCode(reserveQuantity({ donationId: meals, organizationId: b.org.produceOnly, quantity: 5, actorLabel: 'bench' })));
    },
  },
  {
    id: 'partial-allocations', title: 'Partial allocations across two organizations',
    async run({ b, check }) {
      const id = await createDonation(hotMeals(b, 40), { source: 'manual', actorLabel: 'bench' });
      const r1 = await accept(b, id, 'lateOwl', 25);
      check('first organization takes part of the food', 'partial', r1.result.outcome);
      check('15 meals remain available after a 25-meal partial acceptance', 15, (await quantities(id)).available);
      check('status is partially matched', 'partially_matched', (await one('SELECT status FROM rescuerelay_donations WHERE id = ?', id)).status);
      check('requesting more than remains is refused', 'INSUFFICIENT_AVAILABLE', await errCode(accept(b, id, 'afterHours', 20)));
      const r2 = await accept(b, id, 'afterHours', 15);
      check('second organization takes the remainder', 'accepted', r2.result.outcome);
      const q = await quantities(id);
      check('allocation is complete with nothing over-allocated', { reserved: 40, available: 0 }, { reserved: q.reserved, available: q.available });
      check('status is matched', 'matched', (await one('SELECT status FROM rescuerelay_donations WHERE id = ?', id)).status);
      check('organization capacity is enforced (overnight shelter holds 25 of 30)', 'EXCEEDS_ORG_CAPACITY',
        await errCode(reserveQuantity({ donationId: await createDonation(hotMeals(b, 40), { source: 'manual', actorLabel: 'bench' }), organizationId: b.org.lateOwl, quantity: 10, actorLabel: 'bench' })));
    },
  },
  {
    id: 'concurrent-reservations', title: 'Concurrent reservations for the same food',
    async run({ b, check, metric }) {
      const TRIALS = 15;
      let overAllocated = 0, bothSucceeded = 0, exactlyOne = 0;
      const lat: number[] = [];
      for (let i = 0; i < TRIALS; i++) {
        const id = await createDonation(hotMeals(b, 40), { source: 'manual', actorLabel: 'bench' });
        const t0 = performance.now();
        const res = await Promise.allSettled([
          reserveQuantity({ donationId: id, organizationId: b.org.lateOwl, quantity: 25, actorLabel: 'bench' }),
          reserveQuantity({ donationId: id, organizationId: b.org.afterHours, quantity: 25, actorLabel: 'bench' }),
        ]);
        lat.push(performance.now() - t0);
        const ok = res.filter((r) => r.status === 'fulfilled').length;
        const q = await quantities(id);
        if (q.reserved + q.confirmed + q.collected > q.offered || q.available < 0) overAllocated++;
        if (ok === 2) bothSucceeded++;
        if (ok === 1) exactlyOne++;
        await cancelDonation(id, 'RescueBench trial cleanup', 'bench'); // releases capacity for the next trial
      }
      check(`over-allocations in ${TRIALS} races of 25+25 against 40 meals`, 0, overAllocated);
      check('every race had exactly one winner', TRIALS, exactlyOne);
      check('no race let both organizations reserve', 0, bothSucceeded);
      lat.sort((x, y) => x - y);
      metric('raceTrials', TRIALS);
      metric('raceP50Ms', Math.round(lat[Math.floor(lat.length / 2)]));
      metric('raceMaxMs', Math.round(lat[lat.length - 1]));
    },
  },
  {
    id: 'duplicate-voice-callbacks', title: 'Duplicate voice callbacks and retried webhooks',
    async run({ b, check }) {
      const id = await createDonation(hotMeals(b, 40), { source: 'manual', actorLabel: 'bench' });
      const call = await requestOutboundCall({ eventId: 'bench-call-1', donationId: id, organizationId: b.org.lateOwl });
      const again = await requestOutboundCall({ eventId: 'bench-call-1', donationId: id, organizationId: b.org.lateOwl });
      check('a retried outbound-call request returns the same call', [false, true, call.result.callId], [call.duplicate, again.duplicate, again.result.callId]);
      check('only one outbound call row exists', 1, Number((await one(`SELECT COUNT(*)::int n FROM rescuerelay_voice_calls WHERE donation_id = ? AND direction = 'outbound'`, id)).n));
      const evt = 'bench-callback-accept-1';
      const burst = await Promise.all([accept(b, id, 'lateOwl', 20, evt), accept(b, id, 'lateOwl', 20, evt), accept(b, id, 'lateOwl', 20, evt)]);
      const later = await accept(b, id, 'lateOwl', 20, evt);
      check('three simultaneous deliveries of one callback create one reservation', 1, Number((await one('SELECT COUNT(*)::int n FROM rescuerelay_reservations WHERE donation_id = ?', id)).n));
      check('duplicates are flagged and return the same pickup', true, [...burst, later].filter((r) => r.duplicate).length === 3 && new Set([...burst, later].map((r) => r.result.pickupId)).size === 1);
      check('reserved quantity counts the callback once', 20, (await quantities(id)).reserved);
      check('a second, different acceptance from the same organization is refused', 'ALREADY_RESERVED', await errCode(accept(b, id, 'lateOwl', 5)));
    },
  },
  {
    id: 'unanswered-calls', title: 'Unanswered calls',
    async run({ b, check }) {
      const id = await createDonation(hotMeals(b, 40), { source: 'manual', actorLabel: 'bench' });
      const c1 = await requestOutboundCall({ eventId: eid('call'), donationId: id, organizationId: b.org.lateOwl });
      await updateCallStatus(c1.result.callId, { eventId: eid('noans'), status: 'no_answer', reason: 'Rang out (fictional)' });
      check('no answer is recorded on the match', 'no_answer', (await one('SELECT call_status s FROM rescuerelay_donation_matches WHERE donation_id = ? AND organization_id = ?', id, b.org.lateOwl)).s);
      check('the food stays available and the donation stays open', [40, 'awaiting_match'], [(await quantities(id)).available, (await one('SELECT status FROM rescuerelay_donations WHERE id = ?', id)).status]);
      check('the next eligible organization can still be called', 'OK', await errCode(requestOutboundCall({ eventId: eid('call'), donationId: id, organizationId: b.org.afterHours })));
      const c2 = (await one(`SELECT id FROM rescuerelay_voice_calls WHERE donation_id = ? AND organization_id = ?`, id, b.org.afterHours)).id as number;
      await updateCallStatus(c2, { eventId: eid('noans'), status: 'no_answer' });
      const d = await one('SELECT status, unmatched_reason FROM rescuerelay_donations WHERE id = ?', id);
      check('when every eligible organization fails to answer, the donation is unmatched with a stated reason', ['unmatched', true], [d.status, !!d.unmatched_reason]);
      check('unanswered calls never count as rescued food', 0, (await computeAnalytics()).headline!.mealsRescued);
    },
  },
  {
    id: 'transport-limitations', title: 'Transport and travel-radius limitations',
    async run({ b, check }) {
      const id = await createDonation(hotMeals(b, 40), { source: 'manual', actorLabel: 'bench' });
      const rows = await matchRows(id);
      const nv = rows.find((r) => r.organization_id === b.org.noVan), sr = rows.find((r) => r.organization_id === b.org.shortRange);
      check('organization without transport is excluded with NO_TRANSPORT', true, !!nv && !nv.eligible && String(nv.exclusion_codes).includes('NO_TRANSPORT'));
      check('organization beyond its own travel radius is excluded with OUT_OF_RADIUS', true, !!sr && !sr.eligible && String(sr.exclusion_codes).includes('OUT_OF_RADIUS'));
      check('no call can be placed to an organization without transport', 'ORGANIZATION_NOT_ELIGIBLE', await errCode(requestOutboundCall({ eventId: eid('call'), donationId: id, organizationId: b.org.noVan })));
      const tight = await createDonation(hotMeals(b, 10, 12), { source: 'manual', actorLabel: 'bench' });
      const t = await matchRows(tight);
      check('with a 12-minute deadline, organizations that cannot arrive in time are excluded (CANNOT_MEET_DEADLINE)', true,
        t.filter((r) => String(r.exclusion_codes).includes('CANNOT_MEET_DEADLINE')).length >= 2);
    },
  },
  {
    id: 'expired-reservations', title: 'Expired reservations and missed deadlines',
    async run({ b, check }) {
      const id = await createDonation(hotMeals(b, 40, 90), { source: 'manual', actorLabel: 'bench' });
      const r = await accept(b, id, 'lateOwl', 20);
      await advanceClock(config.reservationTtlMinutes + 1);
      const s = await sweep();
      check('an unconfirmed reservation expires after the TTL', ['expired', 1], [(await one('SELECT status FROM rescuerelay_reservations WHERE id = ?', r.result.reservationId)).status, s.expiredReservations]);
      check('expired quantity returns to available', 40, (await quantities(id)).available);
      const r2 = await accept(b, id, 'afterHours', 20);
      await confirmPickup(r2.result.pickupId!, b.restaurantActor);
      await advanceClock(config.reservationTtlMinutes + 1);
      await sweep();
      check('a reservation the restaurant confirmed does not expire on the TTL', 'confirmed', (await one('SELECT status FROM rescuerelay_reservations WHERE id = ?', r2.result.reservationId)).status);
      await advanceClock(60); // now past the 90-minute pickup deadline
      await sweep();
      const d = await one('SELECT status FROM rescuerelay_donations WHERE id = ?', id);
      check('past the deadline with nothing collected, the donation expires', 'expired', d.status);
      const a = await computeAnalytics();
      check('expired donations count as unsuccessful, never as rescued', [0, 1], [a.headline!.mealsRescued, a.headline!.donations.unsuccessful]);
    },
  },
  {
    id: 'cancelled-pickups', title: 'Cancelled pickups',
    async run({ b, check }) {
      const id = await createDonation(hotMeals(b, 40), { source: 'manual', actorLabel: 'bench' });
      const r = await accept(b, id, 'lateOwl', 25);
      await confirmPickup(r.result.pickupId!, b.restaurantActor);
      check('cancelling without a reason is refused', 'REASON_REQUIRED', await errCode(cancelPickup(r.result.pickupId!, '  ', b.orgActor('lateOwl'))));
      check('another organization cannot cancel this pickup', 'FORBIDDEN', await errCode(cancelPickup(r.result.pickupId!, 'not mine', b.orgActor('afterHours'))));
      await cancelPickup(r.result.pickupId!, 'Driver unavailable (fictional)', b.orgActor('lateOwl'));
      check('pickup is cancelled and its reservation released', ['cancelled', 'released'], [
        (await one('SELECT status FROM rescuerelay_pickups WHERE id = ?', r.result.pickupId)).status, (await one('SELECT status FROM rescuerelay_reservations WHERE id = ?', r.result.reservationId)).status]);
      check('the full quantity is available again', 40, (await quantities(id)).available);
      const r2 = await accept(b, id, 'afterHours', 25);
      await confirmPickup(r2.result.pickupId!, b.restaurantActor);
      await arrive(b, r2.result.pickupId!, 'afterHours');
      await confirmHandover(r2.result.pickupId!, { code: await codeOf(r2.result.pickupId!) }, b.restaurantActor);
      check('a completed pickup cannot be cancelled afterwards', 'INVALID_TRANSITION', await errCode(cancelPickup(r2.result.pickupId!, 'too late', b.orgActor('afterHours'))));
      check('only the completed handover is counted (25, not 50)', 25, (await computeAnalytics()).headline!.mealsRescued);
    },
  },
  {
    id: 'gps-interruptions', title: 'GPS interruptions during a pickup',
    async run({ b, check }) {
      const real = trackingClock.now;
      let t = Date.parse(BENCH_NOW) + 60_000;
      trackingClock.now = () => t;
      try {
        const id = await createDonation(hotMeals(b, 20), { source: 'manual', actorLabel: 'bench' });
        const r = await accept(b, id, 'lateOwl', 20);
        const pid = r.result.pickupId!;
        await confirmPickup(pid, b.restaurantActor);
        const link = await issuePickupLink(pid, 'bench', { simulated: true });
        const ctx = async () => simulatorContext(link.sessionId);
        const state = async () => { const v = await trackView(link.sessionId); return v ? computeTrackState(v.track, t, config.tracking.staleAfterMs).state : 'none'; };
        check('before the collector starts, tracking is not started', 'not_started', await state());
        await startTracking(await ctx(), true);
        const pos = (dLat: number) => ({ lat: RESTAURANT.lat + 0.02 - dLat, lon: RESTAURANT.lon, accuracy: 15, heading: 180, speed: 10, timestamp: t });
        await submitPosition(await ctx(), pos(0), 'simulated');
        check('a fresh simulated position shows as simulated GPS (never as live)', 'simulated', await state());
        t += config.tracking.staleAfterMs + 5_000;
        check('no update for longer than the stale threshold shows as stale', 'stale', await state());
        await reportGpsState(await ctx(), 'unavailable');
        check('a device that loses its fix shows as unavailable', 'unavailable', await state());
        t += 5_000;
        await submitPosition(await ctx(), pos(0.01), 'simulated');
        check('tracking recovers when positions resume', 'simulated', await state());
        await updatePickupStatus(pid, 'arrived', b.orgActor('lateOwl'));
        await confirmHandover(pid, { code: await codeOf(pid) }, b.restaurantActor);
        check('the handover succeeds despite the interruption', 'completed', (await one('SELECT status FROM rescuerelay_pickups WHERE id = ?', pid)).status);
        check('tracking ends after the handover', 'ended', await state());
      } finally { trackingClock.now = real; }
    },
  },
  {
    id: 'confirmed-handovers', title: 'Confirmed handovers and rescue accounting',
    async run({ b, check }) {
      const id = await createDonation(hotMeals(b, 40), { source: 'manual', actorLabel: 'bench' });
      const r = await accept(b, id, 'lateOwl', 25);
      const r2 = await accept(b, id, 'afterHours', 15);
      for (const [x, k] of [[r, 'lateOwl'], [r2, 'afterHours']] as const) { await confirmPickup(x.result.pickupId!, b.restaurantActor); await arrive(b, x.result.pickupId!, k); }
      check('reserved, confirmed and arrived food is not yet rescued', 0, (await computeAnalytics()).headline!.mealsRescued);
      check('a wrong confirmation code is refused', 'INVALID_CODE', await errCode(confirmHandover(r.result.pickupId!, { code: 'WRONG1' }, b.restaurantActor)));
      check('the organization cannot confirm its own handover', 'FORBIDDEN', await errCode(confirmHandover(r.result.pickupId!, { code: await codeOf(r.result.pickupId!) }, b.orgActor('lateOwl'))));
      await confirmHandover(r.result.pickupId!, { code: await codeOf(r.result.pickupId!) }, b.restaurantActor);
      await confirmHandover(r2.result.pickupId!, { code: await codeOf(r2.result.pickupId!), collectedQuantity: 10 }, b.restaurantActor);
      const q = await quantities(id);
      check('collected quantity records what was handed over (25 + 10)', 35, q.collected);
      check('the 5 meals not collected reopen for matching', 5, q.available);
      await advanceClock(120); await sweep();
      const a = await computeAnalytics();
      check('meals rescued equals confirmed handovers only', 35, a.headline!.mealsRescued);
      check('a donation collected in part is partial, not completed', { completed: 0, partial: 1 }, { completed: a.headline!.donations.completed, partial: a.headline!.donations.partial });
      const full = await createDonation(hotMeals(b, 20, 300), { source: 'manual', actorLabel: 'bench' });
      const f = await accept(b, full, 'lateOwl', 20);
      await confirmPickup(f.result.pickupId!, SYSTEM); await arrive(b, f.result.pickupId!, 'lateOwl');
      await confirmHandover(f.result.pickupId!, { code: await codeOf(f.result.pickupId!) }, b.restaurantActor);
      const a2 = await computeAnalytics();
      check('a fully collected donation is completed and adds its meals', [1, 55], [a2.headline!.donations.completed, a2.headline!.mealsRescued]);
    },
  },
];

/** Re-derives every donation's quantities from reservations and checks them against status and analytics. */
async function accountingAudit(): Promise<Check[]> {
  const out: Check[] = [];
  const ds = await all('SELECT id, status, total_quantity, tracking_unit FROM rescuerelay_donations');
  let bad = 0, falseComplete = 0, mealsFromRows = 0;
  for (const d of ds) {
    const q = await quantities(d.id);
    if (q.available < 0 || q.reserved + q.confirmed + q.collected > q.offered) bad++;
    if (d.status === 'completed' && q.collected < q.offered) falseComplete++;
    if (d.tracking_unit === 'meals') mealsFromRows += q.collected;
  }
  out.push({ name: 'audit: no donation is over-allocated', expected: 0, actual: bad, pass: bad === 0 });
  out.push({ name: 'audit: no donation is marked completed without full collection', expected: 0, actual: falseComplete, pass: falseComplete === 0 });
  const a = await computeAnalytics();
  out.push({ name: 'audit: analytics meals equal the collected meal quantities in the database', expected: mealsFromRows, actual: a.headline!.mealsRescued, pass: a.headline!.mealsRescued === mealsFromRows });
  const h = a.headline!.donations;
  const sum = h.completed + h.partial + h.inProgress + h.unsuccessful;
  out.push({ name: 'audit: every relevant donation has exactly one outcome', expected: h.relevant, actual: sum, pass: sum === h.relevant });
  return out;
}

export async function runScenario(s: (typeof SCENARIOS)[number]): Promise<ScenarioResult> {
  const checks: Check[] = [], metrics: Record<string, number | string> = {};
  const t0 = performance.now();
  let error: string | undefined;
  try {
    const b = await buildFixture();
    await s.run({ b, metric: (k, v) => { metrics[k] = v; }, check: (name, expected, actual) => checks.push({ name, expected, actual, pass: json(expected) === json(actual) }) });
    checks.push(...await accountingAudit());
  } catch (e) { error = (e as Error).stack ?? String(e); }
  const durationMs = Math.round(performance.now() - t0);
  return { id: s.id, title: s.title, checks, metrics, durationMs, error, pass: !error && checks.every((c) => c.pass) };
}
export const scenarios = SCENARIOS;

/** Matching performance: end-to-end donation intake + matching against the fixture, and the pure ranking function at scale. */
export async function matchingPerformance(): Promise<Record<string, number>> {
  const b = await buildFixture();
  const N = 25, lat: number[] = [];
  for (let i = 0; i < N; i++) {
    const t0 = performance.now();
    const id = await createDonation(hotMeals(b, 10, 300), { source: 'manual', actorLabel: 'bench' });
    lat.push(performance.now() - t0);
    await cancelDonation(id, 'RescueBench perf cleanup', 'bench');
  }
  lat.sort((x, y) => x - y);
  // Pure evaluation: 1,000 synthetic fictional candidates scattered within 15 miles.
  const candidates: OrgCandidate[] = Array.from({ length: 1000 }, (_, i) => ({
    id: i + 1, name: `[RescueBench] Synthetic org ${i + 1} (fictional)`, lat: RESTAURANT.lat + ((i * 37) % 200 - 100) / 1000, lon: RESTAURANT.lon + ((i * 53) % 200 - 100) / 1000,
    verification_status: 'verified', after_hours: i % 3 === 0 ? 1 : 0, auto_call_consent: 1, max_capacity: 20 + (i % 50), current_need: i % 100, max_radius_miles: 5 + (i % 10),
    transport: i % 17 === 0 ? 'none' : 'own_vehicle', storage_refrigerated: 1, storage_freezer: 0, storage_hot_holding: i % 4 === 0 ? 0 : 1, storage_dry: 1, requires_allergen_info: 0,
    currently_available: 1, response_minutes: 10, windows: [0, 1, 2, 3, 4, 5, 6].map((d) => ({ day_of_week: d, open_minute: i % 2 ? 20 * 60 : 9 * 60, close_minute: i % 2 ? 6 * 60 : 17 * 60 })),
    categories: i % 5 === 0 ? ['produce'] : ['prepared_meals', 'produce'], committed: 0,
  }));
  const facts = { lat: RESTAURANT.lat, lon: RESTAURANT.lon, deadline: new Date(Date.parse(BENCH_NOW) + 90 * 60_000), availableQuantity: 40,
    items: [{ category: 'prepared_meals', storage_method: 'hot_held', allergen_status: 'none' }] };
  const ctx = { now: new Date(BENCH_NOW), radiusMiles: 15, config, timeZone: config.timezone };
  evaluateOrganizations(facts, candidates, ctx); // warm-up
  const R = 20, t1 = performance.now();
  let eligible = 0;
  for (let i = 0; i < R; i++) eligible = evaluateOrganizations(facts, candidates, ctx).filter((e) => e.eligible).length;
  const perEval = (performance.now() - t1) / R;
  return {
    intakeSamples: N, intakeP50Ms: Math.round(lat[Math.floor(N / 2)]), intakeP95Ms: Math.round(lat[Math.ceil(N * 0.95) - 1]), intakeMaxMs: Math.round(lat[N - 1]),
    rankCandidates: candidates.length, rankMsPerEvaluation: Math.round(perEval * 100) / 100, rankEligible: eligible,
  };
}
export { ORGS };
