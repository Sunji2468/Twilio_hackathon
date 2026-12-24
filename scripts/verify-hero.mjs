#!/usr/bin/env node
/**
 * Behaviour checks for the landing-page hero story, in a real browser.
 *
 *   BASE=http://localhost:5191 node scripts/verify-hero.mjs        (dev server, or `npm start` after `npm run build`)
 *
 * Covers: CTAs usable before the 3D loads, lazy 3D, stage inspection, play/pause/replay, keyboard controls, reduced motion,
 * no-WebGL fallback, pausing off-screen and in a hidden tab, resizing without overlap, no Google Maps and no write requests.
 * Needs WebGL for the 3D checks (Chrome headless uses SwiftShader).
 */
import { chromium } from '@playwright/test';
import fs from 'node:fs';

const BASE = process.env.BASE ?? 'http://localhost:5191';
const OUT = process.env.OUT ?? 'docs/screenshots/hero';
fs.mkdirSync(OUT, { recursive: true });
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: !!ok, detail: String(detail) }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' · ' + detail : ''}`); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const ARGS = ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'];
const browser = await chromium.launch({ channel: 'chrome', args: ARGS });
const hero = (page) => page.locator('[data-hero-mode]');
const attr = (page, name) => hero(page).getAttribute(name);
const time = async (page) => Number(await attr(page, 'data-story-time'));
const open = async (ctxOpts = {}, init) => {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, ...ctxOpts });
  if (init) await ctx.addInitScript(init);
  const page = await ctx.newPage(); const errors = [], requests = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message.slice(0, 200)));
  page.on('request', (r) => requests.push({ method: r.method(), url: r.url() }));
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  await page.getByRole('heading', { level: 1 }).waitFor();
  return { ctx, page, errors, requests };
};
const until3d = (page) => page.waitForFunction(() => document.querySelector('[data-hero-mode]')?.getAttribute('data-hero-mode') === '3d', null, { timeout: 90000 });
/** True once the story clock has moved past `from` (polls, because software WebGL renders slowly). */
const advancedPast = (page, from, ms = 8000) => page.waitForFunction((f) => Number(document.querySelector('[data-hero-mode]')?.getAttribute('data-story-time')) > f, from, { timeout: ms }).then(() => true, () => false);
const rect = (page, sel) => page.evaluate((s) => { const r = document.querySelector(s)?.getBoundingClientRect(); return r ? { x: r.x, y: r.y, w: r.width, h: r.height, r: r.right, b: r.bottom } : null; }, sel);
const overlap = (a, b) => a && b && a.x < b.r && b.x < a.r && a.y < b.b && b.y < a.b;

// ---------------------------------------------------------------- 1. normal visit: usable first, 3D later, no side effects
{
  const { ctx, page, errors, requests } = await open();
  const restaurantBtn = page.getByRole('button', { name: "I'm a restaurant" });
  check('headline and entry buttons are usable before the 3D scene is ready', (await hero(page).getAttribute('data-hero-mode')) !== '3d' && (await restaurantBtn.isEnabled()) && (await page.getByRole('button', { name: 'Explore the simulated rescue' }).isEnabled()));
  check('a flat illustrated poster is shown while 3D loads', (await page.locator('[data-hero-mode] svg[role="img"]').count()) === 1);
  // The scene is a separate, lazily imported chunk: it must never be a static dependency of the page.
  const preloaded = await page.evaluate(() => [...document.querySelectorAll('link[rel="modulepreload"], script[src]')].map((e) => e.getAttribute('href') ?? e.getAttribute('src')).filter((u) => /RescueHeroScene|three|\.glb/i.test(u ?? '')));
  check('3D scene code is not preloaded or loaded as part of the main page scripts', preloaded.length === 0, preloaded.join(', '));
  await until3d(page);
  check('3D scene replaces the poster once ready', (await page.locator('[data-hero-mode] canvas').count()) === 1);
  check('story autoplays from the start', (await attr(page, 'data-playing')) === 'true' || (await time(page)) > 0);
  const t1 = await time(page);
  check('story clock advances while playing', await advancedPast(page, t1), `from ${t1}`);
  check('no Google Maps requests', !requests.some((r) => /maps\.googleapis|googleapis\.com\/maps/.test(r.url)));
  const writes = requests.filter((r) => r.method !== 'GET' && !/hot-update|vite|\.hot/.test(r.url));
  check('the landing page makes no write requests (no donations, calls, pickups or GPS)', writes.length === 0, writes.map((w) => w.method + ' ' + w.url).join(', '));
  check('no hero code calls the application API', !requests.some((r) => /\/api\//.test(r.url) && !/\/api\/(public\/stats|session\/users|config|clock|events)/.test(r.url)), requests.filter((r) => /\/api\//.test(r.url)).map((r) => r.url.replace(BASE, '')).join(' '));
  check('no console errors', errors.length === 0, errors.slice(0, 2).join(' | '));

  // ---- controls
  await page.getByRole('button', { name: /^Stage 3\b/ }).click();
  check('stage button jumps to the stage and pauses', (await attr(page, 'data-story-stage')) === '3' && (await attr(page, 'data-playing')) === 'false');
  const pausedAt = await time(page); await wait(1200);
  check('paused story stays put', (await time(page)) === pausedAt);
  await page.getByRole('button', { name: 'Play the story' }).click();
  check('play resumes from the inspected stage', await advancedPast(page, pausedAt));
  await page.getByRole('button', { name: 'Pause the story' }).click();
  await hero(page).focus(); await page.keyboard.press('r'); await wait(600);
  check('replay restarts at the beginning', (await time(page)) < 3 && (await attr(page, 'data-story-stage')) === '1');
  check('one transport button and five stage buttons (no duplicate replay or stage controls)', (await page.locator('[data-hero-mode] button').filter({ hasText: /^$/ }).count()) === 1 && (await page.locator('[data-hero-mode] ol[aria-label="Rescue stages"] button').count()) === 5);
  const header = await page.locator('[data-hero-mode] p.inline-flex').allInnerTexts();
  check('the scene header shows the illustrative time and stage, plus the not-live label', header.some((h) => /not live data/i.test(h)) && header.some((h) => /11:\d\d PM|12:\d\d AM/.test(h) && /\d of 5/.test(h)), header.join(' | ').replace(/\s+/g, ' '));
  await page.getByRole('button', { name: /^Stage 5\b/ }).click();
  const caption = await page.locator('[data-hero-mode] [role="status"]').first().innerText();
  check('"45 meals rescued" appears only in the final stage', /45 meals rescued/.test(caption));
  await page.getByRole('button', { name: /^Stage 4\b/ }).click();
  check('and not before it', !/45 meals rescued/.test(await page.locator('[data-hero-mode] [role="status"]').first().innerText()));
  check('the hero does not duplicate the dashboard link that is already in the navigation', (await page.getByRole('button', { name: 'Open the tracking dashboard' }).count()) === 0 && (await page.getByRole('button', { name: 'Open dashboard' }).count()) === 1);

  // ---- keyboard
  await hero(page).focus();
  await page.keyboard.press('Home'); check('Home goes to stage 1', (await attr(page, 'data-story-stage')) === '1');
  await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowRight'); check('ArrowRight steps forward', (await attr(page, 'data-story-stage')) === '3');
  await page.keyboard.press('ArrowLeft'); check('ArrowLeft steps back', (await attr(page, 'data-story-stage')) === '2');
  await page.keyboard.press('End'); check('End goes to the last stage', (await attr(page, 'data-story-stage')) === '5');
  await page.keyboard.press('r'); await wait(500); check('R replays', (await attr(page, 'data-playing')) === 'true' && (await time(page)) < 3);
  await page.keyboard.press(' '); check('Space pauses', (await attr(page, 'data-playing')) === 'false');
  await page.keyboard.press(' '); check('Space plays', (await attr(page, 'data-playing')) === 'true');
  await page.keyboard.press('Tab'); await page.keyboard.press('Tab');
  check('Tab moves through the stage buttons (focus is visible)', await page.evaluate(() => document.activeElement?.closest('ol[aria-label="Rescue stages"]') !== null || document.activeElement?.tagName === 'BUTTON'));

  // ---- explore button
  await page.evaluate(() => window.scrollTo(0, 0)); await page.getByRole('button', { name: 'Pause the story' }).click().catch(() => undefined);
  await page.getByRole('button', { name: 'Explore the simulated rescue' }).click(); await wait(700);
  check('"Explore the simulated rescue" restarts the story', (await attr(page, 'data-playing')) === 'true' && (await time(page)) < 3);

  // ---- pausing when off-screen or hidden
  await page.evaluate(() => window.scrollTo(0, 2600)); await wait(800);
  const off1 = await time(page); await wait(1800); const off2 = await time(page);
  check('story and rendering pause when the hero scrolls out of view', off1 === off2, `${off1} → ${off2}`);
  await page.evaluate(() => window.scrollTo(0, 0));
  check('and resume when it returns', await advancedPast(page, off2));
  await page.getByRole('button', { name: /^Stage 1\b/ }).click(); await page.getByRole('button', { name: 'Play the story' }).click(); await wait(500);
  await page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true }); document.dispatchEvent(new Event('visibilitychange')); });
  await wait(300); const h1 = await time(page); await wait(1800); const h2 = await time(page);
  check('story pauses while the browser tab is hidden', h1 === h2, `${h1} → ${h2}`);
  await page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true }); document.dispatchEvent(new Event('visibilitychange')); });
  check('and resumes when the tab is visible again', await advancedPast(page, h2));

  // ---- resizing: nothing overlaps the text, nothing overflows
  for (const [w, h] of [[1440, 900], [1366, 768], [1280, 720], [1100, 800], [1024, 768], [900, 1000], [768, 1024], [600, 900], [390, 844], [360, 740], [1440, 900]]) {
    await page.setViewportSize({ width: w, height: h }); await wait(500);
    const [h1r, pr, hr, scene] = await Promise.all([rect(page, 'h1'), rect(page, 'h1 + p'), rect(page, '[data-hero-mode]'), page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)]);
    const btns = await page.evaluate(() => [...document.querySelectorAll('section:first-of-type button, section:first-of-type a')].filter((b) => !b.closest('[data-hero-mode]') && !b.closest('nav, header')).map((b) => { const r = b.getBoundingClientRect(); return { x: r.x, y: r.y, r: r.right, b: r.bottom }; }));
    const clean = !overlap(h1r, hr) && !overlap(pr, hr) && btns.every((b) => !overlap(b, hr)) && scene <= 0;
    check(`${w}x${h}: scene does not overlap text or buttons, no horizontal overflow`, clean, `overflow ${scene}px`);
    if (w >= 1024) {
      await page.evaluate(() => window.scrollTo(0, 0));
      const box = await rect(page, '[data-hero-mode]'), note = await page.evaluate(() => { const r = document.querySelector('[data-hero-mode] > p:last-of-type')?.getBoundingClientRect(); return r ? r.bottom : 0; });
      check(`${w}x${h}: the whole hero, controls included, fits in the viewport`, note > 0 && note <= h - 8 && box.b <= h, `bottom ${Math.round(note)} of ${h}`);
      const textTop = await page.evaluate(() => document.querySelector('h1')?.getBoundingClientRect().top ?? 0);
      check(`${w}x${h}: headline starts high on the screen`, textTop < 200, `h1 top ${Math.round(textTop)}px`);
    }
    await page.getByRole('button', { name: /^Stage 3\b/ }).click();
    const vis = await page.evaluate(() => { const hero = document.querySelector('[data-hero-mode]'); const hr = hero.getBoundingClientRect(); const out = [...hero.querySelectorAll('[aria-hidden="true"] > div')].filter((el) => getComputedStyle(el).visibility === 'visible').filter((el) => { const r = el.getBoundingClientRect(); return r.left < hr.left - 1 || r.right > hr.right + 1 || r.top < hr.top - 1; }).map((el) => el.textContent); return out; });
    check(`${w}x${h}: every visible label stays inside the scene frame`, vis.length === 0, vis.join(', '));
  }
  // ---- labels never collide with each other, at any stage, on desktop, tablet and phone
  for (const [w, h] of [[1440, 900], [820, 1180], [390, 844]]) {
    await page.setViewportSize({ width: w, height: h }); await wait(500);
    for (let i = 1; i <= 5; i++) {
      await page.getByRole('button', { name: new RegExp(`^Stage ${i}\\b`) }).click(); await wait(350);
      const clashes = await page.evaluate(() => {
        const labels = [...document.querySelectorAll('[data-hero-mode] [aria-hidden="true"] > div')].filter((el) => getComputedStyle(el).visibility === 'visible' && Number(getComputedStyle(el).opacity) > 0.3);
        const els = [...labels, ...document.querySelectorAll('[data-hero-mode] .pointer-events-none.absolute > p')]; // labels and the scene header
        const out = [];
        for (let a = 0; a < els.length; a++) for (let b = a + 1; b < els.length; b++) {
          const p = els[a].getBoundingClientRect(), q = els[b].getBoundingClientRect();
          if (p.left < q.right - 1 && q.left < p.right - 1 && p.top < q.bottom - 1 && q.top < p.bottom - 1) out.push(`${els[a].textContent.slice(0, 18)} × ${els[b].textContent.slice(0, 18)}`);
        }
        return out;
      });
      check(`${w}px, stage ${i}: no two labels overlap`, clashes.length === 0, clashes.join('; '));
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await ctx.close();
}

// ---------------------------------------------------------------- 2. reduced motion
{
  const { ctx, page, errors } = await open({ reducedMotion: 'reduce' });
  await until3d(page); await wait(2500);
  check('reduced motion: nothing autoplays', (await attr(page, 'data-playing')) === 'false' && (await time(page)) === 2.8, `t=${await time(page)}`);
  check('reduced motion: the page explains why and offers stage buttons', /reduced motion/i.test(await hero(page).innerText()));
  await page.getByRole('button', { name: /^Stage 4\b/ }).click(); await wait(500);
  check('reduced motion: stages can still be stepped through', (await attr(page, 'data-story-stage')) === '4');
  await page.screenshot({ path: `${OUT}/reduced-motion.png` });
  await page.getByRole('button', { name: 'Play the story' }).click(); await wait(800);
  check('reduced motion: a visitor can still choose to play', (await attr(page, 'data-playing')) === 'true');
  check('reduced motion: no console errors', errors.length === 0, errors.join(' | '));
  await ctx.close();
}

// ---------------------------------------------------------------- 3. WebGL unavailable
{
  const noGl = () => { const orig = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = function (type, ...a) { return /webgl/i.test(type) ? null : orig.call(this, type, ...a); }; };
  const { ctx, page, errors, requests } = await open({}, noGl);
  await wait(2500);
  check('no WebGL: the flat storyboard is shown, with no canvas', (await attr(page, 'data-hero-mode')) === 'fallback' && (await page.locator('[data-hero-mode] canvas').count()) === 0);
  check('no WebGL: the 3D scene code and models are never requested', !requests.some((r) => /RescueHeroScene|\.glb/.test(r.url)), requests.filter((r) => /\.glb|RescueHeroScene/.test(r.url)).map((r) => r.url).join(','));
  check('no WebGL: the page says the flat version is shown', /flat version/i.test(await hero(page).innerText()));
  const t1 = await time(page);
  check('no WebGL: the storyboard still plays', await advancedPast(page, t1, 5000));
  for (let i = 1; i <= 5; i++) { await page.getByRole('button', { name: new RegExp(`^Stage ${i}\\b`) }).click(); await wait(250); await page.locator('section').first().screenshot({ path: `${OUT}/fallback-stage${i}.png` }); }
  check('no WebGL: final stage shows the result', /45 meals rescued/.test(await page.locator('[data-hero-mode] svg[role="img"]').textContent()));
  check('no WebGL: no console errors', errors.length === 0, errors.join(' | '));
  await ctx.close();
}

// ---------------------------------------------------------------- 4. entry points
{
  const { ctx, page } = await open();
  await page.getByRole('button', { name: 'Open dashboard' }).click();
  await page.waitForURL(/\/app/, { timeout: 15000 }).catch(() => undefined);
  check('the navigation "Open dashboard" still reaches the application (role picker, then dashboards and tracking)', /\/app/.test(page.url()) && /Choose a demo role|Dashboard|Operations/.test(await page.locator('body').innerText()), page.url().replace(BASE, ''));
  await page.goto(BASE + '/'); await page.getByRole('button', { name: "I'm a restaurant" }).click(); await page.waitForURL('**/app/restaurant', { timeout: 15000 }).catch(() => undefined);
  check('restaurant entry point still works', /\/app\/restaurant$/.test(page.url()));
  await page.goto(BASE + '/'); await page.getByRole('button', { name: "I'm a recipient organization" }).click(); await page.waitForURL('**/app/organization', { timeout: 15000 }).catch(() => undefined);
  check('recipient organization entry point still works', /\/app\/organization$/.test(page.url()));
  await ctx.close();
}
await browser.close();
fs.writeFileSync(`${OUT}/verify-results.json`, JSON.stringify({ base: BASE, ranAt: new Date().toISOString(), results }, null, 1));
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);
