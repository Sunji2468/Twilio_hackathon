import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { config } from '../server/config';
import { getDb } from '../server/db/connection';
import { AppError } from '../server/domain/errors';
import type { ToolSpec } from '../server/voice/agent/flows';
import { UnavailableLlm } from '../server/voice/agent/llm';
import { LeakFilter, endsWithFarewell } from '../server/voice/agent/textFilter';
import { CallSession, type SessionSocket } from '../server/voice/agent/CallSession';
import { FakeSocket, callsTool, callsTools, fails, hangs, newCallRow, says, sleep, startSession, testFlow, waitFor } from './fakes';
import { freshDb } from './helpers';

const saved = { ...config.voiceAgent };
beforeEach(async () => {
  await freshDb();
  Object.assign(config.voiceAgent, saved, { speakingCharsPerSecond: 1_000_000, hangupGraceMs: 0, fillerMs: 40, silenceSeconds: 30, silenceGraceSeconds: 30, farewellMs: 80 }); // silence is off unless a test turns it on
});
afterEach(() => { Object.assign(config.voiceAgent, saved); });

const lookup: ToolSpec<{ item: string }> = {
  name: 'lookup', description: 'Looks something up.', schema: z.object({ item: z.string() }),
  run: async ({ item }) => ({ found: item.toUpperCase() }),
};

describe('conversation', () => {
  it('gives the model the system prompt, the greeting the caller heard, and what the caller said', async () => {
    const h = await startSession([says('Great, how many meals?')]);
    await h.prompt('we have some leftover rice');
    await waitFor(() => h.ws.spoken().includes('how many meals'));
    expect(h.llm.requests[0].messages).toEqual([
      { role: 'system', content: 'SYSTEM PROMPT' },
      { role: 'assistant', content: 'Hi, this is the test assistant. What food do you have?' },
      { role: 'user', content: 'we have some leftover rice' },
    ]);
  });

  it('streams the reply as it is produced, untrimmed, with last=true only on the final frame', async () => {
    const h = await startSession([says('Got it, forty meals of rice.')]);
    await h.prompt('forty meals of rice');
    await waitFor(() => h.ws.frames().some((f) => f.last === true));
    const texts = h.ws.frames().filter((f) => f.type === 'text');
    expect(texts.map((f) => f.token).join('')).toBe('Got it, forty meals of rice.');
    expect(texts.length).toBeGreaterThan(3);
    expect(texts.filter((f) => f.last).length).toBe(1);
    expect(texts[texts.length - 1].last).toBe(true);
    expect(texts[0].token).toBe('Got ');
  });

  it('ignores partial transcripts and empty prompts', async () => {
    const h = await startSession([says('Hello.')]);
    await h.prompt('we have', false); await h.prompt('   ', true); await sleep(40);
    expect(h.llm.requests).toHaveLength(0);
  });

  it('answers a new prompt by cancelling the reply that is still being generated', async () => {
    const h = await startSession([says('Sure, let me tell you about the whole long process of collecting food from restaurants', 30), says('Okay, bread it is.')]);
    await h.prompt('we have rice');
    await sleep(50);
    await h.prompt('actually it is bread');
    await waitFor(() => h.ws.spoken().includes('bread it is'));
    expect(h.ws.spoken()).not.toContain('collecting food from restaurants');
    expect(h.llm.requests).toHaveLength(2);
    const users = h.llm.requests[1].messages.filter((m) => m.role === 'user');
    expect(users.map((m) => m.content)).toEqual(['we have rice', 'actually it is bread']);
  });

  it('joins prompts that arrive while the agent is still busy into one caller turn', async () => {
    const h = await startSession([hangs, says('Understood.'), says('Understood too.')]);
    await h.prompt('we have rice'); await sleep(20);
    h.ws.receive({ type: 'prompt', voicePrompt: 'and also bread', last: true });
    h.ws.receive({ type: 'prompt', voicePrompt: 'about forty portions', last: true });
    await waitFor(() => h.ws.spoken().includes('Understood'));
    await sleep(30);
    // Whether the two follow-ups were grouped or not, the model must have heard all of it, in order, once.
    const last = h.llm.requests[h.llm.requests.length - 1].messages.filter((m) => m.role === 'user').map((m) => m.content).join(' ');
    expect(last).toBe('we have rice and also bread about forty portions');
  });
});

