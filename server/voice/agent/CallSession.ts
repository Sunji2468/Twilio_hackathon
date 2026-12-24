import type { WebSocket } from 'ws';
import { config } from '../../config';
import { AppError } from '../../domain/errors';
import { normalizePhone } from '../../domain/phone';
import { eventBus } from '../../services/activity';
import type { RescueEvent } from '../../../shared/events';
import { getDb } from '../../db/connection';
import { updateCall } from '../../services/callService';
import { vlog } from '../log';
import { endMessage, parseIncoming, textMessage, type SetupMessage } from '../twilio/relayProtocol';
import type { RelayClaims } from '../twilio/signature';
import type { SessionDeps } from './deps';
import type { FlowRuntime, ToolContext, ToolSpec } from './flows';
import { toolParameters, type ChatMessage, type ToolCall } from './llm';
import { sandboxAccount } from '../../services/accountService';
import { LeakFilter, endsWithFarewell } from './textFilter';
import { noteForEvent } from './updates';

/** The subset of a WebSocket the session needs, so tests can drive it without a network. */
export type SessionSocket = Pick<WebSocket, 'send' | 'close' | 'on' | 'readyState'>;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const TERMINAL = ['completed', 'failed', 'declined', 'no_answer', 'callback_requested'];

/**
 * One phone call over Conversation Relay.
 *
 * Rules the session keeps:
 *  - at most one model turn runs at a time; a new caller prompt or an interruption cancels the running one;
 *  - the model only hears what the caller actually heard (an interrupted reply is cut back to the spoken part);
 *  - tool calls always finish and are recorded, even if the turn that asked for them was superseded;
 *  - the call record is closed exactly once, whichever way the call ends.
 */
export class CallSession {
  private flow: FlowRuntime | null = null;
  private messages: ChatMessage[] = [];
  private ready: Promise<void>;
  private resolveReady!: () => void;
  private pendingUser: string[] = [];
  private draining = false;
  private active: AbortController | null = null;
  /** Set by an `interrupt` message: what the caller actually heard of the reply that was being spoken. */
  private heard: string | null = null;
  private lastAssistant = -1;
  private turns = 0;
  private turnSpoke = false;
  /** Everything said to the caller during the current turn, used to time the goodbye and the silence allowance. */
  private turnTranscript = '';
  private endRequested: string | null = null;
  private ending = false;
  private closed = false;
  private finalized = false;
  private silenceStage = 0;
  private setupTimer: NodeJS.Timeout | null = null;
  private maxTimer: NodeJS.Timeout | null = null;
  private silenceTimer: NodeJS.Timeout | null = null;
  private closeWaiters: (() => void)[] = [];
  private callerPhone: string | null = null;
  /** Things the model should tell the caller (donation updates), delivered as soon as the agent is free. */
  private notes: string[] = [];
  private notesTimer: NodeJS.Timeout | null = null;
  private watching: number | null = null;
  private onEvent = (ev: RescueEvent) => {
    if (this.watching === null || ev.donationId !== this.watching) return;
    const note = noteForEvent(ev);
    if (note) this.addNote(note);
  };

  constructor(private ws: SessionSocket, public claims: RelayClaims, private deps: SessionDeps) {
    this.ready = new Promise((r) => { this.resolveReady = r; });
  }

  start(): void {
    this.ws.on('message', (data: unknown) => { void this.onMessage(String(data)); });
    this.ws.on('close', () => { void this.onClose(); });
    this.ws.on('error', (e: Error) => { vlog('ws.error', { callSid: this.claims.cs, message: e.message }); });
    this.setupTimer = setTimeout(() => { vlog('setup.timeout', { callSid: this.claims.cs }); this.ws.close(1008, 'setup expected'); }, this.deps.setupDeadlineMs ?? 5000);
    this.maxTimer = setTimeout(() => { void this.hangUp('I need to end this call now because it has reached its time limit. Thank you for calling RescueRelay. Goodbye.'); }, config.voiceAgent.maxCallSeconds * 1000);
  }

  // ---------------------------------------------------------------- speaking

  private get open(): boolean { return !this.closed && this.ws.readyState === 1; }

