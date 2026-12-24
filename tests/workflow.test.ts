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

const rows = (sql: string, ...a: unknown[]) => getDb().prepare(sql).all(...a) as Row[];
const one = (sql: string, ...a: unknown[]) => getDb().prepare(sql).get(...a) as Row;
const matches = (id: number) => rows('SELECT m.*, o.name FROM rescuerelay_donation_matches m JOIN rescuerelay_organizations o ON o.id = m.organization_id WHERE donation_id = ?', id);
let n = 0;
const eid = () => `evt-${++n}-${Math.random().toString(16).slice(2)}`;
const accept = (donationId: number, org: string, qty: number, extra: Record<string, unknown> = {}) =>
  ops.recordOrganizationResponse({ eventId: eid(), donationId, organizationId: orgId(org), outcome: qty ? 'accepted' : 'declined', quantity: qty, handlingConfirmed: true,
    estimatedPickupAt: minutesAfter(LATE_NIGHT, 30), channel: 'dashboard', ...extra } as never);

beforeEach(() => { freshDb(); });

describe('creating donations and matching (late-night scenario)', () => {
  it('creates a donation, totals multiple items, and runs matching', () => {
    const input = donationInput();
    input.items.push({ ...input.items[0], name: 'Soup', quantity: 5, servings: 5 } as never);
    const id = createDonation(input, { source: 'manual', actorLabel: 'test' });
    const d = one('SELECT * FROM rescuerelay_donations WHERE id = ?', id);
    expect(d.total_quantity).toBe(50);
    expect(d.ref).toBe(`RR-${1000 + id}`);
    expect(d.status).toBe('awaiting_match');
    expect(matches(id).length).toBeGreaterThan(0);
  });

  it('excludes A (closed) and B (category) and finds C, D, E eligible', () => {
    const id = createDonation(donationInput(), { source: 'manual', actorLabel: 'test' });
    const by = Object.fromEntries(matches(id).map((m) => [m.name, m]));
    expect(by['Eastside Community Shelter'].eligible).toBe(0);
    expect(by['Eastside Community Shelter'].exclusion_codes).toContain('CLOSED');
    expect(by['Hope Food Pantry'].exclusion_codes).toContain('CATEGORY_NOT_ACCEPTED');
    for (const n of ['Westside Community Kitchen', 'Night Outreach Collective', 'Helping Hands Network']) expect(by[n].eligible).toBe(1);
    expect(matches(id).length).toBe(5); // wider-network organizations are beyond the 5 mile radius
  });

  it('rejects past deadlines', () => {
    expect(() => createDonation(donationInput({ pickupDeadline: minutesAfter(LATE_NIGHT, -5) }), { source: 'manual', actorLabel: 't' })).toThrow(/deadline/i);
  });

  it('holds donations with unknown storage for manual review and never contacts recipients', () => {
    const id = createDonation(donationInput({}, { storageMethod: 'unknown' }), { source: 'manual', actorLabel: 't' });
    expect(one('SELECT status FROM rescuerelay_donations WHERE id = ?', id).status).toBe('needs_review');
    expect(matches(id)).toHaveLength(0);
    expect(() => reserveQuantity({ donationId: id, organizationId: orgId('Night Outreach'), quantity: 5, actorLabel: 't' })).toThrow(/review/i);
    approveReview(id, 'Admin');
    expect(one('SELECT status FROM rescuerelay_donations WHERE id = ?', id).status).toBe('awaiting_match');
    expect(rows(`SELECT * FROM rescuerelay_activity_logs WHERE donation_id = ? AND type = 'donation.review_approved'`, id)).toHaveLength(1);
  });

  it('expands the search radius when nobody nearby is eligible', () => {
    getDb().prepare(`UPDATE rescuerelay_organizations SET currently_available = 0 WHERE name NOT LIKE 'Plaza Midwood%'`).run();
    const id = createDonation(donationInput({ restaurantId: restaurantId('Queen City Bakehouse') }, { category: 'bakery', storageMethod: 'room_temperature' }), { source: 'manual', actorLabel: 't' });
    const d = one('SELECT * FROM rescuerelay_donations WHERE id = ?', id);
    expect(d.search_radius_miles).toBe(10);
    expect(d.status).toBe('awaiting_match');
    expect(rows(`SELECT 1 FROM rescuerelay_activity_logs WHERE donation_id = ? AND type = 'matching.expanded'`, id).length).toBeGreaterThan(0);
    expect(matches(id).find((m) => m.name.startsWith('Plaza'))!.eligible).toBe(1);
  });

  it('marks a donation unmatched with a reason, allows operator re-run, and expires it at the deadline', () => {
    getDb().prepare('UPDATE rescuerelay_organizations SET currently_available = 0').run();
    const id = createDonation(donationInput(), { source: 'manual', actorLabel: 't' });
    const d = one('SELECT * FROM rescuerelay_donations WHERE id = ?', id);
    expect(d.status).toBe('unmatched');
    expect(d.unmatched_reason).toMatch(/No eligible organizations/);
    getDb().prepare('UPDATE rescuerelay_organizations SET currently_available = 1 WHERE name LIKE ?').run('Night Outreach%');
    rematchDonation(id, 'Operator', false);
    expect(one('SELECT status FROM rescuerelay_donations WHERE id = ?', id).status).toBe('awaiting_match');
    advanceClock(65);
    sweep();
    expect(one('SELECT status FROM rescuerelay_donations WHERE id = ?', id).status).toBe('expired');
  });
});

