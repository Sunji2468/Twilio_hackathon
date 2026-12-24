import type { WebSocket } from 'ws';
import { config } from '../../config';
import { getDb } from '../../db/connection';
import { updateCall } from '../../services/callService';
import { vlog } from '../log';
import { endMessage, parseIncoming, textMessage, type SetupMessage } from '../twilio/relayProtocol';
import type { RelayClaims } from '../twilio/signature';

/** The subset of a WebSocket the session needs, so tests can drive it without a network. */
export type SessionSocket = Pick<WebSocket, 'send' | 'close' | 'on' | 'readyState'>;

/**
 * One phone call over Conversation Relay.
 *
 * Phase 3 skeleton: connects the call, checks it belongs to the signed token, records its lifecycle, enforces the
 * maximum call length, and echoes what the caller said. The AI conversation is attached in the next phase.
 */
export class CallSession {
  private finalized = false;
  private ended = false;
  private setupTimer: NodeJS.Timeout | null = null;
  private maxTimer: NodeJS.Timeout | null = null;
  private turns = 0;

  constructor(private ws: SessionSocket, readonly claims: RelayClaims, private setupDeadlineMs = 5000) {}

  start(): void {
    this.ws.on('message', (data: unknown) => { void this.onMessage(String(data)); });
    this.ws.on('close', () => { void this.finalize('Caller or Twilio closed the connection'); });
    this.ws.on('error', (e: Error) => { vlog('ws.error', { callSid: this.claims.cs, message: e.message }); });
    this.setupTimer = setTimeout(() => { vlog('setup.timeout', { callSid: this.claims.cs }); this.ws.close(1008, 'setup expected'); }, this.setupDeadlineMs);
    this.maxTimer = setTimeout(() => { void this.hangUp('I need to end this call now because it has reached its time limit. Thank you for calling RescueRelay. Goodbye.'); }, config.voiceAgent.maxCallSeconds * 1000);
  }

  /** Speaks text to the caller. */
  say(text: string, last = true): void {
    if (!this.ended) this.ws.send(textMessage(text, last));
  }

  /** Says goodbye and ends the call. */
  async hangUp(goodbye?: string): Promise<void> {
    if (this.ended) return;
    if (goodbye) this.say(goodbye);
    this.ended = true;
    this.ws.send(endMessage());
  }

  private async onMessage(raw: string): Promise<void> {
    const msg = parseIncoming(raw);
    if (!msg) return; // unknown or malformed frames are ignored
    try {
      switch (msg.type) {
        case 'setup': return await this.onSetup(msg);
        case 'prompt': return this.onPrompt(msg.voicePrompt, msg.last !== false);
        case 'interrupt': return void vlog('interrupt', { callSid: this.claims.cs });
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
    await updateCall(this.claims.callId, { status: 'in_progress' }, { type: 'relay.setup' });
    vlog('setup', { callSid: m.callSid, flow: this.claims.flow, callId: this.claims.callId, from: m.from });
  }

  private onPrompt(text: string, last: boolean): void {
    if (!last || !text.trim()) return;
    this.turns++;
    vlog('prompt', { callSid: this.claims.cs, turn: this.turns, chars: text.length });
    this.say(`I heard you say: ${text.trim()}. The full assistant is not connected yet.`);
  }

  /** Closes the call record exactly once, whatever way the call ended. */
  private async finalize(reason: string): Promise<void> {
    if (this.finalized) return;
    this.finalized = true;
    this.ended = true;
    if (this.setupTimer) clearTimeout(this.setupTimer);
    if (this.maxTimer) clearTimeout(this.maxTimer);
    try {
      const row = await getDb().prepare('SELECT status FROM rescuerelay_voice_calls WHERE id = ?').get(this.claims.callId);
      if (row && !['completed', 'failed', 'declined', 'no_answer', 'callback_requested'].includes(row.status)) {
        await updateCall(this.claims.callId, { status: 'completed', summary: row.status === 'initiated' ? 'Call ended before the assistant started.' : undefined }, { type: 'relay.closed' });
      }
      vlog('closed', { callSid: this.claims.cs, callId: this.claims.callId, reason, turns: this.turns });
    } catch (e) {
      vlog('finalize.error', { callSid: this.claims.cs, message: (e as Error).message });
    }
  }
}