  /** Speaks a complete message. */
  say(text: string): void {
    if (!this.open) return;
    this.turnSpoke = true;
    this.ws.send(textMessage(text, true));
  }

  private speakMs(text: string): number { return Math.round((text.length / config.voiceAgent.speakingCharsPerSecond) * 1000); }

  /** Waits, but returns early if the caller hangs up. */
  private async wait(ms: number): Promise<void> {
    if (this.closed || ms <= 0) return;
    await Promise.race([sleep(ms), new Promise<void>((r) => this.closeWaiters.push(r))]);
  }

  /** Says goodbye (if given), lets it finish playing, then ends the call and closes the record. */
  async hangUp(goodbye?: string, opts: { summary?: string; failure?: string; alsoSpoken?: string } = {}): Promise<void> {
    if (this.ending) return;
    this.ending = true;
    this.clearSilence();
    this.active?.abort();
    if (goodbye) this.say(goodbye);
    await this.wait(this.speakMs(`${opts.alsoSpoken ?? ''}${goodbye ?? ''}`) + config.voiceAgent.hangupGraceMs);
    if (this.open) this.ws.send(endMessage());
    await this.finalize(opts.failure ? 'failed' : 'completed', opts);
  }

  // ---------------------------------------------------------------- incoming frames

  private async onMessage(raw: string): Promise<void> {
    const msg = parseIncoming(raw);
    if (!msg) return; // unknown or malformed frames are ignored
    try {
      switch (msg.type) {
        case 'setup': return await this.onSetup(msg);
        case 'prompt': return await this.onPrompt(msg.voicePrompt, msg.last !== false);
        case 'interrupt': return this.onInterrupt(msg.utteranceUntilInterrupt);
        case 'error': return void vlog('relay.error', { callSid: this.claims.cs, description: msg.description });
        default: return;
      }
    } catch (e) {
      vlog('session.error', { callSid: this.claims.cs, message: (e as Error).message });
    }
  }

  private async onSetup(m: SetupMessage): Promise<void> {
    if (this.setupTimer) { clearTimeout(this.setupTimer); this.setupTimer = null; }
    if (m.callSid !== this.claims.cs) { vlog('setup.mismatch', { callSid: m.callSid }); this.ws.close(1008, 'call mismatch'); return; }
    this.callerPhone = normalizePhone(m.from);
    await updateCall(this.claims.callId, { status: 'in_progress' }, { type: 'relay.setup' });
    this.flow = await this.deps.loadFlow(this.claims);
    this.messages = [{ role: 'system', content: this.flow.systemPrompt }, { role: 'assistant', content: this.flow.greeting }];
    vlog('setup', { callSid: m.callSid, flow: this.claims.flow, callId: this.claims.callId, from: m.from });
    this.resolveReady();
    this.armSilence(this.flow.greeting);
    if (this.flow.autoStart) this.addNote(this.flow.autoStart);
  }

  private async onPrompt(text: string, last: boolean): Promise<void> {
    this.silenceStage = 0;
    this.clearSilence(); // the caller is speaking
    if (!last || !text.trim() || this.ending) return;
    await this.ready;
    this.pendingUser.push(text.trim());
    this.active?.abort(); // a new prompt supersedes whatever is being generated
    if (!this.draining) void this.drain();
  }

  private onInterrupt(utterance: string | undefined): void {
    this.silenceStage = 0;
    this.clearSilence();
    this.heard = utterance ?? '';
    if (this.active) { this.active.abort(); return; }
    // The reply had finished generating: cut the stored text back to what was actually heard.
    this.cutLastAssistant(this.heard);
    this.heard = null;
  }

  private cutLastAssistant(spoken: string): void {
    const m = this.messages[this.lastAssistant];
    if (!m || m.role !== 'assistant' || m.toolCalls?.length) return;
    if (spoken.trim()) m.content = spoken.trim();
    else { this.messages.splice(this.lastAssistant, 1); }
    this.lastAssistant = -1;
  }

  // ---------------------------------------------------------------- turns

  private async drain(): Promise<void> {
    this.draining = true;
    try {
      while ((this.pendingUser.length || this.notes.length) && !this.ending && !this.closed) {
        const text = this.pendingUser.length ? this.pendingUser.splice(0).join(' ') : null;
        await this.runTurn(text);
      }
    } finally {
      this.draining = false;
    }
  }