describe('interruptions', () => {
  it('cuts a finished reply back to what the caller actually heard', async () => {
    const h = await startSession([says('We can collect that tonight, and I will also need the address and a contact name.'), says('Sure.')]);
    await h.prompt('we have rice');
    await waitFor(() => h.ws.frames().some((f) => f.last));
    h.interrupt('We can collect that tonight,');
    await sleep(10);
    await h.prompt('wait, how much can you take?');
    await waitFor(() => h.llm.requests.length === 2);
    const assistant = h.llm.requests[1].messages.filter((m) => m.role === 'assistant');
    expect(assistant[assistant.length - 1]).toEqual({ role: 'assistant', content: 'We can collect that tonight,' });
  });

  it('stops generating when interrupted mid-reply and remembers only the spoken part', async () => {
    const h = await startSession([says('One two three four five six seven eight nine ten', 25), says('Yes?')]);
    await h.prompt('count for me');
    await waitFor(() => h.ws.spoken().includes('three'));
    h.interrupt('One two three');
    const spokenAtInterrupt = h.ws.spoken().length;
    await sleep(120);
    expect(h.ws.spoken().length).toBeLessThanOrEqual(spokenAtInterrupt + 8); // at most the word already in flight
    expect(h.ws.spoken()).not.toContain('ten');
    await h.prompt('sorry, go ahead');
    await waitFor(() => h.llm.requests.length === 2);
    const assistant = h.llm.requests[1].messages.filter((m) => m.role === 'assistant');
    expect(assistant[assistant.length - 1]).toEqual({ role: 'assistant', content: 'One two three' });
  });

  it('drops a reply that was interrupted before any of it was heard', async () => {
    const h = await startSession([says('This will never be heard by anyone.'), says('Okay.')]);
    await h.prompt('hello');
    await waitFor(() => h.ws.spoken().length > 0);
    await waitFor(() => h.ws.frames().some((f) => f.last));
    h.interrupt('');
    await h.prompt('hello again');
    await waitFor(() => h.llm.requests.length === 2);
    expect(h.llm.requests[1].messages.filter((m) => m.role === 'assistant')).toHaveLength(1); // only the greeting
  });
});

