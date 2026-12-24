# Voice integration
RescueRelay answers one shared Twilio number with an OpenAI agent over Twilio Conversation Relay. This document describes how a call moves through the code. For a manual test list see [docs/VOICE_TESTING.md](docs/VOICE_TESTING.md).

## How a call is handled
1. **Webhook.** Twilio posts to `POST /twilio/voice` (`server/routes/twilioWebhooks.ts`). The request must carry a valid `X-Twilio-Signature` for `PUBLIC_BASE_URL`, otherwise it gets 403 before any work is done.
2. **Who is calling.** `identifyCaller` (`accountService.ts`) looks the caller's number up in `account_phones`. The result is a restaurant, an organization, an account that is not approved yet, or unknown. Unknown callers get a polite refusal, or on the demo line (`DEMO_PUBLIC_MODE=true`) a sandbox account of their choice. Caller ID can be spoofed, so nothing private is read aloud on the strength of the number alone.
3. **TwiML.** The webhook answers with `<Connect><ConversationRelay>`: Twilio speaks the greeting, handles speech to text, text to speech and interruptions, and opens a WebSocket to `/twilio/relay?token=...`. The token is signed (HMAC, two minutes) and carries the call id, flow and account id.
4. **WebSocket.** `RelayServer.ts` verifies the token on upgrade, then `CallSession.ts` runs the conversation: it streams the caller's words to the model, speaks the reply, runs tools, handles interruptions, silence, call length and hang-up.
5. **Tools.** The model can only call the functions of the flow (`server/voice/agent/*Tools.ts`). No tool takes an id, phone number or URL from the model. Ids come from the signed token, the caller's number from Twilio. Every write goes through `voiceOps` with an idempotent `eventId`, the same code path the web app and the simulator use.

## Four flows
| Flow | Who | What happens |
|---|---|---|
| `restaurant_intake` | A registered restaurant calls | The agent collects food, quantity, storage, allergens and the latest pickup time, writes a summary itself, reads it back, and only after the caller says yes registers the donation. It then relays updates (which organizations were contacted, who accepted) while the caller stays on the line. |
| `org_claim` | A registered organization calls | `list_options` returns open donations inside the organization's own radius: restaurant name, rounded distance, food, amount, window. `begin_claim` holds the food, `confirm_claim` reserves it. Only then does the result contain the street address, the person to ask for and the confirmation code. |
| `org_outbound` | The system calls an organization | After a donation is registered (and approved, if it was held for review) the orchestrator calls matched organizations that asked to be called, closest first. The agent states the offer from server data and records accept, partial, decline or call back. A call that ends without an answer counts as no answer and the next organization is tried. |
| `demo_router` | Unregistered caller on the demo line | Asks restaurant or organization, then continues as a sandbox account. Sandbox data is deleted after 24 hours. |

## Outbound calls
`OUTBOUND_MODE` decides what the orchestrator (`voice/agent/orchestrator.ts`) does:
- `simulated` (default): organizations answer from their seeded behavior and the agent tells the restaurant that replies are simulated. Nothing is dialled.
- `live`: `TwilioVoiceService` places real calls. It refuses any number that is not in `OUTBOUND_ALLOWLIST`, and stops at `VOICE_OUTBOUND_PER_DAY` calls (default 30). Twilio fetches `POST /twilio/voice/outbound?callId=N` when the organization answers, and reports progress to `POST /twilio/status`. Both check the signature, and the outbound webhook also checks that the CallSid belongs to the call row. Status updates are idempotent and are ignored once the match has an answer.

Matching already enforces what an organization asked for: it is only called if it consented to automated calls and the restaurant is inside its radius.

## Limits and safety
| Limit | Setting |
|---|---|
| Calls per caller per hour / all callers per day | `VOICE_CALLS_PER_CALLER_HOUR` (5) / `VOICE_CALLS_PER_DAY` (100), kept in the database |
| Outbound calls per day | `VOICE_OUTBOUND_PER_DAY` (30) |
| Call length, turns, silence | `VOICE_MAX_CALL_SECONDS` (360), `VOICE_MAX_TURNS` (40), `VOICE_SILENCE_SECONDS` (8) |
| Logs | Phone numbers are masked, tokens and transcripts are never written (`voice/log.ts`) |

The agent never says food is safe, never guesses missing information and never reads an address before a reservation. Details and tests: [SECURITY.md](SECURITY.md).

## The older HTTP operations
`/api/voice/*` (see [API_CONTRACT.md](API_CONTRACT.md)) is the operations API the simulator and any external agent use. It needs `VOICE_API_TOKEN` in production. The Twilio agent calls the same `voiceOps` functions directly instead of over HTTP.

## Provider boundary
`server/voice/VoiceService.ts` defines `requestOutboundCall` and `cancelCall`. `MockVoiceService` creates a simulated call row. `TwilioVoiceService` creates the row, then `calls.create` with the webhook and status URLs, and stores the CallSid. `server/index.ts` installs it when `OUTBOUND_MODE=live` and Twilio is configured.

