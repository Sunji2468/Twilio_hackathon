/**
 * Text-only stand-in for Twilio + Conversation Relay. Talk to the voice agent from a terminal, with no phone call
 * and no Twilio minutes. It sends the same signed webhook Twilio would, opens the same WebSocket, and turns each
 * line you type into a caller "prompt".
 *
 *   1. Start the server with a public URL set to itself:  PUBLIC_BASE_URL=http://localhost:3001 npm run dev:server
 *      (TWILIO_AUTH_TOKEN etc. must be in .env. Nothing is sent to Twilio.)
 *   2. In another terminal:  npm run relay:chat -- --from "+17045550111"
 *
 * Type what the caller says and press Enter. Type /interrupt to simulate an interruption, /quit to hang up.
 *
 * Scripted mode (no typing): pass one or more --say "..." options. Each line is sent after the agent finished answering
 * the previous one, then the call ends:  npm run relay:chat -- --say "we have forty meals of rice" --say "yes, that is right"
 * Add --linger 20 to stay on the line for 20 more seconds after the last answer, to hear donation updates.
 */
import readline from 'node:readline';
import { PassThrough } from 'node:stream';
import WebSocket from 'ws';
import '../server/env';
import { config } from '../server/config';
import { maskPhone } from '../server/domain/phone';
import { expectedTwilioSignature } from '../server/voice/twilio/signature';

const arg = (name: string, fallback: string) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : fallback; };
const from = arg('from', '+17045550111');
const lingerMs = Number(arg('linger', '0.3')) * 1000;
const scripted = process.argv.flatMap((a, i, all) => (a === '--say' && all[i + 1] ? [all[i + 1]] : []));
const port = config.port;
const base = config.twilio.publicBaseUrl || `http://localhost:${port}`;
if (!config.twilio.authToken) { console.error('TWILIO_AUTH_TOKEN is not set in .env (it is only used to sign the local request).'); process.exit(1); }

const callSid = `CAlocal${Date.now().toString(16).padEnd(25, '0')}`.slice(0, 34);
const params = { CallSid: callSid, From: from, To: config.twilio.phoneNumber || '+15005550006', Direction: 'inbound' };
const signature = expectedTwilioSignature(config.twilio.authToken, `${base}/twilio/voice`, params);

const res = await fetch(`http://localhost:${port}/twilio/voice`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Twilio-Signature': signature },
  body: new URLSearchParams(params).toString(),
});
const twiml = await res.text();
if (!res.ok) { console.error(`Webhook answered ${res.status}: ${twiml.slice(0, 200)}\nIs the server running with PUBLIC_BASE_URL=${base}?`); process.exit(1); }
const greeting = /welcomeGreeting="([^"]*)"/.exec(twiml)?.[1]?.replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
const wsUrl = /url="([^"]+)"/.exec(twiml)?.[1]?.replace(/&amp;/g, '&');
console.log(`Call from ${maskPhone(from)}.`);
if (greeting) console.log(`\nAGENT (greeting): ${greeting}`);
if (!wsUrl) { console.log('\nThe call ended (no assistant was connected).'); process.exit(0); }

const ws = new WebSocket(wsUrl.replace(/^wss?:\/\/[^/]+/, `ws://localhost:${port}`));
const rl = readline.createInterface({ input: scripted.length ? new PassThrough() : process.stdin, output: process.stdout, prompt: '\nYOU: ' });
const say = (t: string) => { console.log(`\nYOU: ${t}`); ws.send(JSON.stringify({ type: 'prompt', voicePrompt: t, lang: 'en-US', last: true })); };
const script = [...scripted];
let spoken = '';
let lingering = false;
ws.on('message', (d) => {
  const m = JSON.parse(String(d)) as { type: string; token?: string; last?: boolean };
  if (m.type === 'text') { spoken += m.token ?? ''; if (m.last) {
      console.log(`\nAGENT: ${spoken.trim()}`); spoken = '';
      if (scripted.length) { const next = script.shift(); if (next) say(next); else if (!lingering) { lingering = true; setTimeout(() => ws.close(), lingerMs); } } else rl.prompt();
    } }
  else if (m.type === 'end') { console.log('\n(the agent ended the call)'); process.exit(0); }
});
ws.on('close', () => { console.log('\nConnection closed.'); process.exit(0); });
ws.on('error', (e) => { console.error('WebSocket error:', e.message); process.exit(1); });
ws.on('open', () => {
  ws.send(JSON.stringify({ type: 'setup', sessionId: 'VXlocal', callSid, from, to: params.To, direction: 'inbound', customParameters: {} }));
  if (scripted.length) { const first = script.shift(); if (first) setTimeout(() => say(first), 500); } else rl.prompt();
});
rl.on('line', (line) => {
  const t = line.trim();
  if (t === '/quit') { ws.close(); return; }
  if (t === '/interrupt') { ws.send(JSON.stringify({ type: 'interrupt', utteranceUntilInterrupt: spoken })); spoken = ''; rl.prompt(); return; }
  if (t) ws.send(JSON.stringify({ type: 'prompt', voicePrompt: t, lang: 'en-US', last: true }));
  else rl.prompt();
});