describe('partial acceptance, capacity, and reservations', () => {
  it('splits 45 meals between Night Outreach (25) and Helping Hands (20)', () => {
    const id = createDonation(donationInput(), { source: 'manual', actorLabel: 't' });
    const a = accept(id, 'Night Outreach', 25);
    expect(a.result.outcome).toBe('partial');
    expect(quantities(id)).toMatchObject({ offered: 45, reserved: 25, available: 20, collected: 0 });
    expect(one('SELECT status FROM rescuerelay_donations WHERE id = ?', id).status).toBe('partially_matched');
    accept(id, 'Helping Hands', 20);
    expect(quantities(id)).toMatchObject({ reserved: 45, available: 0 });
    expect(one('SELECT status FROM rescuerelay_donations WHERE id = ?', id).status).toBe('matched');
  });

  it('never counts matched food as rescued', () => {
    const id = createDonation(donationInput(), { source: 'manual', actorLabel: 't' });
    accept(id, 'Night Outreach', 25); accept(id, 'Helping Hands', 20);
    expect(computeAnalytics().recorded.mealsCollected).toBe(computeAnalytics().recorded.mealsCollected); // stable
    const before = (computeAnalytics().statusCounts as Row).completed;
    expect(quantities(id).collected).toBe(0);
    expect(one('SELECT status FROM rescuerelay_donations WHERE id = ?', id).status).not.toBe('completed');
    expect((computeAnalytics().statusCounts as Row).completed).toBe(before);
  });

  it('rejects quantities above what remains and above organization capacity', () => {
    const id = createDonation(donationInput(), { source: 'manual', actorLabel: 't' });
    expect(() => accept(id, 'Night Outreach', 31)).toThrow(/capacity/i); // capacity 30
    accept(id, 'Night Outreach', 25);
    expect(() => accept(id, 'Helping Hands', 25)).toThrow(/remain/i);
  });

  it('prevents two organizations from claiming the same food concurrently', async () => {
    const id = createDonation(donationInput({}, { quantity: 30, servings: 30 }), { source: 'manual', actorLabel: 't' });
    const attempts = ['Night Outreach', 'Helping Hands', 'Westside Community Kitchen'].map((name) =>
      Promise.resolve().then(() => accept(id, name, 30)).then(() => 'ok', (e: Error) => e.message));
    const results = await Promise.all(attempts);
    expect(results.filter((r) => r === 'ok')).toHaveLength(1);
    expect(quantities(id).reserved).toBe(30);
    expect(quantities(id).available).toBe(0);
  });

  it('blocks a second active reservation by the same organization', () => {
    const id = createDonation(donationInput(), { source: 'manual', actorLabel: 't' });
    accept(id, 'Night Outreach', 10);
    expect(() => accept(id, 'Night Outreach', 5)).toThrow(/already/i);
  });
});

