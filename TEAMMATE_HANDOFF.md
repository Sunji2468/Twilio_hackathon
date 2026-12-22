# Teammate handoff: Twilio, the LLM voice agent, SMS and deployment

RescueRelay's matching, reservations, pickups, live GPS tracking, routing and dashboards are complete and running in simulation mode. Your work is the real-world edges: phone calls (Twilio), the conversational agent (LLM), SMS for pickup links, and deployment.

This document lists the exact backend operations you will call. They already exist, and their schemas are the zod schemas in `server/schemas.ts` and the routes in `server/routes/`. Every example payload below was produced by a real run of `npm run demo:run` against a local server. The full request and response log, with pickup tokens redacted, is in [docs/handoff/demo-transcript.json](docs/handoff/demo-transcript.json).

Related documents:
- [API_CONTRACT.md](API_CONTRACT.md): all endpoints.
- [VOICE_INTEGRATION.md](VOICE_INTEGRATION.md): the `VoiceService` seam.
- [SECURITY.md](SECURITY.md): what is demo-grade and what production needs.
- [GOOGLE_MAPS_SETUP.md](GOOGLE_MAPS_SETUP.md): keys for maps and routes.
- [DEMO_GUIDE.md](DEMO_GUIDE.md): the 3-minute demo.

## 1. Your responsibilities

| Area | What to build | Where it plugs in |
|---|---|---|
| Twilio voice | `TwilioVoiceService implements VoiceService` (outbound calls), plus a webhook adapter for inbound calls and status callbacks that validates Twilio signatures | `server/voice/`, a new `server/routes/twilioWebhooks.ts`, `setVoiceService()` in `server/index.ts` |
| LLM voice agent | The conversation for restaurant intake and for organization offers. It turns speech into the structured payloads below and calls the voice operations as tools | Calls `/api/voice/*` over HTTP, or the `voiceOps` functions in-process, never the database |
| SMS | Deliver the collector pickup link from `POST /api/voice/pickups/link` to the collector's phone, with consent | New code. Today the API returns `delivery: "not_sent"` |
| Real authentication | Replace the demo user switcher (`X-Demo-User`) before any public use | `server/http.ts` (`demoUser`), see [SECURITY.md](SECURITY.md) |
| Deployment | HTTPS hosting, environment variables, persistent SQLite storage and backups, one server instance | Section 6 |
| Legal and consent | Call and recording consent, SMS consent and opt-out (STOP), quiet hours, retention | Before any real call or text |

Do not change the domain rules. Matching eligibility, reservation atomicity, the confirmation-code handover and "only confirmed handovers count as rescued" are tested in `tests/` and are what make the numbers trustworthy.

## 2. Conventions for every voice operation

- **Base path** `/api/voice`. JSON in, JSON out.
- **Service authentication:** `Authorization: Bearer <VOICE_API_TOKEN>`.
  - Without a token the routes are open, which is allowed only outside production.
  - In production (`NODE_ENV=production`) a missing token makes every voice route return `503 VOICE_API_DISABLED`.
  - A wrong token returns `401 UNAUTHORIZED`. The comparison is constant-time.
- **Idempotency:** every mutating call needs an `eventId` (8 to 100 characters).
  - Replaying the same `eventId` returns the original result with `"duplicate": true` and changes nothing.
  - Reusing an `eventId` for a different operation returns `409 EVENT_ID_REUSED`.
  - Derive event IDs from Twilio identifiers so retries collapse, for example `${CallSid}:status:${CallStatus}:${SequenceNumber}` or `${CallSid}:tool:${toolCallId}`.
