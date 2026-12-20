#!/usr/bin/env node
/**
 * End-to-end live tracking check with two (three) separate browser sessions and browser GPS emulation.
 * Uses an ISOLATED database; never point this at the development database.
 *
 *   PORT=3077 DATABASE_PATH=/tmp/rr-live-e2e.db TRACKING_STALE_AFTER_MS=12000 TRACKING_SEND_INTERVAL_MS=3000 npm start   (after npm run build)
 *   node scripts/verify-live-tracking.mjs
 *
 * Verifies: consent → emulated GPS → restaurant updates without reload; denied permission; stale; collector
 * reconnection (offline → online); restaurant stream reconnection (server restart, if RESTART_CMD given);
 * cancellation; arrival → collection → restaurant handover → tracking ends and positions are refused.
 * It does NOT verify physical-device GPS or Google Maps rendering.
 */
import { chromium } from '@playwright/test';
import fs from 'node:fs';
import { spawn } from 'node:child_process';

const BASE = process.env.BASE ?? 'http://localhost:3077';
const OUT = process.env.OUT ?? 'docs/screenshots/live-tracking';
fs.mkdirSync(OUT, { recursive: true });
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' · ' + detail : ''}`); };
const api = async (path, { method = 'GET', body, user } = {}) => {
  const r = await fetch(BASE + '/api' + path, { method, headers: { 'Content-Type': 'application/json', ...(user ? { 'X-Demo-User': String(user) } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- setup through the existing simulator and APIs
const users = (await api('/session/users')).json.users;
const admin = users.find((u) => u.role === 'admin').id;
const restaurantUser = users.find((u) => u.role === 'restaurant' && u.name.includes('Maple Street Kitchen'));
const scn = await api('/simulator/late-night-scenario', { method: 'POST' });
const donationId = scn.json.donationId;
await api(`/simulator/donations/${donationId}/auto-run`, { method: 'POST', body: {} });
const detail = (await api(`/simulator/donations/${donationId}`)).json;
const [resA, resB] = detail.reservations.filter((r) => r.status === 'confirmed');
check('setup: two confirmed pickups on one donation', resA && resB, `${detail.ref}: ${resA?.organizationName} ${resA?.quantity}, ${resB?.organizationName} ${resB?.quantity}`);
const orgUser = (orgId) => users.find((u) => u.role === 'organization' && u.organizationId === orgId).id;
const linkA = (await api(`/pickups/${resA.pickupId}/tracking-link`, { method: 'POST', body: {}, user: orgUser(resA.organizationId) })).json;
const linkB = (await api(`/pickups/${resB.pickupId}/tracking-link`, { method: 'POST', body: {}, user: orgUser(resB.organizationId) })).json;
check('assigned organizations issue pickup links', linkA.token && linkB.token);
const orgA = detail.matches.find((m) => m.organizationId === resA.organizationId);
const dest = detail.restaurant;
const along = (t) => ({ latitude: orgA.lat + (dest.lat - orgA.lat) * t, longitude: orgA.lon + (dest.lon - orgA.lon) * t, accuracy: 9 });

const browser = await chromium.launch({ channel: 'chrome' });
const consoleErrors = [];

// ---------- restaurant session (desktop), never reloaded
const rCtx = await browser.newContext({ viewport: { width: 1360, height: 1000 } });
const r = await rCtx.newPage(); r.on('pageerror', (e) => consoleErrors.push('restaurant: ' + e.message));
await r.goto(BASE + '/'); await r.evaluate((id) => localStorage.setItem('rescuerelay.demoUser', String(id)), restaurantUser.id);
await r.goto(`${BASE}/app/donations/${donationId}`);
await r.evaluate(() => { window.__noReloadMarker = 'still-here'; });
const panel = r.locator('section', { hasText: 'Live pickup tracking' }).first();
await panel.waitFor({ timeout: 15000 });
const rowFor = (name) => panel.locator('div.rounded-xl', { hasText: name }).first();
const rowText = async (name) => (await rowFor(name).innerText().catch(() => '')).replace(/\s+/g, ' ');
const until = async (fn, ms = 20000, step = 400) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await wait(step); } return false; };
check('restaurant sees both pickups as "Not started"', await until(async () => (await rowText(resA.organizationName)).includes('Not started') && (await rowText(resB.organizationName)).includes('Not started')));

// ---------- collector A (mobile) with GPS permission and emulated location
const aCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, permissions: ['geolocation'], geolocation: along(0) });
const a = await aCtx.newPage(); a.on('pageerror', (e) => consoleErrors.push('collectorA: ' + e.message));
await a.goto(BASE + linkA.path);
await a.getByText('Ready to head out?').waitFor();
check('collector link moves the token out of the address bar', !a.url().includes('rrp_'), a.url());
await a.screenshot({ path: `${OUT}/collector-consent.png`, fullPage: true });
const startBtn = a.getByRole('button', { name: /Start pickup & share location/ });
check('start button is disabled until consent is ticked', await startBtn.isDisabled());
await a.getByRole('checkbox').first().check(); await startBtn.click();
check('collector sees the sharing indicator', await until(async () => (await a.locator('text=Sharing your location').count()) > 0, 15000));
check('restaurant shows Live GPS for collector A without reloading', await until(async () => (await rowText(resA.organizationName)).includes('Live GPS'), 15000), await rowText(resA.organizationName));
const distance = async () => /([\d.]+ k?m) straight-line/.exec(await rowText(resA.organizationName))?.[1] ?? null;
const d0 = await distance();
await r.screenshot({ path: `${OUT}/restaurant-live.png`, fullPage: true });
await a.screenshot({ path: `${OUT}/collector-sharing.png`, fullPage: true });

// Move the emulated device toward the restaurant; the dashboard must follow on its own.
const seen = new Set([d0]);
for (const t of [0.3, 0.55, 0.8]) { await aCtx.setGeolocation(along(t)); await until(async () => !seen.has(await distance()), 12000); seen.add(await distance()); }
check('restaurant distance updates in real time as emulated GPS moves', seen.size >= 4, [...seen].join(' → '));
check('restaurant page was never reloaded', (await r.evaluate(() => window.__noReloadMarker)) === 'still-here');
const pickupStatusA = (await api(`/pickups/${resA.pickupId}/tracking`, { user: admin })).json.track.pickupStatus;
check('starting the pickup moved it to en route', pickupStatusA === 'en_route', pickupStatusA);

// ---------- collector B denies location permission
const bCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, permissions: [] });
const b = await bCtx.newPage(); b.on('pageerror', (e) => consoleErrors.push('collectorB: ' + e.message));
await b.goto(BASE + linkB.path); await b.getByText('Ready to head out?').waitFor();
await b.getByRole('checkbox').first().check(); await b.getByRole('button', { name: /Start pickup & share location/ }).click();
check('collector B sees a clear permission-denied message', await until(async () => (await b.locator('text=Location is blocked for this site').count()) > 0, 15000));
check('restaurant shows GPS unavailable (denied) for collector B', await until(async () => /GPS unavailable.*denied/i.test(await rowText(resB.organizationName)), 15000), await rowText(resB.organizationName));
await b.screenshot({ path: `${OUT}/collector-denied.png`, fullPage: true });

// ---------- stale, then collector reconnection
await aCtx.setOffline(true);
check('restaurant marks collector A stale while the device is offline', await until(async () => (await rowText(resA.organizationName)).includes('GPS stale'), 30000), await rowText(resA.organizationName));
check('collector page shows it is offline', (await a.locator('text=You’re offline').count()) > 0);
await r.screenshot({ path: `${OUT}/restaurant-stale.png`, fullPage: true });
await aCtx.setGeolocation(along(0.9)); await aCtx.setOffline(false);
await a.evaluate(() => window.dispatchEvent(new Event('online')));
check('collector A recovers to Live GPS after reconnecting', await until(async () => (await rowText(resA.organizationName)).includes('Live GPS'), 20000), await rowText(resA.organizationName));

// ---------- restaurant stream reconnection across a server restart (optional)
if (process.env.RESTART_CMD) {
  const [cmd, ...args] = process.env.RESTART_CMD.split(' ');
  const pre = await distance();
  spawn(cmd, args, { stdio: 'inherit', shell: true });
  check('restaurant dashboard reports reconnecting while the server is down', await until(async () => (await panel.innerText()).includes('Reconnecting'), 20000));
  await until(async () => (await fetch(BASE + '/api/clock').catch(() => null))?.ok, 30000, 500);
  await aCtx.setGeolocation(along(0.97));
  check('restaurant stream reconnects and receives new positions after restart', await until(async () => (await distance()) !== pre && (await rowText(resA.organizationName)).includes('Live GPS'), 30000), `${pre} → ${await distance()}`);
  check('page still not reloaded after reconnection', (await r.evaluate(() => window.__noReloadMarker)) === 'still-here');
}

// ---------- cancellation by collector B
await b.getByRole('button', { name: 'Cancel this pickup' }).click();
await b.locator('#cancel-reason').selectOption({ index: 1 });
await b.getByRole('button', { name: 'Cancel pickup', exact: true }).click();
check('collector B sees the pickup has ended', await until(async () => (await b.locator('text=This pickup has ended').count()) > 0, 15000));
check('restaurant shows tracking ended for the cancelled pickup', await until(async () => /Pickup cancelled|cancelled/i.test(await panel.innerText()), 15000));

// ---------- arrival, collection, handover by the restaurant
await a.getByRole('button', { name: 'I’ve arrived' }).click();
check('collector A can mark arrival', await until(async () => (await a.getByRole('button', { name: 'Food collected' }).count()) > 0, 10000));
check('arrival alone does not record food as rescued', (await api(`/simulator/donations/${donationId}`)).json.quantities.collected === 0);
await a.getByRole('button', { name: 'Food collected' }).click();
const code = (await a.locator('p.font-mono').innerText()).trim();
check('collector shows the handover code', /^[A-Z2-9]{6}$/.test(code), code);
await a.screenshot({ path: `${OUT}/collector-code.png`, fullPage: true });
const handoverBtn = r.getByRole('button', { name: 'Confirm handover' }).first();
await until(async () => (await handoverBtn.count()) > 0, 15000);
await handoverBtn.click();
await r.getByPlaceholder('6 characters').fill(code);
await r.getByRole('button', { name: 'Record handover' }).click();
check('collector page ends location sharing after handover', await until(async () => (await a.locator('text=This pickup has ended').count()) > 0, 20000));
const after = await api(`/pickups/${resA.pickupId}/tracking`, { user: admin });
check('server closed the session and hides the position after handover', after.json.track.sessionStatus === 'closed' && after.json.track.position === null, after.json.track.sessionStatus);
const reject = await fetch(BASE + '/api/collect/positions', { method: 'POST', headers: { Authorization: `Bearer ${linkA.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ lat: dest.lat, lon: dest.lon, accuracy: 5, timestamp: Date.now() }) });
check('further positions are refused after handover', reject.status === 410, `HTTP ${reject.status}`);
await r.screenshot({ path: `${OUT}/restaurant-after-handover.png`, fullPage: true });

// ---------- privacy spot checks
const other = users.find((u) => u.role === 'restaurant' && !u.name.includes('Maple Street Kitchen')).id;
check('another restaurant cannot read this pickup’s location', (await api(`/pickups/${resA.pickupId}/tracking`, { user: other })).status === 403);
const activity = JSON.stringify((await api(`/activity?donationId=${donationId}&limit=200`, { user: admin })).json);
check('public activity log contains no coordinates', !activity.includes(String(along(0.3).latitude).slice(0, 8)));
check('no browser page errors', consoleErrors.length === 0, consoleErrors.join(' | '));

await browser.close();
fs.writeFileSync(`${OUT}/results.json`, JSON.stringify({ base: BASE, donationId, ranAt: new Date().toISOString(), results, notVerified: ['Physical-device GPS', 'Background tracking on a locked phone', 'Google Maps photorealistic rendering', 'Google Routes API responses (mock routing in use)'] }, null, 1));
const failed = results.filter((x) => !x.ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
