#!/usr/bin/env node
/**
 * End-to-end check of the map integration, routing and vehicle tracking interface, with one restaurant browser session
 * and two collector sessions using browser GPS emulation. Uses an ISOLATED database.
 *
 *   VITE_GOOGLE_MAPS_API_KEY=e2e-stub-not-a-real-key npm run build
 *   PORT=3078 DATABASE_PATH=/tmp/rr-map-e2e.db ROUTING_PROVIDER=mock ROUTING_MIN_RECALC_INTERVAL_MS=4000 \
 *     TRACKING_STALE_AFTER_MS=12000 TRACKING_SEND_INTERVAL_MS=2000 TRACKING_MIN_INTERVAL_MS=1000 npx tsx server/index.ts
 *   BASE=http://localhost:3078 node scripts/verify-map-routing.mjs
 *
 * The Google Maps script is replaced by scripts/e2e/google-maps-stub.js, a test double that records what the app draws.
 * Routes come from the mock routing provider. So this verifies RescueRelay's integration code, the routing service
 * and the UI. It does NOT verify Google's photorealistic rendering, real Google Routes API responses, or GPS on a
 * physical device.
 */
import { chromium } from '@playwright/test';
import fs from 'node:fs';

const BASE = process.env.BASE ?? 'http://localhost:3078';
const OUT = process.env.OUT ?? 'docs/screenshots/map-routing';
fs.mkdirSync(OUT, { recursive: true });
const STUB = fs.readFileSync(new URL('./e2e/google-maps-stub.js', import.meta.url), 'utf8');
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail: String(detail) }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' · ' + detail : ''}`); };
const api = async (path, { method = 'GET', body, user } = {}) => {
  const r = await fetch(BASE + '/api' + path, { method, headers: { 'Content-Type': 'application/json', ...(user ? { 'X-Demo-User': String(user) } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 20000, step = 300) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await wait(step); } return false; };
const near = (a, b, eps = 2e-6) => Math.abs(a - b) <= eps;
const metres = (a, b) => { const k = 111_320 * Math.cos((a[0] * Math.PI) / 180); return Math.hypot((b[1] - a[1]) * k, (b[0] - a[0]) * 110_950); };
/** The point `d` metres along a [lat, lon] path, as a Playwright geolocation. */
const alongPath = (path, d, eastMetres = 0) => {
  for (let i = 1; i < path.length; i++) {
    const seg = metres(path[i - 1], path[i]);
    if (d <= seg || i === path.length - 1) {
      const t = seg ? Math.min(1, d / seg) : 0, lat = path[i - 1][0] + (path[i][0] - path[i - 1][0]) * t, lon = path[i - 1][1] + (path[i][1] - path[i - 1][1]) * t;
      return { latitude: lat, longitude: lon + eastMetres / (111_320 * Math.cos((lat * Math.PI) / 180)), accuracy: 9 };
    }
    d -= seg;
  }
};
const bearing = (a, b) => { const r = (d) => (d * Math.PI) / 180; const y = Math.sin(r(b.lon - a.lon)) * Math.cos(r(b.lat)); const x = Math.cos(r(a.lat)) * Math.sin(r(b.lat)) - Math.sin(r(a.lat)) * Math.cos(r(b.lat)) * Math.cos(r(b.lon - a.lon)); return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360; };

// ---------- setup through the existing simulator and APIs
const cfg = (await api('/config')).json;
check('server uses the labeled mock routing provider (no Routes key)', cfg.tracking.routingProvider === 'mock' && cfg.tracking.routingSimulated === true, JSON.stringify(cfg.tracking));
const users = (await api('/session/users')).json.users;
const admin = users.find((u) => u.role === 'admin').id;
const restaurantUser = users.find((u) => u.role === 'restaurant' && u.name.includes('Maple Street Kitchen'));
const donationId = (await api('/simulator/late-night-scenario', { method: 'POST' })).json.donationId;
await api(`/simulator/donations/${donationId}/auto-run`, { method: 'POST', body: {} });
const detail = (await api(`/simulator/donations/${donationId}`)).json;
const [resA, resB] = detail.reservations.filter((r) => r.status === 'confirmed');
check('setup: two confirmed pickups on one donation', resA && resB, `${detail.ref}: ${resA?.organizationName}, ${resB?.organizationName}`);
const orgUser = (orgId) => users.find((u) => u.role === 'organization' && u.organizationId === orgId).id;
const linkA = (await api(`/pickups/${resA.pickupId}/tracking-link`, { method: 'POST', body: {}, user: orgUser(resA.organizationId) })).json;
const linkB = (await api(`/pickups/${resB.pickupId}/tracking-link`, { method: 'POST', body: {}, user: orgUser(resB.organizationId) })).json;
const dest = detail.restaurant;
const orgPos = (id) => detail.matches.find((m) => m.organizationId === id);
const line = (from, t) => ({ latitude: from.lat + (dest.lat - from.lat) * t, longitude: from.lon + (dest.lon - from.lon) * t, accuracy: 9 });
const A = (t) => line(orgPos(resA.organizationId), t), B = (t) => line(orgPos(resB.organizationId), t);
const trackOf = async (pickupId) => (await api(`/pickups/${pickupId}/tracking`, { user: admin })).json.track;

const browser = await chromium.launch({ channel: 'chrome' });
const pageErrors = [];
const rCtx = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
await rCtx.route(/^https:\/\/maps\.googleapis\.com\/maps\/api\/js/, (route) => route.fulfill({ contentType: 'text/javascript', body: STUB }));
const r = await rCtx.newPage(); r.on('pageerror', (e) => pageErrors.push('restaurant: ' + e.message));
await r.goto(BASE + '/'); await r.evaluate((id) => localStorage.setItem('rescuerelay.demoUser', String(id)), restaurantUser.id);
await r.goto(`${BASE}/app/donations/${donationId}`);
await r.evaluate(() => { window.__noReloadMarker = 'still-here'; });
await r.getByRole('button', { name: 'Photorealistic 3D' }).click();
const layer = (kind) => r.evaluate((k) => [...document.querySelectorAll(`[data-layer="${k}"]`)].map((e) => ({ ...e.dataset, label: e.label ?? null, position: e.position ?? null, path: e.path ?? null, strokeColor: e.strokeColor ?? null, src: e.src ?? null, scale: e.scale ?? null })), kind);
const flights = () => r.evaluate(() => window.__mapsStub?.flights ?? []);
check('photorealistic view loads (Google script replaced by the test stub)', await until(async () => (await r.locator('gmp-map-3d').count()) === 1, 15000));
check('restaurant marker placed at the restaurant coordinates', await until(async () => { const p = await layer('restaurant'); return p.length === 1 && near(p[0].position.lat, dest.lat) && near(p[0].position.lng, dest.lon); }));
const recipients = await layer('recipient');
check('recipient markers placed for both assigned organizations', recipients.length >= 2 && [resA, resB].every((x) => recipients.some((p) => near(p.position.lat, orgPos(x.organizationId).lat))), recipients.map((p) => p.label).join(' | '));
check('RescueRelay floating panels are kept on the map', (await r.locator('.photo-stage .twin-donation').count()) === 1 && (await r.locator('.photo-stage .twin-responses').count()) === 1 && (await r.locator('.photo-stage .photo-vehicles').count()) === 1);
check('Google attribution note is kept', (await r.locator('text=Imagery and map data © Google').count()) > 0);
check('no vehicle drawn before anyone shares location', (await layer('vehicle-model')).length === 0);

// ---------- two collectors share emulated GPS
const collector = async (link, start) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, permissions: ['geolocation'], geolocation: start });
  const p = await ctx.newPage(); p.on('pageerror', (e) => pageErrors.push('collector: ' + e.message));
  await p.goto(BASE + link.path); await p.getByText('Ready to head out?').waitFor();
  await p.getByRole('checkbox').first().check(); await p.getByRole('button', { name: /Start pickup & share location/ }).click();
  return { ctx, p };
};
const ca = await collector(linkA, A(0));
const cb = await collector(linkB, B(0));
const vans = async () => Object.fromEntries((await layer('vehicle-model')).map((v) => [v.pickupId, v]));
check('two independent vans appear at the reported GPS positions', await until(async () => {
  const v = await vans(); const a = v[resA.pickupId], b = v[resB.pickupId];
  return a && b && near(+a.lat, A(0).latitude, 2e-5) && near(+b.lat, B(0).latitude, 2e-5);
}, 20000), JSON.stringify(Object.values(await vans()).map((v) => [v.pickupId, v.lat, v.lon, v.state])));
check('vans use the custom 3D delivery vehicle model', Object.values(await vans()).every((v) => v.src === '/models/rescue/van.glb'));
check('separate routes drawn for simultaneous pickups', await until(async () => (await layer('route')).length === 2, 15000));
const routes = await layer('route');
check('routes are labeled as simulated mock routes', routes.every((x) => x.provider === 'mock' && x.simulated === 'true'), routes.map((x) => x.provider + '/' + x.simulated).join(','));
check('each route ends at the restaurant', routes.every((x) => near(x.path.at(-1).lat, dest.lat, 1e-5) && near(x.path.at(-1).lng, dest.lon, 1e-5)));
const apiA = await trackOf(resA.pickupId);
check('route figures are computed server-side and separate from the stated ETA', apiA.route && apiA.route.remainingMeters > apiA.straightLineMeters && apiA.route.etaAt !== apiA.statedEta,
  `driving ${apiA.route?.remainingMeters} m vs straight-line ${apiA.straightLineMeters} m`);
const vp = r.locator('.photo-vehicles');
const tools = r.locator('.photo-tools');
const vpRow = (name) => vp.locator('div.rounded-xl', { hasText: name }).first();
const rowTextOf = async (loc) => (await loc.innerText().catch(() => '')).replace(/\s+/g, ' ');
const rowA = await rowTextOf(vpRow(resA.organizationName));
check('vehicle panel labels route ETA, driving distance, straight-line distance and stated arrival separately',
  /Route ETA .*Simulated route \(not real roads\)/.test(rowA) && /Driving distance .* left Simulated route/.test(rowA) && /straight-line Not a driving distance/.test(rowA) && /stated by collector/.test(rowA), rowA);
check('vehicle panel shows pickup progress', /Confirmed En route Arrived Collected Handed over/.test(rowA));
check('vehicle panel shows live state and latest GPS update', /Live GPS/.test(rowA) && /Last update \d+ s ago/.test(rowA));
await r.locator('.photo-stage').screenshot({ path: `${OUT}/photoreal-stub-two-vehicles.png` });

// ---------- smoothing: glide to the new report, rest on it, never beyond it
const before = (await vans())[resA.pickupId];
const routeA = apiA.route.geometry;
const p1 = alongPath(routeA, 150);
await ca.ctx.setGeolocation(p1);
const samples = [];
const arrived = await until(async () => { const v = (await vans())[resA.pickupId]; samples.push(+v.lat); return near(+v.lat, p1.latitude, 2e-6); }, 15000, 40);
const between = samples.filter((x) => x > Math.min(+before.lat, p1.latitude) + 1e-7 && x < Math.max(+before.lat, p1.latitude) - 1e-7);
check('van glides to the new reported position and stops exactly on it', arrived && between.length > 0, `${samples.length} samples, ${between.length} intermediate`);
check('glide stays between the previous and new reported positions (no overshoot)', samples.every((x) => x >= Math.min(+before.lat, p1.latitude) - 1e-7 && x <= Math.max(+before.lat, p1.latitude) + 1e-7));
await wait(1200); // let the (at most 1 s) glide finish
const restA = (await vans())[resA.pickupId]; await wait(1500); const restB = (await vans())[resA.pickupId];
check('van does not move between reports (no extrapolation)', restA.lat === restB.lat && restA.lon === restB.lon && near(+restB.lat, p1.latitude, 1e-6), `${restA.lat} → ${restB.lat} (reported ${p1.latitude.toFixed(6)})`);
const expected = bearing({ lat: A(0).latitude, lon: A(0).longitude }, { lat: p1.latitude, lon: p1.longitude });
check('van heading follows the direction of travel', Math.abs(((+restB.heading - expected + 540) % 360) - 180) < 2, `${restB.heading}° vs ${expected.toFixed(1)}°`);

// ---------- follow a vehicle, show all, return to restaurant
await vpRow(resA.organizationName).getByRole('button', { name: 'Follow' }).click();
check('following a vehicle moves the camera to it', await until(async () => { const f = (await flights()).at(-1); return f && near(f.endCamera.center.lat, p1.latitude, 2e-5) && f.endCamera.range === 450; }), JSON.stringify((await flights()).at(-1)?.endCamera));
check('panel shows which vehicle is followed', (await r.locator('.photo-following').innerText()).includes(resA.organizationName));
const nFlights = (await flights()).length;
const p2 = alongPath(routeA, 300); await ca.ctx.setGeolocation(p2);
check('camera keeps following as new GPS positions arrive', await until(async () => { const f = await flights(); return f.length > nFlights && near(f.at(-1).endCamera.center.lat, p2.latitude, 2e-5); }, 15000), `${(await flights()).length - nFlights} follow moves`);
await tools.getByRole('button', { name: 'Show all pickups' }).click();
check('"show all pickups" frames both vehicles and the restaurant', await until(async () => { const f = (await flights()).at(-1); return f && f.endCamera.range >= 900 && f.endCamera.center.lat < Math.max(p2.latitude, B(0).latitude, dest.lat) && f.endCamera.center.lat > Math.min(p2.latitude, B(0).latitude, dest.lat); }));
await tools.getByRole('button', { name: 'Restaurant view' }).click();
check('"restaurant view" returns the camera to the restaurant', await until(async () => { const f = (await flights()).at(-1); return near(f.endCamera.center.lat, dest.lat) && f.endCamera.range === 1400; }));
await r.evaluate((id) => document.querySelector(`[data-layer="vehicle-label"][data-pickup-id="${id}"]`).dispatchEvent(new Event('gmp-click')), resB.pickupId);
check('clicking a vehicle on the map selects and follows it', await until(async () => (await r.locator('.photo-following').innerText().catch(() => '')).includes(resB.organizationName)));
await tools.getByRole('button', { name: 'Restaurant view' }).click();

// ---------- route deviation and controlled recalculation
const r0 = (await trackOf(resA.pickupId)).route.recalculations;
check('no recalculation while the collector follows the route', r0 === 0, `recalculations ${r0}`);
await ca.ctx.setGeolocation(alongPath(routeA, 450, 600)); await wait(2600);
await ca.ctx.setGeolocation(alongPath(routeA, 500, 620));
check('server detects the collector leaving the route', await until(async () => { const t = await trackOf(resA.pickupId); return t.route.offRoute || t.route.recalculations > r0; }, 15000), JSON.stringify((await trackOf(resA.pickupId)).routeStatus));
check('route is recalculated from the new position', await until(async () => (await trackOf(resA.pickupId)).route.recalculations > r0, 20000), `recalculations ${(await trackOf(resA.pickupId)).route.recalculations}`);
const afterRecalc = await trackOf(resA.pickupId);
check('recalculated route starts at the off-route position', afterRecalc.route.deviationMeters < 30, `deviation ${afterRecalc.route.deviationMeters} m`);
check('map route follows the recalculated geometry', await until(async () => { const rt = (await layer('route')).find((x) => x.pickupId === String(resA.pickupId)); return rt && near(rt.path[0].lng, afterRecalc.route.geometry[0][1], 3e-4); }, 10000));
const routeA2 = afterRecalc.route.geometry, recalcs = [];
for (const d of [60, 120, 180]) { await ca.ctx.setGeolocation(alongPath(routeA2, d)); await wait(2200); recalcs.push((await trackOf(resA.pickupId)).route.recalculations); }
check('no further recalculation while the collector stays on the new route', recalcs.every((x) => x === afterRecalc.route.recalculations), recalcs.join(','));

// ---------- stale: the van freezes at its last known position
const lastKnown = alongPath(routeA2, 240);
await ca.ctx.setGeolocation(lastKnown); await wait(2500);
await ca.ctx.setOffline(true);
check('stale tracking is shown on the map label and panel', await until(async () => {
  const l = (await layer('vehicle-label')).find((x) => x.pickupId === String(resA.pickupId));
  return l?.state === 'stale' && /last known/.test(l.label) && /GPS stale/.test(await rowTextOf(vpRow(resA.organizationName)));
}, 30000), (await layer('vehicle-label')).map((x) => x.label).join(' | '));
const f1 = (await vans())[resA.pickupId]; await wait(2000); const f2 = (await vans())[resA.pickupId];
check('stale van stays frozen on its last reported position', f1.lat === f2.lat && near(+f2.lat, lastKnown.latitude, 2e-6), `${f2.lat} vs ${lastKnown.latitude.toFixed(6)}`);
check('stale route is greyed out', (await layer('route')).find((x) => x.pickupId === String(resA.pickupId))?.strokeColor === '#6b7280');
check('stale ETA is marked as of the last update', /as of last update/.test(await rowTextOf(vpRow(resA.organizationName))));
await r.locator('.photo-stage').screenshot({ path: `${OUT}/photoreal-stub-stale.png` });

// ---------- unavailable: collector B pauses sharing
await cb.p.getByRole('button', { name: 'Pause' }).click();
check('paused sharing shows GPS unavailable with the last known position', await until(async () => {
  const l = (await layer('vehicle-label')).find((x) => x.pickupId === String(resB.pickupId));
  return l?.state === 'unavailable' && /last known/.test(l.label) && /GPS unavailable/.test(await rowTextOf(vpRow(resB.organizationName)));
}, 15000));
await ca.ctx.setOffline(false); await ca.p.evaluate(() => window.dispatchEvent(new Event('online')));
await ca.ctx.setGeolocation(alongPath(routeA2, 300));
check('vehicle returns to Live GPS after reconnecting', await until(async () => (await layer('vehicle-label')).find((x) => x.pickupId === String(resA.pickupId))?.state === 'live', 20000));

// ---------- coordinate view (2D card): route lines, follow, all pickups, restaurant view
const card = r.locator('section', { hasText: 'Live pickup tracking' }).first();
const svgFocus = () => card.locator('svg[data-focus]').getAttribute('data-focus');
check('coordinate view draws both remaining routes', await until(async () => (await card.locator('g[data-route="mock"]').count()) === 2));
await card.locator('div.rounded-xl', { hasText: resA.organizationName }).first().getByRole('button', { name: 'Follow' }).click();
check('coordinate view follows the selected vehicle', (await svgFocus()) === 'vehicle' && (await card.innerText()).includes(`Following ${resA.organizationName}`));
await card.getByRole('button', { name: /All pickups/ }).click();
check('coordinate view frames all pickups', (await svgFocus()) === 'all');
await card.getByRole('button', { name: 'Restaurant view' }).click();
check('coordinate view returns to the restaurant', (await svgFocus()) === 'restaurant');
await card.screenshot({ path: `${OUT}/coordinate-view-routes.png` });

// ---------- arrival ends routing; handover removes the vehicle
await ca.p.getByRole('button', { name: 'I’ve arrived' }).click();
check('route is removed once the collector arrives', await until(async () => (await layer('route')).every((x) => x.pickupId !== String(resA.pickupId)) && (await trackOf(resA.pickupId)).routeStatus.state === 'not_applicable', 15000));
await ca.p.getByRole('button', { name: 'Food collected' }).click();
const code = (await ca.p.locator('p.font-mono').innerText()).trim();
const handover = await api(`/pickups/${resA.pickupId}/handover`, { method: 'POST', body: { code }, user: restaurantUser.id });
check('restaurant confirms the handover', handover.status === 200, `HTTP ${handover.status}`);
check('van is removed from the map after handover', await until(async () => !(await vans())[resA.pickupId], 15000));
check('restaurant page was never reloaded', (await r.evaluate(() => window.__noReloadMarker)) === 'still-here');
check('no browser page errors', pageErrors.length === 0, pageErrors.join(' | '));
await r.screenshot({ path: `${OUT}/restaurant-page.png`, fullPage: true });

await browser.close();
fs.writeFileSync(`${OUT}/results.json`, JSON.stringify({
  base: BASE, donationId, ranAt: new Date().toISOString(), results,
  method: 'Chromium with emulated geolocation; Google Maps JavaScript API replaced by scripts/e2e/google-maps-stub.js (records drawing calls, renders no imagery); mock routing provider.',
  notVerified: ['Google Photorealistic 3D rendering (tiles, model placement, scale, orientation, occlusion)', 'Google Routes API responses (no key; GoogleRoutingProvider is unit-tested with recorded request/response shapes)', 'Physical-device GPS', 'Background tracking on a locked phone'],
}, null, 1));
const failed = results.filter((x) => !x.ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
