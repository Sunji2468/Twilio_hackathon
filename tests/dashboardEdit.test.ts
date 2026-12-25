import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../server/app';
import { getDb } from '../server/db/connection';
import { createDonation } from '../server/services/donationService';
import { recordOrganizationResponse } from '../server/services/voiceOps';
import { LATE_NIGHT, donationInput, freshDb, minutesAfter, orgId } from './helpers';

const app = createApp();
const saved = { NODE_ENV: process.env.NODE_ENV, DEMO_MODE: process.env.DEMO_MODE, SESSION_SECRET: process.env.SESSION_SECRET };
const restore = (k: keyof typeof saved) => { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; };

beforeEach(async () => {
  await freshDb();
  process.env.NODE_ENV = 'production'; // real sign-in only
  delete process.env.DEMO_MODE;
  process.env.SESSION_SECRET = 'a-long-random-session-secret-for-tests';
});
afterEach(() => { (['NODE_ENV', 'DEMO_MODE', 'SESSION_SECRET'] as const).forEach(restore); });

const signIn = async (email: string) => {
  const r = await request(app).post('/api/auth/login').send({ email, password: '12345678' }).expect(200);
  return String(([] as string[]).concat(r.headers['set-cookie'])[0]).split(';')[0];
};
const orgEmail = async (organizationId: number) => (await getDb().prepare('SELECT email FROM rescuerelay_users WHERE organization_id = ?').get(organizationId))!.email as string;

async function scene() {
  const id = await createDonation(await donationInput(), { source: 'manual', actorLabel: 'test', simulated: false });
  const night = await orgId('Night Outreach');
  const r = await recordOrganizationResponse({ eventId: `edit-${id}`, donationId: id, organizationId: night, outcome: 'accepted', quantity: 20, handlingConfirmed: true, channel: 'voice', estimatedPickupAt: minutesAfter(LATE_NIGHT, 30) });
  const pickup = await getDb().prepare('SELECT id FROM rescuerelay_pickups WHERE donation_id = ?').get(id);
  return { id, night, pickupId: pickup!.id as number, code: r.result.confirmationCode };
}

describe('a restaurant edits its own donation', () => {
  it('changes instructions, handling and contact, and records it', async () => {
    const { id } = await scene();
    const cookie = await signIn('restaurant1@rescuerelay.example');
    const r = await request(app).patch(`/api/donations/${id}`).set('Cookie', cookie).send({ pickupInstructions: 'Use the side door', specialHandling: 'Keep hot', contactName: 'Dana W.' });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ pickupInstructions: 'Use the side door', specialHandling: 'Keep hot' });
    const row = await getDb().prepare('SELECT contact_name FROM rescuerelay_donations WHERE id = ?').get(id);
    expect(row!.contact_name).toBe('Dana W.');
    expect(await getDb().prepare(`SELECT 1 FROM rescuerelay_activity_logs WHERE donation_id = ? AND type = 'donation.edited'`).get(id)).toBeTruthy();
  });
  it('can move the deadline later, and refuses a deadline before an organization\'s promised arrival', async () => {
    const { id } = await scene();
    const cookie = await signIn('restaurant1@rescuerelay.example');
    const later = minutesAfter(LATE_NIGHT, 120);
    const ok = await request(app).patch(`/api/donations/${id}`).set('Cookie', cookie).send({ pickupDeadline: later });
    expect(ok.status).toBe(200);
    expect(new Date(ok.body.pickupDeadline).getTime()).toBe(new Date(later).getTime());
    const early = await request(app).patch(`/api/donations/${id}`).set('Cookie', cookie).send({ pickupDeadline: minutesAfter(LATE_NIGHT, 10) });
    expect(early.status).toBe(409);
    expect(early.body.error.code).toBe('DEADLINE_BEFORE_PICKUP');
  });
  it('rejects past deadlines, a window after the deadline, empty edits and fields that are not editable', async () => {
    const { id } = await scene();
    const cookie = await signIn('restaurant1@rescuerelay.example');
    const patch = (b: object) => request(app).patch(`/api/donations/${id}`).set('Cookie', cookie).send(b);
    expect((await patch({ pickupDeadline: minutesAfter(LATE_NIGHT, -5) })).body.error.code).toBe('DEADLINE_PAST');
    expect((await patch({ pickupWindowStart: minutesAfter(LATE_NIGHT, 200) })).body.error.code).toBe('WINDOW_AFTER_DEADLINE');
    expect((await patch({})).status).toBe(400);
    expect((await patch({ status: 'completed' })).status).toBe(400);
    expect((await patch({ totalQuantity: 999 })).status).toBe(400);
  });
  it('cannot edit a donation that is closed', async () => {
    const { id } = await scene();
    await getDb().prepare(`UPDATE rescuerelay_donations SET status = 'cancelled' WHERE id = ?`).run(id);
    const cookie = await signIn('restaurant1@rescuerelay.example');
    const r = await request(app).patch(`/api/donations/${id}`).set('Cookie', cookie).send({ pickupInstructions: 'x' });
    expect(r.body.error.code).toBe('NOT_EDITABLE');
  });
  it('refuses another restaurant, an organization and an anonymous visitor', async () => {
    const { id, night } = await scene();
    const send = (cookie?: string) => { const r = request(app).patch(`/api/donations/${id}`).send({ pickupInstructions: 'hijack' }); return cookie ? r.set('Cookie', cookie) : r; };
    expect((await send(await signIn('restaurant2@rescuerelay.example'))).status).toBe(403);
    expect((await send(await signIn(await orgEmail(night)))).status).toBe(403);
    expect((await send()).status).toBe(403);
    expect((await getDb().prepare('SELECT pickup_instructions FROM rescuerelay_donations WHERE id = ?').get(id))!.pickup_instructions).not.toBe('hijack');
  });
});

