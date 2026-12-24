import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../server/app';
import { getDb } from '../server/db/connection';
import { maskPhone, normalizePhone } from '../server/domain/phone';
import { createDonation } from '../server/services/donationService';
import { identifyCaller, listPendingAccounts, registerOrganization, registerRestaurant, removeAccountPhone, setRestaurantVerification } from '../server/services/accountService';
import { reserveQuantity } from '../server/services/reservationService';
import { OrganizationRegistrationSchema, RestaurantRegistrationSchema } from '../server/schemas';
import { receiveIncomingCall } from '../server/services/voiceOps';
import { ChainGeocoder, CensusGeocoder, NominatimGeocoder, getGeocoder, setGeocoder, type GeocodingProvider } from '../server/services/geocoding';
import { LATE_NIGHT, donationInput, freshDb, minutesAfter, orgId, restaurantId } from './helpers';

const app = createApp();
const original = getGeocoder();
const found: GeocodingProvider = { name: 'fake', geocode: async () => ({ lat: 35.2271, lon: -80.8431, matched: 'fake', provider: 'fake' }) };
const missing: GeocodingProvider = { name: 'fake-none', geocode: async () => null };

beforeEach(async () => { await freshDb(); setGeocoder(found); });
afterEach(() => setGeocoder(original));

const restaurantReg = (over: Record<string, unknown> = {}) => ({
  name: 'Harbor Grill', contactName: 'Sam Ortiz', email: 'sam@harborgrill.example', address: '100 Main St, Charlotte, NC', phones: ['(704) 555-0901'], ...over,
});
const orgReg = (over: Record<string, unknown> = {}) => ({
  name: 'Riverside Pantry', orgType: 'food_bank', contactName: 'Ana Ruiz', email: 'ana@riverside.example', address: '200 River Rd, Charlotte, NC', phones: ['704-555-0902', '+1 704 555 0903'],
  maxCapacity: 60, transport: 'own_vehicle', categories: ['prepared_meals', 'bakery'], callMe: true, callRadiusMiles: 8, ...over,
});

describe('phone helpers', () => {
  it('normalizes common US formats and international numbers, and rejects the rest', () => {
    expect(normalizePhone('(704) 555-0111')).toBe('+17045550111');
    expect(normalizePhone('704.555.0111')).toBe('+17045550111');
    expect(normalizePhone('1-704-555-0111')).toBe('+17045550111');
    expect(normalizePhone('+44 20 7946 0958')).toBe('+442079460958');
    for (const bad of ['', '   ', '555-0111', '123', '+12', 'abcdefghij', '(004) 555-0111', null, undefined]) expect(normalizePhone(bad as string)).toBeNull();
  });
  it('masks all but the last four digits', () => {
    expect(maskPhone('+17045550111')).toBe('***0111');
    expect(maskPhone(null)).toBe('unknown');
  });
});

describe('geocoding providers', () => {
  const json = (body: unknown, status = 200) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
  it('reads a US Census match (x is longitude, y is latitude)', async () => {
    const g = new CensusGeocoder(json({ result: { addressMatches: [{ matchedAddress: '600 N BREVARD ST', coordinates: { x: -80.8344, y: 35.2283 } }] } }));
    expect(await g.geocode('600 Brevard St')).toMatchObject({ lat: 35.2283, lon: -80.8344, provider: 'census' });
    expect(await new CensusGeocoder(json({ result: { addressMatches: [] } })).geocode('nowhere')).toBeNull();
  });
  it('reads a Nominatim match and spaces requests at least a second apart', async () => {
    const waits: number[] = [];
    const g = new NominatimGeocoder(json([{ lat: '35.2', lon: '-80.8', display_name: 'X' }]), 1100, async (ms) => { waits.push(ms); });
    expect(await g.geocode('a')).toMatchObject({ lat: 35.2, lon: -80.8, provider: 'nominatim' });
    await g.geocode('b');
    expect(waits.length).toBe(1);
    expect(waits[0]).toBeGreaterThan(0);
  });
  it('falls back to the next provider when one fails or finds nothing, and returns null when none match', async () => {
    const boom: GeocodingProvider = { name: 'boom', geocode: async () => { throw new Error('down'); } };
    expect(await new ChainGeocoder([boom, missing, found]).geocode('x')).toMatchObject({ provider: 'fake' });
    expect(await new ChainGeocoder([boom, missing]).geocode('x')).toBeNull();
  });
});

