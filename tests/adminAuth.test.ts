import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../server/app';
import { ADMIN_SESSION_MS, makeAdminCookieValue, verifyAdminCookieValue } from '../server/adminAuth';
import { getDb } from '../server/db/connection';
import { freshDb } from './helpers';

const PASS = 'correct horse battery staple';
const app = createApp();
const saved = { NODE_ENV: process.env.NODE_ENV, DEMO_MODE: process.env.DEMO_MODE, ADMIN_PASSCODE: process.env.ADMIN_PASSCODE };
const restore = (k: keyof typeof saved) => { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; };

beforeEach(async () => {
  await freshDb(null);
  process.env.NODE_ENV = 'production';
  delete process.env.DEMO_MODE;
  process.env.ADMIN_PASSCODE = PASS;
});
afterEach(() => { (['NODE_ENV', 'DEMO_MODE', 'ADMIN_PASSCODE'] as const).forEach(restore); });

const login = (passcode: unknown) => request(app).post('/api/auth/login').send({ passcode });
const cookieOf = (r: request.Response) => String(([] as string[]).concat(r.headers['set-cookie'] ?? [])[0] ?? '').split(';')[0];

describe('administrator sign-in on the deployed site', () => {
  it('refuses a wrong passcode and sets no cookie', async () => {
    const r = await login('wrong passcode here');
    expect(r.status).toBe(401);
    expect(r.headers['set-cookie']).toBeUndefined();
  });
  it('accepts the passcode with a HttpOnly, SameSite=Strict, Secure cookie, and the cookie opens admin routes', async () => {
    const r = await login(PASS);
    expect(r.status).toBe(200);
    const header = String(r.headers['set-cookie']);
    expect(header).toMatch(/HttpOnly/); expect(header).toMatch(/SameSite=Strict/); expect(header).toMatch(/Secure/);
    const cookie = cookieOf(r);
    expect((await request(app).get('/api/admin/accounts/pending')).status).toBe(403);
    expect((await request(app).get('/api/admin/accounts/pending').set('Cookie', cookie)).status).toBe(200);
    const me = await request(app).get('/api/session/users').set('Cookie', cookie);
    expect(me.body).toMatchObject({ demoMode: false, adminSignedIn: true });
    expect(me.body.users).toHaveLength(1);
  });
  it('does not turn the demo user switcher back on', async () => {
    const admin = (await getDb().prepare(`SELECT id FROM rescuerelay_users WHERE role = 'admin'`).get())!.id;
    expect((await request(app).get('/api/admin/accounts/pending').set('x-demo-user', String(admin))).status).toBe(403);
    expect((await request(app).get('/api/session/users')).body.users).toEqual([]);
  });
  it('rejects a tampered, expired or foreign cookie', async () => {
    const good = makeAdminCookieValue();
    const [payload, sig] = good.split('.');
    const forged = Buffer.from(JSON.stringify({ exp: Date.now() + 10 * ADMIN_SESSION_MS })).toString('base64url');
    expect(verifyAdminCookieValue(good)).toBe(true);
    expect(verifyAdminCookieValue(`${forged}.${sig}`)).toBe(false);
    expect(verifyAdminCookieValue(`${payload}.${sig}x`)).toBe(false);
    expect(verifyAdminCookieValue(good, Date.now() + ADMIN_SESSION_MS + 1000)).toBe(false); // expired
    expect(verifyAdminCookieValue(`${payload}`)).toBe(false);
    expect((await request(app).get('/api/admin/accounts/pending').set('Cookie', `rr_admin=${forged}.${sig}`)).status).toBe(403);
  });
  it('signs everyone out when the passcode changes', async () => {
    const cookie = cookieOf(await login(PASS));
    process.env.ADMIN_PASSCODE = 'a completely different passcode';
    expect((await request(app).get('/api/admin/accounts/pending').set('Cookie', cookie)).status).toBe(403);
  });
  it('logs out by clearing the cookie', async () => {
    const r = await request(app).post('/api/auth/logout').send({});
    expect(String(r.headers['set-cookie'])).toMatch(/Max-Age=0/);
  });
  it('limits wrong guesses per address', async () => {
    for (let i = 0; i < 8; i++) expect((await login(`guess number ${i} here`)).status).toBe(401);
    expect((await login(PASS)).status).toBe(429); // even the right passcode waits
  });
  it('is off when no passcode, or a short one, is configured', async () => {
    process.env.ADMIN_PASSCODE = 'short';
    expect((await login('short')).status).toBe(503);
    delete process.env.ADMIN_PASSCODE;
    expect((await login('')).status).toBe(503);
    expect(verifyAdminCookieValue(makeAdminCookieValue())).toBe(false);
  });
});

describe('health check', () => {
  it('answers without signing in and reveals nothing else', async () => {
    const r = await request(app).get('/healthz');
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ ok: true });
  });
});