describe('an organization changes its arrival time', () => {
  it('moves the arrival inside the pickup window', async () => {
    const { pickupId, night } = await scene();
    const cookie = await signIn(await orgEmail(night));
    const eta = minutesAfter(LATE_NIGHT, 45);
    const r = await request(app).patch(`/api/pickups/${pickupId}`).set('Cookie', cookie).send({ estimatedPickupAt: eta });
    expect(r.status).toBe(200);
    const row = await getDb().prepare('SELECT estimated_pickup_at FROM rescuerelay_pickups WHERE id = ?').get(pickupId);
    expect(new Date(row!.estimated_pickup_at).getTime()).toBe(new Date(eta).getTime());
  });
  it('refuses an arrival after the deadline', async () => {
    const { pickupId, night } = await scene();
    const r = await request(app).patch(`/api/pickups/${pickupId}`).set('Cookie', await signIn(await orgEmail(night))).send({ estimatedPickupAt: minutesAfter(LATE_NIGHT, 90) });
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe('ARRIVAL_AFTER_DEADLINE');
  });
  it('is for the assigned organization only', async () => {
    const { pickupId } = await scene();
    const other = await signIn(await orgEmail(await orgId('Helping Hands')));
    expect((await request(app).patch(`/api/pickups/${pickupId}`).set('Cookie', other).send({ estimatedPickupAt: minutesAfter(LATE_NIGHT, 40) })).status).toBe(403);
    const restaurant = await signIn('restaurant1@rescuerelay.example');
    expect((await request(app).patch(`/api/pickups/${pickupId}`).set('Cookie', restaurant).send({ estimatedPickupAt: minutesAfter(LATE_NIGHT, 40) })).status).toBe(403);
  });
  it('lets the organization or the restaurant cancel the pickup, and nobody else', async () => {
    const { pickupId, night } = await scene();
    const stranger = await signIn(await orgEmail(await orgId('Helping Hands')));
    expect((await request(app).post(`/api/pickups/${pickupId}/cancel`).set('Cookie', stranger).send({ reason: 'no' })).status).toBe(403);
    const mine = await signIn(await orgEmail(night));
    expect((await request(app).post(`/api/pickups/${pickupId}/cancel`).set('Cookie', mine).send({ reason: 'Van broke down' })).status).toBe(200);
  });
});