describe('registration', () => {
  it('registers a restaurant as pending with geocoded coordinates and authorized phones', async () => {
    const r = await registerRestaurant(RestaurantRegistrationSchema.parse(restaurantReg()));
    expect(r).toMatchObject({ type: 'restaurant', verificationStatus: 'pending', geocoded: true });
    const row = await getDb().prepare('SELECT * FROM rescuerelay_restaurants WHERE id = ?').get(r.id) as Record<string, unknown>;
    expect(row).toMatchObject({ verification_status: 'pending', geocode_status: 'ok', lat: 35.2271, lon: -80.8431, phone: '+17045550901' });
    expect((await getDb().prepare('SELECT e164 FROM rescuerelay_account_phones WHERE restaurant_id = ?').all(r.id)).map((p) => p.e164)).toEqual(['+17045550901']);
  });
  it('registers an organization with its profile, hours, categories and call preference', async () => {
    const r = await registerOrganization(OrganizationRegistrationSchema.parse(orgReg()));
    const o = await getDb().prepare('SELECT * FROM rescuerelay_organizations WHERE id = ?').get(r.id) as Record<string, unknown>;
    expect(o).toMatchObject({ verification_status: 'pending', auto_call_consent: 1, max_radius_miles: 8, max_capacity: 60, transport: 'own_vehicle', org_type: 'food_bank' });
    expect((await getDb().prepare('SELECT category FROM rescuerelay_organization_food_preferences WHERE organization_id = ? ORDER BY category').all(r.id)).map((c) => c.category)).toEqual(['bakery', 'prepared_meals']);
    expect((await getDb().prepare('SELECT COUNT(*) c FROM rescuerelay_organization_availability WHERE organization_id = ?').get(r.id) as { c: number }).c).toBe(7);
    expect((await getDb().prepare('SELECT COUNT(*) c FROM rescuerelay_account_phones WHERE organization_id = ?').get(r.id) as { c: number }).c).toBe(2);
  });
  it('refuses a phone number that already belongs to any account, without saying which', async () => {
    await expect(registerRestaurant(RestaurantRegistrationSchema.parse(restaurantReg({ phones: ['(704) 555-0111'] })))).rejects.toMatchObject({ code: 'PHONE_IN_USE' });
    await expect(registerOrganization(OrganizationRegistrationSchema.parse(orgReg({ phones: ['704-555-0902', '(704) 555-0201'] })))).rejects.toMatchObject({ code: 'PHONE_IN_USE' });
    expect((await getDb().prepare(`SELECT COUNT(*) c FROM rescuerelay_organizations WHERE name = 'Riverside Pantry'`).get() as { c: number }).c).toBe(0); // nothing half-saved
  });
  it('requires a person\'s name as the contact, not a phone number', () => {
    expect(RestaurantRegistrationSchema.safeParse(restaurantReg({ contactName: '(704) 555-0901' })).success).toBe(false);
    expect(RestaurantRegistrationSchema.safeParse(restaurantReg({ contactName: '7045550901' })).success).toBe(false);
    expect(RestaurantRegistrationSchema.safeParse(restaurantReg({ contactName: 'Amaru' })).success).toBe(true);
  });
  it('rejects invalid phone numbers', async () => {
    await expect(registerRestaurant(RestaurantRegistrationSchema.parse(restaurantReg({ phones: ['1234567'] })))).rejects.toMatchObject({ code: 'INVALID_PHONE' });
  });
  it('saves the account for follow-up when no geocoder can locate the address, and blocks approval until coordinates are set', async () => {
    setGeocoder(missing);
    const r = await registerRestaurant(RestaurantRegistrationSchema.parse(restaurantReg()));
    expect(r.geocoded).toBe(false);
    await expect(setRestaurantVerification(r.id, 'verified', 'admin')).rejects.toMatchObject({ code: 'NEEDS_COORDINATES' });
    const pending = (await listPendingAccounts()).find((a) => a.id === r.id && a.type === 'restaurant')!;
    expect(pending).toMatchObject({ geocodeStatus: 'failed', verificationStatus: 'pending' });
    expect(pending.phones).toHaveLength(1); // administrators see the authorized numbers when reviewing
  });
  it('keeps at least one authorized phone on an account', async () => {
    const [only] = await getDb().prepare('SELECT id FROM rescuerelay_account_phones WHERE restaurant_id = ?').all(await restaurantId());
    await expect(removeAccountPhone(only.id)).rejects.toMatchObject({ code: 'LAST_PHONE' });
  });
});

