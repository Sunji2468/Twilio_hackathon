#!/usr/bin/env node
/**
 * Click-through audit of the main buttons and forms, as the demo roles, against an ISOLATED database.
 *
 *   npm run build && node scripts/isolated-db.mjs create rescuerelay_audit   (prints the DATABASE_URL to use)
 *   DATABASE_URL=<printed url> PORT=3079 npx tsx server/index.ts
 *   BASE=http://localhost:3079 node scripts/audit-interactions.mjs
 *
 * Covers: mobile menu, user switcher, notifications, New donation (form, preview, submit), organization accept,
 * restaurant confirmation, pickup link copy, organization settings save, directory dialog, admin tabs and
 * verification, simulator scenario, automatic simulation, simulated GPS, and pickup completion.
 */
import { chromium } from '@playwright/test';

const BASE = process.env.BASE ?? 'http://localhost:3079';
const results = [];
const step = async (name, fn) => {
  try { const detail = await fn(); results.push({ name, ok: true }); console.log(`PASS  ${name}${detail ? ' · ' + detail : ''}`); }
  catch (e) { results.push({ name, ok: false }); console.log(`FAIL  ${name} · ${String(e.message).split('\n')[0].slice(0, 220)}`); }
};
const users = (await (await fetch(BASE + '/api/session/users')).json()).users;
const find = (pred) => users.find(pred);
const restaurant = find((u) => u.role === 'restaurant' && u.name.includes('Maple Street Kitchen'));
const admin = find((u) => u.role === 'admin');
const browser = await chromium.launch({ channel: 'chrome' });
const pageErrors = [];
async function session(user, viewport = { width: 1360, height: 900 }, mobile = false) {
  const ctx = await browser.newContext({ viewport, isMobile: mobile, hasTouch: mobile, permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => pageErrors.push(`${user?.name ?? 'public'}: ${e.message}`));
  page.on('dialog', (d) => d.accept());
  await page.goto(BASE + '/');
  if (user) await page.evaluate((id) => localStorage.setItem('rescuerelay.demoUser', String(id)), user.id);
  return { ctx, page };
}

// ---------- restaurant on a phone: navigation, notifications, new donation
const R = await session(restaurant, { width: 390, height: 844 }, true);
const r = R.page;
await step('mobile menu opens, navigates and closes', async () => {
  await r.goto(BASE + '/app/restaurant');
  await r.getByRole('button', { name: 'Open menu' }).click();
  await r.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Donations', exact: true }).click();
  await r.waitForURL('**/app/donations');
  await r.waitForTimeout(400); // drawer slide-out transition
  if (await r.getByRole('button', { name: 'Close menu' }).isVisible()) throw new Error('menu stayed open after navigating');
});
await step('notifications panel opens', async () => {
  await r.getByRole('button', { name: 'Notifications' }).click();
  // Either the empty state or at least one notification (titles such as "Donation received" or "Organization accepted").
  await r.getByText(/No notifications yet|Donation received|Organization accepted|Handover recorded|Pickup confirmed/).first().waitFor({ timeout: 5000 });
  await r.keyboard.press('Escape');
});
let newId = null;
await step('new donation: preview and submit', async () => {
  await r.goto(BASE + '/app/donations/new');
  await r.getByLabel('Food name').first().fill('Audit test trays of rice');
  await r.getByLabel('Quantity', { exact: true }).first().fill('20');
  await r.getByLabel('Storage method').first().selectOption({ label: 'Held hot' });
  await r.getByLabel('None known').first().check();
  await r.getByRole('button', { name: 'Preview donation' }).click();
  await r.getByRole('button', { name: 'Confirm and find recipients' }).click();
  await r.waitForURL(/\/app\/donations\/\d+$/, { timeout: 15000 });
  newId = Number(r.url().split('/').pop());
  return `donation ${newId}`;
});

// ---------- organization: accept the restaurant's new donation, settings, directory
const orgPick = async () => {
  const d = await (await fetch(`${BASE}/api/donations/${newId}`, { headers: { 'X-Demo-User': String(admin.id) } })).json();
  const m = d.matches?.find((x) => x.eligible);
  return m && find((u) => u.role === 'organization' && u.organizationId === m.organizationId);
};
const orgUser = newId ? await orgPick() : null;
const O = await session(orgUser ?? find((u) => u.role === 'organization'));
const o = O.page;
await step('organization: accept an opportunity', async () => {
  if (!orgUser) throw new Error('no eligible organization for the new donation');
  await o.goto(BASE + '/app/organization');
  await o.getByText('Audit test trays of rice').first().waitFor({ timeout: 10000 });
  await o.getByRole('button', { name: 'Accept', exact: true }).first().click();
  const dlg = o.getByRole('dialog');
  await dlg.getByRole('checkbox').first().check(); // handling confirmation is required
  await dlg.getByRole('button', { name: /^Accept \d+/ }).click();
  await o.getByText(/accepted|reserved/i).first().waitFor({ timeout: 10000 });
  return orgUser.name;
});
await step('restaurant: confirm the pickup', async () => {
  await r.goto(BASE + '/app/restaurant');
  await r.getByRole('button', { name: 'Confirm pickup' }).first().click();
  await r.getByText(/confirmed/i).first().waitFor({ timeout: 10000 });
});
await step('organization: copy pickup link', async () => {
  await o.goto(BASE + '/app/pickups');
  await o.getByRole('button', { name: 'Copy pickup link' }).first().click();
  await o.getByText(/copied|Pickup link/i).first().waitFor({ timeout: 8000 });
});
await step('organization: save settings', async () => {
  await o.goto(BASE + '/app/organization/settings');
  await o.getByRole('button', { name: 'Save changes' }).click();
  await o.getByText(/saved|updated/i).first().waitFor({ timeout: 8000 });
});
await step('directory: open and close an organization dialog', async () => {
  await o.goto(BASE + '/app/directory');
  await o.locator('button.card').first().click();
  await o.getByRole('dialog').waitFor({ timeout: 5000 });
  await o.keyboard.press('Escape');
  await o.getByRole('dialog').waitFor({ state: 'detached', timeout: 5000 });
});
// ---------- simulator (admin): scenario, automatic run, simulated GPS, completion
const A = await session(admin);
const a = A.page;
await step('simulator: load late-night scenario', async () => {
  await a.goto(BASE + '/app/simulator');
  await a.getByRole('button', { name: /Load late-night scenario/ }).click();
  await a.getByText(/Late-night scenario loaded/).first().waitFor({ timeout: 10000 });
});
await step('simulator: run automatic simulation', async () => {
  await a.getByRole('button', { name: 'Run automatic simulation' }).click();
  await a.getByText(/Partial accept|accepted/i).first().waitFor({ timeout: 15000 });
});
await step('simulator: drive and stop simulated GPS', async () => {
  const drive = a.getByRole('button', { name: 'Drive with simulated GPS' }).first();
  await drive.waitFor({ timeout: 10000 }); await drive.click();
  await a.getByRole('button', { name: 'Stop simulated GPS' }).first().waitFor({ timeout: 10000 });
  await a.waitForTimeout(2500);
  await a.getByRole('button', { name: 'Stop simulated GPS' }).first().click();
});
await step('simulator: complete all pickups', async () => {
  await a.getByRole('button', { name: 'Complete all pickups' }).click();
  await a.getByText(/Completed|complete/).first().waitFor({ timeout: 15000 });
});

// ---------- admin operations
await step('admin: every operations tab renders', async () => {
  await a.goto(BASE + '/app/admin');
  for (const t of ['Review queue', 'Matches & expiries', 'Agent call log', 'Verification', 'Active donations']) { await a.getByRole('button', { name: t, exact: true }).click(); await a.waitForTimeout(250); }
});
await step('admin: verify a pending organization', async () => {
  await a.getByRole('button', { name: 'Verification', exact: true }).click();
  const v = a.getByRole('button', { name: 'Verify', exact: true }).first();
  if (!(await v.count())) return 'no pending organization';
  await v.click(); await a.getByText(/Organization verified/).first().waitFor({ timeout: 8000 });
});
await step('user switcher changes the demo user', async () => {
  const sel = a.getByLabel('Switch demo user');
  await sel.selectOption({ label: restaurant.name });
  await a.goto(BASE + '/app');
  await a.waitForURL('**/app/restaurant', { timeout: 8000 });
  await sel.selectOption({ label: admin.name });
});

await step('landing: role buttons enter the app', async () => {
  const P = await session(null); await P.page.goto(BASE + '/');
  await P.page.getByRole('button', { name: "I'm a restaurant" }).first().click();
  await P.page.waitForURL('**/app/restaurant', { timeout: 8000 });
  await P.ctx.close();
});
await step('no uncaught page errors', async () => { if (pageErrors.length) throw new Error(pageErrors.join(' | ')); });
await browser.close();
const failed = results.filter((x) => !x.ok).length;
console.log(`\n${results.length - failed}/${results.length} interaction checks passed`);
process.exit(failed ? 1 : 0);
