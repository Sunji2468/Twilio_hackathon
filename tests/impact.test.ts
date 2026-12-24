import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../server/app';
import { getDb } from '../server/db/connection';
import { computeAnalytics } from '../server/services/analytics';
import { advanceClock, now } from '../server/services/clock';
import { addDays, inRange, localDay, otherUnitLabel, resolveRange, startOfLocalDay } from '../server/services/impactRange';
import { approveReview, cancelDonation, createDonation } from '../server/services/donationService';
import { confirmHandover, confirmPickup, updatePickupStatus } from '../server/services/pickupService';
import { sweep } from '../server/services/maintenance';
import { recordOrganizationResponse } from '../server/services/voiceOps';
import type { Actor, Row } from '../server/services/types';
import { donationInput, freshDb, LATE_NIGHT, minutesAfter, orgId, restaurantId } from './helpers';

const TZ = 'America/New_York';
const one = async (sql: string, ...a: unknown[]) => await getDb().prepare(sql).get(...a) as Row;
let n = 0;
const eid = () => `imp-${++n}-${Math.random().toString(16).slice(2)}`;
/** The test day: LATE_NIGHT is 11:02 PM on 14 January 2025 in the app time zone. Seeded history is dated elsewhere, so this range isolates the test's own donations. */
const DAY = { key: 'custom' as const, from: '2025-01-14', to: '2025-01-14' };
const DAYS = { key: 'custom' as const, from: '2025-01-14', to: '2025-01-16' };
const impact = async (range: { key?: 'custom' | '7d' | '30d' | '90d' | 'all'; from?: string; to?: string } = DAY, rid?: number) => (await computeAnalytics(rid, resolveRange(range, now(), TZ))) as Row & { headline: any; rescuedByDay: { day: string; meals: number }[] };
const restaurantActor = async (): Promise<Actor> => ({ role: 'restaurant', label: 'Maple', restaurantId: await restaurantId() });
const orgActor = (oid: number): Actor => ({ role: 'organization', label: 'Org', organizationId: oid });

async function create(over: Parameters<typeof donationInput>[0] = {}, item: Record<string, unknown> = {}) {
  const id = await createDonation(await donationInput(over, item), { source: 'manual', actorLabel: 't' });
  if ((await one('SELECT status FROM rescuerelay_donations WHERE id = ?', id)).status === 'needs_review') await approveReview(id, 'Admin');
  return id;
}
async function accept(donationId: number, org: string, quantity: number) {
  return (await recordOrganizationResponse({ eventId: eid(), donationId, organizationId: await orgId(org), outcome: quantity ? 'accepted' : 'declined', quantity, handlingConfirmed: true, estimatedPickupAt: minutesAfter(LATE_NIGHT, 30), channel: 'dashboard' } as never)).result as { pickupId: number; confirmationCode: string };
}
/** Accepts, confirms and hands over: the only path that records food as rescued. */
async function rescue(donationId: number, org: string, quantity: number) {
  const r = await accept(donationId, org, quantity), oid = await orgId(org);
  await confirmPickup(r.pickupId, await restaurantActor());
  for (const s of ['preparing', 'en_route', 'arrived', 'food_collected'] as const) await updatePickupStatus(r.pickupId, s, orgActor(oid));
  await confirmHandover(r.pickupId, { code: r.confirmationCode }, await restaurantActor());
}
beforeEach(async () => { await freshDb(); });