- **Errors:** `{ "error": { "code": "…", "message": "…", "details": … } }`. Validation failures are `400 VALIDATION_ERROR` with `details: [{ path, message }]`.
- **`simulated`:** send `simulated: false` for real Twilio calls. The flag drives the "Simulated" badges, and the selective demo reset only removes simulated records.
- **Never infer food facts.** If the caller doesn't know something, send it as unknown: `storageMethod: "unknown"`, `allergenStatus: "unknown"`, `preparedAt: null`. Missing safety information sends the donation to manual review automatically (`status: "needs_review"`).
- **Times** are ISO 8601 with an offset. Most of the app runs on the **demo clock** (`GET /api/clock`). Live GPS tracking uses real wall-clock time.

## 3. Operations

### 3.1 Identify the restaurant caller: `POST /api/voice/incoming-call`
The restaurant is matched by the last 10 digits of `callerNumber`, or you can pass `restaurantId` explicitly.

```json
// request
{ "eventId": "demo-inbound-…-1", "callerNumber": "(704) 555-0111", "simulated": true }
// 201
{ "duplicate": false, "callId": 1, "restaurantId": 1, "restaurantName": "Maple Street Kitchen" }
```
Optional fields: `restaurantId`, `externalCallId` (store the Twilio `CallSid` here). An unknown number returns `restaurantId: null` and `restaurantName: null`. The agent should then ask which restaurant is calling, or hand off to a person. Never create restaurants from a call.

### 3.2 Create a donation: `POST /api/voice/donations`
This creates the donation and runs matching immediately.

```json
// request
{ "eventId": "demo-donation-…-2", "callId": 1, "simulated": true,
  "donation": {
    "restaurantId": 1, "contactName": "Dana Whitfield", "contactPhone": "(704) 555-0111",
    "pickupAddress": "412 Maple St, Charlotte, NC (fictional)", "pickupDeadline": "<ISO, in the future>",
    "items": [
      { "name": "Roasted chicken with rice", "category": "prepared_meals", "quantity": 30, "unit": "meals", "servings": 30,
        "packaging": "trays", "preparedAt": "<ISO or null>", "storageMethod": "hot_held",
        "handlingHistory": "Held hot since service", "allergenStatus": "listed", "allergens": ["milk"] },
      { "name": "Vegetable stew", "category": "prepared_meals", "quantity": 15, "unit": "meals", "servings": 15,
        "packaging": "containers", "preparedAt": null, "storageMethod": "hot_held", "allergenStatus": "none", "allergens": [] }
    ],
    "pickupInstructions": "Use the rear kitchen door. Ask for the closing manager.", "specialHandling": null, "notes": null } }
// 201
{ "duplicate": false, "donationId": 18, "ref": "RR-1018", "status": "awaiting_match",
  "quantities": { "offered": 45, "reserved": 0, "confirmed": 0, "collected": 0, "available": 45, "remaining": 45 },
  "pickupDeadline": "…", "simulated": true, "unmatchedReason": null, "reviewReasons": [],
  "organizations": [ { "organizationId": 3, "name": "Westside Community Kitchen", "eligible": true, "callStatus": "not_called", "acceptedQuantity": null }, … ] }
```

**Enumerations** (defined in `shared/domain.ts`):
- `category`: `prepared_meals, produce, bakery, dairy, meat_protein, packaged_goods, beverages, desserts, other`.
- `unit`: `meals, servings, portions, lbs, kg, trays, boxes, items`.
- `packaging`: `trays, bags, boxes, containers, bulk, unknown`.
- `storageMethod`: `hot_held, refrigerated, frozen, room_temperature, unknown`.
- `allergenStatus`: `listed` (then `allergens` is required), `none` or `unknown`.

**Statuses after creation:** `awaiting_match`, `needs_review` (see `reviewReasons`) or `unmatched` (see `unmatchedReason`).

**Errors:** `400 DEADLINE_PASSED`, `400 VALIDATION_ERROR`.

Then close the restaurant conversation:
```json
// POST /api/voice/calls/1/conversation-completed
{ "eventId": "demo-conv-…-3", "summary": "45 hot meals, pickup by midnight." }
// 200
{ "duplicate": false, "callId": 1, "status": "completed" }
```

