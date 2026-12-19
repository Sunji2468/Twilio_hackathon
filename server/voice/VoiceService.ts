/**
 * Voice provider boundary. The application never talks to a telephony vendor directly.
 * MockVoiceService implements this today; a TwilioVoiceService can replace it later
 * (see VOICE_INTEGRATION.md). Inbound events (calls, status callbacks, agent results) arrive
 * through the HTTP operations in routes/voice.ts, not through this interface.
 */
export interface OutboundCallRequest {
  donationId: number;
  organizationId: number;
  /** Organization display name, resolved server-side. */
  organizationName: string;
  /** Supplied to the provider server-side only. Never returned to browsers. */
  toNumber: string;
  /** Opaque idempotency token so provider retries cannot place duplicate calls. */
  requestId: string;
}
export interface OutboundCallResult {
  /** RescueRelay voice_calls.id created for this call. */
  callId: number;
  externalCallId: string | null;
  simulated: boolean;
}

export interface VoiceService {
  readonly provider: string;
  readonly simulated: boolean;
  requestOutboundCall(req: OutboundCallRequest): Promise<OutboundCallResult>;
  /** Ask the provider to hang up an in-flight call. */
  cancelCall(callId: number): Promise<void>;
}
