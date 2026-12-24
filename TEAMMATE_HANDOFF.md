# Teammate handoff: frontend, tracking, routing, voice and deployment

This is the current state of RescueRelay and what remains before a live Twilio integration and a public demonstration.
For a feature-by-feature status (implemented, simulated, live, unresolved), see
[docs/RELEASE_READINESS.md](docs/RELEASE_READINESS.md).

The following parts are complete and covered by tests (`npm test`, 383 tests) and by RescueBench
([docs/rescuebench/](docs/rescuebench/README.md)):
- matching, atomic reservations, pickups and the confirmation-code handover;
- live GPS tracking and routing;
- the dashboards and the simplified frontend.

The **phone line** is implemented: one Twilio number, Conversation Relay and an OpenAI agent. Restaurants call to donate, organizations call to claim food, and the system calls organizations that asked to be called (real calls only to `OUTBOUND_ALLOWLIST`, otherwise simulated). Manual real-call testing is still open (spec tasks 5.9, 6.10, 7.7, 7.8). Left to do: SMS pickup links, real accounts for restaurants and organizations, and deployment (the files exist, the server does not).

The example payloads below come from a real run of `npm run demo:run` against a local server. The full log, with
pickup tokens redacted, is in [docs/handoff/demo-transcript.json](docs/handoff/demo-transcript.json).

Related documents:
- [API_CONTRACT.md](API_CONTRACT.md): all endpoints.
- [VOICE_INTEGRATION.md](VOICE_INTEGRATION.md): how the phone line works.
- [docs/VOICE_TESTING.md](docs/VOICE_TESTING.md): manual real-call checklist.
- [SECURITY.md](SECURITY.md): what is demo-grade and what production needs.
- [GOOGLE_MAPS_SETUP.md](GOOGLE_MAPS_SETUP.md): keys for maps and routes.
- [docs/LIVE_TRACKING.md](docs/LIVE_TRACKING.md): tracking, routing and ETA in detail.
- [DEMO_GUIDE.md](DEMO_GUIDE.md): the 3-minute demo.
- `.kiro/specs/twilio-voice-agent/`: requirements, design and the task list for the voice work.

## 1. Remaining responsibilities

| Area | State | What to build | Where it plugs in |
|---|---|---|---|
| Inbound restaurant calls | **Live** (Conversation Relay + OpenAI) | Listen-through and edge-call testing (spec tasks 5.9, 7.7, 7.8) | `server/routes/twilioWebhooks.ts`, `server/voice/twilio/`, `server/voice/agent/` |
| Outbound calls to organizations | **Implemented**, simulated by default. `OUTBOUND_MODE=live` dials only `OUTBOUND_ALLOWLIST` numbers | Real two-phone test (spec 6.10) | `server/voice/TwilioVoiceService.ts`, `server/voice/agent/orchestrator.ts` |
| Organization claim by phone | **Implemented** (`list_options`, `begin_claim`, `confirm_claim`) | Real-call test (spec 6.10) | `server/voice/agent/orgTools.ts`, `server/services/claimService.ts` |
| SMS | Not implemented. `POST /api/voice/pickups/link` returns `delivery: "not_sent"` | Send the collector link with consent and STOP handling (section 5) | New code |
| Authentication | Administrator passcode sign-in (`/admin/sign-in`) in production. Restaurants and organizations have no web login; they use the phone line. The demo switcher is off in production unless `DEMO_MODE=true` | Per-account login if needed later | `server/adminAuth.ts`, [SECURITY.md](SECURITY.md) |
| Deployment | Files ready (`Dockerfile`, `docker-compose.prod.yml`, `deploy/Caddyfile`, `.env.production.example`), image not yet built or deployed | Create the server, DNS and secrets (spec phase 8) | Spec phase 8 |
| Legal and consent | Not done | Call and recording consent, SMS consent and opt-out, quiet hours, retention | Before any real outbound call or text |

Do not change the domain rules. The following are what make the numbers trustworthy:
- matching eligibility;
- reservation atomicity;
- the confirmation-code handover;
- the rule that only confirmed handovers count as rescued.

They are tested in `tests/` and measured by RescueBench.

## 1a. Frontend (final, approved)

The design system is forest green, cream, lime and orange (Tailwind tokens in `tailwind.config.js`, components in
`src/components/ui.tsx`). White text on orange uses `ember-700` or darker, because `ember-500` fails contrast. Every
page shows demonstration data with a visible label and never presents it as real-world impact.