### 3.3 Retrieve eligible organizations: `GET /api/voice/donations/:id/eligible-organizations`
```json
{ "organizations": [
  { "organizationId": 3, "name": "Westside Community Kitchen", "orgType": "community_kitchen", "rank": 1, "score": 77, "distanceMiles": 2.1,
    "estimatedArrival": "…", "callStatus": "not_called",
    "explanation": "This organization is approximately 2.1 miles away (straight-line, simulated), accepts the listed food categories, has capacity for up to 40 units, is currently open. …",
    "distanceNote": "Straight-line estimate, not driving distance" }, … ] }
```
The list contains only eligible organizations, in rank order, with no phone numbers. Call them in rank order and skip any whose `callStatus` is not `not_called`. The agent can read `explanation` aloud but must not present it as a food-safety approval.

### 3.4 Request an outbound call: `POST /api/voice/calls/outbound`
```json
// request
{ "eventId": "demo-out-…-4", "donationId": 18, "organizationId": 3 }
// 201
{ "duplicate": false, "callId": 2, "simulated": true }
```
The server checks four things before placing the call:
- the organization is eligible;
- the donation is still open;
- no call to that organization is in progress;
- the organization is verified and consented to automated calls.

It then looks up the phone number server-side and calls `getVoiceService().requestOutboundCall({ donationId, organizationId, organizationName, toNumber, requestId })`. Your `TwilioVoiceService` places the call there (`client.calls.create`), creates the `voice_calls` row with `simulated: false, provider: 'twilio'`, and stores the `CallSid` as `externalCallId`.

**Errors (409):** `ORGANIZATION_NOT_ELIGIBLE`, `DONATION_CLOSED`, `CALL_IN_PROGRESS`, `NO_CALL_CONSENT`, `NOT_VERIFIED`. If your provider throws, the match is released back to `not_called`.

`GET /api/voice/organizations/:id/contact` returns `{ organizationId, name, contactName, phone }` with the same consent and verification checks. It is for server-side use only. Never send it to a browser.

### 3.5 Update call activity: `POST /api/voice/calls/:id/status` and `/summary`
```json
// status
{ "eventId": "demo-st-…-5", "status": "ringing" }            // → { "duplicate": false, "callId": 2, "status": "ringing" }
// summary (after the conversation)
{ "eventId": "demo-sum-…-8", "summary": "Declined: no_transportation.", "structuredResponse": { "outcome": "declined", "quantity": null } }
// → { "duplicate": false, "callId": 2 }
```

`status` is one of `ringing, in_progress, no_answer, failed, completed`, with an optional `reason`. Map Twilio's `CallStatus` like this:

| Twilio `CallStatus` | Send |
|---|---|
| `queued`, `initiated` | Nothing |
| `ringing` | `ringing` |
| `in-progress` | `in_progress` |
| `completed` | `completed` |
| `busy`, `no-answer` | `no_answer` |
| `failed`, `canceled` | `failed` |

`no_answer` and `failed` set that organization's call status to `no_answer` and re-run matching, so the agent moves on to the next ranked organization. Transcripts are not stored; the summary and the structured response are enough.

### 3.6 Record organization responses (accept, partial, decline, callback): `POST /api/voice/responses`
```json
// decline
{ "eventId": "demo-resp-…-7", "donationId": 18, "organizationId": 3, "callId": 2, "channel": "voice",
  "outcome": "declined", "declineReason": "no_transportation", "note": "Van is out tonight." }
// → { "duplicate": false, "outcome": "declined", "availableAfter": 45 }

// partial: reserve part of the food
{ "eventId": "demo-resp-…-13", "donationId": 18, "organizationId": 4, "callId": 3, "channel": "voice",
  "outcome": "partial", "quantity": 25, "handlingConfirmed": true, "estimatedPickupAt": "…", "pickupContact": "Dispatch desk" }
// → { "duplicate": false, "outcome": "partial", "reservationId": 13, "pickupId": 13, "confirmationCode": "FBCJBE", "acceptedQuantity": 25, "availableAfter": 20 }

// accept the remainder
{ "eventId": "demo-resp-…-19", "donationId": 18, "organizationId": 5, "callId": 4, "channel": "voice",
  "outcome": "accepted", "quantity": 20, "handlingConfirmed": true, "estimatedPickupAt": "…", "pickupContact": "Night lead" }
// → { "duplicate": false, "outcome": "accepted", "reservationId": 14, "pickupId": 14, "confirmationCode": "CBRBGW", "acceptedQuantity": 20, "availableAfter": 0 }
```

