import { getDb } from '../server/db/connection';
import { CallSession, type SessionSocket } from '../server/voice/agent/CallSession';
import type { SessionDeps } from '../server/voice/agent/deps';
import { endCallTool, loadFlow, type FlowRuntime, type ToolSpec } from '../server/voice/agent/flows';
import type { LlmClient, LlmEvent, LlmRequest } from '../server/voice/agent/llm';
import type { RelayClaims } from '../server/voice/twilio/signature';

/** A fake WebSocket for driving CallSession without a network. */
export class FakeSocket {
  sent: string[] = []; closed: { code?: number; reason?: string } | null = null; readyState = 1;
  private handlers = new Map<string, ((...a: unknown[]) => void)[]>();
  send = (d: string) => { this.sent.push(d); };
  close = (code?: number, reason?: string) => { this.closed = { code, reason }; this.readyState = 3; this.emit('close'); };
  on = (ev: string, fn: (...a: unknown[]) => void) => { this.handlers.set(ev, [...(this.handlers.get(ev) ?? []), fn]); return this as never; };
  emit(ev: string, ...a: unknown[]) { for (const f of this.handlers.get(ev) ?? []) f(...a); }
  /** What the caller's side (Twilio) sends to the app. */
  receive(msg: unknown) { this.emit('message', Buffer.from(typeof msg === 'string' ? msg : JSON.stringify(msg))); }
  frames(): { type: string; token?: string; last?: boolean }[] { return this.sent.map((s) => JSON.parse(s)); }
  /** Concatenated text of everything spoken to the caller. */
  spoken(): string { return this.frames().filter((f) => f.type === 'text').map((f) => f.token).join(''); }
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
export async function waitFor(cond: () => boolean | Promise<boolean>, ms = 6000, step = 10): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await cond()) return; await sleep(step); }
  throw new Error('waitFor: condition not met in time');
}

/** One scripted model answer. It receives the request so it can honor the abort signal like a real stream. */
export type Step = (req: LlmRequest) => AsyncIterable<LlmEvent>;
export class ScriptedLlm implements LlmClient {
  requests: LlmRequest[] = [];
  /** Used once the scripted steps run out (for example to answer donation updates). */
  fallback: Step | null = null;
  constructor(public steps: Step[]) {}
  stream(req: LlmRequest): AsyncIterable<LlmEvent> {
    this.requests.push({ ...req, messages: structuredClone(req.messages) }); // the session keeps mutating its list
    const step = this.steps.shift() ?? this.fallback;
    if (!step) throw new Error('ScriptedLlm: no step left for this request');
    return step(req);
  }
}
const abortableSleep = (ms: number, signal: AbortSignal) => new Promise<void>((r) => { const t = setTimeout(r, ms); signal.addEventListener('abort', () => { clearTimeout(t); r(); }, { once: true }); });
/** Streams `text` word by word, optionally with a delay between words. Stops as soon as the request is aborted. */
export const says = (text: string, delayMs = 0): Step => async function* (req) {
  for (const w of text.match(/\S+\s*/g) ?? []) {
    if (delayMs) await abortableSleep(delayMs, req.signal);
    if (req.signal.aborted) return;
    yield { type: 'text', delta: w };
  }
};
/** Optionally says something, then asks for a tool. */
export const callsTool = (name: string, args: unknown, before = ''): Step => async function* () {
  if (before) yield { type: 'text', delta: before };
  yield { type: 'tool_calls', calls: [{ id: `call_${name}_${Math.random().toString(16).slice(2, 8)}`, name, arguments: typeof args === 'string' ? args : JSON.stringify(args) }] };
};
/** Asks for several tools in one answer. */
export const callsTools = (calls: { name: string; args: unknown }[]): Step => async function* () {
  yield { type: 'tool_calls', calls: calls.map((c, i) => ({ id: `call_${i}_${Math.random().toString(16).slice(2, 8)}`, name: c.name, arguments: JSON.stringify(c.args) })) };
};
// eslint-disable-next-line require-yield
export const fails = (message = 'model unavailable'): Step => async function* () { throw new Error(message); };
/** Never answers until aborted. */
export const hangs: Step = async function* (req) { await new Promise<void>((r) => req.signal.addEventListener('abort', () => r(), { once: true })); };

export const testFlow = (over: Partial<FlowRuntime> = {}, extraTools: ToolSpec<never>[] = []): FlowRuntime => ({
  flow: 'restaurant_intake', accountName: 'Test Kitchen', greeting: 'Hi, this is the test assistant. What food do you have?', systemPrompt: 'SYSTEM PROMPT',
  tools: [endCallTool as ToolSpec<never>, ...extraTools], ...over,
});

export async function newCallRow(sid = 'CAfake', over: Partial<RelayClaims> = {}): Promise<RelayClaims> {
  const callId = await getDb().prepare(`INSERT INTO rescuerelay_voice_calls (direction, party_type, party_name, status, started_at, is_simulated, provider, external_call_id) VALUES ('inbound','restaurant','Test','initiated',?,0,'twilio',?)`).insert(new Date().toISOString(), sid);
  return { cs: sid, flow: 'restaurant_intake', callId, accountType: 'restaurant', accountId: 1, exp: Date.now() + 60_000, ...over };
}

export interface Harness { ws: FakeSocket; llm: ScriptedLlm; claims: RelayClaims; session: CallSession; prompt(text: string, last?: boolean): Promise<void>; interrupt(heard?: string): void; status(): Promise<string> }
/** A started session whose setup has completed. */
export async function startSession(steps: Step[], opts: { flow?: FlowRuntime; sid?: string; realFlow?: boolean; fallback?: Step; claims?: Partial<RelayClaims> } = {}): Promise<Harness> {
  const ws = new FakeSocket();
  const llm = new ScriptedLlm(steps);
  if (opts.fallback) llm.fallback = opts.fallback;
  const claims = await newCallRow(opts.sid ?? 'CAfake', opts.claims);
  const deps: SessionDeps = { llm, loadFlow: opts.realFlow ? loadFlow : async () => opts.flow ?? testFlow() };
  const session = new CallSession(ws as unknown as SessionSocket, claims, deps);
  session.start();
  ws.receive({ type: 'setup', callSid: claims.cs, from: '+17045550111' });
  await waitFor(async () => (await getDb().prepare('SELECT status FROM rescuerelay_voice_calls WHERE id = ?').get(claims.callId))!.status === 'in_progress');
  await sleep(15); // let the flow load
  return {
    ws, llm, claims, session,
    prompt: async (text, last = true) => { ws.receive({ type: 'prompt', voicePrompt: text, last }); await sleep(5); },
    interrupt: (heard) => ws.receive({ type: 'interrupt', utteranceUntilInterrupt: heard }),
    status: async () => (await getDb().prepare('SELECT status FROM rescuerelay_voice_calls WHERE id = ?').get(claims.callId))!.status as string,
  };
}