| Route | Page | Shows by default | Kept one click away |
|---|---|---|---|
| `/` | Landing | 3D rescue-story hero (`src/components/hero/`), restaurant and recipient entry points, one simulated-rescue action | Directory and registration links |
| `/register` | Registration | Restaurant or organization sign-up with authorized phone numbers | |
| `/collect#rrp_…` | Collector pickup page | Consent, optional location sharing, arrived, collected, delay, cancel | |
| `/app/restaurant` | Restaurant dashboard | 4 figures: active, awaiting a match, upcoming pickups, meals rescued (30 days); **New donation**; confirmation queue; live pickups | Activity feed, previous donations |
| `/app/donations` | Donations | Name, quantity, progress, status, deadline, urgency | Detail page `/app/donations/:id` (tracking, calls, history) |
| `/app/pickups` | Pickups | Collecting organization, status, arrival estimate, actions, tracking state | |
| `/app/directory` | Organizations | Search, **Available now** filter, availability, accepted categories | Dialog with hours, capabilities, storage; admin verify and reject |
| `/app/analytics` | Impact | Meals rescued (headline), donations completed as "N of M", average matching time, one chart (2+ days of data), date range | **Detailed analytics** (collapsed): pickup time, success rate, outcomes, categories, time of day, non-collected reasons, definitions; admin-only organization counts |
| `/app/organization`, `/app/organization/settings` | Organization dashboard and settings | Incoming offers, opportunities, upcoming pickups | |
| `/app/admin` | Operations | Review queue, verification, account approvals, call log | Legacy analytics fields (unchanged) |
| `/app/simulator` | Voice simulator | Development tool, hidden in production | |

**Impact semantics** (`server/services/analytics.ts`, `GET /api/analytics?range=7d|30d|90d|all|custom&from=&to=`):
- A donation belongs to the period in which it was created.
- **Meals rescued** counts confirmed handovers of meal-tracked donations only. Kilograms and packages are reported in their own units and never converted to meals.
- **Completed** means fully collected. Partly collected donations are counted separately as partial, and their meals still count.
- The chart buckets by local handover day in `APP_TIMEZONE`, and its total equals the headline.

The landing hero is isolated from application data. A test forbids `fetch`, the API, Google Maps and geolocation
in `src/components/hero/`. It has a reduced-motion version, a WebGL fallback (SVG storyboard), and a permanent
"Illustrative · not live data" badge.

## 1b. Tracking architecture

The full detail is in [docs/LIVE_TRACKING.md](docs/LIVE_TRACKING.md). In short:
- **Opt-in.** The assigned organization or the voice agent issues a pickup link (`/collect#rrp_<token>`). Only the token's SHA-256 hash is stored, and a new link revokes the old one. The collector chooses whether to share location.
- **Positions.** The collector page calls `POST /api/collect/positions` every 5 s while sharing. The server validates each reading (coordinates, accuracy ≤ limit, plausible speed, timestamp skew and age, rate) and keeps a short trail (`TRACKING_MAX_TRAIL_POINTS`).
- **Viewing.** The restaurant, the assigned organization and admins read `GET /api/pickups/:id/tracking` and an authorized server-sent event stream (stream tickets). No one else can see positions.
- **States.** `computeTrackState` (`shared/tracking.ts`) derives Not started, Live GPS, Simulated GPS, GPS stale (no update for `TRACKING_STALE_AFTER_MS`, 45 s), GPS unavailable or Tracking ended. Simulated positions are never shown as live. A stale vehicle stays at its last position.
- **End.** Handover, cancellation, release, donation end or link expiry closes the session. After that, positions return 410 and the last position is hidden. GPS is never proof of collection; only the restaurant's code-confirmed handover is.
- **Views.** There are three: the 2D coordinate view, the illustrative 3D neighborhood (GLB models in `public/models`), and the optional Google Photorealistic 3D map (needs `VITE_GOOGLE_MAPS_API_KEY`).
- **Single process.** Event buses, stream tickets and route caches live in memory, which is one reason to run a single instance.

## 1c. Routing configuration

