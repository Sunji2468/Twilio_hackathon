import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../server/app';
import { config } from '../server/config';
import { getDb } from '../server/db/connection';
import { createDonation } from '../server/services/donationService';
import { listOpenOffers } from '../server/services/claimService';
import { recordOrganizationResponse, requestOutboundCall } from '../server/services/voiceOps';
import { advanceMatching } from '../server/services/matchingService';
import { liveSettings, kickOffMatching, settleOrchestrations } from '../server/voice/agent/orchestrator';
import { setVoiceService } from '../server/voice';
import { MockVoiceService } from '../server/voice/MockVoiceService';
import { TwilioVoiceService, type CallsApi } from '../server/voice/TwilioVoiceService';
import { expectedTwilioSignature } from '../server/voice/twilio/signature';
import { resetInboundLimits } from '../server/voice/twilio/inbound';
import { callsTool, says, sleep, startSession, waitFor } from './fakes';
import { LATE_NIGHT, donationInput, freshDb, minutesAfter, orgId } from './helpers';

const NIGHT = '+17045550204';
const saved = { ...config.voiceAgent };
const savedTwilio = { ...config.twilio };


async function makeDonation(over: Record<string, unknown> = {}) {
  return createDonation(await donationInput(over as never), { source: 'manual', actorLabel: 'test', simulated: false });
}
const lastTools = (h: Awaited<ReturnType<typeof startSession>>) => h.llm.requests.at(-1)!.messages.filter((m) => m.role === 'tool').map((m) => JSON.parse(m.content as string));

beforeEach(async () => {
  await freshDb();
  Object.assign(config.voiceAgent, { speakingCharsPerSecond: 1_000_000, hangupGraceMs: 0, silenceSeconds: 30, silenceGraceSeconds: 30, farewellMs: 30_000, noteDelayMs: 20, simulationStepMs: 0, outboundMode: 'simulated', maxToolRounds: 10 });
  setVoiceService(new MockVoiceService());
});
afterEach(async () => {
  await settleOrchestrations();
  Object.assign(config.voiceAgent, saved);
  Object.assign(config.twilio, savedTwilio);
  setVoiceService(new MockVoiceService());
});

describe('what an organization may be offered', () => {
  it('lists open food within the organization\'s own radius, without any street address', async () => {
    const id = await makeDonation();
    const eastside = await orgId('Night Outreach');
    const offers = await listOpenOffers(eastside);
    expect(offers.map((o) => o.donationId)).toContain(id);
    expect(JSON.stringify(offers)).not.toMatch(/412 Maple|Dana Whitfield|555-0111/);
    await getDb().prepare('UPDATE rescuerelay_organizations SET max_radius_miles = 0.2 WHERE id = ?').run(eastside);
    expect(await listOpenOffers(eastside)).toEqual([]);
  });
  it('offers nothing to an organization that is not verified', async () => {
    await makeDonation();
    await getDb().prepare(`UPDATE rescuerelay_organizations SET verification_status = 'pending' WHERE name LIKE '%Night Outreach%'`).run();
    expect(await listOpenOffers(await orgId('Night Outreach'))).toEqual([]);
  });
});