- **Outcomes:** `accepted`, `partial`, `declined` or `callback_requested`.
- **Accepting (`accepted` or `partial`) requires:**
  - `quantity`, a whole number;
  - `handlingConfirmed: true`: the organization confirms it can handle this food under its own requirements, and the agent must ask this explicitly;
  - `estimatedPickupAt`.
- **`declineReason`** (`DECLINE_REASONS` in `shared/domain.ts`) is one of `no_transportation`, `organization_closed`, `insufficient_storage`, `category_not_accepted`, `outside_pickup_window`, `no_capacity`, `other`.
- **Partial quantities are reserved atomically.** Two organizations accepting at the same time can't both get the same food.
- **Errors (409):** `INSUFFICIENT_AVAILABLE` (another organization took some first; `details` carries the current `available`, so offer that amount), `EXCEEDS_ORG_CAPACITY`, `ALREADY_RESERVED`, `DONATION_UNDER_REVIEW`, `DONATION_EXPIRED`, `NOT_MATCHABLE`, `ORGANIZATION_NOT_ELIGIBLE`.
- **Confirmation code:** the response carries the pickup's code. The collector shows it at handover. Don't read it out on a call to anyone but the assigned organization.
- **Expiry:** a reservation waits for the restaurant's confirmation and expires after `reservationTtlMinutes` (30), when the quantity reopens.
- **Dashboard equivalent** (organization user): `POST /api/donations/:id/respond` with the same body. `eventId` is required, and `channel` should be `"dashboard"`.

### 3.7 Confirm pickup assignments: `POST /api/voice/pickups/confirm`
Use this when the restaurant confirms by phone that a pickup should go ahead.
```json
{ "eventId": "demo-confirm-…-22", "pickupId": 13 }
// → { "duplicate": false, "pickupId": 13, "status": "confirmed", "confirmationCode": "FBCJBE" }
```
The dashboard equivalent (restaurant user) is `POST /api/pickups/:id/confirm`. The error is `409 RESERVATION_NOT_PENDING` if the reservation already expired or was confirmed.

### 3.8 Create secure collector links: `POST /api/voice/pickups/link`
```json
{ "eventId": "demo-link-…-24", "pickupId": 13 }
// 201
{ "duplicate": false, "sessionId": 1, "expiresAt": "…", "token": "rrp_<43 chars>", "path": "/collect#rrp_<43 chars>",
  "delivery": "not_sent", "note": "SMS delivery is not implemented. Share the link only with the assigned collector." }
```
- **The token is returned once.** A repeated `eventId` returns `token: null` and `path: null`; request a fresh `eventId` for a new link.
- **Revocation:** issuing a link revokes the previous one for that pickup.
- **Storage:** only the SHA-256 hash is stored.
- **Your SMS sender** builds `https://<public host>${path}`. The token is in the URL fragment, so it never reaches server logs. Send it only to the assigned collector's number and only with SMS consent. Never log the full URL.
- **Dashboard equivalent** (assigned organization or admin): `POST /api/pickups/:id/tracking-link`.

What the collector does with the link is the `/api/collect/*` API (see [API_CONTRACT.md](API_CONTRACT.md) and [docs/LIVE_TRACKING.md](docs/LIVE_TRACKING.md)). It covers consent, optional location sharing, arrived, collected, delay and cancel, authenticated by the token only.