  private toolDefs() { return (this.flow?.tools ?? []).map((t) => ({ name: t.name, description: t.description, parameters: toolParameters(t.schema) })); }

  /** Queues something for the model to tell the caller. Spoken after a short pause so several updates arrive together. */
  private addNote(note: string): void {
    if (this.ending || this.closed) return;
    this.notes.push(note);
    if (this.notesTimer) return;
    this.notesTimer = setTimeout(() => {
      this.notesTimer = null;
      if (!this.draining && !this.ending && !this.closed) void this.drain();
    }, config.voiceAgent.noteDelayMs);
  }

  /** Demo line: continue as a sandbox restaurant or organization. Replaces the instructions and tools, keeps the conversation. */
  private async switchRole(role: 'restaurant' | 'organization'): Promise<void> {
    if (this.claims.flow !== 'demo_router') throw new AppError(409, 'ROLE_ALREADY_SET', 'The role has already been chosen on this call.');
    const acct = await sandboxAccount(role);
    if (!acct) throw new AppError(503, 'NO_SANDBOX', 'The demo is not available right now.');
    const next: RelayClaims = { ...this.claims, flow: role === 'restaurant' ? 'restaurant_intake' : 'org_claim', accountType: role, accountId: acct.id };
    const flow = await this.deps.loadFlow(next, { demo: true });
    await getDb().prepare('UPDATE rescuerelay_voice_calls SET party_type = ?, restaurant_id = ?, organization_id = ?, party_name = ?, account_type = ?, account_id = ? WHERE id = ?')
      .run(role, role === 'restaurant' ? acct.id : null, role === 'organization' ? acct.id : null, acct.name, role, acct.id, this.claims.callId);
    this.claims = next;
    this.flow = flow;
    this.messages[0] = { role: 'system', content: flow.systemPrompt };
    if (flow.autoStart) this.addNote(flow.autoStart);
    vlog('role.chosen', { callSid: this.claims.cs, role });
  }

  private watchDonation(donationId: number): void {
    if (this.watching === null) eventBus.on('event', this.onEvent);
    this.watching = donationId;
  }

  private async runTurn(userText: string | null): Promise<void> {
    if (this.turns >= config.voiceAgent.maxTurns) {
      await this.hangUp('We have been talking for a while, so I need to end the call. Thank you for calling RescueRelay. Goodbye.', { summary: 'Call reached the maximum number of turns.' });
      return;
    }
    this.turns++;
    this.turnSpoke = false;
    this.turnTranscript = '';
    const startedAt = Date.now();
    for (const n of this.notes.splice(0)) this.messages.push({ role: 'system', content: `UPDATE to pass on to the caller briefly, in your own words: ${n}` });
    if (userText !== null) this.messages.push({ role: 'user', content: userText });
    const abort = new AbortController();
    this.active = abort;
    let failures = 0;
    try {
      for (let round = 0; round <= config.voiceAgent.maxToolRounds; round++) {
        let result: { text: string; calls: ToolCall[] | null; leaked: boolean };
        try {
          result = await this.modelRound(abort.signal, () => vlog('first_token', { callSid: this.claims.cs, turn: this.turns, ms: Date.now() - startedAt }));
        } catch (e) {
          if (abort.signal.aborted) break;
          failures++;
          vlog('llm.error', { callSid: this.claims.cs, attempt: failures, message: (e as Error).message });
          if (failures === 1) { this.say('Sorry, I had a hiccup. One moment.'); this.turnTranscript += 'Sorry, I had a hiccup. One moment.'; round--; continue; }
          await this.hangUp("I'm sorry, I'm having trouble right now. Please try your call again in a few minutes. Goodbye.", { failure: 'The AI assistant was unavailable.' });
          return;
        }
        this.turnTranscript += result.text;
        if (abort.signal.aborted) {
          // Superseded or interrupted: keep what was spoken, truncated to what the caller heard when we know it.
          const said = this.heard ?? result.text;
          this.heard = null;
          if (said.trim() && !result.calls) { this.messages.push({ role: 'assistant', content: said.trim() }); this.lastAssistant = this.messages.length - 1; }
          break;
        }
        if (!result.calls) {
          if (result.text) { this.messages.push({ role: 'assistant', content: result.text }); this.lastAssistant = this.messages.length - 1; }
          // The model typed the hang-up function into its reply instead of calling it: honor the intent.
          if (result.leaked && this.endRequested === null) { vlog('end_call.leaked', { callSid: this.claims.cs }); this.endRequested = 'The conversation finished.'; }
          break;
        }
        // The model asked for tools. Record the request, run them (always to completion), record the results.
        this.messages.push({ role: 'assistant', content: result.text || null, toolCalls: result.calls });
        this.lastAssistant = -1;
        for (const call of result.calls) this.messages.push({ role: 'tool', toolCallId: call.id, content: await this.runTool(call) });
        if (this.endRequested !== null) break;
        if (abort.signal.aborted) break;
        if (round === config.voiceAgent.maxToolRounds) {
          vlog('tool.rounds_exceeded', { callSid: this.claims.cs });
          this.say('Sorry, I got stuck on that. Could you say it again?');
        }
      }
    } finally {
      if (this.active === abort) { this.active = null; this.heard = null; }
    }
    if (this.endRequested !== null) {
      // Some models end the call without saying anything. Never hang up in silence.
      const goodbye = this.turnTranscript.trim() ? undefined : 'Thank you for calling RescueRelay. Goodbye.';
      await this.hangUp(goodbye, { summary: this.endRequested, alsoSpoken: this.turnTranscript });
      return;
    }
    if (abort.signal.aborted) return;
    // Backstop: a goodbye with no hang-up call. Wait for the caller; if they stay quiet, end the call (no "are you still there?").
    if (endsWithFarewell(this.turnTranscript)) this.armFarewell(this.turnTranscript);
    else this.armSilence(this.turnTranscript);
  }