describe('date ranges', () => {
  const noon = new Date('2025-01-15T17:00:00Z'); // 12:00 PM on 15 January in New York
  it('resolves the presets in the app time zone, ending with today', () => {
    const r = resolveRange({ key: '7d' }, noon, TZ);
    expect([r.fromDay, r.toDay, r.label]).toEqual(['2025-01-09', '2025-01-15', 'Last 7 days']);
    expect(r.from!.toISOString()).toBe('2025-01-09T05:00:00.000Z'); expect(r.to!.toISOString()).toBe('2025-01-16T05:00:00.000Z');
    expect(resolveRange({ key: '30d' }, noon, TZ).fromDay).toBe('2024-12-17');
    expect(resolveRange({ key: 'all' }, noon, TZ)).toMatchObject({ from: null, to: null, label: 'All time' });
  });
  it('uses the local calendar day, not the UTC date', () => {
    const lateEvening = new Date('2025-01-15T04:02:00Z'); // still 14 January in New York
    expect(localDay(lateEvening, TZ)).toBe('2025-01-14'); expect(resolveRange({ key: '7d' }, lateEvening, TZ).toDay).toBe('2025-01-14');
  });
  it('handles daylight-saving changes', () => {
    expect(startOfLocalDay('2025-03-09', TZ).toISOString()).toBe('2025-03-09T05:00:00.000Z'); // still EST at midnight
    expect(startOfLocalDay('2025-03-10', TZ).toISOString()).toBe('2025-03-10T04:00:00.000Z'); // EDT the next day
    expect(addDays('2025-02-28', 1)).toBe('2025-03-01');
  });
  it('validates custom ranges', () => {
    expect(() => resolveRange({ key: 'custom', from: '2025-02-30', to: '2025-03-01' }, noon, TZ)).toThrow(/start date/);
    expect(() => resolveRange({ key: 'custom', from: '2025-03-02', to: '2025-03-01' }, noon, TZ)).toThrow(/not be after/);
    expect(() => resolveRange({ key: 'custom', from: '2025-03-01' }, noon, TZ)).toThrow(/end date/);
    const r = resolveRange({ key: 'custom', from: '2025-01-14', to: '2025-01-14' }, noon, TZ);
    expect(inRange(r, '2025-01-15T04:02:00.000Z')).toBe(true);   // 11:02 PM on the 14th
    expect(inRange(r, '2025-01-15T05:00:00.000Z')).toBe(false);  // midnight on the 15th
    expect(inRange(r, null)).toBe(false); expect(inRange(resolveRange({ key: 'all' }, noon, TZ), null)).toBe(true);
  });
  it('names a unit only when the whole donation uses it', () => {
    expect(otherUnitLabel(['kg'])).toBe('kg'); expect(otherUnitLabel(['kg', 'kg'])).toBe('kg'); expect(otherUnitLabel(['kg', 'trays'])).toBe('mixed'); expect(otherUnitLabel([])).toBe('mixed');
  });
});