describe('organization calls in', () => {
  const claimClaims = async () => ({ flow: 'org_claim' as const, accountType: 'organization' as const, accountId: await orgId('Night Outreach') });
  it('hears the options first, gets the address only after reserving, and the reservation is real', async () => {
    const id = await makeDonation();
    const h = await startSession([
      callsTool('list_options', {}), says('Maple Street Kitchen has food.'),
      callsTool('begin_claim', { offerNumber: 1 }), says('How many?'),
      callsTool('confirm_claim', { offerNumber: 1, quantity: 20, arrivalTime: { time: '23:30' }, canHandleAsDescribed: true }), says('Reserved.'),
    ], { realFlow: true, claims: await claimClaims() });
    await waitFor(() => h.ws.spoken().includes('has food')); // started by itself, nobody said anything
    await h.prompt('yes the first one');
    await waitFor(() => h.ws.spoken().includes('How many'));
    await h.prompt('twenty, arriving at eleven thirty, we can handle it');
    await waitFor(() => h.ws.spoken().includes('Reserved'));
    const list = h.llm.requests[1].messages.filter((m) => m.role === 'tool').map((m) => m.content as string).join('');
    expect(list).not.toMatch(/412 Maple|Dana Whitfield/); // nothing private before the claim
    const done = lastTools(h).at(-1);
    expect(done).toMatchObject({ confirmed: true, address: expect.stringContaining('412 Maple'), unitsReserved: 20 });
    expect(done.confirmationCode).toMatch(/\S/);
    const r = await getDb().prepare(`SELECT quantity, status FROM rescuerelay_reservations WHERE donation_id = ?`).get(id);
    expect(r).toMatchObject({ quantity: 20 });
  });
  it('refuses to reserve without confirmed handling, and rejects an arrival after the deadline', async () => {
    const id = await makeDonation();
    const h = await startSession([
      callsTool('list_options', {}), callsTool('begin_claim', { offerNumber: 1 }),
      callsTool('confirm_claim', { offerNumber: 1, quantity: 5, arrivalTime: { time: '23:30' }, canHandleAsDescribed: false }),
      callsTool('confirm_claim', { offerNumber: 1, quantity: 5, arrivalTime: { time: '00:30' }, canHandleAsDescribed: true }),
      says('I could not reserve that.'),
    ], { realFlow: true, claims: await claimClaims() });
    await waitFor(() => h.ws.spoken().includes('could not reserve'));
    const res = lastTools(h);
    expect(res[2]).toMatchObject({ code: 'CANNOT_HANDLE' });
    expect(res[3]).toMatchObject({ code: 'ARRIVAL_AFTER_DEADLINE' });
    expect(await getDb().prepare('SELECT 1 FROM rescuerelay_reservations WHERE donation_id = ?').all(id)).toHaveLength(0);
  });
  it('cannot begin an option that was never offered', async () => {
    await makeDonation();
    const h = await startSession([callsTool('begin_claim', { offerNumber: 7 }), says('Sorry.')], { realFlow: true, claims: await claimClaims() });
    await waitFor(() => h.ws.spoken().includes('Sorry'));
    expect(lastTools(h)[0]).toMatchObject({ code: 'UNKNOWN_OPTION' });
  });
  it('releases the hold when the caller walks away without reserving', async () => {
    const id = await makeDonation();
    const eastside = await orgId('Night Outreach');
    const h = await startSession([callsTool('list_options', {}), callsTool('begin_claim', { offerNumber: 1 }), says('Which time?')], { realFlow: true, claims: await claimClaims() });
    await waitFor(() => h.ws.spoken().includes('Which time'));
    const status = () => getDb().prepare('SELECT call_status s FROM rescuerelay_donation_matches WHERE donation_id = ? AND organization_id = ?').get(id, eastside).then((r) => r?.s);
    expect(await status()).toBe('answered');
    h.ws.close(1000);
    await waitFor(async () => (await status()) === 'not_called');
  });
  it('lets exactly one of two organizations take food that only one of them can have', async () => {
    const id = await makeDonation();
    const [a, b] = [await orgId('Night Outreach'), await orgId('Helping Hands')];
    const go = (org: number, n: string) => recordOrganizationResponse({ eventId: `p-${n}`, donationId: id, organizationId: org, outcome: 'accepted', quantity: 30, handlingConfirmed: true, channel: 'voice', estimatedPickupAt: minutesAfter(LATE_NIGHT, 20) });
    const r = await Promise.allSettled([go(a, 'a'), go(b, 'b')]);
    expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
  });
});

