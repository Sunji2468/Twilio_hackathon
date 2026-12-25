import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../server/app';
import { getDb } from '../server/db/connection';
import { hashPassword, verifyPassword } from '../server/passwords';
import { createDonation } from '../server/services/donationService';
import { getGeocoder, setGeocoder, type GeocodingProvider } from '../server/services/geocoding';
import { backfillDemoPasswords } from '../server/services/accountService';
import { makeUserCookieValue, verifyUserCookieValue, USER_SESSION_MS } from '../server/userAuth';
import { donationInput, freshDb } from './helpers';

const app = createApp();
const original = getGeocoder();
const found: GeocodingProvider = { name: 'fake', geocode: async () => ({ lat: 35.2271, lon: -80.8431, matched: 'fake', provider: 'fake' }) };
const saved = { NODE_ENV: process.env.NODE_ENV, DEMO_MODE: process.env.DEMO_MODE, SESSION_SECRET: process.env.SESSION_SECRET };
const restore = (k: keyof typeof saved) => { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; };

beforeEach(async () => {
  await freshDb();
  setGeocoder(found);
  process.env.NODE_ENV = 'production'; // the demo switcher is off: only real sign-in works
  delete process.env.DEMO_MODE;
  process.env.SESSION_SECRET = 'a-long-random-session-secret-for-tests';
});
afterEach(() => { setGeocoder(original); (['NODE_ENV', 'DEMO_MODE', 'SESSION_SECRET'] as const).forEach(restore); });

const login = (email: string, password: string) => request(app).post('/api/auth/login').send({ email, password });
const cookieOf = (r: request.Response) => String(([] as string[]).concat(r.headers['set-cookie'] ?? [])[0] ?? '').split(';')[0];
const reg = { name: 'Harbor Grill', contactName: 'Sam Ortiz', email: 'sam@harborgrill.example', address: '100 Main St, Charlotte, NC', phones: ['(704) 555-0901'], password: 'a good password' };

describe('password hashing', () => {
  it('stores a salted hash and checks it', async () => {
    const h = await hashPassword('12345678');
    expect(h).toMatch(/^scrypt\$/);
    expect(h).not.toContain('12345678');
    expect(await verifyPassword('12345678', h)).toBe(true);
    expect(await verifyPassword('12345679', h)).toBe(false);
    expect(await verifyPassword('x', null)).toBe(false);
    expect(await hashPassword('12345678')).not.toBe(h); // new salt each time
  });
});

describe('restaurant and organization sign-in', () => {
  it('lets a seeded demo account in with the demo password, and only into its own data', async () => {
    const r = await login('restaurant1@rescuerelay.example', '12345678');
    expect(r.status).toBe(200);
    const cookie = cookieOf(r);
    const header = String(r.headers['set-cookie']);
    expect(header).toMatch(/HttpOnly/); expect(header).toMatch(/SameSite=Strict/); expect(header).toMatch(/Secure/);
    expect(JSON.stringify(r.body)).not.toMatch(/password|scrypt/i);
    const me = await request(app).get('/api/session/users').set('Cookie', cookie);
    expect(me.body).toMatchObject({ demoMode: false, signedIn: true });
    expect(me.body.users).toHaveLength(1);
    expect(me.body.users[0].role).toBe('restaurant');
    expect((await request(app).get('/api/donations').set('Cookie', cookie)).status).toBe(200);
    expect((await request(app).get('/api/donations')).status).toBe(403); // not signed in
    expect((await request(app).get('/api/admin/accounts/pending').set('Cookie', cookie)).status).toBe(403); // not an admin
  });
  it('keeps one restaurant out of another restaurant\'s donation', async () => {
    const id = await createDonation(await donationInput(), { source: 'manual', actorLabel: 'test', simulated: false });
    const other = cookieOf(await login('restaurant2@rescuerelay.example', '12345678'));
    expect((await request(app).get(`/api/donations/${id}`).set('Cookie', other)).status).toBe(403);
    const owner = cookieOf(await login('restaurant1@rescuerelay.example', '12345678'));
    expect((await request(app).get(`/api/donations/${id}`).set('Cookie', owner)).status).toBe(200);
  });
  it('lets an organization in and gives it the organization role', async () => {
    const r = await login('org3@rescuerelay.example', '12345678');
    expect(r.status).toBe(200);
    expect(r.body.user.role).toBe('organization');
    expect((await request(app).get('/api/organizations/3/dashboard').set('Cookie', cookieOf(r))).status).toBe(200);
  });
  it('refuses a wrong password, an unknown email, and the administrator account, with the same answer', async () => {
    for (const [e, p] of [['restaurant1@rescuerelay.example', 'nope nope'], ['nobody@example.com', '12345678'], ['admin@rescuerelay.example', '12345678']]) {
      const r = await login(e, p);
      expect(r.status).toBe(401);
      expect(r.body.error.code).toBe('WRONG_CREDENTIALS');
      expect(r.headers['set-cookie']).toBeUndefined();
    }
  });
  it('registers with a password, refuses sign-in until approved, then lets the account in', async () => {
    const created = await request(app).post('/api/register/restaurant').send(reg);
    expect(created.status).toBe(201);
    const row = await getDb().prepare('SELECT password_hash, role, restaurant_id FROM rescuerelay_users WHERE email = ?').get('sam@harborgrill.example');
    expect(row).toMatchObject({ role: 'restaurant', restaurant_id: created.body.id });
    expect(row!.password_hash).not.toContain('a good password');
    const pending = await login('sam@harborgrill.example', 'a good password');
    expect(pending.status).toBe(403);
    expect(pending.body.error.code).toBe('ACCOUNT_PENDING');
    await getDb().prepare(`UPDATE rescuerelay_restaurants SET verification_status = 'verified' WHERE id = ?`).run(created.body.id);
    expect((await login('SAM@harborgrill.example', 'a good password')).status).toBe(200); // email is not case sensitive
    await getDb().prepare(`UPDATE rescuerelay_restaurants SET verification_status = 'rejected' WHERE id = ?`).run(created.body.id);
    expect((await login('sam@harborgrill.example', 'a good password')).body.error.code).toBe('ACCOUNT_NOT_APPROVED');
  });
  it('rejects a short password and a repeated email at registration', async () => {
    expect((await request(app).post('/api/register/restaurant').send({ ...reg, password: 'short' })).status).toBe(400);
    expect((await request(app).post('/api/register/restaurant').send(reg)).status).toBe(201);
    const again = await request(app).post('/api/register/restaurant').send({ ...reg, name: 'Other Grill', phones: ['(704) 555-0902'] });
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('EMAIL_IN_USE');
  });
  it('still allows registration without a password (phone line only)', async () => {
    const { password: _drop, ...noPassword } = reg;
    expect((await request(app).post('/api/register/restaurant').send(noPassword)).status).toBe(201);
    expect(await getDb().prepare('SELECT 1 FROM rescuerelay_users WHERE email = ?').get('sam@harborgrill.example')).toBeUndefined();
  });
  it('limits guesses per email and per address', async () => {
    for (let i = 0; i < 6; i++) expect((await login('restaurant1@rescuerelay.example', `wrong password ${i}`)).status).toBe(401);
    expect((await login('restaurant1@rescuerelay.example', '12345678')).status).toBe(429); // even the right one waits
  });
  it('signs out by clearing the cookie', async () => {
    const r = await request(app).post('/api/auth/logout').send({});
    expect(String(r.headers['set-cookie'])).toMatch(/rr_user=;.*Max-Age=0/);
  });
});

