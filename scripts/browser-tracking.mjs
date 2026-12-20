import { chromium, expect } from '@playwright/test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
const BASE=process.env.BASE_URL ?? 'http://localhost:5173';
const browser=await chromium.launch({channel:'chrome',headless:true});
const context=await browser.newContext({viewport:{width:1512,height:1100},deviceScaleFactor:1});
const page=await context.newPage();page.setDefaultTimeout(20000);
const errors=[];page.on('pageerror',e=>errors.push(e.message));
// Fast re-capture for responsive presentation tweaks; reuse the completed verification donation.
if (process.argv.includes('--mobile-only')) {
 await page.goto(`${BASE}/app`);
 await page.getByRole('button',{name:'Administrator Operations view'}).click();
 const {trackingUrl}=JSON.parse(await readFile('docs/browser-verification.json','utf8'));
 await page.setViewportSize({width:390,height:844});
 await page.goto(`${BASE}${trackingUrl}`);
 await page.locator('.twin-pin').first().waitFor();
 await page.locator('.twin-select select').selectOption({label:'D · Night Outreach Collective — Handover complete'});
 await page.waitForTimeout(1000);
 await page.locator('.rescue-twin').screenshot({path:'docs/screenshots/neighborhood-mobile.png',style:'header { visibility: hidden; }'});
 for (const name of await page.locator('.twin-pin:visible strong').all()) {
  const rect=await name.boundingBox();expect(rect.width).toBeGreaterThan(35);
  const button=await name.locator('..').boundingBox();expect(rect.x+rect.width).toBeLessThanOrEqual(button.x+button.width);
 }
 expect(errors).toEqual([]);await browser.close();console.log('Mobile labels verified');process.exit(0);
}

await page.goto(`${BASE}/app/simulator`);
await page.getByRole('button',{name:'Administrator Operations view'}).click();
await page.getByRole('link',{name:'Voice simulator',exact:true}).click();
await page.getByRole('button',{name:'Load late-night scenario (11:02 PM, 45 meals)',exact:true}).click();
await page.getByRole('link',{name:'Open tracking page',exact:true}).waitFor();
const trackingUrl=await page.getByRole('link',{name:'Open tracking page',exact:true}).getAttribute('href');
const tracking=await context.newPage();tracking.on('pageerror',e=>errors.push(e.message));
await tracking.goto(`${BASE}${trackingUrl}`);
await tracking.locator('.twin-pin').first().waitFor();
await tracking.locator('canvas').waitFor();
await tracking.waitForTimeout(1500);
await mkdir('docs/screenshots',{recursive:true});
await expect(tracking.locator('[data-metric=available] dd')).toContainText('45');
await expect(tracking.locator('.twin-donation')).toContainText('Roasted chicken with rice');
await tracking.locator('.rescue-twin').screenshot({path:'docs/screenshots/neighborhood-initial.png'});
// Keep the tracking tab open: each assertion must arrive through existing SSE/refetch.
await page.getByRole('button',{name:'Initiate call',exact:true}).first().click();
await expect(tracking.getByRole('button',{name:/Westside Community Kitchen: Calling/})).toBeVisible();
await expect(tracking.locator('.twin-responses')).toContainText('Calling');
await tracking.locator('.rescue-twin').screenshot({path:'docs/screenshots/neighborhood-calling.png'});
await page.getByRole('button',{name:'Declined',exact:true}).click();
await expect(tracking.getByRole('button',{name:/Westside Community Kitchen: Declined/})).toBeVisible();
await page.getByRole('button',{name:'Run automatic simulation',exact:true}).click();
await expect(tracking.locator('.twin-summary')).toContainText('45 allocated');
await expect(tracking.locator('[data-metric=pickups] dd')).toContainText('2');
await expect(tracking.locator('[data-metric=rescued] dd')).toContainText('0');
await tracking.getByRole('button',{name:'Recipient details: Night Outreach Collective',exact:true}).click();
await expect(tracking.locator('.twin-info')).toContainText('25 meals allocated');
await tracking.getByRole('button',{name:'Focus selection',exact:true}).click();
await tracking.locator('.rescue-twin').screenshot({path:'docs/screenshots/neighborhood-focused.png'});
await tracking.getByRole('button',{name:'Zoom in',exact:true}).click();
await tracking.getByRole('button',{name:'Zoom out',exact:true}).click();
await tracking.getByRole('button',{name:'Reset view',exact:true}).click();
await page.getByRole('button',{name:'en route',exact:true}).first().click();
await expect(tracking.locator('.twin-info')).toContainText('En route');
await expect(tracking.locator('.twin-eta')).toContainText('Est. pickup');
await expect(tracking.locator('.twin-eta')).toContainText('Simulated movement');
await tracking.waitForTimeout(2500);
await tracking.locator('.rescue-twin').screenshot({path:'docs/screenshots/neighborhood-pickup.png'});
await expect(tracking.locator('.twin-timeline li').filter({hasText:'Pickup'})).toHaveAttribute('data-state','current');
await expect(tracking.locator('.twin-eta')).toContainText('Pickup in progress');
await expect(tracking.locator('.twin-responses')).toContainText('Est. pickup');
if (process.argv.includes('--active-only')) {
 const report={trackingUrl,state:'en_route',checks:['45 allocated','2 active pickups','0 rescued before handover','recipient responses and stored ETA','pickup timeline current','simulated vehicle progress'],errors};
 await tracking.setViewportSize({width:390,height:844});await tracking.waitForTimeout(500);
 await tracking.locator('.rescue-twin').screenshot({path:'docs/screenshots/neighborhood-active-mobile.png',style:'header { visibility: hidden; }'});
 expect(await tracking.evaluate(()=>document.documentElement.scrollWidth>innerWidth)).toBe(false);
 await writeFile('docs/active-rescue-verification.json',JSON.stringify(report,null,2)+'\n');expect(errors).toEqual([]);
 await browser.close();console.log(report);process.exit(0);
}