### 3.9 Retrieve pickup progress: `GET /api/voice/donations/:id`
```json
{ "donationId": 18, "ref": "RR-1018", "status": "completed",
  "quantities": { "offered": 45, "reserved": 0, "confirmed": 0, "collected": 45, "available": 0, "remaining": 0 },
  "pickupDeadline": "…", "simulated": true, "unmatchedReason": null, "reviewReasons": [],
  "organizations": [ { "organizationId": 4, "name": "Night Outreach Collective", "eligible": true, "callStatus": "partial", "acceptedQuantity": 25 }, … ] }
```
This is the voice agent's view: donation status, quantities (`collected` counts only confirmed handovers) and each organization's call outcome.

**Gap:** the voice API has no per-pickup progress endpoint (confirmed, en route, arrived, collected). That data exists behind dashboard authentication:
- `GET /api/pickups?donationId=` for status, ETA and code;
- `GET /api/pickups/:id/tracking` for live GPS, route and ETA, for the restaurant, assigned organization or admin.

If the agent needs to answer "where is my pickup?" by phone, add a read-only `voiceOps.getPickupProgress(pickupId)` in the same style as `getDonationStatus`, and do not return coordinates.

### 3.10 Record delays and cancellations
- **Cancel a pickup:** `POST /api/voice/pickups/cancel`, body `{ "eventId": "…", "pickupId": 14, "reason": "Driver unavailable" }`, returns `{ "duplicate": false, "pickupId": 14, "status": "cancelled" }`. The quantity reopens for matching, and any live tracking session ends. `reason` is required.
- **Collector reports a delay:** `POST /api/collect/delay` with the pickup-link token, body `{ "minutes": 5, "note": "Traffic on Central Ave" }`, returns `{ "statedEta": "…" }`. This updates the stated ETA, which is labeled "stated by collector" everywhere. `minutes` must be 1 to 240.
- **Gap:** there is no voice operation for a delay reported by phone. If you need it, add a `voiceOps` function that calls the same `reportDelay` logic in `trackingService`, with `eventId` idempotency.
- **Cancel the whole donation:** a restaurant user calls `POST /api/donations/:id/cancel` with `{ reason }`. There is no voice operation for this.

### 3.11 Handover (not a voice operation, by design)
`POST /api/pickups/:id/handover` with `{ "code": "FBCJBE" }`, by the restaurant user, returns `{ "id": 13, "status": "completed", "donationId": 18 }`. This is the only step that records food as rescued. It requires the pickup to be at `arrived` or `food_collected` (`409 NOT_READY_FOR_HANDOVER`) and the correct code (`400 INVALID_CODE`). Keep it a deliberate restaurant action, not something the LLM can trigger.

## 4. Connecting the voice agent

**Inbound restaurant call**
```
Twilio /voice webhook (validate X-Twilio-Signature)
  → POST /api/voice/incoming-call { eventId: CallSid+":inbound", callerNumber: From, externalCallId: CallSid, simulated: false }
  → connect the call to the LLM agent (Twilio Media Streams / ConversationRelay, your choice)
  → agent collects fields, reads a summary back, the caller confirms
  → tool call POST /api/voice/donations
  → tool call POST /api/voice/calls/:callId/conversation-completed
Twilio status callback → POST /api/voice/calls/:callId/status
```

**Outbound offers, repeated until `available` is 0 or no organizations remain**
```
GET  /api/voice/donations/:id/eligible-organizations
POST /api/voice/calls/outbound          → TwilioVoiceService.requestOutboundCall places the call
status callbacks                        → POST /api/voice/calls/:callId/status
agent offers food; organization answers → POST /api/voice/responses   (on 409 INSUFFICIENT_AVAILABLE, offer details.available)
POST /api/voice/calls/:callId/summary
```

