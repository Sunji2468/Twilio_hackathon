import { beforeEach, describe, expect, it } from 'vitest';
import { getDb } from '../server/db/connection';
import { resetDatabase } from '../server/db/reset';
import { resetDemoRecords } from '../server/db/resetDemo';
import { createDonation } from '../server/services/donationService';
import { createDonationFromCall, receiveIncomingCall, recordOrganizationResponse } from '../server/services/voiceOps';
import { confirmPickup } from '../server/services/pickupService';
import { issuePickupLink } from '../server/services/trackingService';
import { SYSTEM, type Row } from '../server/services/types';
import { donationInput, freshDb, LATE_NIGHT, minutesAfter, orgId } from './helpers';

const n = (sql: string, ...a: unknown[]) => (getDb().prepare(sql).get(...a) as Row).n as number;
let k = 0;
function donationWithPickup() {
  const id = createDonation(donationInput(), { source: 'manual', actorLabel: 't' });
  getDb().prepare('UPDATE donations SET is_simulated = 1 WHERE id = ?').run(id); // demo-created, as the app's simulation mode writes it
  const r = recordOrganizationResponse({ eventId: `reset-${++k}-${Math.random()}`, donationId: id, organizationId: orgId('Night Outreach'), outcome: 'accepted', quantity: 10, handlingConfirmed: true, estimatedPickupAt: minutesAfter(LATE_NIGHT, 30), channel: 'dashboard' } as never);
  confirmPickup(r.result.pickupId!, SYSTEM);
  issuePickupLink(r.result.pickupId!, 'test');
  return { id, pickupId: r.result.pickupId! };
}
beforeEach(() => { freshDb(); });

describe('resetDemoRecords', () => {
  it('removes demo-created donations and everything attached, and keeps seeded and real records', () => {
    const seeded = n(`SELECT COUNT(*) n FROM donations WHERE source = 'seed'`);
    const demo = donationWithPickup();
    const real = donationWithPickup();
    getDb().prepare('UPDATE donations SET is_simulated = 0 WHERE id = ?').run(real.id); // as a real Twilio integration would write
    const before = { orgs: n('SELECT COUNT(*) n FROM organizations'), users: n('SELECT COUNT(*) n FROM users'), restaurants: n('SELECT COUNT(*) n FROM restaurants') };

    const dry = resetDemoRecords(getDb(), { dryRun: true });
    expect(dry.donations).toBe(1); expect(dry.trackingSessions).toBe(1);
    expect(n('SELECT COUNT(*) n FROM donations WHERE id = ?', demo.id)).toBe(1); // dry run changes nothing

    resetDemoRecords(getDb());
    for (const t of ['donations WHERE id', 'donation_items WHERE donation_id', 'donation_matches WHERE donation_id', 'reservations WHERE donation_id', 'pickups WHERE donation_id', 'tracking_sessions WHERE donation_id', 'activity_logs WHERE donation_id'])
      expect(n(`SELECT COUNT(*) n FROM ${t} = ?`, demo.id), t).toBe(0);
    expect(n('SELECT COUNT(*) n FROM donations WHERE id = ?', real.id)).toBe(1);
    expect(n('SELECT COUNT(*) n FROM tracking_sessions WHERE donation_id = ?', real.id)).toBe(1);
    expect(n(`SELECT COUNT(*) n FROM donations WHERE source = 'seed'`)).toBe(seeded);
    expect({ orgs: n('SELECT COUNT(*) n FROM organizations'), users: n('SELECT COUNT(*) n FROM users'), restaurants: n('SELECT COUNT(*) n FROM restaurants') }).toEqual(before);
  });
  it('removes simulated calls linked to demo donations (circular call/donation references)', () => {
    const call = receiveIncomingCall({ eventId: `reset-call-${Math.random()}`, callerNumber: '(704) 555-0111', simulated: true });
    const d = createDonationFromCall({ eventId: `reset-don-${Math.random()}`, callId: call.result.callId, simulated: true, donation: donationInput() });
    const id = d.result.donationId as number;
    expect(id).toBeGreaterThan(0);
    getDb().prepare(`UPDATE donations SET source = 'voice_simulated' WHERE id = ?`).run(id);
    expect(() => resetDemoRecords(getDb())).not.toThrow();
    expect(n('SELECT COUNT(*) n FROM voice_calls WHERE id = ?', call.result.callId)).toBe(0);
    expect(n('SELECT COUNT(*) n FROM donations WHERE id = ?', id)).toBe(0);
  });
  it('never reuses a removed pickup id', () => {
    const demo = donationWithPickup();
    resetDemoRecords(getDb());
    const next = donationWithPickup();
    expect(next.pickupId).toBeGreaterThan(demo.pickupId);
  });
});
describe('resetDatabase (full reset)', () => {
  it('also clears tracking sessions, so a reused pickup id cannot inherit an old session or link', () => {
    donationWithPickup();
    expect(n('SELECT COUNT(*) n FROM tracking_sessions')).toBe(1);
    resetDatabase(getDb());
    expect(n('SELECT COUNT(*) n FROM tracking_sessions')).toBe(0);
    expect(n('SELECT COUNT(*) n FROM tracking_positions')).toBe(0);
  });
});