describe('caller identification', () => {
  it('recognizes seeded restaurants and organizations from any common number format', async () => {
    expect(await identifyCaller('(704) 555-0111')).toMatchObject({ kind: 'restaurant', name: 'Maple Street Kitchen' });
    expect(await identifyCaller('+17045550111')).toMatchObject({ kind: 'restaurant' });
    expect(await identifyCaller('+17045550202')).toMatchObject({ kind: 'organization', name: 'Hope Food Pantry' });
  });
  it('treats unknown, blocked and malformed numbers as unknown', async () => {
    for (const n of ['+15005550006', '', null, undefined, 'anonymous', '123']) expect(await identifyCaller(n as string)).toEqual({ kind: 'unknown' });
  });
  it('reports accounts that are pending or rejected, so the agent can refuse politely', async () => {
    const r = await registerRestaurant(RestaurantRegistrationSchema.parse(restaurantReg()));
    expect(await identifyCaller('(704) 555-0901')).toMatchObject({ kind: 'unapproved', accountType: 'restaurant', status: 'pending', name: 'Harbor Grill' });
    await setRestaurantVerification(r.id, 'verified', 'admin');
    expect(await identifyCaller('(704) 555-0901')).toMatchObject({ kind: 'restaurant', name: 'Harbor Grill' });
    await setRestaurantVerification(r.id, 'rejected', 'admin');
    expect(await identifyCaller('(704) 555-0901')).toMatchObject({ kind: 'unapproved', status: 'rejected' });
  });
  it('lets the incoming-call operation find the restaurant by its authorized number', async () => {
    const call = await receiveIncomingCall({ eventId: 'caller-test-0001', callerNumber: '704-555-0113', simulated: true });
    expect(call.result.restaurantName).toBe('NoDa Noodle Co.');
  });
});

describe('only approved accounts act', () => {
  it('blocks donations from a restaurant that is not approved', async () => {
    const r = await registerRestaurant(RestaurantRegistrationSchema.parse(restaurantReg()));
    await expect(createDonation(await donationInput({ restaurantId: r.id }), { source: 'manual', actorLabel: 't' })).rejects.toMatchObject({ code: 'ACCOUNT_NOT_APPROVED' });
    await setRestaurantVerification(r.id, 'verified', 'admin');
    await expect(createDonation(await donationInput({ restaurantId: r.id }), { source: 'manual', actorLabel: 't' })).resolves.toBeGreaterThan(0);
  });
  it('blocks claims from an organization that is not approved', async () => {
    const id = await createDonation(await donationInput(), { source: 'manual', actorLabel: 't' });
    const oid = await orgId('Hope Food');
    await getDb().prepare(`UPDATE rescuerelay_organizations SET verification_status = 'pending' WHERE id = ?`).run(oid);
    await expect(reserveQuantity({ donationId: id, organizationId: oid, quantity: 5, actorLabel: 't' })).rejects.toBeTruthy();
  });
});

describe('pickup window', () => {
  it('stores the earliest pickup time and rejects a window that starts after the deadline', async () => {
    const start = minutesAfter(LATE_NIGHT, 20);
    const id = await createDonation(await donationInput({ pickupWindowStart: start }), { source: 'manual', actorLabel: 't' });
    expect((await getDb().prepare('SELECT pickup_window_start s FROM rescuerelay_donations WHERE id = ?').get(id) as { s: string }).s).toBe(start);
    await expect(createDonation(await donationInput({ pickupWindowStart: minutesAfter(LATE_NIGHT, 90) }), { source: 'manual', actorLabel: 't' })).rejects.toMatchObject({ code: 'INVALID_WINDOW' });
  });
});

describe('registration and administration over HTTP', () => {
  it('registers through the public API and keeps the admin tools private', async () => {
    const created = await request(app).post('/api/register/restaurant').send(restaurantReg()).expect(201);
    expect(created.body).toMatchObject({ type: 'restaurant', verificationStatus: 'pending' });
    expect(JSON.stringify(created.body)).not.toContain('555-0901');
    await request(app).post('/api/register/restaurant').send(restaurantReg({ name: 'Another' })).expect(409);
    const bad = await request(app).post('/api/register/organization').send({ name: 'x' }).expect(400);
    expect(bad.body.error.code).toBe('VALIDATION_ERROR');
    await request(app).get('/api/admin/accounts/pending').expect(403);
    const admin = (await getDb().prepare(`SELECT id FROM rescuerelay_users WHERE role = 'admin'`).get() as { id: number }).id;
    const queue = await request(app).get('/api/admin/accounts/pending').set('x-demo-user', String(admin)).expect(200);
    expect(queue.body.accounts.map((a: { name: string }) => a.name)).toContain('Harbor Grill');
    await request(app).post(`/api/admin/accounts/restaurant/${created.body.id}/verification`).set('x-demo-user', String(admin)).send({ status: 'verified' }).expect(200);
    expect(await identifyCaller('(704) 555-0901')).toMatchObject({ kind: 'restaurant' });
  });
  it('rate limits registration per client address', async () => {
    const { registrationLimiter } = await import('../server/routes/accounts');
    registrationLimiter.reset();
    let last = 0;
    for (let i = 0; i < 12; i++) last = (await request(app).post('/api/register/restaurant').send({ name: 'x' })).status;
    expect(last).toBe(429);
    registrationLimiter.reset();
  });
});