**After acceptance:** restaurant confirmation (`/pickups/confirm`), then the collector link (`/pickups/link`), then your SMS. The dashboard updates live over server-sent events; you don't need to notify the UI.

**LLM tool design.** Expose one tool per operation, using the zod schemas as the JSON schema. Generate `eventId` in the adapter, not in the model. Rules for the agent prompt:
- Never guess food details. Unknown stays unknown.
- Always get the explicit handling confirmation before an accept.
- Quote quantities and deadlines back to the caller.
- Never promise a time beyond `estimatedPickupAt`.
- Never claim food is "safe". A match is not a safety approval.
- On any 4xx, read the error message to decide what to do next. Don't retry blindly.

**Automatic simulation:** `SimulationDriver` (`server/voice/SimulationDriver.ts`) plays this same sequence against the mock today. It is a working reference implementation of the call loop.

## 5. SMS (pickup links)
- **Send only:** to the pickup contact the organization gave (`pickupContact`, or a phone field you add), and only after consent.
- **Message:** say what it is and that location sharing is optional, for example "RescueRelay pickup RR-1018 at Maple Street Kitchen: <link>. Location sharing is optional." Do not include the confirmation code in the SMS. The collector page shows it.
- **Opt-out:** handle STOP and HELP.
- **Logging:** never log the link; log the `sessionId` instead.
- **Follow-ups:** for a resend, request a new link, which revokes the old one, and send that.

## 6. Deployment checklist
| Item | Setting |
|---|---|
| `NODE_ENV` | `production`. This disables the simulator and the demo user switcher, and makes the voice API require a token |
| `VOICE_API_TOKEN` | A long random secret, shared only with your webhook adapter or agent service |
| `DEMO_MODE` | Leave unset. `true` re-enables the demo user switcher, which lets anyone act as an administrator. Use it only for a closed, temporary demo URL |
| `ENABLE_SIMULATOR` | Leave unset in production |
| `DATABASE_PATH` | A file on persistent storage. Back it up; migrations run automatically on start and are forward-only |
| `PORT` | Your platform's port |
| Google | See [GOOGLE_MAPS_SETUP.md](GOOGLE_MAPS_SETUP.md). `VITE_GOOGLE_MAPS_API_KEY` is read at build time; `GOOGLE_ROUTES_API_KEY` at runtime on the server |
| Twilio | `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_PHONE_NUMBER` (names already in `.env.example`), in the platform's secret store |
| HTTPS | Required: geolocation on phones needs a secure context, and Twilio webhooks need HTTPS |
| Instances | Run one instance. Rate limits, SSE event buses, stream tickets and the route cache are in memory, and SQLite is a single file |
| Before committing | `npm run check:secrets`. `.env` and `.env.*` (except `.env.example`) are git-ignored |

Build and run: `npm ci && npm run build && npm start`. The server serves the API and the built client on `PORT`.

## 7. Verifying your work
- `npm run typecheck`, `npm test`, `npm run build`: all must stay green.
- `npm run demo:run`: the whole donation flow through the voice operations.
- `npm run check:secrets`: no credentials in tracked files.
- `scripts/verify-live-tracking.mjs`, `scripts/verify-map-routing.mjs`, `scripts/audit-pages.mjs`, `scripts/audit-interactions.mjs`: browser checks. Run them against an isolated database; each script's header has the exact commands.

## 8. Not verified yet
| Area | Status |
|---|---|
| Twilio calls and SMS, the LLM agent | Not implemented. Only the mock exists |
| Real authentication | Not implemented. The demo switcher only |
| Google Photorealistic 3D rendering | Integration code is tested against a stub. Real rendering, van orientation and scale not seen (no key) |
| Google Routes API | Request and response handling tested against Google's documented shapes. No live call made (no key) |
| GPS on physical phones, locked-phone behaviour | Not tested. Emulated browser GPS only |
| Load and concurrency beyond one process | Not tested; a single instance is assumed |