describe('duplicate events', () => {
  it('does not create duplicate calls or donations for a repeated incoming-call / donation event', () => {
    const call = ops.receiveIncomingCall({ eventId: 'dup-call-0001', callerNumber: '(704) 555-0111', simulated: true });
    const again = ops.receiveIncomingCall({ eventId: 'dup-call-0001', callerNumber: '(704) 555-0111', simulated: true });
    expect(again.duplicate).toBe(true);
    expect(again.result.callId).toBe(call.result.callId);
    expect(one('SELECT COUNT(*) c FROM rescuerelay_voice_calls').c).toBe(1);
    const input = { eventId: 'dup-don-0001', callId: call.result.callId, simulated: true, donation: donationInput() };
    const a = ops.createDonationFromCall(input); const b = ops.createDonationFromCall(input);
    expect(b.duplicate).toBe(true);
    expect(b.result.donationId).toBe(a.result.donationId);
    expect(one(`SELECT COUNT(*) c FROM rescuerelay_donations WHERE source_event_id = 'dup-don-0001'`).c).toBe(1);
  });

  it('does not duplicate reservations on a repeated acceptance callback', () => {
    const id = createDonation(donationInput(), { source: 'manual', actorLabel: 't' });
    const input = { eventId: 'dup-acc-0001', donationId: id, organizationId: orgId('Night Outreach'), outcome: 'accepted', quantity: 25, handlingConfirmed: true, estimatedPickupAt: minutesAfter(LATE_NIGHT, 30), channel: 'voice' } as never;
    ops.recordOrganizationResponse(input);
    const dup = ops.recordOrganizationResponse(input);
    expect(dup.duplicate).toBe(true);
    expect(rows('SELECT * FROM rescuerelay_reservations WHERE donation_id = ?', id)).toHaveLength(1);
    expect(quantities(id).reserved).toBe(25);
  });

  it('rejects reuse of an eventId for a different operation', () => {
    ops.receiveIncomingCall({ eventId: 'reuse-0001', callerNumber: '(704) 555-0111', simulated: true });
    expect(() => ops.completeConversation(1, { eventId: 'reuse-0001' })).toThrow(/already used/);
  });

  it('places only one outbound call for repeated concurrent requests', async () => {
    const id = createDonation(donationInput(), { source: 'manual', actorLabel: 't' });
    const req = { eventId: 'dup-out-0001', donationId: id, organizationId: orgId('Night Outreach') };
    const [a, b] = await Promise.all([ops.requestOutboundCall(req), ops.requestOutboundCall(req)]);
    expect(a.result.callId).toBe(b.result.callId);
    expect(one(`SELECT COUNT(*) c FROM rescuerelay_voice_calls WHERE direction = 'outbound'`).c).toBe(1);
  });
});

describe('declined and unanswered calls', () => {
  it('records declines with a reason and keeps contacting other organizations', async () => {
    const id = createDonation(donationInput(), { source: 'manual', actorLabel: 't' });
    const call = await ops.requestOutboundCall({ eventId: eid(), donationId: id, organizationId: orgId('Westside') });
    ops.updateCallStatus(call.result.callId, { eventId: eid(), status: 'ringing' });
    ops.updateCallStatus(call.result.callId, { eventId: eid(), status: 'in_progress' });
    ops.recordOrganizationResponse({ eventId: eid(), donationId: id, organizationId: orgId('Westside'), callId: call.result.callId, outcome: 'declined', declineReason: 'no_transportation', channel: 'voice' });
    const m = matches(id).find((x) => x.name.includes('Westside'))!;
    expect(m.call_status).toBe('declined');
    expect(m.response_reason).toMatch(/transportation/i);
    expect(one('SELECT * FROM rescuerelay_voice_calls WHERE id = ?', call.result.callId)).toMatchObject({ status: 'declined', is_simulated: 1 });
    expect(one('SELECT status FROM rescuerelay_donations WHERE id = ?', id).status).toBe('awaiting_match');
  });

  it('marks unanswered calls and does not reserve anything', async () => {
    const id = createDonation(donationInput(), { source: 'manual', actorLabel: 't' });
    const call = await ops.requestOutboundCall({ eventId: eid(), donationId: id, organizationId: orgId('Night Outreach') });
    ops.updateCallStatus(call.result.callId, { eventId: eid(), status: 'no_answer', reason: 'Rang out' });
    expect(matches(id).find((x) => x.name.includes('Night'))!.call_status).toBe('no_answer');
    expect(quantities(id).reserved).toBe(0);
  });

  it('marks the donation unmatched with a reason once every candidate declines and the radius is exhausted', async () => {
    const id = createDonation(donationInput(), { source: 'manual', actorLabel: 't' });
    for (let i = 0; i < 10; i++) {
      const next = one(`SELECT organization_id o FROM rescuerelay_donation_matches WHERE donation_id = ? AND eligible = 1 AND call_status = 'not_called' ORDER BY rank LIMIT 1`, id);
      if (!next) break;
      ops.recordOrganizationResponse({ eventId: eid(), donationId: id, organizationId: next.o, outcome: 'declined', declineReason: 'no_capacity', channel: 'dashboard' });
    }
    const d = one('SELECT * FROM rescuerelay_donations WHERE id = ?', id);
    expect(d.status).toBe('unmatched');
    expect(d.unmatched_reason).toBeTruthy();
  });
});