  /**
   * One model call. Streams text to the caller as it arrives, holding back one piece so the last one can carry `last: true`.
   * Text passes through a filter that removes function names the model typed instead of calling (see textFilter.ts).
   */
  private async modelRound(signal: AbortSignal, onFirstToken: () => void): Promise<{ text: string; calls: ToolCall[] | null; leaked: boolean }> {
    let held = '';
    let sent = '';
    let calls: ToolCall[] | null = null;
    let first = true;
    const filter = new LeakFilter();
    const send = (token: string, last: boolean) => { if (this.open) this.ws.send(textMessage(token, last)); };
    const release = (chunk: string) => {
      if (!chunk) return;
      if (held) { send(held, false); sent += held; }
      held = chunk;
      this.turnSpoke = true;
    };
    const result = () => ({ text: sent, calls, leaked: filter.leaked });
    try {
      for await (const ev of this.deps.llm.stream({ messages: this.messages, tools: this.toolDefs(), signal, maxTokens: 300 })) {
        if (signal.aborted) break;
        if (ev.type === 'text') {
          if (first) { first = false; onFirstToken(); }
          release(filter.push(ev.delta));
        } else calls = ev.calls;
      }
      if (!signal.aborted) release(filter.end());
    } catch (e) {
      if (signal.aborted) return { ...result(), calls: null };
      release(filter.end());
      if (sent || held) { send(held, true); sent += held; held = ''; return { ...result(), calls: null }; } // partial reply: close it, do not repeat it
      throw e;
    }
    if (signal.aborted) return { ...result(), calls: null };
    if (held) { send(held, true); sent += held; held = ''; }
    return result();
  }