describe('tools', () => {
  it('runs a tool with validated arguments and gives the result back to the model', async () => {
    const h = await startSession([callsTool('lookup', { item: 'rice' }), says('Rice was found.')], { flow: testFlow({}, [lookup as ToolSpec<never>]) });
    await h.prompt('check rice');
    await waitFor(() => h.ws.spoken().includes('Rice was found'));
    const second = h.llm.requests[1].messages;
    expect(second.at(-2)).toMatchObject({ role: 'assistant', content: null, toolCalls: [{ name: 'lookup' }] });
    expect(second.at(-1)).toMatchObject({ role: 'tool', content: JSON.stringify({ found: 'RICE' }) });
    expect(h.llm.requests[0].tools.map((t) => t.name)).toEqual(['end_call', 'lookup']);
    expect(h.llm.requests[0].tools[1].parameters).toMatchObject({ type: 'object', properties: { item: { type: 'string' } } });
  });

  it('returns validation problems to the model instead of failing the call', async () => {
    const h = await startSession([callsTool('lookup', { item: 42 }), callsTool('nope', {}), says('Let me ask again.')], { flow: testFlow({}, [lookup as ToolSpec<never>]) });
    await h.prompt('check');
    await waitFor(() => h.ws.spoken().includes('ask again'));
    const tools = h.llm.requests[2].messages.filter((m) => m.role === 'tool');
    expect(JSON.parse(tools[0].content as string)).toMatchObject({ error: 'Invalid arguments.' });
    expect(JSON.parse(tools[1].content as string)).toMatchObject({ error: 'Unknown tool "nope".' });
  });

  it('runs several tools asked for in one answer, in order, and answers each of them', async () => {
    const order: string[] = [];
    const a: ToolSpec<{ n: number }> = { name: 'first', description: 'x', schema: z.object({ n: z.number() }), run: async ({ n }) => { await sleep(30); order.push(`first${n}`); return { n }; } };
    const b: ToolSpec<{ n: number }> = { name: 'second', description: 'x', schema: z.object({ n: z.number() }), run: async ({ n }) => { order.push(`second${n}`); return { n }; } };
    const h = await startSession([callsTools([{ name: 'first', args: { n: 1 } }, { name: 'second', args: { n: 2 } }, { name: 'first', args: { n: 'bad' } }]), says('Done.')], { flow: testFlow({}, [a as ToolSpec<never>, b as ToolSpec<never>]) });
    await h.prompt('go');
    await waitFor(() => h.ws.spoken().includes('Done'));
    expect(order).toEqual(['first1', 'second2']);
    const msgs = h.llm.requests[1].messages;
    const tools = msgs.filter((m) => m.role === 'tool');
    expect(tools).toHaveLength(3); // every tool request is answered, which the model API requires
    expect(JSON.parse(tools[2].content as string)).toMatchObject({ error: 'Invalid arguments.' });
  });

  it('reports a business rule error to the model with its code and details', async () => {
    const strict: ToolSpec<{ n: number }> = { name: 'claim', description: 'x', schema: z.object({ n: z.number() }), run: async () => { throw new AppError(409, 'INSUFFICIENT_AVAILABLE', 'Only 10 remain.', { available: 10 }); } };
    const h = await startSession([callsTool('claim', { n: 50 }), says('Only ten remain.')], { flow: testFlow({}, [strict as ToolSpec<never>]) });
    await h.prompt('take fifty');
    await waitFor(() => h.ws.spoken().includes('ten remain'));
    expect(JSON.parse(h.llm.requests[1].messages.at(-1)!.content as string)).toMatchObject({ error: 'Only 10 remain.', code: 'INSUFFICIENT_AVAILABLE', details: { available: 10 } });
  });

  it('says "One moment." when a tool is slow and nothing has been said yet', async () => {
    const slow: ToolSpec<Record<string, never>> = { name: 'slow', description: 'x', schema: z.object({}), run: async () => { await sleep(120); return { ok: true }; } };
    const h = await startSession([callsTool('slow', {}), says('Done.')], { flow: testFlow({}, [slow as unknown as ToolSpec<never>]) });
    await h.prompt('go');
    await waitFor(() => h.ws.spoken().includes('Done'));
    expect(h.ws.spoken()).toBe('One moment.Done.');
  });

  it('finishes a tool and records its result even if the caller interrupts meanwhile', async () => {
    let ran = 0;
    const save: ToolSpec<Record<string, never>> = { name: 'save', description: 'x', schema: z.object({}), run: async () => { await sleep(80); ran++; return { saved: true }; } };
    const h = await startSession([callsTool('save', {}), says('Anything else?')], { flow: testFlow({}, [save as unknown as ToolSpec<never>]) });
    await h.prompt('save it');
    await sleep(20);
    h.interrupt('');
    await h.prompt('hello?');
    await waitFor(() => h.llm.requests.length === 2);
    expect(ran).toBe(1);
    const msgs = h.llm.requests[1].messages;
    const i = msgs.findIndex((m) => m.role === 'assistant' && 'toolCalls' in m && m.toolCalls);
    expect(msgs[i + 1]).toMatchObject({ role: 'tool', content: JSON.stringify({ saved: true }) }); // the result follows the request directly
    expect(msgs.at(-1)).toEqual({ role: 'user', content: 'hello?' });
  });
});