describe('system calls an organization', () => {
  async function outbound() {
    const id = await makeDonation();
    const org = await orgId('Night Outreach');
    const { result } = await requestOutboundCall({ eventId: `t-${id}-${org}`, donationId: id, organizationId: org });
    return { id, org, callId: result.callId };
  }
  const outClaims = (o: { id: number; org: number; callId: number }) => ({ flow: 'org_outbound' as const, accountType: 'organization' as const, accountId: o.org, donationId: o.id, callId: o.callId });
  const matchStatus = async (o: { id: number; org: number }) => (await getDb().prepare('SELECT call_status s FROM rescuerelay_donation_matches WHERE donation_id = ? AND organization_id = ?').get(o.id, o.org))!.s as string;

  it('records an acceptance with the quantity and arrival time, and gives the address afterwards', async () => {
    const o = await outbound();
    const h = await startSession([
      callsTool('record_response', { outcome: 'accepted', quantity: 30, arrivalTime: { time: '23:30' }, canHandleAsDescribed: true }), says('Thank you.'),
    ], { realFlow: true, claims: outClaims(o) });
    await h.prompt('Yes, go ahead.');
    await waitFor(() => h.ws.spoken().includes('Thank you'));
    expect(lastTools(h)[0]).toMatchObject({ confirmed: true, unitsReserved: 30, address: expect.stringContaining('412 Maple') });
    expect(await matchStatus(o)).toMatch(/accepted|partial/);
    expect(h.llm.requests[0].messages[0].content).not.toMatch(/412 Maple/); // the prompt never holds the address
  });
  it('records a decline with a reason', async () => {
    const o = await outbound();
    const h = await startSession([callsTool('record_response', { outcome: 'declined', declineReason: 'no_capacity' }), says('Understood.')], { realFlow: true, claims: outClaims(o) });
    await h.prompt('Sorry, we are full.');
    await waitFor(() => h.ws.spoken().includes('Understood'));
    expect(await matchStatus(o)).toBe('declined');
  });
  it('rejects an acceptance that lacks the details', async () => {
    const o = await outbound();
    const h = await startSession([callsTool('record_response', { outcome: 'accepted' }), says('One moment.')], { realFlow: true, claims: outClaims(o) });
    await h.prompt('We will take it.');
    await waitFor(() => h.ws.spoken().includes('One moment'));
    expect(lastTools(h)[0]).toMatchObject({ code: 'INCOMPLETE' });
  });
  it('treats a hang-up with no answer as unanswered so the next organization is tried', async () => {
    const o = await outbound();
    const h = await startSession([says('Hello?')], { realFlow: true, claims: outClaims(o) });
    h.ws.close(1000);
    await waitFor(async () => (await matchStatus(o)) === 'no_answer');
  });
});

describe('Twilio webhooks for outbound calls', () => {
  const TOKEN = 'test-auth-token-0123456789abcdef';
  const BASE = 'https://rescue.example.test';
  const app = createApp();
  beforeEach(async () => { Object.assign(config.twilio, { accountSid: 'ACtest', authToken: TOKEN, phoneNumber: '+15005550006', publicBaseUrl: BASE }); await resetInboundLimits(); });
  const post = (path: string, params: Record<string, string>, sign = true) => {
    const r = request(app).post(path).type('form');
    if (sign) r.set('X-Twilio-Signature', expectedTwilioSignature(TOKEN, `${BASE}${path}`, params));
    return r.send(params);
  };
  async function placed() {
    const id = await makeDonation();
    const org = await orgId('Night Outreach');
    const { result } = await requestOutboundCall({ eventId: `w-${id}`, donationId: id, organizationId: org });
    await getDb().prepare('UPDATE rescuerelay_voice_calls SET external_call_id = ?, provider = ? WHERE id = ?').run('CAout1', 'twilio', result.callId);
    return { id, org, callId: result.callId };
  }
  const matchStatus = async (o: { id: number; org: number }) => (await getDb().prepare('SELECT call_status s FROM rescuerelay_donation_matches WHERE donation_id = ? AND organization_id = ?').get(o.id, o.org))!.s as string;

  it('answers an outbound call with a signed relay, and only for the matching CallSid', async () => {
    const o = await placed();
    const ok = await post(`/twilio/voice/outbound?callId=${o.callId}`, { CallSid: 'CAout1' });
    expect(ok.text).toContain('ConversationRelay');
    expect(decodeURIComponent(ok.text)).toContain('/twilio/relay?token=');
    const wrong = await post(`/twilio/voice/outbound?callId=${o.callId}`, { CallSid: 'CAother' });
    expect(wrong.text).not.toContain('ConversationRelay');
    expect((await post(`/twilio/voice/outbound?callId=${o.callId}`, { CallSid: 'CAout1' }, false)).status).toBe(403);
  });
  it('maps statuses, ignores repeats, and moves on after a busy line', async () => {
    const o = await placed();
    const path = `/twilio/status?callId=${o.callId}`;
    await post(path, { CallSid: 'CAout1', CallStatus: 'ringing', SequenceNumber: '1' });
    await post(path, { CallSid: 'CAout1', CallStatus: 'ringing', SequenceNumber: '1' });
    expect(await matchStatus(o)).toBe('calling');
    await post(path, { CallSid: 'CAout1', CallStatus: 'busy', SequenceNumber: '2' });
    expect(await matchStatus(o)).toBe('no_answer');
    await post(path, { CallSid: 'CAout1', CallStatus: 'in-progress', SequenceNumber: '3' }); // late, must not reopen
    expect(await matchStatus(o)).toBe('no_answer');
  });
  it('ignores status posts that are unsigned or carry the wrong CallSid', async () => {
    const o = await placed();
    expect((await post(`/twilio/status?callId=${o.callId}`, { CallSid: 'CAout1', CallStatus: 'failed' }, false)).status).toBe(403);
    await post(`/twilio/status?callId=${o.callId}`, { CallSid: 'CAevil', CallStatus: 'failed' });
    expect(await matchStatus(o)).toBe('calling');
  });
});

