import http from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import WebSocket from 'ws';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../server/app';
import { config } from '../server/config';
import { getDb } from '../server/db/connection';
import { registerRestaurant } from '../server/services/accountService';
import { RestaurantRegistrationSchema } from '../server/schemas';
import { CallSession, type SessionSocket } from '../server/voice/agent/CallSession';
import { parseIncoming, textMessage, endMessage } from '../server/voice/twilio/relayProtocol';
import { attachRelayServer } from '../server/voice/twilio/RelayServer';
import { resetInboundLimits } from '../server/voice/twilio/inbound';
import { expectedTwilioSignature, isValidTwilioRequest, signRelayToken, verifyRelayToken } from '../server/voice/twilio/signature';
import { relayTwiml, sayAndHangup, toWebSocketUrl } from '../server/voice/twilio/twiml';
import { freshDb } from './helpers';

const TOKEN = 'test-auth-token-0123456789abcdef';
const BASE = 'https://rescue.example.test';
const app = createApp();
const saved = { ...config.twilio, demo: config.voiceAgent.demoPublicMode, perHour: config.voiceAgent.inboundPerCallerPerHour, maxSec: config.voiceAgent.maxCallSeconds };

beforeEach(async () => {
  await freshDb();
  Object.assign(config.twilio, { accountSid: 'ACtest', authToken: TOKEN, phoneNumber: '+15005550006', publicBaseUrl: BASE });
  config.voiceAgent.demoPublicMode = false;
  config.voiceAgent.maxCallSeconds = saved.maxSec;
  resetInboundLimits();
});
afterEach(() => {
  Object.assign(config.twilio, saved);
  config.voiceAgent.demoPublicMode = saved.demo;
  config.voiceAgent.inboundPerCallerPerHour = saved.perHour;
  config.voiceAgent.maxCallSeconds = saved.maxSec;
});

