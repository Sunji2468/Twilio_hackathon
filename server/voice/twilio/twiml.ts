import twilio from 'twilio';
import { config } from '../../config';

/** `https://host` becomes `wss://host`; `http://localhost:3001` becomes `ws://localhost:3001`. */
export const toWebSocketUrl = (httpUrl: string): string => httpUrl.replace(/^http/i, 'ws');

export interface RelayTwimlOptions {
  /** Full wss:// URL of the relay endpoint, including the signed token. */
  wsUrl: string;
  /** Spoken by Twilio right away, before the WebSocket is even open. */
  greeting: string;
  /** Custom parameters delivered to the WebSocket in the `setup` message. */
  parameters?: Record<string, string>;
}

/** Hands the call to Conversation Relay (speech to text, text to speech, interruption handling). */
export function relayTwiml(o: RelayTwimlOptions): string {
  const v = config.voiceAgent;
  const vr = new twilio.twiml.VoiceResponse();
  const relay = vr.connect().conversationRelay({
    url: o.wsUrl,
    welcomeGreeting: o.greeting,
    language: v.language,
    interruptible: 'speech',
    dtmfDetection: false,
    ...(v.ttsProvider ? { ttsProvider: v.ttsProvider as 'Google' } : {}),
    ...(v.voice ? { voice: v.voice } : {}),
    ...(v.transcriptionProvider ? { transcriptionProvider: v.transcriptionProvider as 'Google' } : {}),
    ...(v.speechModel ? { speechModel: v.speechModel } : {}),
  });
  for (const [name, value] of Object.entries(o.parameters ?? {})) relay.parameter({ name, value });
  return vr.toString();
}

/** Speaks a short message and hangs up. Used for refusals before any WebSocket or model cost is incurred. */
export function sayAndHangup(message: string): string {
  const vr = new twilio.twiml.VoiceResponse();
  vr.say({ language: 'en-US' }, message);
  vr.hangup();
  return vr.toString();
}