describe('ending the call', () => {
  it('speaks the goodbye, then ends the call and stores the summary', async () => {
    const h = await startSession([callsTool('end_call', { summary: 'Caller had nothing to donate.' }, 'Okay, goodbye!')]);
    await h.prompt('actually never mind');
    await waitFor(() => h.ws.frames().some((f) => f.type === 'end'));
    expect(h.ws.spoken()).toBe('Okay, goodbye!');
    expect(h.ws.frames().map((f) => f.type).at(-1)).toBe('end');
    await waitFor(async () => (await h.status()) === 'completed');
    expect(await getDb().prepare('SELECT status, summary FROM rescuerelay_voice_calls WHERE id = ?').get(h.claims.callId)).toMatchObject({ status: 'completed', summary: 'Caller had nothing to donate.' });
  });

  it('ends the call politely when the maximum number of turns is reached', async () => {
    config.voiceAgent.maxTurns = 1;
    const h = await startSession([says('First answer.')]);
    await h.prompt('one'); await waitFor(() => h.ws.spoken().includes('First answer'));
    await h.prompt('two');
    await waitFor(() => h.ws.frames().some((f) => f.type === 'end'));
    expect(h.ws.spoken()).toContain('Goodbye');
    expect(h.llm.requests).toHaveLength(1);
  });

  it('ends a call that reaches the maximum length', async () => {
    config.voiceAgent.maxCallSeconds = 0.4;
    const h = await startSession([]);
    await waitFor(() => h.ws.frames().some((f) => f.type === 'end'));
    expect(h.ws.spoken()).toContain('time limit');
  });

  it('closes the call record once when the caller hangs up', async () => {
    const h = await startSession([says('Hello.')]);
    await h.prompt('hi'); await waitFor(() => h.ws.spoken().includes('Hello'));
    h.ws.emit('close'); h.ws.emit('close');
    await waitFor(async () => (await h.status()) === 'completed');
    expect((await getDb().prepare(`SELECT COUNT(*) c FROM rescuerelay_call_events WHERE call_id = ? AND type = 'relay.closed'`).get(h.claims.callId))!.c).toBe(1);
  });
});

describe('silence', () => {
  it('asks if the caller is still there, then hangs up', async () => {
    config.voiceAgent.silenceSeconds = 0.15; config.voiceAgent.silenceGraceSeconds = 0.15;
    const h = await startSession([]);
    await waitFor(() => h.ws.spoken().includes('still there'));
    await waitFor(() => h.ws.frames().some((f) => f.type === 'end'));
    expect(h.ws.spoken()).toContain("I haven't heard anything");
    await waitFor(async () => (await h.status()) === 'completed');
    expect(await getDb().prepare('SELECT status, summary FROM rescuerelay_voice_calls WHERE id = ?').get(h.claims.callId)).toMatchObject({ status: 'completed', summary: 'The caller went silent and the call was ended.' });
  });

  it('starts counting again after the agent has answered, and resets when the caller speaks', async () => {
    config.voiceAgent.silenceSeconds = 0.3; config.voiceAgent.silenceGraceSeconds = 0.3;
    const h = await startSession([says('Okay.')]);
    await sleep(150); await h.prompt('hello');
    await waitFor(() => h.ws.spoken().includes('Okay.'));
    await sleep(150);
    expect(h.ws.spoken()).not.toContain('still there'); // 300 ms has not passed since the answer
    await waitFor(() => h.ws.spoken().includes('still there'));
  });
});