describe('session cookie', () => {
  it('rejects a tampered, expired or foreign cookie', async () => {
    const good = makeUserCookieValue(2);
    const [payload, sig] = good.split('.');
    const forged = Buffer.from(JSON.stringify({ u: 1, exp: Date.now() + USER_SESSION_MS })).toString('base64url');
    expect(verifyUserCookieValue(good)).toBe(2);
    expect(verifyUserCookieValue(`${forged}.${sig}`)).toBeNull(); // another user id with the old signature
    expect(verifyUserCookieValue(`${payload}.${sig}x`)).toBeNull();
    expect(verifyUserCookieValue(good, Date.now() + USER_SESSION_MS + 1000)).toBeNull();
    process.env.SESSION_SECRET = 'a different long session secret';
    expect(verifyUserCookieValue(good)).toBeNull();
    expect((await request(app).get('/api/donations').set('Cookie', `rr_user=${forged}.${sig}`)).status).toBe(403);
  });
  it('stops working when the user is removed', async () => {
    const cookie = cookieOf(await login('restaurant1@rescuerelay.example', '12345678'));
    await getDb().prepare(`DELETE FROM rescuerelay_users WHERE email = 'restaurant1@rescuerelay.example'`).run();
    expect((await request(app).get('/api/donations').set('Cookie', cookie)).status).toBe(403);
  });
});

describe('demo password backfill', () => {
  it('gives seeded users without a hash the demo password, and leaves the administrator and real accounts alone', async () => {
    await getDb().prepare(`UPDATE rescuerelay_users SET password_hash = NULL`).run();
    const n = await backfillDemoPasswords();
    expect(n).toBeGreaterThan(5);
    expect((await login('org1@rescuerelay.example', '12345678')).status).toBe(200);
    expect((await getDb().prepare(`SELECT password_hash FROM rescuerelay_users WHERE role = 'admin'`).get())!.password_hash).toBeNull();
  });
});

describe('a signed-in account sees only its own role', () => {
  it('ignores the demo header and the demo user list once someone has really signed in (development mode)', async () => {
    process.env.NODE_ENV = 'development'; // the demo switcher is on here
    const admin = (await getDb().prepare("SELECT id FROM rescuerelay_users WHERE role = 'admin'").get())!.id;
    const cookie = cookieOf(await login('restaurant1@rescuerelay.example', '12345678'));
    // The header asks to be the administrator; the cookie wins.
    expect((await request(app).get('/api/admin/accounts/pending').set('Cookie', cookie).set('x-demo-user', String(admin))).status).toBe(403);
    const list = await request(app).get('/api/session/users').set('Cookie', cookie);
    expect(list.body.users).toHaveLength(1);
    expect(list.body.users[0].role).toBe('restaurant');
    expect(list.body.signedIn).toBe(true);
    // Without signing in, the switcher still works.
    expect((await request(app).get('/api/admin/accounts/pending').set('x-demo-user', String(admin))).status).toBe(200);
    expect((await request(app).get('/api/session/users')).body.users.length).toBeGreaterThan(5);
  });
  it('keeps organizations away from impact figures and other roles\' data', async () => {
    const cookie = cookieOf(await login('org3@rescuerelay.example', '12345678'));
    expect((await request(app).get('/api/analytics').set('Cookie', cookie)).status).toBe(403);
    expect((await request(app).get('/api/admin/accounts/pending').set('Cookie', cookie)).status).toBe(403);
    expect((await request(app).get('/api/organizations/4/dashboard').set('Cookie', cookie)).status).toBe(403); // another organization
    expect((await request(app).get('/api/organizations/3/dashboard').set('Cookie', cookie)).status).toBe(200);
  });
});
