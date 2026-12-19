# Voice integration

The baseline ships `MockVoiceService`. Nothing imports Twilio or any AI provider. This document describes the seam where a real implementation goes.

## Voice Service interface

`server/voice/VoiceService.ts`:

```ts
interface VoiceService {
  readonly provider: string;
  readonly simulated: boolean;
  requestOutboundCall(req: OutboundCallRequest): Promise<OutboundCallResult>;
  cancelCall(callId: number): Promise<void>;
}
```

`requestOutboundCall` receives the server-resolved organization name and phone number (never sent to browsers), and returns the RescueRelay `callId` it created in `voice_calls`. `getVoiceService()` / `setVoiceService()` in `server/voice/index.ts` choose the implementation.

Inbound events do not go through this interface. They arrive over HTTP at `/api/voice/*` (see [API_CONTRACT.md](API_CONTRACT.md)).

## Call flows

**Restaurant calls in**
1. Provider webhook -> your handler -> `POST /api/voice/incoming-call` (`eventId` = provider event or call SID + type).
2. The agent collects structured donation fields. Anything the caller cannot give must be sent as unknown (`storageMethod: "unknown"`, `allergenStatus: "unknown"`, `preparedAt: null`). Never infer values.
3. `POST /api/voice/donations` with the structured donation. This creates the donation and runs matching. Donations with missing safety-relevant info are held for review.
4. `POST /api/voice/calls/:id/conversation-completed` with a summary.

**Calling organizations**
1. `GET /api/voice/donations/:id/eligible-organizations` returns ranked organizations.
2. For each: `POST /api/voice/calls/outbound` (the server checks eligibility, consent and verification, looks up the number, and calls `VoiceService.requestOutboundCall`).
3. Provider status callbacks -> `POST /api/voice/calls/:id/status` (`ringing`, `in_progress`, `no_answer`, `failed`).
4. The agent's result -> `POST /api/voice/responses` (`accepted`, `partial`, `declined`, `callback_requested`). Accepting reserves quantity atomically. If another organization took the food first, the server returns 409 `INSUFFICIENT_AVAILABLE` with the remaining `available` so the agent can offer less.
5. `POST /api/voice/calls/:id/summary` with the call summary. Transcripts are not required.
6. After the restaurant confirms: `POST /api/voice/pickups/confirm`. Cancellations: `POST /api/voice/pickups/cancel`.

## Replacing MockVoiceService with Twilio

1. `npm i twilio` and add `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_PHONE_NUMBER` to your environment (never commit them). `.env.example` already lists the names.
2. Create `server/voice/TwilioVoiceService.ts` implementing `VoiceService`:
   - `requestOutboundCall`: create the `voice_calls` row with `createCall({ ..., simulated: false, provider: 'twilio' })`, then `client.calls.create({ to: req.toNumber, from, url: <TwiML or media-stream URL>, statusCallback })`. Store the Twilio Call SID as `externalCallId`. Use `req.requestId` as an idempotency key in your own metadata.
   - `cancelCall`: update the Twilio call to `completed`.
3. In `server/index.ts` call `setVoiceService(new TwilioVoiceService(...))`.
4. Add webhook routes (new file, for example `routes/twilioWebhooks.ts`) that **validate the Twilio signature**, translate provider callbacks into the `/api/voice` operations above (calling `voiceOps` functions directly or over HTTP), and derive `eventId` from the Twilio CallSid plus status/sequence so retries are idempotent.
5. Set `VOICE_API_TOKEN` and keep `/api/voice` off the public internet except for the webhook adapter. Disable `/api/simulator` (automatic in production).
6. The voice agent must never write to the database directly. Add new capabilities as `voiceOps` functions with `eventId` idempotency.
7. Obtain legal review for call consent, recording and retention. `organizations.auto_call_consent` is the gate for outbound calls and is enforced server-side. Add opt-out handling and quiet hours as needed.
8. Replace `is_simulated` labelling only where the provider is real. The UI shows a "Simulated" badge from that flag.

## What the mock does

`MockVoiceService.requestOutboundCall` creates a simulated call record. The Voice simulator page (or `SimulationDriver` in automatic mode) then plays the provider and agent by calling the same `/api/voice` routes with fresh event IDs. Automatic outcomes come from each organization's seeded `sim_behavior` (`accept`, `decline_transport`, `no_answer`, and so on), which is demo configuration only.
