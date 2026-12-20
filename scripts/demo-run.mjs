#!/usr/bin/env node
/**
 * Repeatable end-to-end demonstration, driven through the same HTTP operations the Twilio voice agent will call.
 *
 *   npm run dev                       (or any running server; never point this at a database with real data you need)
 *   npm run demo:run                  run the whole story
 *   DEMO_DELAY_MS=4000 npm run demo:run   pause between steps while presenting
 *
 * Story: the restaurant calls → donation registered → matching → three outbound calls (one declines, one accepts part,
 * one accepts the rest) → the restaurant confirms both pickups → secure pickup links → collector A drives with
 * simulated GPS → collector B uses the secure link (location sharing declined) → arrival → handover with the
 * confirmation codes → final impact statistics.
 *
 * Every request and response is written to docs/handoff/demo-transcript.json (pickup tokens redacted), and the
 * handoff document quotes it. Before running, demo-created records from earlier runs are removed
 * (POST /api/simulator/reset-demo-records); seeded and real records are kept.
 */
import fs from 'node:fs';

const BASE = (process.env.BASE ?? 'http://localhost:3001').replace(/\/$/, '');
const WEB = (process.env.WEB ?? (BASE.endsWith(':3001') ? BASE.replace(':3001', ':5173') : BASE)).replace(/\/$/, '');
const DELAY = Number(process.env.DEMO_DELAY_MS ?? 0);
const OUT = process.env.OUT ?? 'docs/handoff/demo-transcript.json';
const transcript = [];
let n = 0;
const eid = (what) => `demo-${what}-${Date.now().toString(36)}-${++n}`;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const redact = (v) => JSON.parse(JSON.stringify(v ?? null, (_k, x) => (typeof x === 'string' ? x.replace(/rrp_[A-Za-z0-9_-]{20,}/g, 'rrp_<redacted>') : x)));
async function call(step, method, path, { body, user, token, expect } = {}) {
  const headers = { 'Content-Type': 'application/json', ...(user ? { 'X-Demo-User': String(user) } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) };
  const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const json = await res.json().catch(() => null);
  transcript.push(redact({ step, request: { method, path, headers: { ...(user ? { 'X-Demo-User': String(user) } : {}), ...(token ? { Authorization: 'Bearer rrp_<redacted>' } : {}) }, body: body ?? null }, response: { status: res.status, body: json } }));
  if (expect && !expect.includes(res.status)) throw new Error(`${step}: ${method} ${path} → HTTP ${res.status} ${JSON.stringify(json)}`);
  if (!expect && res.status >= 400) throw new Error(`${step}: ${method} ${path} → HTTP ${res.status} ${JSON.stringify(json)}`);
  return json;
}
const say = async (msg) => { console.log(`\n▸ ${msg}`); if (DELAY) await wait(DELAY); };

// ---------- 0. clean slate and a predictable clock
const cfg = await call('Check the server', 'GET', '/api/config');
const removed = await call('Remove demo records from earlier runs', 'POST', '/api/simulator/reset-demo-records', { body: {} });
console.log(`RescueRelay demo against ${BASE} (routing: ${cfg.tracking.routingProvider}${cfg.tracking.routingSimulated ? ', simulated' : ''}). Removed earlier demo records:`, removed.removed);
/** 11:02 PM today in the app time zone, whatever its current UTC offset (EST or EDT). */
function lateNight(timeZone) {
  const now = new Date();
  const ymd = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  const off = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'longOffset' }).formatToParts(now).find((p) => p.type === 'timeZoneName').value; // e.g. GMT-05:00
  return new Date(`${ymd}T23:02:00${off === 'GMT' ? 'Z' : off.slice(3)}`);
}
const t0 = lateNight(cfg.timezone); // the demo clock is frozen here
await call('Freeze the demo clock at 11:02 PM', 'POST', '/api/simulator/clock', { body: { mode: 'demo', time: t0.toISOString(), frozen: true } });
const users = (await call('Load demo users', 'GET', '/api/session/users')).users;
const restaurantUser = users.find((u) => u.role === 'restaurant' && u.name.includes('Maple Street Kitchen'));
const rest = await call('Restaurant record (server-side lookup)', 'GET', `/api/restaurants/${restaurantUser.restaurantId}`, { user: restaurantUser.id });

