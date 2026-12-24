import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { config } from '../server/config';
import { getDb } from '../server/db/connection';
import { DraftPatch, IntakeDraft } from '../server/voice/agent/intake';
import { settleOrchestrations } from '../server/voice/agent/orchestrator';
import { callsTool, says, sleep, startSession, waitFor } from './fakes';
import { LATE_NIGHT, freshDb } from './helpers';

const TZ = 'America/New_York';
const NOW = new Date(LATE_NIGHT); // 11:02 PM, Jan 14
const defaults = { contactName: 'Dana Whitfield', pickupAddress: '412 Maple St, Charlotte' };
const chicken = { name: 'Roasted chicken with rice', category: 'prepared_meals', quantity: 40, unit: 'meals', storageMethod: 'hot_held', preparedAt: { time: '17:00' }, allergenStatus: 'none' };
const patch = (p: unknown) => DraftPatch.parse(p);

describe('IntakeDraft', () => {
  it('turns local clock times into exact instants and lists what is still needed', () => {
    const d = new IntakeDraft(defaults);
    expect(d.missing()).toEqual(['what food there is and how much', 'the latest time organizations can collect it']);
    d.apply(patch({ items: [chicken], deadline: { time: '23:50' } }), NOW, TZ);
    expect(d.deadlineIso).toBe('2025-01-15T04:50:00.000Z'); // 11:50 PM New York
    expect(d.items[0].preparedAtIso).toBe('2025-01-14T22:00:00.000Z'); // 5 PM today, in the past
    expect(d.missing()).toEqual([]);
  });
  it('writes the read-back itself, with every figure the caller gave', () => {
    const d = new IntakeDraft(defaults);
    d.apply(patch({ items: [chicken], deadline: { time: '23:50' }, earliestPickup: { time: '23:30' } }), NOW, TZ);
    const text = d.readBack(NOW, TZ);
    for (const part of ['40 meals of Roasted chicken with rice', 'kept hot', 'made around 5:00 PM', 'no allergens', 'from 11:30 PM', 'until 11:50 PM', '412 Maple St', 'Dana Whitfield']) expect(text).toContain(part);
  });
  it('treats a start time within ten minutes of now as "right away" instead of pushing it to tomorrow', () => {
    const d = new IntakeDraft(defaults);
    d.apply(patch({ items: [chicken], earliestPickup: { time: '23:00' }, deadline: { time: '23:50' } }), NOW, TZ); // it is 11:02 PM
    expect(d.earliestIso).toBeNull();
    d.apply(patch({ earliestPickup: { time: '23:30' } }), NOW, TZ);
    expect(d.earliestIso).toBe('2025-01-15T04:30:00.000Z');
  });
  it('warns when a deadline had already passed today and was moved to tomorrow', () => {
    const d = new IntakeDraft(defaults);
    d.apply(patch({ items: [chicken], deadline: { time: '21:00' } }), NOW, TZ); // 9 PM, but it is already 11:02 PM
    expect(d.warnings[0]).toMatch(/already passed today.*9:00 PM tomorrow/);
    d.apply(patch({ deadline: { time: '23:50' } }), NOW, TZ);
    expect(d.warnings).toEqual([]);
  });
  it('mentions the day when a time is not today', () => {
    const d = new IntakeDraft(defaults);
    d.apply(patch({ items: [chicken], deadline: { time: '01:00' } }), NOW, TZ); // after midnight
    expect(d.summary(NOW, TZ)).toContain('until 1:00 AM tomorrow');
  });
  it('invalidates an earlier read-back whenever anything changes', () => {
    const d = new IntakeDraft(defaults);
    d.apply(patch({ items: [chicken], deadline: { time: '23:50' } }), NOW, TZ);
    d.readBack(NOW, TZ); expect(d.readBackVersion).toBe(d.version);
    d.apply(patch({ notes: 'use the back door' }), NOW, TZ);
    expect(d.readBackVersion).not.toBe(d.version);
  });
  it('rejects times it cannot read and windows that end before they start', () => {
    const d = new IntakeDraft(defaults);
    expect(() => d.apply(patch({ deadline: { time: '9pm' } }), NOW, TZ)).toThrow(/not a valid deadline/);
    expect(() => d.apply(patch({ deadline: { time: '23:30' }, earliestPickup: { time: '23:45' } }), NOW, TZ)).toThrow(/before the deadline/);
    expect(d.deadlineIso).toBeNull(); // a rejected change leaves the draft untouched
  });
  it('never lets the model choose ids, only draft fields', () => {
    const p = patch({ items: [chicken], deadline: { time: '23:50' }, restaurantId: 2, callId: 99 });
    expect(p).not.toHaveProperty('restaurantId');
    expect(p).not.toHaveProperty('callId');
  });
});