describe('Impact figures', () => {
  it('shows zeros, not errors, when there are no donations in the period', async () => {
    for (const range of [DAY, { key: 'custom' as const, from: '2030-01-01', to: '2030-01-31' }]) {
      const a = await impact(range);
      expect(a.headline).toMatchObject({ mealsRescued: 0, otherQuantities: [], avgMatchingMinutes: null, donations: { relevant: 0, completed: 0, partial: 0, inProgress: 0, unsuccessful: 0, cancelled: 0 } });
      expect(a.rescuedByDay).toEqual([]); expect(a.successRate).toBeNull(); expect(a.categories).toEqual([]); expect(a.failures).toEqual([]);
      expect(a.byHour.reduce((s: number, h: { donations: number }) => s + h.donations, 0)).toBe(0);
    }
  });
  it('counts a pending donation as in progress, and food that is only matched as not rescued', async () => {
    const id = await create();
    let a = await impact();
    expect(a.headline.donations).toMatchObject({ relevant: 1, completed: 0, inProgress: 1 }); expect(a.headline.mealsRescued).toBe(0);
    const r = await accept(id, 'Night Outreach', 25);
    await confirmPickup(r.pickupId, await restaurantActor());
    a = await impact();
    expect(a.headline).toMatchObject({ mealsRescued: 0, donations: { relevant: 1, completed: 0, inProgress: 1 } });
    expect(a.rescuedByDay).toEqual([]);
  });
  it('counts a completed rescue: meals from the confirmed handover, one completed donation, and the day it happened', async () => {
    const id = await create();
    await rescue(id, 'Night Outreach', 25); await rescue(id, 'Helping Hands', 20);
    const a = await impact();
    expect(a.headline).toMatchObject({ mealsRescued: 45, donations: { relevant: 1, completed: 1, partial: 0, inProgress: 0, unsuccessful: 0 } });
    expect(a.headline.avgMatchingMinutes).toBeGreaterThanOrEqual(0); expect(a.headline.matchedDonations).toBe(1);
    expect(a.rescuedByDay).toEqual([{ day: '2025-01-14', meals: 45 }]); // 11:02 PM New York is 15 January in UTC
    expect(a.recorded.mealsCollected).toBe(45);
  });
  it('keeps a partly rescued donation separate from completed ones, but counts its meals', async () => {
    const id = await create();
    await rescue(id, 'Night Outreach', 25);
    await advanceClock(120); await sweep(); // the deadline passes with 20 meals never claimed
    expect((await one('SELECT status FROM rescuerelay_donations WHERE id = ?', id)).status).toBe('partially_completed');
    const a = await impact(DAYS);
    expect(a.headline).toMatchObject({ mealsRescued: 25, donations: { relevant: 1, completed: 0, partial: 1 } });
    expect(a.statusCounts).toMatchObject({ completed: 0, partiallyCompleted: 1 });
    expect(a.completedRescues).toBe(1); // legacy field: completed + partial, unchanged
  });
  it('leaves cancelled donations out of the fraction and reports them on their own', async () => {
    const a1 = await create(); await rescue(a1, 'Night Outreach', 25); await rescue(a1, 'Helping Hands', 20);
    const b = await create(); await cancelDonation(b, 'Closed early', 'Restaurant');
    const a = await impact();
    expect(a.headline.donations).toMatchObject({ relevant: 1, completed: 1, cancelled: 1 });
    expect(a.totalDonations).toBe(2); // legacy field still counts every donation
    expect(a.headline.mealsRescued).toBe(45);
  });
  it('never converts kilograms, trays or mixed units into meals, and keeps each unit separate', async () => {
    const kg = await create({}, { name: 'Rice', quantity: 12, unit: 'kg', servings: null, category: 'packaged_goods', storageMethod: 'room_temperature' });
    expect((await one('SELECT tracking_unit FROM rescuerelay_donations WHERE id = ?', kg)).tracking_unit).toBe('units');
    await rescue(kg, 'Night Outreach', 12);
    let a = await impact();
    expect(a.headline.mealsRescued).toBe(0); expect(a.headline.otherQuantities).toEqual([{ unit: 'kg', quantity: 12 }]); expect(a.recorded.otherUnitsCollected).toBe(12);
    expect(a.headline.donations).toMatchObject({ relevant: 1, completed: 1 }); // the donation is complete even though no meals are claimed
    const mixedInput = await donationInput({}, { name: 'Flour', quantity: 6, unit: 'kg', servings: null, category: 'packaged_goods', storageMethod: 'room_temperature' });
    mixedInput.items.push({ ...mixedInput.items[0], name: 'Trays of bread', quantity: 4, unit: 'trays', servings: null } as never);
    const mixed = await createDonation(mixedInput, { source: 'manual', actorLabel: 't' }); await approveReview(mixed, 'Admin');
    await rescue(mixed, 'Helping Hands', 10);
    const meals = await create({}, { quantity: 30, servings: 30 }); await rescue(meals, 'Westside', 30);
    a = await impact();
    expect(a.headline.mealsRescued).toBe(30);
    expect(a.headline.otherQuantities).toEqual([{ unit: 'kg', quantity: 12 }, { unit: 'mixed', quantity: 10 }]); // largest first, never merged
    expect(a.recorded.otherUnitsCollected).toBe(22); expect(a.headline.donations).toMatchObject({ relevant: 3, completed: 3 });
  });
  it('applies the period to every figure, so they always agree', async () => {
    const id = await create(); await rescue(id, 'Night Outreach', 25); await rescue(id, 'Helping Hands', 20);
    const inside = await impact(), outside = await impact({ key: 'custom', from: '2025-01-15', to: '2025-01-20' });
    expect(inside.headline.mealsRescued).toBe(inside.rescuedByDay.reduce((s, d) => s + d.meals, 0)); // chart and headline always agree
    expect(inside.categories.reduce((s: number, c: { count: number }) => s + c.count, 0)).toBe(1);
    expect(inside.byHour.reduce((s: number, h: { donations: number }) => s + h.donations, 0)).toBe(1);
    expect(inside.activeRestaurants).toBe(1);
    expect(outside.headline).toMatchObject({ mealsRescued: 0, donations: { relevant: 0 } });
    expect(outside.rescuedByDay).toEqual([]); expect(outside.categories).toEqual([]); expect(outside.activeRestaurants).toBe(0);
  });
  it('restricts a restaurant to its own donations', async () => {
    const id = await create(); await rescue(id, 'Night Outreach', 25); await rescue(id, 'Helping Hands', 20);
    expect((await impact(DAY, await restaurantId())).headline.mealsRescued).toBe(45);
    expect((await impact(DAY, await restaurantId('Queen City Bakehouse'))).headline).toMatchObject({ mealsRescued: 0, donations: { relevant: 0 } });
  });
  it('keeps the status counts consistent with the database, over all time (seeded history)', async () => {
    for (const rid of [undefined, await restaurantId(), await restaurantId('Queen City Bakehouse')]) {
      const a = await impact({ key: 'all' }, rid), d = a.headline.donations, rf = rid ? 'AND restaurant_id = ?' : '', args = rid ? [rid] : [];
      const count = async (where: string) => (await one(`SELECT COUNT(*) c FROM rescuerelay_donations WHERE ${where} ${rf}`, ...args)).c as number;
      expect(d.completed).toBe(await count(`status = 'completed'`)); expect(d.partial).toBe(await count(`status = 'partially_completed'`)); expect(d.cancelled).toBe(await count(`status = 'cancelled'`));
      expect(d.relevant).toBe(await count(`status <> 'cancelled'`));
      expect(d.completed + d.partial + d.inProgress + d.unsuccessful).toBe(d.relevant); // every relevant donation is in exactly one bucket
      const meals = (await one(`SELECT COALESCE(SUM(r.collected_quantity),0) q FROM rescuerelay_reservations r JOIN rescuerelay_donations d ON d.id = r.donation_id WHERE r.status = 'collected' AND d.tracking_unit = 'meals' ${rid ? 'AND d.restaurant_id = ?' : ''}`, ...args)).q;
      expect(a.headline.mealsRescued).toBe(Number(meals));
      expect(a.rescuedByDay.reduce((s, x) => s + x.meals, 0)).toBe(Number(meals));
    }
  });
});