/** Posts to the voice webhook as Twilio would, with a valid signature unless told otherwise. */
const callWebhook = (params: Record<string, string>, opts: { signature?: string | null; path?: string } = {}) => {
  const path = opts.path ?? '/twilio/voice';
  const sig = opts.signature === undefined ? expectedTwilioSignature(TOKEN, `${BASE}${path}`, params) : opts.signature;
  const r = request(app).post(path).type('form');
  if (sig) r.set('X-Twilio-Signature', sig);
  return r.send(params);
};
const tokenFrom = (twiml: string): string => decodeURIComponent(/token=([^"&]+)/.exec(twiml)![1]);

describe('signatures and relay tokens', () => {
  const params = { CallSid: 'CA1', From: '+17045550111' };
  it('accepts only a correct signature for the exact URL and parameters', () => {
    const sig = expectedTwilioSignature(TOKEN, `${BASE}/twilio/voice`, params);
    expect(isValidTwilioRequest(TOKEN, sig, `${BASE}/twilio/voice`, params)).toBe(true);
    expect(isValidTwilioRequest(TOKEN, sig, `${BASE}/twilio/other`, params)).toBe(false);
    expect(isValidTwilioRequest(TOKEN, sig, `${BASE}/twilio/voice`, { ...params, From: '+17045550999' })).toBe(false);
    expect(isValidTwilioRequest('another-token', sig, `${BASE}/twilio/voice`, params)).toBe(false);
    expect(isValidTwilioRequest(TOKEN, undefined, `${BASE}/twilio/voice`, params)).toBe(false);
    expect(isValidTwilioRequest(TOKEN, 'garbage', `${BASE}/twilio/voice`, params)).toBe(false);
  });
  const claims = { cs: 'CA1', flow: 'restaurant_intake' as const, callId: 7, accountType: 'restaurant' as const, accountId: 3 };
  it('verifies a relay token, and rejects tampering, expiry, another key and malformed input', () => {
    const t = signRelayToken(claims, TOKEN, 60_000, 1_000);
    expect(verifyRelayToken(t, TOKEN, 2_000)).toMatchObject(claims);
    expect(verifyRelayToken(t, TOKEN, 1_000 + 60_001)).toBeNull(); // expired
    expect(verifyRelayToken(t, 'other-key', 2_000)).toBeNull();
    const [payload, mac] = t.split('.');
    const forged = Buffer.from(JSON.stringify({ ...claims, accountId: 99, exp: 9e12 })).toString('base64url');
    expect(verifyRelayToken(`${forged}.${mac}`, TOKEN, 2_000)).toBeNull();
    expect(verifyRelayToken(`${payload}.`, TOKEN, 2_000)).toBeNull();
    for (const bad of ['', 'abc', 'a.b.c', null, undefined]) expect(verifyRelayToken(bad as string, TOKEN, 2_000)).toBeNull();
  });
});

describe('relay protocol', () => {
  it('parses known messages and ignores everything else', () => {
    expect(parseIncoming('{"type":"setup","callSid":"CA1","from":"+1"}')).toMatchObject({ type: 'setup', callSid: 'CA1' });
    expect(parseIncoming('{"type":"prompt","voicePrompt":"hi","last":false}')).toMatchObject({ type: 'prompt', last: false });
    expect(parseIncoming('{"type":"interrupt","utteranceUntilInterrupt":"Life is"}')).toMatchObject({ type: 'interrupt' });
    for (const bad of ['not json', '{"type":"mystery"}', '{"type":"prompt"}', '{"type":"setup"}', '[]', 'null']) expect(parseIncoming(bad)).toBeNull();
  });
  it('builds outgoing messages without altering the tokens', () => {
    expect(JSON.parse(textMessage(' hello ', false))).toEqual({ type: 'text', token: ' hello ', last: false });
    expect(JSON.parse(endMessage())).toEqual({ type: 'end' });
  });
});

describe('TwiML', () => {
  it('connects to Conversation Relay with an escaped greeting and the flow parameter', () => {
    const x = relayTwiml({ wsUrl: 'wss://h.example/twilio/relay?token=a.b', greeting: `Hi "Dana" & friends <3`, parameters: { flow: 'restaurant_intake' } });
    expect(x).toContain('<Connect><ConversationRelay');
    expect(x).toContain('url="wss://h.example/twilio/relay?token=a.b"');
    expect(x).toContain('welcomeGreeting="Hi &quot;Dana&quot; &amp; friends &lt;3"');
    expect(x).toContain('<Parameter name="flow" value="restaurant_intake"/>');
  });
  it('speaks and hangs up', () => { expect(sayAndHangup('Bye.')).toMatch(/<Say[^>]*>Bye\.<\/Say><Hangup\/>/); });
  it('converts http(s) URLs to ws(s)', () => {
    expect(toWebSocketUrl('https://a.example')).toBe('wss://a.example');
    expect(toWebSocketUrl('http://localhost:3001')).toBe('ws://localhost:3001');
  });
});

describe('POST /twilio/voice', () => {
  const params = (from: string, sid = 'CAtest00000000000000000000000001') => ({ CallSid: sid, From: from, To: '+15005550006', Direction: 'inbound' });

  it('rejects requests without a valid signature', async () => {
    await callWebhook(params('+17045550111'), { signature: null }).expect(403);
    await callWebhook(params('+17045550111'), { signature: 'bad' }).expect(403);
    await callWebhook(params('+17045550111'), { signature: expectedTwilioSignature(TOKEN, `${BASE}/twilio/voice`, { CallSid: 'other' }) }).expect(403);
    expect((await getDb().prepare('SELECT COUNT(*) c FROM rescuerelay_voice_calls').get())!.c).toBe(0);
  });
  it('is unavailable when Twilio is not configured', async () => {
    config.twilio.authToken = '';
    await request(app).post('/twilio/voice').type('form').send(params('+17045550111')).expect(503);
  });
  it('answers a registered restaurant with Conversation Relay, a personal greeting and a signed token', async () => {
    const r = await callWebhook(params('+17045550111')).expect(200);
    expect(r.type).toBe('text/xml');
    expect(r.text).toContain('<ConversationRelay');
    expect(r.text).toContain('wss://rescue.example.test/twilio/relay?token=');
    expect(r.text).toContain('Dana'); // contact first name
    expect(r.text).toContain('Maple Street Kitchen');
    expect(r.text).toContain('name="flow" value="restaurant_intake"');
    const claims = verifyRelayToken(tokenFrom(r.text), TOKEN)!;
    expect(claims).toMatchObject({ cs: 'CAtest00000000000000000000000001', flow: 'restaurant_intake', accountType: 'restaurant' });
    const call = (await getDb().prepare('SELECT * FROM rescuerelay_voice_calls WHERE id = ?').get(claims.callId))!;
    expect(call).toMatchObject({ direction: 'inbound', party_type: 'restaurant', provider: 'twilio', is_simulated: 0, external_call_id: 'CAtest00000000000000000000000001', caller_e164: '+17045550111', status: 'initiated' });
  });
  it('does not read out a contact "name" that is really a phone number', async () => {
    await getDb().prepare(`UPDATE rescuerelay_restaurants SET contact_name = '7045550111' WHERE id = 1`).run();
    const r = await callWebhook(params('+17045550111', 'CAtest00000000000000000000000004')).expect(200);
    expect(r.text).toContain('Hi, this is the RescueRelay assistant for Maple Street Kitchen');
    expect(r.text).not.toContain('7045550111');
  });
  it('treats a repeated delivery of the same call as one call', async () => {
    const a = await callWebhook(params('+17045550111')).expect(200);
    const b = await callWebhook(params('+17045550111')).expect(200);
    expect(verifyRelayToken(tokenFrom(b.text), TOKEN)!.callId).toBe(verifyRelayToken(tokenFrom(a.text), TOKEN)!.callId);
    expect((await getDb().prepare('SELECT COUNT(*) c FROM rescuerelay_voice_calls').get())!.c).toBe(1);
  });
  it('answers a registered organization with the claim flow', async () => {
    const r = await callWebhook(params('+17045550202')).expect(200);
    expect(r.text).toContain('Hope Food Pantry');
    expect(verifyRelayToken(tokenFrom(r.text), TOKEN)).toMatchObject({ flow: 'org_claim', accountType: 'organization' });
  });
  it('tells a caller from a pending account that it is not approved, with no WebSocket', async () => {
    await registerRestaurant(RestaurantRegistrationSchema.parse({ name: 'Harbor Grill', contactName: 'Sam', email: 's@h.example', address: '100 Main St, Charlotte, NC', phones: ['+17045550901'] }));
    const r = await callWebhook(params('+17045550901')).expect(200);
    expect(r.text).toContain('Hangup');
    expect(r.text).toContain('Harbor Grill');
    expect(r.text).not.toContain('ConversationRelay');
    expect(await getDb().prepare(`SELECT status, failure_reason FROM rescuerelay_voice_calls WHERE external_call_id = 'CAtest00000000000000000000000001'`).get()).toMatchObject({ status: 'failed', failure_reason: 'Account pending' });
  });
  it('refuses unknown callers, or sends them to the demo flow when demo mode is on', async () => {
    const refused = await callWebhook(params('+17045550999')).expect(200);
    expect(refused.text).toContain('not registered');
    expect(refused.text).not.toContain('ConversationRelay');
    config.voiceAgent.demoPublicMode = true;
    const demo = await callWebhook(params('+17045550999', 'CAtest00000000000000000000000002')).expect(200);
    expect(demo.text).toContain('demo line');
    expect(verifyRelayToken(tokenFrom(demo.text), TOKEN)).toMatchObject({ flow: 'demo_router', accountType: null, accountId: null });
  });
  it('treats a hidden caller ID as unknown', async () => {
    const r = await callWebhook({ CallSid: 'CAtest00000000000000000000000003', From: 'anonymous' }).expect(200);
    expect(r.text).toContain('not registered');
  });
  it('refuses callers over the per-number limit before any WebSocket or model cost', async () => {
    config.voiceAgent.inboundPerCallerPerHour = 2;
    resetInboundLimits();
    for (let i = 0; i < 2; i++) expect((await callWebhook(params('+17045550111', `CAtest0000000000000000000000010${i}`))).text).toContain('ConversationRelay');
    const third = await callWebhook(params('+17045550111', 'CAtest00000000000000000000000109')).expect(200);
    expect(third.text).toContain('a lot of calls');
    expect(third.text).not.toContain('ConversationRelay');
  });
});

/** A fake WebSocket for driving CallSession without a network. */
class FakeSocket {
  sent: string[] = []; closed: { code?: number; reason?: string } | null = null; readyState = 1;
  private handlers = new Map<string, ((...a: unknown[]) => void)[]>();
  send = (d: string) => { this.sent.push(d); };
  close = (code?: number, reason?: string) => { this.closed = { code, reason }; this.emit('close'); };
  on = (ev: string, fn: (...a: unknown[]) => void) => { this.handlers.set(ev, [...(this.handlers.get(ev) ?? []), fn]); return this as never; };
  emit(ev: string, ...a: unknown[]) { for (const f of this.handlers.get(ev) ?? []) f(...a); }
  receive(msg: unknown) { this.emit('message', Buffer.from(typeof msg === 'string' ? msg : JSON.stringify(msg))); }
}
const settle = () => new Promise((r) => setTimeout(r, 40));
const claimsFor = async (sid = 'CAfake') => {
  const callId = (await getDb().prepare(`INSERT INTO rescuerelay_voice_calls (direction, party_type, party_name, status, started_at, is_simulated, provider, external_call_id) VALUES ('inbound','restaurant','Test','initiated',?,0,'twilio',?)`).insert(new Date().toISOString(), sid));
  return { cs: sid, flow: 'restaurant_intake' as const, callId, accountType: 'restaurant' as const, accountId: 1, exp: Date.now() + 60_000 };
};

describe('CallSession', () => {
  it('marks the call in progress on setup, replies to a finished prompt and closes the record once', async () => {
    const ws = new FakeSocket(); const claims = await claimsFor();
    new CallSession(ws as unknown as SessionSocket, claims).start();
    ws.receive({ type: 'setup', callSid: 'CAfake', from: '+17045550111' }); await settle();
    expect((await getDb().prepare('SELECT status FROM rescuerelay_voice_calls WHERE id = ?').get(claims.callId))!.status).toBe('in_progress');
    ws.receive({ type: 'prompt', voicePrompt: 'we have leftover chicken', last: false }); await settle();
    expect(ws.sent).toHaveLength(0); // partial transcripts are ignored
    ws.receive({ type: 'prompt', voicePrompt: 'we have leftover chicken', last: true }); await settle();
    expect(JSON.parse(ws.sent[0])).toMatchObject({ type: 'text', last: true });
    expect(JSON.parse(ws.sent[0]).token).toContain('leftover chicken');
    ws.emit('close'); ws.emit('close'); await settle();
    expect(await getDb().prepare('SELECT status FROM rescuerelay_voice_calls WHERE id = ?').get(claims.callId)).toMatchObject({ status: 'completed' });
    expect((await getDb().prepare(`SELECT COUNT(*) c FROM rescuerelay_call_events WHERE call_id = ? AND type = 'relay.closed'`).get(claims.callId))!.c).toBe(1);
  });
  it('ignores malformed and unknown frames without breaking the call', async () => {
    const ws = new FakeSocket(); new CallSession(ws as unknown as SessionSocket, await claimsFor()).start();
    ws.receive('{{{'); ws.receive({ type: 'mystery' }); ws.receive({ type: 'prompt' }); await settle();
    expect(ws.closed).toBeNull();
  });
  it('closes a connection whose setup names a different call', async () => {
    const ws = new FakeSocket(); new CallSession(ws as unknown as SessionSocket, await claimsFor('CAfake')).start();
    ws.receive({ type: 'setup', callSid: 'CAsomeoneelse' }); await settle();
    expect(ws.closed?.code).toBe(1008);
  });
  it('closes a connection that never sends setup', async () => {
    const ws = new FakeSocket(); new CallSession(ws as unknown as SessionSocket, await claimsFor(), 30).start();
    await new Promise((r) => setTimeout(r, 80));
    expect(ws.closed?.code).toBe(1008);
  });
  it('ends a call that reaches the maximum length', async () => {
    config.voiceAgent.maxCallSeconds = 0.05;
    const ws = new FakeSocket(); new CallSession(ws as unknown as SessionSocket, await claimsFor()).start();
    await new Promise((r) => setTimeout(r, 120));
    expect(ws.sent.map((s) => JSON.parse(s).type)).toEqual(['text', 'end']);
  });
});

describe('relay WebSocket endpoint', () => {
  let server: http.Server; let port: number;
  beforeEach(async () => {
    server = http.createServer(app); attachRelayServer(server);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r)); port = (server.address() as AddressInfo).port;
  });
  afterEach(async () => { await new Promise<void>((r) => { server.closeAllConnections?.(); server.close(() => r()); }); });

  const connect = (token: string) => new WebSocket(`ws://127.0.0.1:${port}/twilio/relay?token=${encodeURIComponent(token)}`);
  const status = (token: string, path = '/twilio/relay') => new Promise<number>((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}${path}?token=${encodeURIComponent(token)}`);
    ws.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0)); ws.on('open', () => { ws.close(); resolve(101); }); ws.on('error', () => undefined);
  });

  it('refuses a missing, forged or expired token and unknown paths', async () => {
    expect(await status('')).toBe(401);
    expect(await status('a.b')).toBe(401);
    expect(await status(signRelayToken({ cs: 'CA1', flow: 'restaurant_intake', callId: 1, accountType: null, accountId: null }, 'wrong-key'))).toBe(401);
    expect(await status(signRelayToken({ cs: 'CA1', flow: 'restaurant_intake', callId: 1, accountType: null, accountId: null }, TOKEN, 1, Date.now() - 5_000))).toBe(401);
    expect(await status('x', '/other')).toBe(404);
  });
  it('carries a whole call from webhook to hang up', async () => {
    const hook = await callWebhook({ CallSid: 'CAe2e0000000000000000000000000001', From: '+17045550111' }).expect(200);
    const ws = connect(tokenFrom(hook.text));
    const frames: { type: string; token?: string }[] = [];
    ws.on('message', (d) => frames.push(JSON.parse(String(d))));
    await new Promise<void>((r) => ws.on('open', () => r()));
    ws.send(JSON.stringify({ type: 'setup', callSid: 'CAe2e0000000000000000000000000001', from: '+17045550111' }));
    ws.send(JSON.stringify({ type: 'prompt', voicePrompt: 'forty meals of rice', last: true }));
    await new Promise((r) => setTimeout(r, 200));
    expect(frames[0]).toMatchObject({ type: 'text' });
    expect(frames[0].token).toContain('forty meals of rice');
    ws.close(); await new Promise((r) => setTimeout(r, 200));
    expect(await getDb().prepare(`SELECT status FROM rescuerelay_voice_calls WHERE external_call_id = 'CAe2e0000000000000000000000000001'`).get()).toMatchObject({ status: 'completed' });
  });
});
