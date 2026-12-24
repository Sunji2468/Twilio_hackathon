import { beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '../server/db/connection';
import { createDonation, approveReview, cancelDonation, rematchDonation } from '../server/services/donationService';
import { quantities } from '../server/services/quantities';
import { reserveQuantity } from '../server/services/reservationService';
import { advanceClock } from '../server/services/clock';
import { sweep } from '../server/services/maintenance';
import { computeAnalytics } from '../server/services/analytics';
import * as ops from '../server/services/voiceOps';
import { cancelPickup, confirmHandover, confirmPickup, updatePickupStatus } from '../server/services/pickupService';
import { runAutoSimulation, runPickupCompletion } from '../server/voice/SimulationDriver';
import { SYSTEM, type Actor, type Row } from '../server/services/types';
import { donationInput, freshDb, LATE_NIGHT, minutesAfter, orgId, restaurantId } from './helpers';

const rows = async (sql: string, ...a: unknown[]) => await getDb().prepare(sql).all(...a) as Row[];
const one = async (sql: string, ...a: unknown[]) => await getDb().prepare(sql).get(...a) as Row;
const matches = (id: number) => rows('SELECT m.*, o.name FROM rescuerelay_donation_matches m JOIN rescuerelay_organizations o ON o.id = m.organization_id WHERE donation_id = ?', id);
let n = 0;
const eid = () => `evt-${++n}-${Math.random().toString(16).slice(2)}`;
const accept = async (donationId: number, org: string, qty: number, extra: Record<string, unknown> = {}) =>
  ops.recordOrganizationResponse({ eventId: eid(), donationId, organizationId: await orgId(org), outcome: qty ? 'accepted' : 'declined', quantity: qty, handlingConfirmed: true,
    estimatedPickupAt: minutesAfter(LATE_NIGHT, 30), channel: 'dashboard', ...extra } as never);

beforeEach(async () => { await freshDb(); });

describe('creating donations and matching (late-night scenario)', () => {
  it('creates a donation, totals multiple items, and runs matching', async () => {
    const input = await donationInput();
    input.items.push({ ...input.items[0], name: 'Soup', quantity: 5, servings: 5 } as never);
    const id = await createDonation(input, { source: 'manual', actorLabel: 'test' });
    const d = await one('SELECT * FROM rescuerelay_donations WHERE id = ?', id);
    expect(d.total_quantity).toBe(50);
    expect(d.ref).toBe(`RR-${1000 + id}`);
    expect(d.status).toBe('awaiting_match');
    expect((await matches(id)).length).toBeGreaterThan(0);
  });

  it('excludes A (closed) and B (category) and finds C, D, E eligible', async () => {
    const id = await createDonation(await donationInput(), { source: 'manual', actorLabel: 'test' });
    const by = Object.fromEntries((await matches(id)).map((m) => [m.name, m]));
    expect(by['Eastside Community Shelter'].eligible).toBe(0);
    expect(by['Eastside Community Shelter'].exclusion_codes).toContain('CLOSED');
    expect(by['Hope Food Pantry'].exclusion_codes).toContain('CATEGORY_NOT_ACCEPTED');
    for (const n of ['Westside Community Kitchen', 'Night Outreach Collective', 'Helping Hands Network']) expect(by[n].eligible).toBe(1);
    expect((await matches(id)).length).toBe(5); // wider-network organizations are beyond the 5 mile radius
  });

  it('rejects past deadlines', async () => {
    await expect(async () => createDonation(await donationInput({ pickupDeadline: minutesAfter(LATE_NIGHT, -5) }), { source: 'manual', actorLabel: 't' })).rejects.toThrow(/deadline/i);
  });

  it('holds donations with unknown storage for manual review and never contacts recipients', async () => {
    const id = await createDonation(await donationInput({}, { storageMethod: 'unknown' }), { source: 'manual', actorLabel: 't' });
    expect((await one('SELECT status FROM rescuerelay_donations WHERE id = ?', id)).status).toBe('needs_review');
    expect(await matches(id)).toHaveLength(0);
    await expect(async () => reserveQuantity({ donationId: id, organizationId: await orgId('Night Outreach'), quantity: 5, actorLabel: 't' })).rejects.toThrow(/review/i);
    await approveReview(id, 'Admin');
    expect((await one('SELECT status FROM rescuerelay_donations WHERE id = ?', id)).status).toBe('awaiting_match');
    expect(await rows(`SELECT * FROM rescuerelay_activity_logs WHERE donation_id = ? AND type = 'donation.review_approved'`, id)).toHaveLength(1);
  });

  it('expands the search radius when nobody nearby is eligible', async () => {
    await getDb().prepare(`UPDATE rescuerelay_organizations SET currently_available = 0 WHERE name NOT LIKE 'Plaza Midwood%'`).run();
    const id = await createDonation(await donationInput({ restaurantId: await restaurantId('Queen City Bakehouse') }, { category: 'bakery', storageMethod: 'room_temperature' }), { source: 'manual', actorLabel: 't' });
    const d = await one('SELECT * FROM rescuerelay_donations WHERE id = ?', id);
    expect(d.search_radius_miles).toBe(10);
    expect(d.status).toBe('awaiting_match');
    expect((await rows(`SELECT 1 FROM rescuerelay_activity_logs WHERE donation_id = ? AND type = 'matching.expanded'`, id)).length).toBeGreaterThan(0);
    expect((await matches(id)).find((m) => m.name.startsWith('Plaza'))!.eligible).toBe(1);
  });

  it('marks a donation unmatched with a reason, allows operator re-run, and expires it at the deadline', async () => {
    await getDb().prepare('UPDATE rescuerelay_organizations SET currently_available = 0').run();
    const id = await createDonation(await donationInput(), { source: 'manual', actorLabel: 't' });
    const d = await one('SELECT * FROM rescuerelay_donations WHERE id = ?', id);
    expect(d.status).toBe('unmatched');
    expect(d.unmatched_reason).toMatch(/No eligible organizations/);
    await getDb().prepare('UPDATE rescuerelay_organizations SET currently_available = 1 WHERE name LIKE ?').run('Night Outreach%');
    await rematchDonation(id, 'Operator', false);
    expect((await one('SELECT status FROM rescuerelay_donations WHERE id = ?', id)).status).toBe('awaiting_match');
    await advanceClock(65);
    await sweep();
    expect((await one('SELECT status FROM rescuerelay_donations WHERE id = ?', id)).status).toBe('expired');
  });
});

describe('partial acceptance, capacity, and reservations', () => {
  it('splits 45 meals between Night Outreach (25) and Helping Hands (20)', async () => {
    const id = await createDonation(await donationInput(), { source: 'manual', actorLabel: 't' });
    const a = await accept(id, 'Night Outreach', 25);
    expect(a.result.outcome).toBe('partial');
    expect(await quantities(id)).toMatchObject({ offered: 45, reserved: 25, available: 20, collected: 0 });
    expect((await one('SELECT status FROM rescuerelay_donations WHERE id = ?', id)).status).toBe('partially_matched');
    await accept(id, 'Helping Hands', 20);
    expect(await quantities(id)).toMatchObject({ reserved: 45, available: 0 });
    expect((await one('SELECT status FROM rescuerelay_donations WHERE id = ?', id)).status).toBe('matched');
  });

  it('never counts matched food as rescued', async () => {
    const id = await createDonation(await donationInput(), { source: 'manual', actorLabel: 't' });
    await accept(id, 'Night Outreach', 25); await accept(id, 'Helping Hands', 20);
    expect((await computeAnalytics()).recorded.mealsCollected).toBe((await computeAnalytics()).recorded.mealsCollected); // stable
    const before = ((await computeAnalytics()).statusCounts as Row).completed;
    expect((await quantities(id)).collected).toBe(0);
    expect((await one('SELECT status FROM rescuerelay_donations WHERE id = ?', id)).status).not.toBe('completed');
    expect(((await computeAnalytics()).statusCounts as Row).completed).toBe(before);
  });

  it('rejects quantities above what remains and above organization capacity', async () => {
    const id = await createDonation(await donationInput(), { source: 'manual', actorLabel: 't' });
    await expect(async () => accept(id, 'Night Outreach', 31)).rejects.toThrow(/capacity/i); // capacity 30
    await accept(id, 'Night Outreach', 25);
    await expect(async () => accept(id, 'Helping Hands', 25)).rejects.toThrow(/remain/i);
  });

  it('prevents two organizations from claiming the same food concurrently', async () => {
    const id = await createDonation(await donationInput({}, { quantity: 30, servings: 30 }), { source: 'manual', actorLabel: 't' });
    const attempts = ['Night Outreach', 'Helping Hands', 'Westside Community Kitchen'].map((name) =>
      Promise.resolve().then(() => accept(id, name, 30)).then(() => 'ok', (e: Error) => e.message));
    const results = await Promise.all(attempts);
    expect(results.filter((r) => r === 'ok')).toHaveLength(1);
    expect((await quantities(id)).reserved).toBe(30);
    expect((await quantities(id)).available).toBe(0);
  });

  it('blocks a second active reservation by the same organization', async () => {
    const id = await createDonation(await donationInput(), { source: 'manual', actorLabel: 't' });
    await accept(id, 'Night Outreach', 10);
    await expect(async () => accept(id, 'Night Outreach', 5)).rejects.toThrow(/already/i);
  });
});

describe('duplicate events', () => {
  it('does not create duplicate calls or donations for a repeated incoming-call / donation event', async () => {
    const call = await ops.receiveIncomingCall({ eventId: 'dup-call-0001', callerNumber: '(704) 555-0111', simulated: true });
    const again = await ops.receiveIncomingCall({ eventId: 'dup-call-0001', callerNumber: '(704) 555-0111', simulated: true });
    expect(again.duplicate).toBe(true);
    expect(again.result.callId).toBe(call.result.callId);
    expect((await one('SELECT COUNT(*) c FROM rescuerelay_voice_calls')).c).toBe(1);
    const input = { eventId: 'dup-don-0001', callId: call.result.callId, simulated: true, donation: await donationInput() };
    const a = await ops.createDonationFromCall(input); const b = await ops.createDonationFromCall(input);
    expect(b.duplicate).toBe(true);
    expect(b.result.donationId).toBe(a.result.donationId);
    expect((await one(`SELECT COUNT(*) c FROM rescuerelay_donations WHERE source_event_id = 'dup-don-0001'`)).c).toBe(1);
  });

  it('does not duplicate reservations on a repeated acceptance callback', async () => {
    const id = await createDonation(await donationInput(), { source: 'manual', actorLabel: 't' });
    const input = { eventId: 'dup-acc-0001', donationId: id, organizationId: await orgId('Night Outreach'), outcome: 'accepted', quantity: 25, handlingConfirmed: true, estimatedPickupAt: minutesAfter(LATE_NIGHT, 30), channel: 'voice' } as never;
    await ops.recordOrganizationResponse(input);
    const dup = await ops.recordOrganizationResponse(input);
    expect(dup.duplicate).toBe(true);
    expect(await rows('SELECT * FROM rescuerelay_reservations WHERE donation_id = ?', id)).toHaveLength(1);
    expect((await quantities(id)).reserved).toBe(25);
  });

  it('rejects reuse of an eventId for a different operation', async () => {
    await ops.receiveIncomingCall({ eventId: 'reuse-0001', callerNumber: '(704) 555-0111', simulated: true });
    await expect(async () => ops.completeConversation(1, { eventId: 'reuse-0001' })).rejects.toThrow(/already used/);
  });

  it('places only one outbound call for repeated concurrent requests', async () => {
    const id = await createDonation(await donationInput(), { source: 'manual', actorLabel: 't' });
    const req = { eventId: 'dup-out-0001', donationId: id, organizationId: await orgId('Night Outreach') };
    const [a, b] = await Promise.all([ops.requestOutboundCall(req), ops.requestOutboundCall(req)]);
    expect(a.result.callId).toBe(b.result.callId);
    expect((await one(`SELECT COUNT(*) c FROM rescuerelay_voice_calls WHERE direction = 'outbound'`)).c).toBe(1);
  });
});

describe('declined and unanswered calls', () => {
  it('records declines with a reason and keeps contacting other organizations', async () => {
    const id = await createDonation(await donationInput(), { source: 'manual', actorLabel: 't' });
    const call = await ops.requestOutboundCall({ eventId: eid(), donationId: id, organizationId: await orgId('Westside') });
    await ops.updateCallStatus(call.result.callId, { eventId: eid(), status: 'ringing' });
    await ops.updateCallStatus(call.result.callId, { eventId: eid(), status: 'in_progress' });
    await ops.recordOrganizationResponse({ eventId: eid(), donationId: id, organizationId: await orgId('Westside'), callId: call.result.callId, outcome: 'declined', declineReason: 'no_transportation', channel: 'voice' });
    const m = (await matches(id)).find((x) => x.name.includes('Westside'))!;
    expect(m.call_status).toBe('declined');
    expect(m.response_reason).toMatch(/transportation/i);
    expect(await one('SELECT * FROM rescuerelay_voice_calls WHERE id = ?', call.result.callId)).toMatchObject({ status: 'declined', is_simulated: 1 });
    expect((await one('SELECT status FROM rescuerelay_donations WHERE id = ?', id)).status).toBe('awaiting_match');
  });

  it('marks unanswered calls and does not reserve anything', async () => {
    const id = await createDonation(await donationInput(), { source: 'manual', actorLabel: 't' });
    const call = await ops.requestOutboundCall({ eventId: eid(), donationId: id, organizationId: await orgId('Night Outreach') });
    await ops.updateCallStatus(call.result.callId, { eventId: eid(), status: 'no_answer', reason: 'Rang out' });
    expect((await matches(id)).find((x) => x.name.includes('Night'))!.call_status).toBe('no_answer');
    expect((await quantities(id)).reserved).toBe(0);
  });

  it('marks the donation unmatched with a reason once every candidate declines and the radius is exhausted', async () => {
    const id = await createDonation(await donationInput(), { source: 'manual', actorLabel: 't' });
    for (let i = 0; i < 10; i++) {
      const next = await one(`SELECT organization_id o FROM rescuerelay_donation_matches WHERE donation_id = ? AND eligible = 1 AND call_status = 'not_called' ORDER BY rank LIMIT 1`, id);
      if (!next) break;
      await ops.recordOrganizationResponse({ eventId: eid(), donationId: id, organizationId: next.o, outcome: 'declined', declineReason: 'no_capacity', channel: 'dashboard' });
    }
    const d = await one('SELECT * FROM rescuerelay_donations WHERE id = ?', id);
    expect(d.status).toBe('unmatched');
    expect(d.unmatched_reason).toBeTruthy();
  });
});

describe('expiry, cancellation, and reassignment', () => {
  it('expires unconfirmed reservations and reopens the quantity', async () => {
    const id = await createDonation(await donationInput(), { source: 'manual', actorLabel: 't' });
    await accept(id, 'Night Outreach', 25);
    await advanceClock(31);
    expect((await sweep()).expiredReservations).toBe(1);
    expect((await one('SELECT status FROM rescuerelay_reservations WHERE donation_id = ?', id)).status).toBe('expired');
    expect((await quantities(id)).available).toBe(45);
    expect((await one('SELECT status FROM rescuerelay_donations WHERE id = ?', id)).status).toBe('awaiting_match');
  });

  it('keeps confirmed reservations past the TTL', async () => {
    const id = await createDonation(await donationInput(), { source: 'manual', actorLabel: 't' });
    const r = await accept(id, 'Night Outreach', 25);
    await confirmPickup(r.result.pickupId!, SYSTEM);
    await advanceClock(31);
    expect((await sweep()).expiredReservations).toBe(0);
    expect((await quantities(id)).confirmed).toBe(25);
  });

  it('expires the donation at its deadline and records it as expired, not rescued', async () => {
    const id = await createDonation(await donationInput(), { source: 'manual', actorLabel: 't' });
    await advanceClock(70);
    await sweep();
    const d = await one('SELECT * FROM rescuerelay_donations WHERE id = ?', id);
    expect(d.status).toBe('expired');
    expect((await quantities(id)).collected).toBe(0);
  });

  it('reopens quantity on cancellation and offers it to remaining organizations', async () => {
    const id = await createDonation(await donationInput(), { source: 'manual', actorLabel: 't' });
    const r = await accept(id, 'Night Outreach', 25);
    await confirmPickup(r.result.pickupId!, SYSTEM);
    await cancelPickup(r.result.pickupId!, 'Van broke down', SYSTEM);
    expect(await quantities(id)).toMatchObject({ confirmed: 0, available: 45 });
    expect((await one('SELECT status FROM rescuerelay_pickups WHERE id = ?', r.result.pickupId)).status).toBe('cancelled');
    expect((await one('SELECT status FROM rescuerelay_donations WHERE id = ?', id)).status).toBe('awaiting_match');
    // the organization that cancelled is not re-contacted; others remain contactable
    expect((await matches(id)).find((m) => m.name.includes('Night'))!.call_status).toBe('declined');
    expect((await matches(id)).some((m) => m.eligible && m.call_status === 'not_called')).toBe(true);
    // reassign: another organization takes the reopened food
    await accept(id, 'Helping Hands', 20);
  });

  it('requires a cancellation reason and cancels the whole donation', async () => {
    const id = await createDonation(await donationInput(), { source: 'manual', actorLabel: 't' });
    const r = await accept(id, 'Night Outreach', 25);
    await expect(async () => cancelPickup(r.result.pickupId!, '  ', SYSTEM)).rejects.toThrow(/reason/i);
    await cancelDonation(id, 'Closed early', 'Restaurant');
    expect((await one('SELECT status FROM rescuerelay_donations WHERE id = ?', id)).status).toBe('cancelled');
    expect((await one('SELECT status FROM rescuerelay_reservations WHERE donation_id = ?', id)).status).toBe('released');
  });
});

describe('pickup lifecycle and confirmation', () => {
  const restaurantActor = (rid: number): Actor => ({ role: 'restaurant', label: 'Maple', restaurantId: rid });
  const orgActor = (oid: number): Actor => ({ role: 'organization', label: 'Org', organizationId: oid });

  it('walks every status in order, enforces roles and the confirmation code, and only then records rescued food', async () => {
    const id = await createDonation(await donationInput({}, { quantity: 25, servings: 25 }), { source: 'manual', actorLabel: 't' });
    const oid = await orgId('Night Outreach');
    const r = await accept(id, 'Night Outreach', 25);
    const pid = r.result.pickupId!; const code = r.result.confirmationCode!;
    expect(code).toMatch(/^[A-Z2-9]{6}$/);
    await expect(async () => updatePickupStatus(pid, 'en_route', orgActor(oid))).rejects.toThrow(/Cannot move/);
    await expect(async () => confirmPickup(pid, restaurantActor(await restaurantId('Queen City Bakehouse')))).rejects.toThrow(/Only the donating/);
    await confirmPickup(pid, restaurantActor(await restaurantId()));
    await expect(async () => updatePickupStatus(pid, 'preparing', orgActor(await orgId('Helping Hands')))).rejects.toThrow(/Only the assigned/);
    for (const s of ['preparing', 'en_route', 'arrived'] as const) await updatePickupStatus(pid, s, orgActor(oid));
    await expect(async () => confirmHandover(pid, { code: 'WRONG1' }, restaurantActor(await restaurantId()))).rejects.toThrow(/code/i);
    expect((await quantities(id)).collected).toBe(0);
    await updatePickupStatus(pid, 'food_collected', orgActor(oid));
    expect((await one('SELECT status FROM rescuerelay_donations WHERE id = ?', id)).status).not.toBe('completed');
    await confirmHandover(pid, { code: code.toLowerCase() }, restaurantActor(await restaurantId()));
    expect(await quantities(id)).toMatchObject({ collected: 25, confirmed: 0 });
    expect((await one('SELECT status FROM rescuerelay_donations WHERE id = ?', id)).status).toBe('completed');
    expect((await one('SELECT status FROM rescuerelay_pickups WHERE id = ?', pid)).status).toBe('completed');
  });

  it('reopens food that was not actually collected', async () => {
    const id = await createDonation(await donationInput(), { source: 'manual', actorLabel: 't' });
    const r = await accept(id, 'Night Outreach', 25);
    const pid = r.result.pickupId!;
    await confirmPickup(pid, SYSTEM);
    for (const s of ['en_route', 'arrived'] as const) await updatePickupStatus(pid, s, SYSTEM);
    await confirmHandover(pid, { collectedQuantity: 15 }, SYSTEM);
    expect(await quantities(id)).toMatchObject({ collected: 15, available: 30 });
    expect((await one('SELECT status FROM rescuerelay_donations WHERE id = ?', id)).status).toBe('partially_matched');
  });
});

describe('complete simulated rescue workflow and analytics', () => {
  it('runs call -> donation -> matching -> calls -> partial accepts -> confirmation -> handover', async () => {
    const call = await ops.receiveIncomingCall({ eventId: eid(), callerNumber: '(704) 555-0111', simulated: true });
    const created = await ops.createDonationFromCall({ eventId: eid(), callId: call.result.callId, simulated: true, donation: await donationInput() });
    const id = created.result.donationId;
    expect(await one('SELECT is_simulated, source FROM rescuerelay_donations WHERE id = ?', id)).toMatchObject({ is_simulated: 1, source: 'voice_simulated' });
    const sim = await runAutoSimulation(id);
    expect(sim.steps.join('|')).toMatch(/declined/);
    expect(sim.quantities).toMatchObject({ offered: 45, available: 0 });
    expect((await one('SELECT status FROM rescuerelay_donations WHERE id = ?', id)).status).toBe('matched');
    expect((await computeAnalytics()).recorded.mealsCollected).toBe(0 + ((await one(`SELECT COALESCE(SUM(collected_quantity),0) q FROM rescuerelay_reservations r JOIN rescuerelay_donations d ON d.id=r.donation_id WHERE r.status='collected' AND d.tracking_unit='meals'`)).q as number));

    const mealsBefore = (await computeAnalytics()).recorded.mealsCollected as number;
    // LATE_NIGHT is 04:02 UTC on Jan 15, which is 11:02 PM on Jan 14 in the app time zone.
    const dayMeals = async (day: string) => (((await computeAnalytics()).dailyMeals as { day: string; meals: number }[]).find((d) => d.day === day)?.meals ?? 0);
    const jan14 = await dayMeals('2025-01-14'), jan15 = await dayMeals('2025-01-15');
    await runPickupCompletion(id);
    expect(await dayMeals('2025-01-14')).toBe(jan14 + 45); // bucketed by local handover date, not UTC
    expect(await dayMeals('2025-01-15')).toBe(jan15);
    expect((await one('SELECT status FROM rescuerelay_donations WHERE id = ?', id)).status).toBe('completed');
    expect((await computeAnalytics()).recorded.mealsCollected).toBe(mealsBefore + 45);

    const types = (await rows('SELECT type FROM rescuerelay_activity_logs WHERE donation_id = ? ORDER BY id', id)).map((r) => r.type);
    for (const t of ['call.inbound_received', 'donation.created', 'matching.completed', 'call.outbound_initiated', 'call.declined', 'call.accepted', 'reservation.confirmed', 'pickup.handover_completed', 'donation.completed'])
      expect(types).toContain(t);
    expect((await rows('SELECT * FROM rescuerelay_voice_calls WHERE donation_id = ?', id)).every((c) => c.is_simulated === 1)).toBe(true);
  });

  it('computes analytics from recorded handovers only', async () => {
    const a = await computeAnalytics();
    const seeded = (await one(`SELECT COALESCE(SUM(collected_quantity),0) q FROM rescuerelay_reservations WHERE status = 'collected'`)).q;
    expect(a.recorded.mealsCollected + a.recorded.otherUnitsCollected).toBe(seeded);
    expect(a.totalDonations).toBe((await one('SELECT COUNT(*) c FROM rescuerelay_donations')).c);
    expect(a.completedRescues).toBe((await one(`SELECT COUNT(*) c FROM rescuerelay_donations WHERE status IN ('completed','partially_completed')`)).c);
    const terminal = a.statusCounts.completed + a.statusCounts.partiallyCompleted + a.statusCounts.expired + a.statusCounts.unmatched;
    expect(a.successRate).toBe(Math.round(((a.statusCounts.completed + a.statusCounts.partiallyCompleted) / terminal) * 100));
    expect(a.byHour).toHaveLength(24);
    expect(a.avgMatchingMinutes).toBeGreaterThan(0);
    expect((await computeAnalytics(await restaurantId('Plaza Midwood Taqueria'))).totalDonations).toBeLessThan(a.totalDonations);
  });
});
