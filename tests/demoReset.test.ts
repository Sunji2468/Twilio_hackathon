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

const n = async (sql: string, ...a: unknown[]) => Number((await getDb().prepare(sql.replace('COUNT(*) n', 'COUNT(*)::int n')).get(...a) as Row).n);
let k = 0;
async function donationWithPickup() {
  const id = await createDonation(await donationInput(), { source: 'manual', actorLabel: 't' });
  await getDb().prepare('UPDATE rescuerelay_donations SET is_simulated = 1 WHERE id = ?').run(id); // demo-created, as the app's simulation mode writes it
  const r = await recordOrganizationResponse({ eventId: `reset-${++k}-${Math.random()}`, donationId: id, organizationId: await orgId('Night Outreach'), outcome: 'accepted', quantity: 10, handlingConfirmed: true, estimatedPickupAt: minutesAfter(LATE_NIGHT, 30), channel: 'dashboard' } as never);
  await confirmPickup(r.result.pickupId!, SYSTEM);
  await issuePickupLink(r.result.pickupId!, 'test');
  return { id, pickupId: r.result.pickupId! };
}
beforeEach(async () => { await freshDb(); });

describe('resetDemoRecords', () => {
  it('removes demo-created donations and everything attached, and keeps seeded and real records', async () => {
    const seeded = await n(`SELECT COUNT(*) n FROM rescuerelay_donations WHERE source = 'seed'`);
    const demo = await donationWithPickup();
    const real = await donationWithPickup();
    await getDb().prepare('UPDATE rescuerelay_donations SET is_simulated = 0 WHERE id = ?').run(real.id); // as a real Twilio integration would write
    const before = { orgs: await n('SELECT COUNT(*) n FROM rescuerelay_organizations'), users: await n('SELECT COUNT(*) n FROM rescuerelay_users'), restaurants: await n('SELECT COUNT(*) n FROM rescuerelay_restaurants') };

    const dry = await resetDemoRecords({ dryRun: true });
    expect(dry.donations).toBe(1); expect(dry.trackingSessions).toBe(1);
    expect(await n('SELECT COUNT(*) n FROM rescuerelay_donations WHERE id = ?', demo.id)).toBe(1); // dry run changes nothing

    await resetDemoRecords();
    for (const t of ['donations WHERE id', 'donation_items WHERE donation_id', 'donation_matches WHERE donation_id', 'reservations WHERE donation_id', 'pickups WHERE donation_id', 'tracking_sessions WHERE donation_id', 'activity_logs WHERE donation_id'])
      expect(await n(`SELECT COUNT(*) n FROM rescuerelay_${t} = ?`, demo.id), t).toBe(0);
    expect(await n('SELECT COUNT(*) n FROM rescuerelay_donations WHERE id = ?', real.id)).toBe(1);
    expect(await n('SELECT COUNT(*) n FROM rescuerelay_tracking_sessions WHERE donation_id = ?', real.id)).toBe(1);
    expect(await n(`SELECT COUNT(*) n FROM rescuerelay_donations WHERE source = 'seed'`)).toBe(seeded);
    expect({ orgs: await n('SELECT COUNT(*) n FROM rescuerelay_organizations'), users: await n('SELECT COUNT(*) n FROM rescuerelay_users'), restaurants: await n('SELECT COUNT(*) n FROM rescuerelay_restaurants') }).toEqual(before);
  });
  it('removes simulated calls linked to demo donations (circular call/donation references)', async () => {
    const call = await receiveIncomingCall({ eventId: `reset-call-${Math.random()}`, callerNumber: '(704) 555-0111', simulated: true });
    const d = await createDonationFromCall({ eventId: `reset-don-${Math.random()}`, callId: call.result.callId, simulated: true, donation: await donationInput() });
    const id = d.result.donationId as number;
    expect(id).toBeGreaterThan(0);
    await getDb().prepare(`UPDATE rescuerelay_donations SET source = 'voice_simulated' WHERE id = ?`).run(id);
    await expect(resetDemoRecords()).resolves.toBeDefined();
    expect(await n('SELECT COUNT(*) n FROM rescuerelay_voice_calls WHERE id = ?', call.result.callId)).toBe(0);
    expect(await n('SELECT COUNT(*) n FROM rescuerelay_donations WHERE id = ?', id)).toBe(0);
  });
  it('never reuses a removed pickup id', async () => {
    const demo = await donationWithPickup();
    await resetDemoRecords();
    const next = await donationWithPickup();
    expect(next.pickupId).toBeGreaterThan(demo.pickupId);
  });
});
describe('resetDatabase (full reset)', () => {
  it('also clears tracking sessions, so a reused pickup id cannot inherit an old session or link', async () => {
    await donationWithPickup();
    expect(await n('SELECT COUNT(*) n FROM rescuerelay_tracking_sessions')).toBe(1);
    await resetDatabase();
    expect(await n('SELECT COUNT(*) n FROM rescuerelay_tracking_sessions')).toBe(0);
    expect(await n('SELECT COUNT(*) n FROM rescuerelay_tracking_positions')).toBe(0);
  });
});