// ---------- 1. intake
await say('Maple Street Kitchen calls the RescueRelay line.');
const inbound = await call('Identify the restaurant caller', 'POST', '/api/voice/incoming-call', { body: { eventId: eid('inbound'), callerNumber: rest.phone, simulated: true }, expect: [201] });
console.log(`  caller identified as ${inbound.restaurantName} (call ${inbound.callId})`);
const prepared = new Date(t0.getTime() - 60 * 60_000).toISOString();
const donation = await call('Create the donation from the call', 'POST', '/api/voice/donations', { expect: [201], body: { eventId: eid('donation'), callId: inbound.callId, simulated: true, donation: {
  restaurantId: rest.id, contactName: rest.contactName, contactPhone: rest.phone, pickupAddress: rest.address, pickupDeadline: new Date(t0.getTime() + 58 * 60_000).toISOString(),
  items: [
    { name: 'Roasted chicken with rice', category: 'prepared_meals', quantity: 30, unit: 'meals', servings: 30, packaging: 'trays', preparedAt: prepared, storageMethod: 'hot_held', handlingHistory: 'Held hot since service (fictional demo data)', allergenStatus: 'listed', allergens: ['milk'] },
    { name: 'Vegetable stew', category: 'prepared_meals', quantity: 15, unit: 'meals', servings: 15, packaging: 'containers', preparedAt: prepared, storageMethod: 'hot_held', handlingHistory: 'Held hot since service (fictional demo data)', allergenStatus: 'none', allergens: [] },
  ],
  pickupInstructions: 'Use the rear kitchen door. Ask for the closing manager.', notes: 'Scripted demonstration',
} } });
const donationId = donation.id ?? donation.donationId;
await call('End the restaurant conversation', 'POST', `/api/voice/calls/${inbound.callId}/conversation-completed`, { body: { eventId: eid('conv'), summary: '45 hot meals, pickup by midnight.' } });
console.log(`  ${donation.ref}: ${donation.quantities?.offered ?? 45} meals, status ${donation.status}`);
console.log(`  Watch it live: ${WEB}/app/donations/${donationId}  (demo user: ${restaurantUser.name})`);

// ---------- 2. matching
await say('RescueRelay ranks nearby organizations that can take hot food tonight.');
const ranked = (await call('Retrieve eligible organizations', 'GET', `/api/voice/donations/${donationId}/eligible-organizations`)).organizations;
for (const o of ranked.slice(0, 5)) console.log(`  #${o.rank} ${o.name} · score ${o.score} · ${o.distanceMiles} mi straight-line`);
const [first, second, third] = ranked;
if (!third) throw new Error('Expected at least three eligible organizations for the demo.');

// ---------- 3. outbound calls with three different answers
async function outbound(org, answer) {
  const c = await call(`Request an outbound call to ${org.name}`, 'POST', '/api/voice/calls/outbound', { body: { eventId: eid('out'), donationId, organizationId: org.organizationId }, expect: [201] });
  await call('Call status: ringing', 'POST', `/api/voice/calls/${c.callId}/status`, { body: { eventId: eid('st'), status: 'ringing' } });
  await call('Call status: in progress', 'POST', `/api/voice/calls/${c.callId}/status`, { body: { eventId: eid('st'), status: 'in_progress' } });
  const r = await call(`Record ${org.name}'s response (${answer.outcome})`, 'POST', '/api/voice/responses', { body: { eventId: eid('resp'), donationId, organizationId: org.organizationId, callId: c.callId, channel: 'voice', ...answer } });
  await call('Add the call summary', 'POST', `/api/voice/calls/${c.callId}/summary`, { body: { eventId: eid('sum'), summary: answer.outcome === 'declined' ? `Declined: ${answer.declineReason}.` : `${answer.outcome === 'partial' ? 'Accepted part' : 'Accepted'}: ${answer.quantity} meals.`, structuredResponse: { outcome: answer.outcome, quantity: answer.quantity ?? null } } });
  await call('Call status: completed', 'POST', `/api/voice/calls/${c.callId}/status`, { body: { eventId: eid('st'), status: 'completed' } });
  return r;
}
await say(`Calling ${first.name}…`);
await outbound(first, { outcome: 'declined', declineReason: 'no_transportation', note: 'Van is out tonight.' });
console.log('  declined: no transportation');
await say(`Calling ${second.name}…`);
const eta = (m) => new Date(t0.getTime() + m * 60_000).toISOString();
const a = await outbound(second, { outcome: 'partial', quantity: 25, handlingConfirmed: true, estimatedPickupAt: eta(18), pickupContact: 'Dispatch desk' });
console.log(`  partial accept: 25 meals · ${a.availableAfter} still available`);
await say(`Calling ${third.name}…`);
const b = await outbound(third, { outcome: 'accepted', quantity: a.availableAfter, handlingConfirmed: true, estimatedPickupAt: eta(28), pickupContact: 'Night lead' });
console.log(`  accepted the remaining ${a.availableAfter} meals · ${b.availableAfter} left`);

// ---------- 4. restaurant confirms both pickups, secure links are issued
await say('The restaurant confirms both pickup assignments (by phone, through the voice agent).');
for (const r of [a, b]) await call('Confirm the pickup assignment', 'POST', '/api/voice/pickups/confirm', { body: { eventId: eid('confirm'), pickupId: r.pickupId } });
const linkA = await call('Create a secure collector link (A)', 'POST', '/api/voice/pickups/link', { body: { eventId: eid('link'), pickupId: a.pickupId }, expect: [201] });
const linkB = await call('Create a secure collector link (B)', 'POST', '/api/voice/pickups/link', { body: { eventId: eid('link'), pickupId: b.pickupId }, expect: [201] });
console.log(`  pickup codes: ${second.name} ${a.confirmationCode} · ${third.name} ${b.confirmationCode}`);
console.log(`  collector link for ${third.name}: ${WEB}${linkB.path}   (SMS delivery is the Twilio teammate's task; not sent)`);