describe('GET /api/analytics', () => {
  const app = createApp();
  const userFor = async (col: 'restaurant_id' | 'organization_id', id: number) => String((await one(`SELECT id FROM rescuerelay_users WHERE ${col} = ?`, id)).id);
  it('returns the period with the figures, and defaults to all time when no period is given', async () => {
    const id = await create(); await rescue(id, 'Night Outreach', 25); await rescue(id, 'Helping Hands', 20);
    const user = await userFor('restaurant_id', await restaurantId());
    const ranged = (await request(app).get('/api/analytics?range=custom&from=2025-01-14&to=2025-01-14').set('x-demo-user', user).expect(200)).body;
    expect(ranged.range).toEqual({ key: 'custom', from: '2025-01-14', to: '2025-01-14', label: '2025-01-14 to 2025-01-14' });
    expect(ranged.headline).toMatchObject({ mealsRescued: 45, donations: { relevant: 1, completed: 1 } });
    const all = (await request(app).get('/api/analytics').set('x-demo-user', user).expect(200)).body;
    expect(all.range).toMatchObject({ key: 'all', from: null, to: null });
    expect(all.headline.mealsRescued).toBeGreaterThanOrEqual(45); expect(all.recorded.mealsCollected).toBe(all.headline.mealsRescued);
  });
  it('rejects bad periods and keeps organizations out', async () => {
    const user = await userFor('restaurant_id', await restaurantId());
    await request(app).get('/api/analytics?range=forever').set('x-demo-user', user).expect(400);
    await request(app).get('/api/analytics?range=custom&from=2025-02-30&to=2025-03-01').set('x-demo-user', user).expect(400);
    await request(app).get('/api/analytics?range=custom&from=2025-03-05&to=2025-03-01').set('x-demo-user', user).expect(400);
    await request(app).get('/api/analytics').set('x-demo-user', await userFor('organization_id', await orgId('Night Outreach'))).expect(403);
  });
});