  private async runTool(call: ToolCall): Promise<string> {
    const tool = (this.flow?.tools ?? []).find((t) => t.name === call.name) as unknown as ToolSpec | undefined;
    if (!tool) return JSON.stringify({ error: `Unknown tool "${call.name}".` });
    let args: unknown;
    try { args = JSON.parse(call.arguments || '{}'); } catch { return JSON.stringify({ error: 'The arguments were not valid JSON.' }); }
    const parsed = tool.schema.safeParse(args);
    if (!parsed.success) return JSON.stringify({ error: 'Invalid arguments.', problems: parsed.error.issues.map((i) => `${i.path.join('.') || 'arguments'}: ${i.message}`) });
    const ctx: ToolContext = {
      claims: this.claims, callerPhone: this.callerPhone,
      requestEnd: (summary) => { this.endRequested = summary; },
      watchDonation: (id) => this.watchDonation(id),
      notify: (note) => this.addNote(note),
      switchRole: (role) => this.switchRole(role),
    };
    const filler = setTimeout(() => { if (!this.turnSpoke) this.say('One moment.'); }, config.voiceAgent.fillerMs);
    const started = Date.now();
    try {
      const out = await tool.run(parsed.data, ctx);
      vlog('tool', { callSid: this.claims.cs, name: tool.name, ms: Date.now() - started });
      return JSON.stringify(out ?? { ok: true });
    } catch (e) {
      vlog('tool.error', { callSid: this.claims.cs, name: tool.name, message: (e as Error).message });
      if (e instanceof AppError) return JSON.stringify({ error: e.message, code: e.code, details: e.details ?? null });
      return JSON.stringify({ error: 'That did not work. Tell the caller you could not do it right now.' });
    } finally {
      clearTimeout(filler);
    }
  }

  // ---------------------------------------------------------------- silence

  private clearSilence(): void { if (this.silenceTimer) { clearTimeout(this.silenceTimer); this.silenceTimer = null; } }

  /** Waits for the agent's speech to finish plus the silence allowance, then prompts, then hangs up. */
  private armSilence(spoken: string): void {
    this.clearSilence();
    if (this.ending || this.closed) return;
    const allowance = (this.silenceStage === 0 ? config.voiceAgent.silenceSeconds : config.voiceAgent.silenceGraceSeconds) * 1000;
    this.silenceTimer = setTimeout(() => { void this.onSilence(); }, this.speakMs(spoken) + allowance);
  }

  private armFarewell(spoken: string): void {
    this.clearSilence();
    if (this.ending || this.closed) return;
    this.silenceTimer = setTimeout(() => { void this.hangUp(undefined, { summary: 'The conversation finished with a goodbye.' }); }, this.speakMs(spoken) + config.voiceAgent.farewellMs);
  }

  private async onSilence(): Promise<void> {
    if (this.ending || this.closed) return;
    if (this.silenceStage === 0) {
      this.silenceStage = 1;
      this.say('Are you still there?');
      this.armSilence('Are you still there?');
      return;
    }
    await this.hangUp("I haven't heard anything, so I'll end the call. Thanks for calling RescueRelay. Goodbye.", { summary: 'The caller went silent and the call was ended.' });
  }

  // ---------------------------------------------------------------- closing

  private async onClose(): Promise<void> {
    this.closed = true;
    eventBus.off('event', this.onEvent);
    if (this.notesTimer) clearTimeout(this.notesTimer);
    this.active?.abort();
    for (const w of this.closeWaiters.splice(0)) w();
    await this.finalize('completed', {});
  }

  /** Closes the call record exactly once, whatever way the call ended. */
  private async finalize(status: 'completed' | 'failed', o: { summary?: string; failure?: string }): Promise<void> {
    if (this.finalized) return;
    this.finalized = true;
    for (const t of [this.setupTimer, this.maxTimer, this.silenceTimer, this.notesTimer]) if (t) clearTimeout(t);
    eventBus.off('event', this.onEvent);
    try {
      const row = await getDb().prepare('SELECT status FROM rescuerelay_voice_calls WHERE id = ?').get(this.claims.callId);
      if (row && !TERMINAL.includes(row.status)) {
        await updateCall(this.claims.callId, {
          status, summary: o.summary ?? (row.status === 'initiated' ? 'Call ended before the assistant started.' : undefined), failureReason: o.failure,
        }, { type: status === 'failed' ? 'relay.failed' : 'relay.closed' });
      }
      vlog('closed', { callSid: this.claims.cs, callId: this.claims.callId, status, turns: this.turns });
    } catch (e) {
      vlog('finalize.error', { callSid: this.claims.cs, message: (e as Error).message });
    }
    try { await this.flow?.onClose?.({ callId: this.claims.callId, callSid: this.claims.cs }); } catch (e) { vlog('onclose.error', { callSid: this.claims.cs, message: (e as Error).message }); }
  }
}