describe('model failures', () => {
  it('apologizes and retries once, then carries on', async () => {
    const h = await startSession([fails(), says('Sorry about that. What did you say?')]);
    await h.prompt('hello');
    await waitFor(() => h.ws.spoken().includes('What did you say'));
    expect(h.ws.spoken()).toBe('Sorry, I had a hiccup. One moment.Sorry about that. What did you say?');
    expect(h.llm.requests).toHaveLength(2);
  });

  it('ends the call with a failure record when the model fails twice', async () => {
    const h = await startSession([fails(), fails()]);
    await h.prompt('hello');
    await waitFor(() => h.ws.frames().some((f) => f.type === 'end'));
    expect(h.ws.spoken()).toContain('having trouble right now');
    await waitFor(async () => (await h.status()) === 'failed');
    expect(await getDb().prepare('SELECT status, failure_reason FROM rescuerelay_voice_calls WHERE id = ?').get(h.claims.callId)).toMatchObject({ status: 'failed', failure_reason: 'The AI assistant was unavailable.' });
  });

  it('does not repeat a reply that failed halfway', async () => {
    const half = () => (async function* (): AsyncGenerator<{ type: 'text'; delta: string }> { yield { type: 'text', delta: 'Let me ' }; yield { type: 'text', delta: 'check that' }; throw new Error('stream cut'); })();
    const h = await startSession([half, says('Never used.')]);
    await h.prompt('hello');
    await waitFor(() => h.ws.frames().some((f) => f.last));
    expect(h.ws.spoken()).toBe('Let me check that');
    await sleep(40);
    expect(h.llm.requests).toHaveLength(1);
  });

  it('apologizes and ends politely when no AI key is configured', async () => {
    const ws = new FakeSocket();
    const claims = await newCallRow('CAnokey');
    new CallSession(ws as unknown as SessionSocket, claims, { llm: new UnavailableLlm(), loadFlow: async () => testFlow() }).start();
    ws.receive({ type: 'setup', callSid: 'CAnokey' }); await sleep(40);
    ws.receive({ type: 'prompt', voicePrompt: 'hello', last: true });
    await waitFor(() => ws.frames().some((f) => f.type === 'end'));
    expect(ws.spoken()).toContain('having trouble');
  });
});

describe('setup', () => {
  it('closes a connection whose setup names a different call', async () => {
    const ws = new FakeSocket();
    new CallSession(ws as unknown as SessionSocket, await newCallRow('CAfake'), { llm: new UnavailableLlm(), loadFlow: async () => testFlow() }).start();
    ws.receive({ type: 'setup', callSid: 'CAsomeoneelse' }); await sleep(30);
    expect(ws.closed?.code).toBe(1008);
  });
  it('closes a connection that never sends setup', async () => {
    const ws = new FakeSocket();
    new CallSession(ws as unknown as SessionSocket, await newCallRow('CAslow'), { llm: new UnavailableLlm(), loadFlow: async () => testFlow(), setupDeadlineMs: 30 }).start();
    await sleep(90);
    expect(ws.closed?.code).toBe(1008);
  });
  it('ignores malformed and unknown frames', async () => {
    const h = await startSession([]);
    h.ws.receive('{{{'); h.ws.receive({ type: 'mystery' }); h.ws.receive({ type: 'prompt' }); await sleep(30);
    expect(h.ws.closed).toBeNull();
  });
});

