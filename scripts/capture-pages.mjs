#!/usr/bin/env node
/** Screenshots of the simplified restaurant pages. BASE=http://localhost:5191 OUT=docs/screenshots/pages node scripts/capture-pages.mjs */
import { chromium } from '@playwright/test';
import fs from 'node:fs';
const BASE = process.env.BASE ?? 'http://localhost:5191', OUT = process.env.OUT ?? 'docs/screenshots/pages';
fs.mkdirSync(OUT, { recursive: true });
const users = (await (await fetch(BASE + '/api/session/users')).json()).users;
const restaurant = users.find((u) => u.role === 'restaurant' && u.name.includes('Maple Street Kitchen'));
const browser = await chromium.launch({ channel: 'chrome' });
const errors = [];
for (const size of [{ name: 'desktop', width: 1440, height: 900 }, { name: 'mobile', width: 390, height: 844, m: true }]) {
  const ctx = await browser.newContext({ viewport: { width: size.width, height: size.height }, isMobile: !!size.m, hasTouch: !!size.m, deviceScaleFactor: size.m ? 2 : 1 });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(`${size.name}: ${e.message.slice(0, 160)}`));
  await page.goto(BASE + '/'); await page.evaluate((id) => localStorage.setItem('rescuerelay.demoUser', String(id)), restaurant.id);
  for (const [name, path] of [['dashboard', '/app/restaurant'], ['donations', '/app/donations'], ['pickups', '/app/pickups'], ['organizations', '/app/directory'], ['impact', '/app/analytics']]) {
    await page.goto(BASE + path); await page.waitForLoadState('networkidle'); await page.waitForTimeout(900);
    await page.screenshot({ path: `${OUT}/${name}-${size.name}.png`, fullPage: false });
  }
  await ctx.close();
}
await browser.close();
console.log(errors.length ? errors.join('\n') : 'no page errors');