describe('expiry, cancellation, and reassignment', () => {
  it('expires unconfirmed reservations and reopens the quantity', () => {
    const id = createDonation(donationInput(), { source: 'manual', actorLabel: 't' });
    accept(id, 'Night Outreach', 25);
    advanceClock(31);
    expect(sweep().expiredReservations).toBe(1);
    expect(one('SELECT status FROM rescuerelay_reservations WHERE donation_id = ?', id).status).toBe('expired');
    expect(quantities(id).available).toBe(45);
    expect(one('SELECT status FROM rescuerelay_donations WHERE id = ?', id).status).toBe('awaiting_match');
  });

  it('keeps confirmed reservations past the TTL', () => {
    const id = createDonation(donationInput(), { source: 'manual', actorLabel: 't' });
    const r = accept(id, 'Night Outreach', 25);
    confirmPickup(r.result.pickupId!, SYSTEM);
    advanceClock(31);
    expect(sweep().expiredReservations).toBe(0);
    expect(quantities(id).confirmed).toBe(25);
  });

  it('expires the donation at its deadline and records it as expired, not rescued', () => {
    const id = createDonation(donationInput(), { source: 'manual', actorLabel: 't' });
    advanceClock(70);
    sweep();
    const d = one('SELECT * FROM rescuerelay_donations WHERE id = ?', id);
    expect(d.status).toBe('expired');
    expect(quantities(id).collected).toBe(0);
  });

  it('reopens quantity on cancellation and offers it to remaining organizations', () => {
    const id = createDonation(donationInput(), { source: 'manual', actorLabel: 't' });
    const r = accept(id, 'Night Outreach', 25);
    confirmPickup(r.result.pickupId!, SYSTEM);
    cancelPickup(r.result.pickupId!, 'Van broke down', SYSTEM);
    expect(quantities(id)).toMatchObject({ confirmed: 0, available: 45 });
    expect(one('SELECT status FROM rescuerelay_pickups WHERE id = ?', r.result.pickupId).status).toBe('cancelled');
    expect(one('SELECT status FROM rescuerelay_donations WHERE id = ?', id).status).toBe('awaiting_match');
    // the organization that cancelled is not re-contacted; others remain contactable
    expect(matches(id).find((m) => m.name.includes('Night'))!.call_status).toBe('declined');
    expect(matches(id).some((m) => m.eligible && m.call_status === 'not_called')).toBe(true);
    // reassign: another organization takes the reopened food
    expect(() => accept(id, 'Helping Hands', 20)).not.toThrow();
  });

  it('requires a cancellation reason and cancels the whole donation', () => {
    const id = createDonation(donationInput(), { source: 'manual', actorLabel: 't' });
    const r = accept(id, 'Night Outreach', 25);
    expect(() => cancelPickup(r.result.pickupId!, '  ', SYSTEM)).toThrow(/reason/i);
    cancelDonation(id, 'Closed early', 'Restaurant');
    expect(one('SELECT status FROM rescuerelay_donations WHERE id = ?', id).status).toBe('cancelled');
    expect(one('SELECT status FROM rescuerelay_reservations WHERE donation_id = ?', id).status).toBe('released');
  });
});

describe('pickup lifecycle and confirmation', () => {
  const restaurantActor = (rid: number): Actor => ({ role: 'restaurant', label: 'Maple', restaurantId: rid });
  const orgActor = (oid: number): Actor => ({ role: 'organization', label: 'Org', organizationId: oid });

  it('walks every status in order, enforces roles and the confirmation code, and only then records rescued food', () => {
    const id = createDonation(donationInput({}, { quantity: 25, servings: 25 }), { source: 'manual', actorLabel: 't' });
    const oid = orgId('Night Outreach');
    const r = accept(id, 'Night Outreach', 25);
    const pid = r.result.pickupId!; const code = r.result.confirmationCode!;
    expect(code).toMatch(/^[A-Z2-9]{6}$/);
    expect(() => updatePickupStatus(pid, 'en_route', orgActor(oid))).toThrow(/Cannot move/);
    expect(() => confirmPickup(pid, restaurantActor(restaurantId('Queen City Bakehouse')))).toThrow(/Only the donating/);
    confirmPickup(pid, restaurantActor(restaurantId()));
    expect(() => updatePickupStatus(pid, 'preparing', orgActor(orgId('Helping Hands')))).toThrow(/Only the assigned/);
    for (const s of ['preparing', 'en_route', 'arrived'] as const) updatePickupStatus(pid, s, orgActor(oid));
    expect(() => confirmHandover(pid, { code: 'WRONG1' }, restaurantActor(restaurantId()))).toThrow(/code/i);
    expect(quantities(id).collected).toBe(0);
    updatePickupStatus(pid, 'food_collected', orgActor(oid));
    expect(one('SELECT status FROM rescuerelay_donations WHERE id = ?', id).status).not.toBe('completed');
    confirmHandover(pid, { code: code.toLowerCase() }, restaurantActor(restaurantId()));
    expect(quantities(id)).toMatchObject({ collected: 25, confirmed: 0 });
    expect(one('SELECT status FROM rescuerelay_donations WHERE id = ?', id).status).toBe('completed');
    expect(one('SELECT status FROM rescuerelay_pickups WHERE id = ?', pid).status).toBe('completed');
  });

  it('reopens food that was not actually collected', () => {
    const id = createDonation(donationInput(), { source: 'manual', actorLabel: 't' });
    const r = accept(id, 'Night Outreach', 25);
    const pid = r.result.pickupId!;
    confirmPickup(pid, SYSTEM);
    for (const s of ['en_route', 'arrived'] as const) updatePickupStatus(pid, s, SYSTEM);
    confirmHandover(pid, { collectedQuantity: 15 }, SYSTEM);
    expect(quantities(id)).toMatchObject({ collected: 15, available: 30 });
    expect(one('SELECT status FROM rescuerelay_donations WHERE id = ?', id).status).toBe('partially_matched');
  });
});