describe('restaurant call, end to end with the real tools and database', () => {
  beforeEach(async () => {
    await freshDb();
    Object.assign(config.voiceAgent, { speakingCharsPerSecond: 1_000_000, hangupGraceMs: 0, silenceSeconds: 30, silenceGraceSeconds: 30, farewellMs: 30_000, noteDelayMs: 20, simulationStepMs: 0, outboundMode: 'simulated', maxToolRounds: 10 });
  });
  afterEach(async () => { await settleOrchestrations(); });

  const draftStep = callsTool('update_donation_draft', { items: [chicken], deadline: { time: '23:50' }, restaurantId: 2 });
  const donations = async () => getDb().prepare(`SELECT * FROM rescuerelay_donations WHERE source = 'voice' ORDER BY id`).all();
  const toolResults = (h: Awaited<ReturnType<typeof startSession>>) => h.llm.requests.at(-1)!.messages.filter((m) => m.role === 'tool').map((m) => JSON.parse(m.content as string));

  it('saves details, reads back a server-written summary, registers only after confirmation, and links the call', async () => {
    const h = await startSession([
      draftStep, callsTool('read_back_summary', {}), says('Forty meals of chicken until eleven fifty. Is that right?'),
      callsTool('submit_donation', { callerConfirmed: true }), says('Registered, reference RR.'),
    ], { realFlow: true, fallback: says('Noted.') });
    await h.prompt('forty meals of roasted chicken, held hot, ready until ten to midnight');
    await waitFor(() => h.ws.spoken().includes('Is that right'));
    expect(await donations()).toHaveLength(0); // nothing registered before the caller says yes
    await h.prompt('yes that is right');
    await waitFor(() => h.ws.spoken().includes('Registered'));
    const [d] = await donations();
    expect(d).toMatchObject({ restaurant_id: 1, source: 'voice', is_simulated: 0, contact_phone: '+17045550111', total_quantity: 40, status: 'awaiting_match', call_id: h.claims.callId });
    expect(d.pickup_deadline).toBe('2025-01-15T04:50:00.000Z');
    const call = (await getDb().prepare('SELECT status, donation_id FROM rescuerelay_voice_calls WHERE id = ?').get(h.claims.callId))!;
    expect(call).toMatchObject({ status: 'in_progress', donation_id: d.id }); // the call is still open
    const registered = JSON.parse(h.llm.requests.at(-1)!.messages.filter((m) => m.role === 'tool').at(-1)!.content as string);
    expect(registered).toMatchObject({ registered: true, reference: d.ref, needsReview: false, organizationRepliesAreSimulated: true });
  });

  it('refuses to register before a read-back, and again after any later change', async () => {
    const h = await startSession([
      draftStep, callsTool('submit_donation', { callerConfirmed: true }),
      callsTool('read_back_summary', {}), callsTool('update_donation_draft', { notes: 'use the back door' }), callsTool('submit_donation', { callerConfirmed: true }),
      says('I need to read that back again.'),
    ], { realFlow: true });
    await h.prompt('forty meals of chicken until ten to midnight');
    await waitFor(() => h.ws.spoken().includes('read that back again'));
    const results = toolResults(h);
    expect(results[1]).toMatchObject({ code: 'READ_BACK_REQUIRED' });
    expect(results[4]).toMatchObject({ code: 'READ_BACK_REQUIRED' });
    expect(await donations()).toHaveLength(0);
  });

  it('will not read back or register an incomplete donation, and rejects bad times', async () => {
    const h = await startSession([
      callsTool('update_donation_draft', { items: [chicken] }), callsTool('read_back_summary', {}),
      callsTool('update_donation_draft', { deadline: { time: 'noon-ish' } }), callsTool('submit_donation', { callerConfirmed: true }), says('Let me ask again.'),
    ], { realFlow: true });
    await h.prompt('chicken');
    await waitFor(() => h.ws.spoken().includes('ask again'));
    const r = toolResults(h);
    expect(r[0]).toMatchObject({ stillNeeded: ['the latest time organizations can collect it'], readyForReadBack: false });
    expect(r[1]).toMatchObject({ code: 'INCOMPLETE' });
    expect(r[2]).toMatchObject({ code: 'INVALID_TIME' });
    expect(r[3]).toMatchObject({ code: 'INCOMPLETE' });
  });

  it('requires the caller confirmation flag to be literally true', async () => {
    const h = await startSession([draftStep, callsTool('read_back_summary', {}), callsTool('submit_donation', { callerConfirmed: false }), says('Okay.')], { realFlow: true });
    await h.prompt('forty meals');
    await waitFor(() => h.ws.spoken().includes('Okay'));
    expect(toolResults(h)[2]).toMatchObject({ error: 'Invalid arguments.' });
    expect(await donations()).toHaveLength(0);
  });

  it('holds a donation for review when storage is unknown, and contacts no organization', async () => {
    const unknownStorage = { ...chicken, storageMethod: 'unknown' };
    const h = await startSession([
      callsTool('update_donation_draft', { items: [unknownStorage], deadline: { time: '23:50' } }), callsTool('read_back_summary', {}),
      callsTool('submit_donation', { callerConfirmed: true }), says('It needs an administrator review first.'),
    ], { realFlow: true });
    await h.prompt('forty meals, not sure how stored'); await waitFor(() => h.llm.requests.length === 3);
    await waitFor(() => h.ws.spoken().includes('administrator'));
    const r = toolResults(h).at(-1);
    expect(r).toMatchObject({ registered: true, status: 'needs_review', needsReview: true });
    expect(r.reviewReasons.length).toBeGreaterThan(0);
    await settleOrchestrations(); await sleep(50);
    expect((await getDb().prepare(`SELECT COUNT(*) c FROM rescuerelay_activity_logs WHERE type = 'call.outbound_initiated'`).get())!.c).toBe(0);
  });

  it('passes organization responses to the caller while they stay on the line, labelled as simulated', async () => {
    const h = await startSession([draftStep, callsTool('read_back_summary', {}), callsTool('submit_donation', { callerConfirmed: true }), says('Registered.')], { realFlow: true, fallback: says('Noted.') });
    await h.prompt('forty meals of chicken');
    await waitFor(() => h.ws.spoken().includes('Registered'));
    await settleOrchestrations();
    await waitFor(() => h.llm.requests.some((q) => q.messages.some((m) => m.role === 'system' && /Matching is finished/.test(m.content))));
    const notes = h.llm.requests.at(-1)!.messages.filter((m) => m.role === 'system').map((m) => m.content).filter((c) => c.startsWith('UPDATE'));
    expect(notes.some((n) => /accepted/.test(n))).toBe(true);
    expect(notes.every((n) => /simulated/.test(n))).toBe(true);
    expect(notes.some((n) => /Matching is finished/.test(n))).toBe(true);
  });

  it('answers a status question from the database, and registers a second donation on the same call', async () => {
    const h = await startSession([draftStep, callsTool('read_back_summary', {}), callsTool('submit_donation', { callerConfirmed: true }), says('Registered.')], { realFlow: true, fallback: says('Noted.') });
    await h.prompt('forty meals of chicken'); await waitFor(() => h.ws.spoken().includes('Registered.'));
    await settleOrchestrations();
    await waitFor(() => h.llm.requests.some((q) => q.messages.some((m) => m.role === 'system' && /Matching is finished/.test(m.content))));
    await sleep(100); // let the update turns finish before scripting the next questions
    h.llm.steps.push(callsTool('get_matching_status', {}), says('Here is the status.'));
    await h.prompt('how is it going?'); await waitFor(() => h.ws.spoken().includes('Here is the status'));
    const status = h.llm.requests.find((q) => q.messages.some((m) => m.role === 'tool' && /"placed"/.test(m.content as string)))!.messages.filter((m) => m.role === 'tool').find((m) => /"placed"/.test(m.content as string))!;
    expect(JSON.parse(status.content as string)).toMatchObject({ units: 40, organizationRepliesAreSimulated: true });
    h.llm.steps.push(
      callsTool('update_donation_draft', { items: [{ name: 'Bread', category: 'bakery', quantity: 10, unit: 'trays' }], deadline: { time: '23:50' } }), callsTool('read_back_summary', {}),
      callsTool('submit_donation', { callerConfirmed: true }), says('Second one registered.'),
    );
    await h.prompt('also ten trays of bread'); await waitFor(() => h.ws.spoken().includes('Second one registered'));
    const all = await donations();
    expect(all).toHaveLength(2);
    expect(all.map((d) => d.total_quantity)).toEqual([40, 10]);
  });
});