// ---------- 5. collector A drives with simulated GPS
await say(`${second.name} heads over. Its van is driven by the GPS simulator (labeled "Simulated GPS").`);
const detail = await call('Donation detail (admin view for the script)', 'GET', `/api/simulator/donations/${donationId}`);
const from = detail.matches.find((m) => m.organizationId === second.organizationId), to = detail.restaurant;
const sim = await call('Start a simulated GPS session (replaces link A)', 'POST', `/api/simulator/pickups/${a.pickupId}/gps/start`, { body: {}, expect: [201] });
const steps = 7;
for (let i = 0; i <= steps; i++) {
  const t = i / steps;
  await call(`Simulated GPS position ${i + 1}/${steps + 1}`, 'POST', `/api/simulator/tracking/${sim.sessionId}/position`, { body: { lat: from.lat + (to.lat - from.lat) * t, lon: from.lon + (to.lon - from.lon) * t, accuracy: 8 }, expect: [202] });
  await wait(Math.max(2100, DELAY / 2));
}
const trackA = (await call('Retrieve pickup progress (A)', 'GET', `/api/pickups/${a.pickupId}/tracking`, { user: restaurantUser.id })).track;
console.log(`  ${trackA.organizationName}: ${trackA.pickupStatus}, ${trackA.straightLineMeters} m straight-line from the restaurant${trackA.route ? `, route ${trackA.route.provider}${trackA.route.simulated ? ' (simulated)' : ''}` : ''}`);

// ---------- 6. collector B uses the secure link without sharing location
await say(`${third.name}'s collector opens the secure link and starts the pickup without sharing location.`);
const tokenB = linkB.token;
const sessionB = await call('Collector opens the pickup link', 'GET', '/api/collect/session', { token: tokenB });
console.log(`  link valid until ${sessionB.expiresAt}; collector sees ${sessionB.pickup.quantity} ${sessionB.pickup.unit} at ${sessionB.restaurant.name}`);
await call('Collector starts the pickup (location sharing declined)', 'POST', '/api/collect/start', { token: tokenB, body: { consent: false } });
await call('Collector reports a 5-minute delay', 'POST', '/api/collect/delay', { token: tokenB, body: { minutes: 5, note: 'Traffic on Central Ave' } });

// ---------- 7. arrival and handover
await say('Both collectors arrive. Arrival alone does not count as rescued food.');
await call('Collector A arrives (simulator)', 'POST', `/api/simulator/pickups/${a.pickupId}/advance`, { body: { to: 'arrived' } });
await call('Collector B arrives (pickup link)', 'POST', '/api/collect/arrived', { token: tokenB, body: {} });
await call('Collector B has the food', 'POST', '/api/collect/collected', { token: tokenB, body: {} });
await say('The restaurant enters each collector\'s confirmation code. Only now is the food recorded as rescued.');
await call(`Handover A with code ${a.confirmationCode}`, 'POST', `/api/pickups/${a.pickupId}/handover`, { user: restaurantUser.id, body: { code: a.confirmationCode } });
await call(`Handover B with code ${b.confirmationCode}`, 'POST', `/api/pickups/${b.pickupId}/handover`, { user: restaurantUser.id, body: { code: b.confirmationCode } });
const refused = await call('Pickup link no longer works after handover', 'GET', '/api/collect/session', { token: tokenB, expect: [410] });
console.log(`  link B now returns 410: ${refused.error.message}`);

// ---------- 8. results
await say('Final impact.');
const status = await call('Donation status (voice agent view)', 'GET', `/api/voice/donations/${donationId}`);
const stats = await call('Restaurant impact statistics', 'GET', '/api/analytics', { user: restaurantUser.id });
console.log(`  ${status.ref}: ${status.status} · ${status.quantities.collected}/${status.quantities.offered} meals collected`);
console.log(`  Maple Street Kitchen all-time: ${stats.recorded.mealsCollected} meals rescued in ${stats.completedRescues} rescues · success rate ${stats.successRate}%`);
console.log(`  Impact page: ${WEB}/app/analytics`);

fs.mkdirSync(OUT.replace(/\/[^/]+$/, ''), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify({ generatedBy: 'scripts/demo-run.mjs', base: BASE, ranAt: new Date().toISOString(), note: 'Pickup link tokens are redacted. All data is fictional and simulated.', steps: transcript }, null, 1));
console.log(`\nDone. ${transcript.length} requests recorded in ${OUT}.`);