**Server mount points** (`server/app.ts`):
- `/twilio/*`: Twilio webhooks. These are signature-checked and get no demo user. They return 503 when Twilio is not configured.
- `/twilio/relay`: the Conversation Relay WebSocket (`server/voice/twilio/RelayServer.ts`). It needs the short-lived signed token that the validated voice webhook placed in the URL.
- `/api/collect/*`: the collector API, authenticated by the pickup-link token only.
- `/api/voice/*`: voice operations, which need `Authorization: Bearer <VOICE_API_TOKEN>`. In production they return 503 without a token.
- `/api/simulator/*`: development only. Off when `NODE_ENV=production` unless `ENABLE_SIMULATOR=true`.
- `/api/*`: the application API, using the demo user while real authentication is missing. Anonymous visitors get 403 on scoped reads.
- Everything else serves the built client from `dist/`, with an SPA fallback for client routes.

**Driving routes** (`server/services/routing/`):
- `ROUTING_PROVIDER=google|mock|none`. The default is `google` when `GOOGLE_ROUTES_API_KEY` is set, otherwise `mock`.
- Mock routes are labeled "Simulated route (not real roads)" everywhere.
- The Routes API key stays on the server. Restrict it to the Routes API.
- Recalculation is rate-limited by `ROUTING_MIN_RECALC_INTERVAL_MS`, `ROUTING_MAX_RECALCS_PER_PICKUP` and `ROUTING_MAX_REQUESTS_PER_MINUTE`.
- Matching distances are always straight-line. Driving routes are used only for ETA display during a pickup.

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

## 4. The live voice line (Twilio Conversation Relay)

**Inbound call (implemented):**
```
Twilio number voice webhook → POST {PUBLIC_BASE_URL}/twilio/voice   (X-Twilio-Signature validated against PUBLIC_BASE_URL)
  → identify caller by authorized phone number (account_phones, E.164)
  → TwiML <Connect><ConversationRelay url="wss://…/twilio/relay?token=…">   (token: HMAC, CallSid, flow, expiry)
  → CallSession (server/voice/agent/CallSession.ts): turn loop, interruptions, silence, max duration and turns
  → flow by caller:
      restaurant      → restaurant_intake: update_donation_draft, read_back_summary, submit_donation, get_matching_status, end_call
      organization    → org_claim: greeting and end_call only (claim tools are spec 6.1 to 6.3)
      unknown caller  → refused, or demo_router with sandbox accounts when DEMO_PUBLIC_MODE=true (cleaned up after SANDBOX_RETENTION_HOURS)
  → tools call voiceOps in-process (the same functions as /api/voice/*), with eventId = rr:{CallSid}:…
```
The server writes the read-back summary, and the caller must confirm before `submit_donation` creates anything.
After submission the agent speaks live matching updates. Today those updates come from simulated organization
calls (`VOICE_SIMULATION_STEP_MS` apart).

**Local development:** `npm run dev:voice` starts the app with a Cloudflare quick tunnel and prints the webhook URL.
`-- --set-webhook` also points your Twilio number at it. `npm run relay:chat` is a text-only Conversation Relay
client for testing flows without a phone.

**Outbound calls (to build).** Implement `TwilioVoiceService.requestOutboundCall`, which `requestOutboundCall` in
`voiceOps` already calls:
- dial with `client.calls.create`, only to numbers in `OUTBOUND_ALLOWLIST` while `OUTBOUND_MODE=live`;
- store the `CallSid` as `externalCallId`;
- point the call at an outbound TwiML route that opens Conversation Relay with an offer flow;
- map status callbacks to `updateCallStatus` (table in 3.5).

A call that ends with no recorded response counts as not answered, so matching moves to the next organization.

**LLM tool rules** (already applied in the restaurant flow; keep them for the new flows):
- Generate `eventId` in the adapter, not in the model.
- Never guess food details. Unknown stays unknown.
- Get explicit handling confirmation before an accept.
- Quote quantities and deadlines back to the caller.
- Never promise a time beyond `estimatedPickupAt`.
- Never call food "safe".
- On any 4xx, read the error message before deciding what to do. Don't retry blindly.
- Tools accept no free-form ids, phone numbers or URLs from the model.

**Reference implementation of the outbound loop:** `SimulationDriver` (`server/voice/SimulationDriver.ts`) plays
the full sequence against the mock today.

## 5. SMS (pickup links)
- **Send only:** to the pickup contact the organization gave (`pickupContact`, or a phone field you add), and only after consent.
- **Message:** say what it is and that location sharing is optional, for example "RescueRelay pickup RR-1018 at Maple Street Kitchen: <link>. Location sharing is optional." Do not include the confirmation code in the SMS. The collector page shows it.
- **Opt-out:** handle STOP and HELP.
- **Logging:** never log the link; log the `sessionId` instead.
- **Follow-ups:** for a resend, request a new link, which revokes the old one, and send that.

