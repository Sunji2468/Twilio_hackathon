#!/usr/bin/env node
/**
 * Starts the app with a public Cloudflare tunnel so Twilio can reach it from the internet.
 *
 *   npm run dev:voice                  start the tunnel and the app, print the webhook URL to paste into Twilio
 *   npm run dev:voice -- --set-webhook also point your Twilio number's voice webhook at the tunnel (changes your Twilio config)
 *   npm run dev:voice -- --server-only run only the API (no web app), enough for phone calls
 *
 * The quick-tunnel address changes every time you restart, so the webhook has to be updated each time.
 * Production uses its own domain and does not use this script.
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';

if (fs.existsSync('.env')) process.loadEnvFile('.env');
const setWebhook = process.argv.includes('--set-webhook');
const serverOnly = process.argv.includes('--server-only');
const port = Number(process.env.PORT ?? 3001);
const children = [];
const stop = (code = 0) => { for (const c of children) { try { c.kill(); } catch { /* already gone */ } } process.exit(code); };
process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));

function findCloudflared() {
  const candidates = ['cloudflared', 'C:\\Program Files (x86)\\cloudflared\\cloudflared.exe', 'C:\\Program Files\\cloudflared\\cloudflared.exe'];
  for (const c of candidates) {
    const r = spawnSync(c, ['--version'], { stdio: 'ignore' });
    if (!r.error && r.status === 0) return c;
  }
  return null;
}

const portInUse = () => new Promise((resolve) => {
  const s = net.connect(port, '127.0.0.1');
  s.on('connect', () => { s.destroy(); resolve(true); });
  s.on('error', () => resolve(false));
});

if (await portInUse()) {
  console.error(`Port ${port} is already in use. Stop the running "npm run dev" first: dev:voice starts the app itself, with the tunnel address set.`);
  process.exit(1);
}
const cf = findCloudflared();
if (!cf) { console.error('cloudflared was not found. Install it with: winget install Cloudflare.cloudflared (then open a new terminal).'); process.exit(1); }

console.log('Starting the Cloudflare tunnel...');
const tunnel = spawn(cf, ['tunnel', '--no-autoupdate', '--url', `http://localhost:${port}`], { stdio: ['ignore', 'pipe', 'pipe'] });
children.push(tunnel);
const publicUrl = await new Promise((resolve) => {
  const timer = setTimeout(() => resolve(null), 45_000);
  const onData = (d) => {
    const m = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/.exec(String(d));
    if (m) { clearTimeout(timer); resolve(m[0]); }
  };
  tunnel.stdout.on('data', onData);
  tunnel.stderr.on('data', onData);
  tunnel.on('exit', () => { clearTimeout(timer); resolve(null); });
});
if (!publicUrl) { console.error('The tunnel did not start. Check your internet connection and try again.'); stop(1); }
const webhook = `${publicUrl}/twilio/voice`;
console.log(`\nTunnel:   ${publicUrl}`);
console.log(`Webhook:  ${webhook}`);

if (setWebhook) {
  try {
    const { default: twilio } = await import('twilio');
    const client = twilio(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN);
    const numbers = await client.incomingPhoneNumbers.list({ phoneNumber: process.env.TWILIO_PHONE_NUMBER, limit: 1 });
    if (!numbers.length) throw new Error('TWILIO_PHONE_NUMBER was not found in this Twilio account.');
    await client.incomingPhoneNumbers(numbers[0].sid).update({ voiceUrl: webhook, voiceMethod: 'POST' });
    console.log('Twilio:   the voice webhook of your number now points here (set automatically).');
  } catch (e) {
    console.error(`Could not update Twilio automatically (${e.message}). Set it by hand, see below.`);
  }
}
if (!setWebhook) {
  console.log('\nIn the Twilio console: Phone Numbers > Manage > Active numbers > your number > Voice Configuration');
  console.log(`  "A call comes in": Webhook, HTTP POST, ${webhook}`);
  console.log('(or run again with --set-webhook to do this automatically)');
}

console.log('\nStarting the app...\n');
const app = spawn(serverOnly ? 'npm run dev:server' : 'npm run dev', {
  stdio: 'inherit',
  shell: true,
  env: { ...process.env, PUBLIC_BASE_URL: publicUrl, VOICE_CALLS_PER_CALLER_HOUR: process.env.VOICE_CALLS_PER_CALLER_HOUR ?? '60' },
});
children.push(app);
app.on('exit', (code) => stop(code ?? 0));
tunnel.on('exit', () => { console.error('\nThe tunnel stopped. Restart dev:voice (the address will change).'); stop(1); });

// Report when the whole path (internet -> tunnel -> app) works. An unsigned request must be refused with 403.
for (let i = 0; i < 90; i++) {
  await new Promise((r) => setTimeout(r, 2000));
  try {
    const res = await fetch(webhook, { method: 'POST' });
    if (res.status === 403) { console.log(`\nReady. Call ${process.env.TWILIO_PHONE_NUMBER ?? 'your Twilio number'} and the app will answer.\n`); break; }
  } catch { /* not up yet */ }
}