await tracking.getByRole('button',{name:'Pause motion',exact:true}).click();
const canvas=tracking.locator('canvas'),bounds=await canvas.boundingBox();
await tracking.mouse.move(bounds.x+bounds.width*.6,bounds.y+bounds.height*.5);
await tracking.mouse.down();await tracking.mouse.move(bounds.x+bounds.width*.75,bounds.y+bounds.height*.55,{steps:12});await tracking.mouse.up();
await tracking.mouse.wheel(0,-150);
await tracking.mouse.down({button:'right'});await tracking.mouse.move(bounds.x+bounds.width*.7,bounds.y+bounds.height*.5,{steps:8});await tracking.mouse.up({button:'right'});
await tracking.waitForTimeout(500);
await tracking.locator('.rescue-twin').screenshot({path:'docs/screenshots/neighborhood-orbit.png'});
await tracking.getByRole('button',{name:'Reset view',exact:true}).click();
await tracking.getByRole('button',{name:'2D map',exact:true}).click();
await expect(tracking.getByRole('img',{name:/Schematic map/})).toBeVisible();
await tracking.locator('.rescue-twin').screenshot({path:'docs/screenshots/neighborhood-2d.png'});
await tracking.getByRole('button',{name:'3D neighborhood',exact:true}).click();
await tracking.locator('.twin-pin').first().waitFor();
// Arrived is reported, not animated: the van parks at the pickup point with a distinct label.
await page.getByRole('button',{name:'arrived',exact:true}).first().click();
await expect(tracking.locator('.twin-eta')).toContainText('Van arrived');
await tracking.waitForTimeout(800);
await tracking.locator('.rescue-twin').screenshot({path:'docs/screenshots/neighborhood-arrived.png'});
await page.getByRole('button',{name:'Complete all pickups',exact:true}).click();
await expect(tracking.locator('.twin-timeline')).toContainText('45 / 45 meals rescued');
await expect(tracking.locator('[data-metric=rescued] dd')).toContainText('45');
await expect(tracking.locator('.twin-timeline')).toContainText('Completed');
await tracking.waitForTimeout(1100);
await expect(tracking.getByRole('button',{name:/Select Maple Street Kitchen/})).toBeVisible();
await tracking.locator('.rescue-twin').screenshot({path:'docs/screenshots/neighborhood-completed.png'});
await tracking.setViewportSize({width:390,height:844});
await tracking.waitForTimeout(500);
await tracking.locator('.rescue-twin').screenshot({path:'docs/screenshots/neighborhood-mobile.png',style:'header { visibility: hidden; }'});
const fallbackContext=await browser.newContext({storageState:await context.storageState()});
await fallbackContext.route('**/models/rescue/*.glb',route=>route.abort());
const fallbackPage=await fallbackContext.newPage();
await fallbackPage.goto(`${BASE}${trackingUrl}`);
await expect(fallbackPage.locator('.twin-fallback')).toBeVisible();
await expect(fallbackPage.getByRole('img',{name:/Schematic map/})).toBeVisible();
await fallbackContext.close();
const stageBounds=await tracking.locator('.twin-stage').boundingBox();
for (const pin of await tracking.locator('.twin-pin:visible').all()) {
 const rect=await pin.boundingBox();expect(rect.x).toBeGreaterThanOrEqual(stageBounds.x);expect(rect.x+rect.width).toBeLessThanOrEqual(stageBounds.x+stageBounds.width);
}
const overflow=await tracking.evaluate(()=>document.documentElement.scrollWidth>window.innerWidth);
expect(overflow).toBe(false);expect(errors).toEqual([]);
await writeFile('docs/browser-verification.json',JSON.stringify({trackingUrl,errors,mobileOverflow:overflow,checks:['initial render','outbound call via SSE','decline via SSE','25 + 20 allocation','restaurant donation details','recipient response panel with call status and ETA','authoritative dashboard metrics','active rescue milestone timeline','selection and focus','en-route animation','orbit, pan and zoom','reset','2D fallback toggle','45 completed via SSE','390px mobile with unclipped important labels','existing pickup ETA anchored to simulated van','icon camera zoom controls','asset failure automatically falls back to 2D','source marker survives 2D/3D toggle','arrived van parked with handover label']},null,2)+'\n');
console.log({trackingUrl,errors,overflow});
await browser.close();
