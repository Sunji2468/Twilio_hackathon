#!/usr/bin/env node
/**
 * Captures the landing-page hero in a real browser at desktop, tablet and phone sizes: every story stage
 * (via the stage buttons, which seek and pause), plus a few frames from live playback.
 *
 *   npm run dev            (web app on :5173, API on :3001)
 *   BASE=http://localhost:5173 OUT=docs/screenshots/hero node scripts/capture-hero.mjs
 *
 * Writes PNGs and results.json (console errors, timings). Needs WebGL; Chrome headless uses SwiftShader.
 */
import { chromium } from '@playwright/test';
import fs from 'node:fs';

const BASE = process.env.BASE ?? 'http://localhost:5173';
const OUT = process.env.OUT ?? 'docs/screenshots/hero';
const PREFIX = process.env.PREFIX ? process.env.PREFIX + '-' : '';
const STAGES = (process.env.STAGES ?? '1,2,3,4,5').split(',').map(Number).filter((n) => n > 0);
const PLAY = process.env.PLAY !== '0';
fs.mkdirSync(OUT, { recursive: true });
const SIZES = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'laptop', width: 1280, height: 720 },
  { name: 'tablet', width: 820, height: 1180 },
  { name: 'mobile', width: 390, height: 844, isMobile: true, hasTouch: true },
];
const results = { ranAt: new Date().toISOString(), sizes: {} };
const browser = await chromium.launch({ channel: 'chrome', args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
for (const size of SIZES) {
  const ctx = await browser.newContext({ viewport: { width: size.width, height: size.height }, isMobile: !!size.isMobile, hasTouch: !!size.hasTouch, deviceScaleFactor: size.isMobile ? 2 : 1 });
  const page = await ctx.newPage();
  const errors = [], requests = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 240)); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message.slice(0, 240)));
  page.on('request', (r) => requests.push(r.url()));
  const t0 = Date.now();
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
  await page.getByRole('heading', { level: 1 }).waitFor();
  const headlineMs = Date.now() - t0;
  const hero = page.locator('[data-hero-mode]');
  await hero.waitFor({ state: 'attached' });
  await hero.scrollIntoViewIfNeeded();
  await page.waitForFunction(() => document.querySelector('[data-hero-mode]')?.getAttribute('data-hero-mode') === '3d', null, { timeout: 60000 }).catch(() => undefined);
  const mode = await hero.getAttribute('data-hero-mode');
  const sceneMs = Date.now() - t0;
  const section = page.locator('section').first();
  const shot = async (name) => { await page.waitForTimeout(450); await section.screenshot({ path: `${OUT}/${PREFIX}${size.name}-${name}.png` }); };
  // The first screen a visitor sees (what fits above the fold), at stage 1.
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.getByRole('button', { name: /^Stage 1\b/ }).click();
  await page.evaluate(() => window.scrollTo(0, 0)); await page.waitForTimeout(700); // the click scrolls the button into view; go back to the top
  await page.screenshot({ path: `${OUT}/${PREFIX}${size.name}-fold.png` });
  const heroBox = await hero.boundingBox();
  results.sizes[size.name] = { foldHeight: size.height, heroBottom: Math.round(heroBox.y + heroBox.height + (await page.evaluate(() => window.scrollY))), controlsBottom: Math.round(await page.evaluate(() => { const el = document.querySelector('[data-hero-mode]'); return el.getBoundingClientRect().bottom + window.scrollY; })) };
  // Deterministic stage shots: the stage buttons seek and pause.
  for (const i of STAGES) {
    await page.getByRole('button', { name: new RegExp(`^Stage ${i}\\b`) }).click();
    await shot(`stage${i}`);
  }
  // Live playback frames.
  if (PLAY) {
    await hero.focus(); await page.keyboard.press('r'); // R replays
    for (const [label, ms] of [['play-1s', 1000], ['play-5s', 4000], ['play-12s', 7000]]) {
      await page.waitForTimeout(ms);
      results.sizes[size.name] = { ...(results.sizes[size.name] ?? {}), [label]: await hero.getAttribute('data-story-time') };
      await section.screenshot({ path: `${OUT}/${PREFIX}${size.name}-${label}.png` });
    }
  }
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  const maps = requests.filter((u) => /maps\.googleapis|googleapis\.com\/maps/.test(u));
  results.sizes[size.name] = { ...(results.sizes[size.name] ?? {}), mode, headlineMs, sceneMs, horizontalOverflowPx: overflow, googleMapsRequests: maps.length, errors };
  console.log(size.name, JSON.stringify(results.sizes[size.name]));
  await ctx.close();
}
await browser.close();
fs.writeFileSync(`${OUT}/${PREFIX}results.json`, JSON.stringify(results, null, 1));