describe('function names typed into a reply', () => {
  const run = (pieces: string[]) => { const f = new LeakFilter(); let out = ''; for (const p of pieces) out += f.push(p); out += f.end(); return { out, leaked: f.leaked }; };
  it('removes a function name even when it arrives split across tokens, and drops what follows', () => {
    expect(run(['Goodbye! en', 'd_', 'call'])).toEqual({ out: 'Goodbye! ', leaked: true });
    expect(run(['Take care. `end_call', '(summary="done")`'])).toEqual({ out: 'Take care. ', leaked: true });
    expect(run(['Bye now ', 'end_call', ' and more text'])).toEqual({ out: 'Bye now ', leaked: true });
  });
  it('lets ordinary speech through untouched, however it is split', () => {
    const text = 'We can pick that up tonight. We will call the pantry and then call you back about the end of the shift.';
    for (const size of [1, 2, 5, 17, 200]) expect(run(text.match(new RegExp(`.{1,${size}}`, 'gs'))!)).toEqual({ out: text, leaked: false });
    expect(run(['pretend_call', ' is fine'])).toEqual({ out: 'pretend_call is fine', leaked: false });
  });
  it('recognizes goodbyes', () => {
    for (const t of ['Okay, goodbye!', 'Thanks for calling RescueRelay.', 'Have a great night.', 'Take care.']) expect(endsWithFarewell(t)).toBe(true);
    for (const t of ['How many meals do you have?', 'Goodbye is not what I need yet, but how is the food stored and when was it made, and who should they ask for when they arrive?']) expect(endsWithFarewell(t)).toBe(false);
  });
  it('never speaks the function name, and still hangs up', async () => {
    const h = await startSession([says('Goodbye, have a great day! end_call')]);
    await h.prompt('that is all, thanks');
    await waitFor(() => h.ws.frames().some((f) => f.type === 'end'));
    expect(h.ws.spoken()).toBe('Goodbye, have a great day! ');
    await waitFor(async () => (await h.status()) === 'completed');
    expect(await getDb().prepare('SELECT summary FROM rescuerelay_voice_calls WHERE id = ?').get(h.claims.callId)).toMatchObject({ summary: 'The conversation finished.' });
  });
});

describe('hang-up variants', () => {
  it('speaks a goodbye itself when the model ends the call without saying anything', async () => {
    const h = await startSession([callsTool('end_call', { summary: 'Nothing to donate.' })]);
    await h.prompt('no thanks, bye');
    await waitFor(() => h.ws.frames().some((f) => f.type === 'end'));
    expect(h.ws.spoken()).toBe('Thank you for calling RescueRelay. Goodbye.');
  });
  it('removes hang-up arguments typed as JSON, and still ends the call', async () => {
    const h = await startSession([says('Alright, goodbye! { "summary": "Caller has nothing today." }')]);
    await h.prompt('nothing today, bye');
    await waitFor(() => h.ws.frames().some((f) => f.type === 'end'));
    expect(h.ws.spoken()).toBe('Alright, goodbye! ');
  });
  it('removes other typed JSON without ending the call', async () => {
    const h = await startSession([says('Sure, how many meals? { "quantity": 5 }')]);
    await h.prompt('we have food');
    await sleep(60);
    expect(h.ws.spoken()).toBe('Sure, how many meals? ');
    expect(h.ws.frames().some((f) => f.type === 'end')).toBe(false);
  });
});

describe('goodbye without a hang-up', () => {
  it('ends the call shortly after a goodbye if the caller says nothing, without asking if they are still there', async () => {
    const h = await startSession([says('Thank you, goodbye!')]);
    await h.prompt('that is all');
    await waitFor(() => h.ws.frames().some((f) => f.type === 'end'));
    expect(h.ws.spoken()).toBe('Thank you, goodbye!');
  });
  it('does not end the call when the agent is simply asking a question', async () => {
    const h = await startSession([says('How many meals do you have?')]);
    await h.prompt('we have food');
    await sleep(120);
    expect(h.ws.frames().some((f) => f.type === 'end')).toBe(false);
  });
  it('keeps the call open if the caller answers after the goodbye', async () => {
    config.voiceAgent.farewellMs = 150;
    const h = await startSession([says('Okay, goodbye!'), says('Of course, go ahead.')]);
    await h.prompt('that is all'); await waitFor(() => h.ws.spoken().includes('goodbye'));
    await sleep(40); await h.prompt('wait, one more thing');
    await waitFor(() => h.ws.spoken().includes('go ahead'));
    await sleep(80);
    expect(h.ws.frames().some((f) => f.type === 'end')).toBe(false);
  });
});