describe('placing real calls', () => {
  const fakeApi = () => { const made: Record<string, unknown>[] = []; const api: CallsApi = { create: async (p) => { made.push(p as never); return { sid: `CA${made.length}` }; }, cancel: async () => undefined }; return { api, made }; };
  beforeEach(() => Object.assign(config.twilio, { accountSid: 'ACtest', authToken: 'x'.repeat(32), phoneNumber: '+15005550006', publicBaseUrl: 'https://rescue.example.test' }));

  it('never dials a number that is not on the allowlist', async () => {
    const { api, made } = fakeApi();
    setVoiceService(new TwilioVoiceService(api));
    config.voiceAgent.outboundAllowlist = [];
    const id = await makeDonation();
    await expect(requestOutboundCall({ eventId: 'x1', donationId: id, organizationId: await orgId('Night Outreach') })).rejects.toMatchObject({ code: 'NOT_ALLOWLISTED' });
    expect(made).toHaveLength(0);
    const m = await getDb().prepare('SELECT call_status s FROM rescuerelay_donation_matches WHERE donation_id = ? AND organization_id = ?').get(id, await orgId('Night Outreach'));
    expect(m!.s).toBe('not_called');
  });
  it('dials an allowlisted number with webhook and status URLs, and stores the CallSid', async () => {
    const { api, made } = fakeApi();
    setVoiceService(new TwilioVoiceService(api));
    config.voiceAgent.outboundAllowlist = [NIGHT];
    const id = await makeDonation();
    const r = await requestOutboundCall({ eventId: 'x2', donationId: id, organizationId: await orgId('Night Outreach') });
    expect(made[0]).toMatchObject({ to: NIGHT, from: '+15005550006', url: expect.stringContaining('/twilio/voice/outbound?callId=') });
    expect((await getDb().prepare('SELECT external_call_id e FROM rescuerelay_voice_calls WHERE id = ?').get(r.result.callId))!.e).toBe('CA1');
  });
  it('calls organizations one at a time in live mode, skipping those it may not dial', async () => {
    const { api, made } = fakeApi();
    setVoiceService(new TwilioVoiceService(api));
    Object.assign(config.voiceAgent, { outboundMode: 'live', outboundAllowlist: [NIGHT] });
    liveSettings.pollMs = 10;
    const id = await makeDonation();
    const run = kickOffMatching(id);
    expect(kickOffMatching(id)).toBe(run); // single-flight
    await waitFor(() => made.length >= 1);
    expect(made.every((m) => m.to === NIGHT)).toBe(true);
    // the call ends unanswered: the loop must move on and finish, not wait forever
    const call = await getDb().prepare(`SELECT id FROM rescuerelay_voice_calls WHERE external_call_id = 'CA1'`).get();
    const { updateCallStatus } = await import('../server/services/voiceOps');
    await updateCallStatus(call!.id, { eventId: 'live-end', status: 'no_answer', reason: 'No answer.' });
    await run;
    expect(made).toHaveLength(1); // everyone else was skipped, never dialled
    const skipped = await getDb().prepare(`SELECT COUNT(*) n FROM rescuerelay_donation_matches WHERE donation_id = ? AND response_reason LIKE 'Not called%'`).get(id);
    expect(Number(skipped!.n)).toBeGreaterThan(0);
    liveSettings.pollMs = 1000;
    await advanceMatching(id);
    await sleep(10);
  });
});



