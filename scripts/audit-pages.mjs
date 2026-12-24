#!/usr/bin/env node
/**
 * Page audit: visits every page as each demo role at desktop, tablet and mobile widths in Chromium, and records
 * console errors, page errors, failed API calls, broken images, horizontal overflow and axe-core accessibility
 * violations (serious and critical). Screenshots go to OUT. Use an ISOLATED database:
 *
 *   npm run build && node scripts/isolated-db.mjs create rescuerelay_audit   (prints the DATABASE_URL to use)
 *   DATABASE_URL=<printed url> PORT=3079 npx tsx server/index.ts
 *   BASE=http://localhost:3079 node scripts/audit-pages.mjs
 */
import { chromium } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.env.BASE ?? 'http://localhost:3079';
const OUT = process.env.OUT ?? '/tmp/rr-audit';
fs.mkdirSync(OUT, { recursive: true });
const AXE = fs.readFileSync(path.resolve('node_modules/axe-core/axe.min.js'), 'utf8');
const api = async (p, { method = 'GET', body, user } = {}) => {
  const r = await fetch(BASE + '/api' + p, { method, headers: { 'Content-Type': 'application/json', ...(user ? { 'X-Demo-User': String(user) } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return r.json().catch(() => null);
};

// Data in several states: one active late-night donation, one completed.
const users = (await api('/session/users')).users;
const first = (await api('/simulator/late-night-scenario', { method: 'POST' })).donationId;
await api(`/simulator/donations/${first}/auto-run`, { method: 'POST', body: {} });
await api(`/simulator/donations/${first}/complete-pickups`, { method: 'POST', body: {} });
const active = (await api('/simulator/late-night-scenario', { method: 'POST' })).donationId;
await api(`/simulator/donations/${active}/auto-run`, { method: 'POST', body: {} });

const pick = (pred) => users.find(pred);
const roles = {
  public: null,
  restaurant: pick((u) => u.role === 'restaurant' && u.name.includes('Maple Street Kitchen')),
  organization: pick((u) => u.role === 'organization' && u.name.includes('Night Outreach')),
  admin: pick((u) => u.role === 'admin'),
};
const pages = {
  public: ['/', '/collect'],
  restaurant: ['/app', '/app/restaurant', '/app/donations', '/app/donations/new', `/app/donations/${active}`, `/app/donations/${first}`, '/app/pickups', '/app/analytics', '/app/directory'],
  organization: ['/app', '/app/organization', '/app/organization/settings', '/app/pickups', '/app/directory', `/app/donations/${active}`],
  admin: ['/app', '/app/admin', '/app/donations', `/app/donations/${active}`, '/app/analytics', '/app/directory', '/app/pickups', '/app/simulator'],
};
const widths = [{ name: 'desktop', width: 1360, height: 900 }, { name: 'tablet', width: 820, height: 1180, isMobile: true }, { name: 'mobile', width: 390, height: 844, isMobile: true }];
const browser = await chromium.launch({ channel: 'chrome' });
const report = [];
for (const [role, user] of Object.entries(roles)) {
  for (const w of widths) {
    const ctx = await browser.newContext({ viewport: { width: w.width, height: w.height }, isMobile: !!w.isMobile, hasTouch: !!w.isMobile });
    const page = await ctx.newPage();
    if (user) { await page.goto(BASE + '/'); await page.evaluate((id) => localStorage.setItem('rescuerelay.demoUser', String(id)), user.id); }
    for (const p of pages[role]) {
      const issues = { console: [], pageErrors: [], failed: [] };
      const onConsole = (m) => { if (m.type() === 'error') issues.console.push(m.text().slice(0, 300)); };
      const onErr = (e) => issues.pageErrors.push(e.message.slice(0, 300));
      const onResp = (r) => { if (r.url().includes('/api/') && r.status() >= 400) issues.failed.push(`${r.status()} ${r.request().method()} ${r.url().replace(BASE, '')}`); };
      page.on('console', onConsole); page.on('pageerror', onErr); page.on('response', onResp);
      await page.goto(BASE + p, { waitUntil: 'networkidle' }).catch((e) => issues.pageErrors.push('navigation: ' + e.message));
      await page.waitForTimeout(1200);
      const dom = await page.evaluate(() => {
        const vw = document.documentElement.clientWidth;
        const overflowing = [...document.querySelectorAll('body *')].filter((el) => {
          const r = el.getBoundingClientRect(); if (!r.width || getComputedStyle(el).position === 'fixed') return false;
          let a = el.parentElement; while (a) { const o = getComputedStyle(a).overflowX; if (o === 'auto' || o === 'scroll' || o === 'hidden') return false; a = a.parentElement; }
          return r.left >= 0 && r.right > vw + 1; // off-canvas (fully left of the viewport) is intentionally hidden
        }).slice(0, 5).map((el) => `${el.tagName.toLowerCase()}.${String(el.className).slice(0, 60)} right=${Math.round(el.getBoundingClientRect().right)}`);
        const brokenImages = [...document.images].filter((i) => i.complete && i.naturalWidth === 0).map((i) => i.src);
        return { pageWidth: document.documentElement.scrollWidth, vw, overflowing, brokenImages, title: document.title, h1: document.querySelector('h1')?.textContent?.trim() ?? null, url: location.pathname };
      });
      await page.addScriptTag({ content: AXE });
      const axe = await page.evaluate(async () => {
        const r = await window.axe.run(document, { resultTypes: ['violations'] });
        return r.violations.filter((v) => ['serious', 'critical'].includes(v.impact)).map((v) => ({ id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.slice(0, 4).map((n) => n.target.join(' ') + ' :: ' + (n.failureSummary ?? '').split('\n').slice(1, 2).join('')) , count: v.nodes.length }));
      });
      const shot = `${OUT}/${role}-${w.name}-${p.replace(/\W+/g, '_') || 'root'}.png`;
      await page.screenshot({ path: shot, fullPage: true });
      page.off('console', onConsole); page.off('pageerror', onErr); page.off('response', onResp);
      report.push({ role, width: w.name, path: p, landed: dom.url, h1: dom.h1, horizontalOverflow: dom.pageWidth > dom.vw + 1 ? `${dom.pageWidth} > ${dom.vw}` : null, overflowing: dom.overflowing, brokenImages: dom.brokenImages, axe, ...issues, shot });
    }
    await ctx.close();
  }
}
await browser.close();
fs.writeFileSync(`${OUT}/report.json`, JSON.stringify(report, null, 1));
for (const r of report) {
  const probs = [r.horizontalOverflow && `overflow ${r.horizontalOverflow}`, r.overflowing.length && `wide: ${r.overflowing.join('; ')}`, r.brokenImages.length && `broken img ${r.brokenImages.length}`,
    r.console.length && `console: ${r.console.join(' | ')}`, r.pageErrors.length && `pageerror: ${r.pageErrors.join(' | ')}`, r.failed.length && `api: ${r.failed.join(', ')}`,
    r.axe.length && `axe: ${r.axe.map((a) => `${a.id}(${a.count})`).join(', ')}`].filter(Boolean);
  console.log(`${probs.length ? 'ISSUE' : 'ok   '} ${r.role}/${r.width} ${r.path} → ${r.landed} [${r.h1}]${probs.length ? '\n      ' + probs.join('\n      ') : ''}`);
}