## 6. Deployment requirements

| Item | Setting |
|---|---|
| `NODE_ENV` | `production`. This disables the simulator and the demo user switcher, and makes the voice API require a token |
| `DATABASE_URL`, `DIRECT_URL` | PostgreSQL with `?schema=rescuerelay`. All tables are `rescuerelay_*`, so a shared database is fine. Apply migrations with `npm run db:deploy` before starting a new version. Migrations are forward-only, so back up first. `DATABASE_CA_CERT_PATH` enables verified TLS to a hosted database |
| `VOICE_API_TOKEN` | A long random secret. Without it every `/api/voice` route returns 503 in production |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_PHONE_NUMBER`, `PUBLIC_BASE_URL` | All four are needed for the phone line. `PUBLIC_BASE_URL` must be the exact public https origin, because signatures are validated against it |
| `OPENAI_API_KEY`, `OPENAI_MODEL` | For the voice agent. Set a spending limit |
| `OUTBOUND_MODE`, `OUTBOUND_ALLOWLIST` | Keep `simulated` until `TwilioVoiceService` exists and consent is settled |
| `DEMO_PUBLIC_MODE` | `true` lets unregistered callers use sandbox accounts (public demo line) |
| `DEMO_MODE` | Leave unset. `true` re-enables the demo user switcher, which lets anyone act as an administrator |
| `ENABLE_SIMULATOR` | Leave unset |
| `TRUST_PROXY` | `1` behind one proxy hop, so per-address rate limits see real client IPs |
| Google | See [GOOGLE_MAPS_SETUP.md](GOOGLE_MAPS_SETUP.md). `VITE_GOOGLE_MAPS_API_KEY` is read at build time; `GOOGLE_ROUTES_API_KEY` at runtime on the server |
| HTTPS and WebSocket | Required. Twilio webhooks need https, Conversation Relay needs `wss` on the same host, and phone geolocation needs a secure context. The proxy must pass WebSocket upgrades on `/twilio/relay` |
| Instances | One. Rate limits, SSE buses, stream tickets, route caches and in-flight outbound calls are in memory |
| Health | There is no `/healthz` yet (spec 8.3). `GET /api/public/stats` works as a liveness probe meanwhile |
| Before committing | `npm run check:secrets`. `.env` and `.env.*` (except `.env.example`) are git-ignored |

Build and run: `npm ci && npm run db:deploy && npm run build && npm start`. The server serves the API, the
WebSocket and the built client on `PORT`.

## 7. Verifying your work

- `npm run typecheck`, `npm test`, `npm run build` and `npm run check:secrets` must all stay green.
- `npm run bench` runs RescueBench (11 scenarios on fictional data) and writes `docs/rescuebench/RESULTS.md`. Use it as a regression baseline, not as impact evidence.
- To run `npm run demo:run` (the whole donation flow through the voice operations), `npm run audit:pages` (desktop, tablet and mobile) and `npm run audit:interactions` without touching your data:
  1. Run `node scripts/isolated-db.mjs create rescuerelay_verify` and note the database URL it prints.
  2. Start a server against it: `DATABASE_URL=<that url> PORT=3079 npx tsx server/index.ts`.
  3. Set `BASE=http://localhost:3079` for each script.
  4. Drop the database afterwards with `node scripts/isolated-db.mjs drop rescuerelay_verify`.
- `npm run demo:reset -- --dry-run` (then `--yes`) removes only demo-created records. A remote database also needs `ALLOW_REMOTE_RESET=true`.

## 8. Not verified yet

| Area | Status |
|---|---|
| Outbound Twilio calls, organization claim by phone, SMS | Not implemented |
| Inbound voice line | Real calls reach the agent in development. Not done yet: a full intake by phone (spec 5.9), a listen-through of 10+ calls (7.7), the prompt-injection pass (7.5) and the edge-call set (7.8) |
| Real authentication | Not implemented. Demo switcher only |
| Production hosting | Not deployed. No Dockerfile, health route or restart test yet |
| Google Photorealistic 3D rendering, Google Routes API | Tested against stubs and documented response shapes. No live key used |
| GPS on physical phones, locked-phone behaviour | Emulated browser GPS only |
| Load beyond one process | Single instance assumed. RescueBench measures single-process behavior only |
