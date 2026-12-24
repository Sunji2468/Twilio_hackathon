import { z } from 'zod';

/**
 * Conversation Relay WebSocket messages (https://www.twilio.com/docs/voice/conversationrelay/websocket-messages).
 * Everything received from Twilio is validated here. Unknown message types and malformed messages are ignored by
 * the caller, never allowed to crash a call.
 */
export const SetupMessage = z.object({
  type: z.literal('setup'),
  sessionId: z.string().optional(),
  callSid: z.string().min(1),
  accountSid: z.string().optional(),
  parentCallSid: z.string().optional(),
  from: z.string().optional(),
  to: z.string().optional(),
  direction: z.string().optional(),
  callType: z.string().optional(),
  callStatus: z.string().optional(),
  connectionType: z.string().optional(),
  customParameters: z.record(z.string(), z.string()).optional(),
}).loose();

export const PromptMessage = z.object({
  type: z.literal('prompt'),
  voicePrompt: z.string(),
  lang: z.string().optional(),
  /** false for partial transcripts, true once the caller has finished speaking. Absent is treated as true. */
  last: z.boolean().optional(),
}).loose();

export const InterruptMessage = z.object({
  type: z.literal('interrupt'),
  utteranceUntilInterrupt: z.string().optional(),
  durationUntilInterruptMs: z.number().optional(),
}).loose();

export const DtmfMessage = z.object({ type: z.literal('dtmf'), digit: z.string() }).loose();
export const ErrorMessage = z.object({ type: z.literal('error'), description: z.string().optional() }).loose();
export const InfoMessage = z.object({ type: z.literal('info') }).loose();

export const IncomingMessage = z.discriminatedUnion('type', [SetupMessage, PromptMessage, InterruptMessage, DtmfMessage, ErrorMessage, InfoMessage]);
export type IncomingMessage = z.infer<typeof IncomingMessage>;
export type SetupMessage = z.infer<typeof SetupMessage>;

/** Parses one WebSocket frame. Returns null for anything that is not a valid, known message. */
export function parseIncoming(raw: string): IncomingMessage | null {
  let json: unknown;
  try { json = JSON.parse(raw); } catch { return null; }
  const r = IncomingMessage.safeParse(json);
  return r.success ? r.data : null;
}

/** Text to be spoken. Tokens must not be trimmed: they carry their own spaces. */
export const textMessage = (token: string, last: boolean, opts: { interruptible?: boolean; preemptible?: boolean } = {}) =>
  JSON.stringify({ type: 'text', token, last, ...opts });

/** Ends the Conversation Relay session and hands the call back to Twilio (the call then ends). */
export const endMessage = (handoffData?: Record<string, unknown>) =>
  JSON.stringify(handoffData ? { type: 'end', handoffData: JSON.stringify(handoffData) } : { type: 'end' });