describe('complete simulated rescue workflow and analytics', () => {
  it('runs call -> donation -> matching -> calls -> partial accepts -> confirmation -> handover', async () => {
    const call = ops.receiveIncomingCall({ eventId: eid(), callerNumber: '(704) 555-0111', simulated: true });
    const created = ops.createDonationFromCall({ eventId: eid(), callId: call.result.callId, simulated: true, donation: donationInput() });
    const id = created.result.donationId;
    expect(one('SELECT is_simulated, source FROM rescuerelay_donations WHERE id = ?', id)).toMatchObject({ is_simulated: 1, source: 'voice_simulated' });
    const sim = await runAutoSimulation(id);
    expect(sim.steps.join('|')).toMatch(/declined/);
    expect(sim.quantities).toMatchObject({ offered: 45, available: 0 });
    expect(one('SELECT status FROM rescuerelay_donations WHERE id = ?', id).status).toBe('matched');
    expect(computeAnalytics().recorded.mealsCollected).toBe(0 + (one(`SELECT COALESCE(SUM(collected_quantity),0) q FROM rescuerelay_reservations r JOIN rescuerelay_donations d ON d.id=r.donation_id WHERE r.status='collected' AND d.tracking_unit='meals'`).q as number));

    const mealsBefore = computeAnalytics().recorded.mealsCollected as number;
    runPickupCompletion(id);
    expect(one('SELECT status FROM rescuerelay_donations WHERE id = ?', id).status).toBe('completed');
    expect(computeAnalytics().recorded.mealsCollected).toBe(mealsBefore + 45);

    const types = rows('SELECT type FROM rescuerelay_activity_logs WHERE donation_id = ? ORDER BY id', id).map((r) => r.type);
    for (const t of ['call.inbound_received', 'donation.created', 'matching.completed', 'call.outbound_initiated', 'call.declined', 'call.accepted', 'reservation.confirmed', 'pickup.handover_completed', 'donation.completed'])
      expect(types).toContain(t);
    expect(rows('SELECT * FROM rescuerelay_voice_calls WHERE donation_id = ?', id).every((c) => c.is_simulated === 1)).toBe(true);
  });

  it('computes analytics from recorded handovers only', () => {
    const a = computeAnalytics();
    const seeded = one(`SELECT COALESCE(SUM(collected_quantity),0) q FROM rescuerelay_reservations WHERE status = 'collected'`).q;
    expect(a.recorded.mealsCollected + a.recorded.otherUnitsCollected).toBe(seeded);
    expect(a.totalDonations).toBe(one('SELECT COUNT(*) c FROM rescuerelay_donations').c);
    expect(a.completedRescues).toBe(one(`SELECT COUNT(*) c FROM rescuerelay_donations WHERE status IN ('completed','partially_completed')`).c);
    const terminal = a.statusCounts.completed + a.statusCounts.partiallyCompleted + a.statusCounts.expired + a.statusCounts.unmatched;
    expect(a.successRate).toBe(Math.round(((a.statusCounts.completed + a.statusCounts.partiallyCompleted) / terminal) * 100));
    expect(a.byHour).toHaveLength(24);
    expect(a.avgMatchingMinutes).toBeGreaterThan(0);
    expect(computeAnalytics(restaurantId('Plaza Midwood Taqueria')).totalDonations).toBeLessThan(a.totalDonations);
  });
});
