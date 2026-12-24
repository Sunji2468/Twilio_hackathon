#!/usr/bin/env node
/**
 * Screenshots of the Impact page as a restaurant and as an administrator, at desktop and phone widths:
 * the default view, with Detailed analytics open, a custom period with nothing in it, and the zero-data state.
 *
 *   BASE=http://localhost:5191 OUT=docs/screenshots/impact node scripts/capture-impact.mjs
 */
import { chromium } from '@playwright/test';
import fs from 'node:fs';
const BASE = process.env.BASE ?? 'http://localhost:5191', OUT = process.env.OUT ?? 'docs/screenshots/impact';
fs.mkdirSync(OUT, { recursive: true });
const users = (await (await fetch(BASE + '/api/session/users')).json()).users;
const restaurant = users.find((u) => u.role === 'restaurant' && u.name.includes('Maple Street Kitchen')), admin = users.find((u) => u.role === 'admin');
const browser = await chromium.launch({ channel: 'chrome' });
const SIZES = [{ name: 'desktop', width: 1440, height: 900 }, { name: 'mobile', width: 390, height: 844, isMobile: true, hasTouch: true }];
const errors = [];
for (const size of SIZES) {
  for (const [who, user] of [['restaurant', restaurant], ['admin', admin]]) {
    if (who === 'admin' && size.name === 'mobile') continue;
    const ctx = await browser.newContext({ viewport: { width: size.width, height: size.height }, isMobile: !!size.isMobile, hasTouch: !!size.hasTouch, deviceScaleFactor: size.isMobile ? 2 : 1 });
    const page = await ctx.newPage();
    page.on('console', (m) => { if (m.type() === 'error') errors.push(`${who}/${size.name}: ${m.text().slice(0, 160)}`); });
    page.on('pageerror', (e) => errors.push(`${who}/${size.name}: pageerror ${e.message.slice(0, 160)}`));
    await page.goto(BASE + '/'); await page.evaluate((id) => localStorage.setItem('rescuerelay.demoUser', String(id)), user.id);
    const shot = async (name, full = true) => { await page.waitForTimeout(700); await page.screenshot({ path: `${OUT}/${who}-${size.name}-${name}.png`, fullPage: full }); };
    await page.goto(BASE + '/app/analytics'); await page.getByTestId('meals-rescued').waitFor(); await shot('default');
    await page.getByText('Detailed analytics').first().click(); await page.getByText('How these numbers are counted').waitFor(); await shot('detailed');
    if (who === 'restaurant') {
      await page.goto(BASE + '/app/analytics?range=custom&from=2030-01-01&to=2030-01-31'); await page.getByTestId('meals-rescued').waitFor(); await shot('empty-period');
      await page.goto(BASE + '/app/analytics?range=7d'); await page.getByTestId('meals-rescued').waitFor(); await shot('7-days');
    }
    await ctx.close();
  }
}
await browser.close();
console.log(errors.length ? 'console errors:\n' + errors.join('\n') : 'no console errors');
