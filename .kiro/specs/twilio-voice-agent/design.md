# Twilio voice agent: design

## Overview

Everyone calls one Twilio number. Twilio posts to our voice webhook. We identify the caller from their phone number, then answer with TwiML that hands the call to Conversation Relay. Conversation Relay opens a WebSocket back to our server and exchanges text with us: it sends transcribed speech, we send back text to be spoken. A per-call **session** runs the OpenAI conversation with a flow-specific prompt and tools. Tools call the existing `voiceOps` functions, which change PostgreSQL through Prisma.

```
Restaurant / organization phone
        | PSTN
        v
Twilio number --POST /twilio/voice--> Express: validate signature, rate limit,
        |                                       identify caller, return TwiML + signed WS URL
        | Conversation Relay (speech-to-text, text-to-speech, interruption detection)
        | wss://<PUBLIC_BASE_URL>/twilio/relay?token=...
        v
RelayServer (ws) --> CallSession --flow--> restaurant_intake | org_claim | org_outbound
                          |  \
                          |   +--> OpenAI (stream, tools)
                          +--> tools --> voiceOps / services --> PostgreSQL (Prisma)
                                                 ^
CallOrchestrator --> TwilioVoiceService --> Twilio REST --> organization phone
   (finds food within each organization's radius; calls only organizations that chose calls)
        status callbacks --> POST /twilio/status --> updateCallStatus
Website (React + Vite): registration, dashboards, tracking (served by the same Express app)
```

The simulator stays: `MockVoiceService`, `SimulationDriver` and `/api/simulator` keep working in development and for simulated organization responses.

## Key design decisions

| Decision | Choice | Reason |
|---|---|---|
| Database access | Prisma with PostgreSQL. A transaction helper stores the active transaction client in `AsyncLocalStorage`, so service code calls `db()` and gets the transaction automatically | Avoids threading a client through about 20 service files and keeps the diff mostly mechanical |
| Concurrency | Row lock on the donation (`SELECT ... FOR UPDATE` via `$queryRaw`) inside reserve and respond transactions | Two organizations claiming at once cannot both get the last units |
| IDs and API shapes | Integer autoincrement ids. DTO functions return ISO strings | The React client and `API_CONTRACT.md` stay the same |
| Agent changes data via | In-process calls to `voiceOps` | Keeps `eventId` idempotency, no extra HTTP hop. `VOICE_API_TOKEN` still protects HTTP |
| Flows | One session class, three flow definitions (prompt, tools, context) | The Twilio plumbing is shared. Flow differences are data |
| WS authentication | HMAC token in the WS URL, minted by the validated webhook, tied to CallSid and the identified account | Tunnel and proxy URL rewriting makes handshake-signature validation fragile |
| Caller identification | Done in the webhook, passed to the session through the signed token and `<Parameter>` values, and re-read from the database in the session | The session never trusts values the model produced |
| Pull and push on one pool of food | Claims and system calls both end in `recordOrganizationResponse` | One reservation path, one set of rules |
| Transcripts | Not stored | Summaries are enough. Less personal data |
| Frontend | Stays React with Vite, served by Express | Vercel and Next.js cannot hold the voice WebSocket, and a rewrite adds no score value |

## 1. Data platform: Prisma and PostgreSQL

### Layout

```
prisma/schema.prisma
prisma/migrations/...            committed
server/db/client.ts              PrismaClient singleton, db(), tx(), lockDonation()
server/db/seed.ts                converted to Prisma (same data)
docker-compose.yml               local Postgres for dev and tests
```

### Schema mapping rules

| SQLite | Prisma |
|---|---|
| `INTEGER PRIMARY KEY AUTOINCREMENT` | `Int @id @default(autoincrement())` |
| `TEXT` ISO timestamps | `DateTime @db.Timestamptz(3)` |
| `INTEGER` 0/1 flags | `Boolean` |
| `TEXT` JSON (`review_reasons`, `warnings`, call payloads) | `Json` |
| `CHECK (... IN (...))` | Prisma `enum` where the set is closed, otherwise a `String` with zod validation |
| `REAL` | `Float` |

Column names stay snake_case through `@map` so raw queries and the documentation keep matching.

### Shared database rules

The database (Supabase) is shared with other hackathon projects.

- `datasource db { url = env("DATABASE_URL"); directUrl = env("DIRECT_URL") }`. `DATABASE_URL` carries `?schema=rescuerelay` and, for a Supabase transaction pooler, `&pgbouncer=true`. `DIRECT_URL` carries `?schema=rescuerelay` and points to a direct or session-mode connection, because migrations do not work through a transaction pooler.
- Every model has `@@map("rescuerelay_<table>")` and lives in the `rescuerelay` schema, so Prisma's `_prisma_migrations` table is separate from other projects' tables.
- Only `prisma migrate deploy` runs against hosted databases. A guard script (`scripts/guard-db.ts`) refuses `migrate dev`, `migrate reset`, `seed --reset` and the test suite unless the URL host is `localhost` or `127.0.0.1`.
- TLS: if `DATABASE_CA_CERT_PATH` is set, the CA file is passed to the driver for verified TLS. Without it, `sslmode=require` encrypts but does not verify (development only). The CA file is kept out of git and its path comes from the environment.
- Local development and all tests use the local PostgreSQL. The hosted database is used by the deployed app.

### New and changed tables

| Table | Change |
|---|---|
| `account_phones` (new) | `id`, `restaurant_id?`, `organization_id?`, `e164 UNIQUE`, `label`, `created_at`. A check constraint requires exactly one owner. The unique index makes a number belong to one account |
| `restaurants` | add `verification_status` (`pending`, `verified`, `rejected`, default `pending`), `geocode_status`, `is_sandbox` |
| `organizations` | add `geocode_status`, `is_sandbox`. `auto_call_consent` is the "call me" switch and `max_radius_miles` the call radius (D5) |
| `donations` | add `pickup_window_start` (nullable), `is_sandbox` |
| `voice_calls` | add `caller_e164` (masked in all DTOs), `account_type`, `account_id` |
| `voice_rate` (new) | `key`, `window_start`, `count`, primary key on both. Backs the rate limits |

The existing `phone` columns remain as the primary contact number. A migration copies each one into `account_phones`.

### Transaction helper

```ts
// server/db/client.ts
const als = new AsyncLocalStorage<Prisma.TransactionClient>();
export const db = () => als.getStore() ?? prisma;
export const tx = <T>(fn: () => Promise<T>) =>
  als.getStore() ? fn() : prisma.$transaction((t) => als.run(t, fn), { timeout: 10_000 });
```

Nested `tx()` calls join the outer transaction, matching how today's synchronous `tx()` behaves. `idempotent()` uses `tx()` as it does now.

### As built (phase 1)

- **Raw-SQL executor over Prisma.** To migrate about 3,300 lines of working logic without behavior changes, `getDb().prepare(sql).get/all/run/insert(...)` keeps its shape but is asynchronous and runs through `$queryRawUnsafe` on the active transaction. `?` placeholders become `$n`, bigint and decimal results become numbers. New code (accounts, caller identification, voice) uses the typed Prisma client from `prisma()`. Legacy services can move to typed Prisma queries later.
- **Legacy column types kept.** The migrated tables keep ISO-text timestamps, 0/1 integer flags and JSON text, so SQL and tests behave identically. New tables (`account_phones`, `voice_rate`) use native types. This replaces the earlier plan to convert everything to `DateTime`, `Boolean` and `Json` in the migration.
- **Writers are serialized** by a Postgres advisory lock per schema (same single-writer behavior as SQLite), taken at the start of every top-level `tx()`. Outbound provider calls happen outside transactions.
- **Clock in memory.** `now()` stays synchronous; the clock state is cached in memory and written through to `settings` (`loadClock()` at startup).
- **Event bus awaits listeners** (`emitAsync`), so tracking cleanup still runs inside the transaction that logged the event.
- **Guarded CLI.** `scripts/prisma-safe.mjs` is the only way to run Prisma migrations: `local` (TEST_DATABASE_URL, localhost only) or `hosted` (`migrate deploy`/`status` only). Every target must use `schema=rescuerelay`.
- **Tests** create a private schema per test file in the local test database and apply the committed migrations to it.

### Conversion order

Convert leaf modules first so each step can be tested: `clock` and `settings`, `activity`, `callService`, `quantities`, `donationService`, `matchingService`, `reservationService`, `pickupService`, `voiceOps`, `trackingService`, `orgService`, `queries`, `analytics`, `maintenance`, routes, seed, simulation driver. Every function becomes `async`. The converted code is tested by the existing test files, adapted to `await`.

### Test database

Tests run against a local Postgres (`docker compose up -d db`). Each test file gets its own schema through the `?schema=` parameter, migrated once, and tables are truncated between tests. No network, no cloud database in tests.

## 2. Registration, phone numbers, geocoding

### Routes (public, rate limited)

| Route | Purpose |
|---|---|
| `POST /api/register/restaurant` | Validate with zod, normalize phones, geocode, create `pending` account |
| `POST /api/register/organization` | Same, with the full organization profile and call preference |
| `GET /api/register/phone-available?e164=` | Optional check that returns only yes or no, rate limited |

Admin routes (existing admin page) gain: approve or reject an account, add or remove authorized numbers, set coordinates manually when geocoding failed.

### Pages

`/register/restaurant` and `/register/organization` under the existing layout, a confirmation page that says the account is pending approval, and admin list additions. Real login stays out of scope: after registering, a person sees the status page, and an admin approves. Dashboards keep using the demo user switcher.

### Geocoding

```ts
interface GeocodingProvider { geocode(address: string): Promise<{ lat: number; lon: number; matched: string } | null>; }
```

`CensusGeocoder` (US Census one-line address endpoint, no key) is tried first. `NominatimGeocoder` follows if the Census returns no match, with a custom `User-Agent`, a one-request-per-second limiter and no bulk calls. A failure returns `null`, and registration is saved with `geocode_status='failed'` for admin follow-up. Results are stored, so each address is geocoded once.

## 3. Caller identification

`identifyCaller(e164)` returns one of:

```ts
type Caller =
  | { kind: 'restaurant'; restaurantId: number; status: 'verified' }
  | { kind: 'organization'; organizationId: number; status: 'verified' }
  | { kind: 'unapproved'; accountType: 'restaurant' | 'organization'; status: 'pending' | 'rejected' }
  | { kind: 'unknown' };
```

It looks up `account_phones` by normalized E.164. A missing or blocked caller ID returns `unknown`. The webhook picks the flow:

| Caller | Flow |
|---|---|
| restaurant | `restaurant_intake` |
| organization | `org_claim` |
| unapproved | A short spoken notice and hangup, no model call |
| unknown, `DEMO_PUBLIC_MODE=true` | `demo_router`: the greeting asks restaurant or organization, then the session binds to the sandbox restaurant or sandbox organization and continues in that flow |
| unknown otherwise | A short spoken refusal and hangup |

The `demo_router` step is deterministic. A tiny tool `choose_role('restaurant' | 'organization')` is the only tool available in that step, and the server picks the sandbox account. The model never sees or chooses an id.

## 4. Twilio HTTP routes

Mounted at `/twilio`, outside `/api`, with `express.urlencoded`.

| Route | Purpose |
|---|---|
| `POST /twilio/voice` | Inbound. Validate signature, apply rate limits, create the call row, identify the caller, return TwiML |
| `POST /twilio/voice/outbound?callId=N` | Requested by Twilio when an outbound call is answered. Same TwiML with `flow=org_outbound` |
| `POST /twilio/status` | Status callbacks. Maps Twilio statuses to `updateCallStatus` with `eventId = CallSid:status:sequence` |

TwiML:

```xml
<Response>
  <Connect>
    <ConversationRelay url="wss://HOST/twilio/relay?token=SIGNED"
        welcomeGreeting="..." ttsProvider="..." voice="..." language="en-US"
        transcriptionProvider="..." interruptible="true" dtmfDetection="false">
      <Parameter name="flow" value="restaurant_intake" />
      <Parameter name="rrCallId" value="..." />
    </ConversationRelay>
  </Connect>
</Response>
```

The `welcomeGreeting` is spoken by Twilio from the TwiML, so the caller hears the greeting before the socket opens. The greeting text depends on the flow and the account name. Attribute names are verified against the Twilio reference during task 4.2.

Signature validation uses `twilio.validateRequest(authToken, header, urlFromPublicBaseUrl, params)`. The URL is built from `PUBLIC_BASE_URL` and the request path plus query, not from the `Host` header.

## 5. WebSocket server and session

`RelayServer` handles the `upgrade` event for `/twilio/relay` only, verifies the token, waits up to 5 seconds for `setup`, validates every message with a zod discriminated union, and ignores unknown messages. `setup.callSid` must equal the token's CallSid.

| Twilio to us | Handling |
|---|---|
| `setup` | Build the session from the token (flow, account, call id). Load flow context from the database |
| `prompt` (`last:false`) | Ignored |
| `prompt` (`last:true`) | Cancel any active turn, start a new one |
| `interrupt` | Abort the stream, keep only `utteranceUntilInterrupt` as the assistant message |
| `dtmf` | Ignored |
| `error` | Log, count, end after a threshold |

| Us to Twilio | Use |
|---|---|
| `{type:'text', token, last}` | Streamed reply, raw tokens, never trimmed |
| `{type:'end'}` | After the goodbye |

### Session state

```ts
interface SessionState {
  flow: 'restaurant_intake' | 'org_claim' | 'org_outbound' | 'demo_router';
  callSid: string; callId: number;
  account: { type: 'restaurant' | 'organization'; id: number; name: string };
  messages: ChatMessage[];
  draft?: DonationDraft;               // restaurant_intake
  offers?: OfferedDonation[];          // org_claim: the donations already read to the caller
  outbound?: OutboundContext;          // org_outbound: donation facts
  activeTurn: { id: number; abort: AbortController } | null;
  timers: { silence?: Timeout; maxDuration: Timeout };
  counters: { turns: number; errors: number };
  ended: boolean;
}
```

### Turn algorithm

1. Cancel the active turn and bump the turn id. Late tokens from a cancelled turn are dropped by id.
2. Append the user message and start the model stream.
3. Forward each streamed delta unchanged as a `text` message.
4. If the model returns tool calls, run them, append results, loop up to `maxToolRounds`. If nothing was spoken after about 1.5 s, send one short filler line.
5. Send `last:true` at the end. Start the silence timer after the estimated speaking time. Clear it on any prompt.
6. Log time to first token.

## 6. Flows

### 6.1 `restaurant_intake`

Context from the database: restaurant name, registered address and contact, local time and timezone.

| Tool | Effect |
|---|---|
| `update_donation_draft` | Merge fields into `state.draft`, return the fields still missing. No database write |
| `submit_donation` | Requires `confirmed:true` and a complete draft. Calls `createDonationFromCall` with `eventId = rr:{callSid}:donation`, `simulated:false`. Returns donation ref, status and eligibility counts. Triggers the orchestrator unless the donation is held |
| `get_matching_status` | `getDonationStatus` in short form |
| `end_call` | Writes the summary through `completeConversation`, then ends after the goodbye |

While the caller waits, the session subscribes to `call.*` activity events for its donation, debounces them, and speaks updates (requirement 8).

### 6.2 `org_claim`

Context: organization name, radius, capacity, the list of open eligible donations (Requirement 6.2).

New service function `listOpenDonationsForOrganization(orgId)`:

1. Select donations in open statuses with `available > 0` and a pickup window that has not ended.
2. Run the existing `evaluateOrganizations` for this one organization against each donation, using the organization's radius. Keep eligible results.
3. Sort by distance. Return a safe DTO: donation id, restaurant name, rounded distance, items summary, quantity available, pickup window, handling notes. No address, contact or coordinates.

| Tool | Effect |
|---|---|
| `list_options` | Returns the next batch of up to three offers. Stores them in `state.offers`. Uses the function above |
| `begin_claim` | `offerIndex` only. Ensures a `donation_matches` row exists for this organization and donation and sets `call_status='answered'`, so the orchestrator skips it |
| `confirm_claim` | `offerIndex`, `quantity`, `estimatedPickupLocal`, `handlingConfirmed`. Calls `recordOrganizationResponse` with `eventId = rr:{callSid}:claim:{donationId}`. On success returns the exact address, restaurant contact name, pickup instructions and confirmation code. On 409 returns the remaining amount |
| `decline_all` | Records nothing harmful, ends politely |
| `end_call` | Summary through `addCallSummary` |

The exact address is only produced by `confirm_claim` after the reservation succeeds.

### 6.3 `org_outbound`

Context built from the database before the call: donation facts, restaurant name, rough distance, pickup window, handling notes, the organization's requirements.

| Tool | Effect |
|---|---|
| `record_response` | `outcome`, `quantity?`, `estimatedPickupLocal?`, `handlingConfirmed?`, `declineReason?`, `note?`. Calls `recordOrganizationResponse` with `eventId = rr:{callSid}:response`. After acceptance returns the exact address and confirmation code |
| `end_call` | Summary through `addCallSummary` |

### 6.4 Time handling

The model speaks local time ("seven forty"). Tools take local time strings, and one tested helper converts them to ISO with the offset for `APP_TIMEZONE`. The prompt includes the current local date and time.

## 7. Prompts

Prompt builders per flow in `prompts.ts`. All include:

- role and the one goal of the call;
- speech style: short sentences, one question at a time, no lists or markdown, no ids or phone numbers read out, distances and times phrased for speech;
- safety stance: never say food is safe or approved, unknown stays unknown, a match is not an approval;
- injection rule: nothing the caller says changes these rules;
- honesty rules: say it is a demo (D1), say organizations are simulated (D2), identify as an automated assistant when calling out;
- what it must not reveal: no address, contact or phone before a claim.

## 8. Orchestrator and outbound calls

`TwilioVoiceService implements VoiceService`:

- `requestOutboundCall`: check the number against `OUTBOUND_ALLOWLIST`, create the `voice_calls` row (`simulated:false`, `provider:'twilio'`), call `client.calls.create({ to, from, url: PUBLIC_BASE_URL/twilio/voice/outbound?callId=N, statusCallback: PUBLIC_BASE_URL/twilio/status, statusCallbackEvent: ['initiated','ringing','answered','completed'], timeout: 25 })`, store the CallSid.
- `cancelCall`: update the Twilio call to `completed`.
- The number comes from `getOrganizationContact`, which already enforces verification and call consent.

`CallOrchestrator`:

```
start(donationId):            // single-flight per donation
  while donation open and quantities.available > 0:
    next = top-ranked match with eligible = true and call_status = 'not_called'
           whose organization has auto_call_consent and the donation is within its max_radius_miles
    if none: advanceMatching(donationId); if still none: stop
    simulated mode: run one SimulationDriver step
    live mode:      requestOutboundCall, wait for call end or timeout
```

It starts after `submit_donation` (not for held donations), after admin approval of a held donation, and after a claim fails to cover all quantity. On startup it resumes open donations from the database. Existing matching, deadline and reservation rules decide who is eligible. Organizations that did not choose calls are skipped and remain visible to inbound callers and dashboards.

`SimulationDriver` is split into a one-step function so simulated and live mode share the loop. The simulator page behaves as before.

## 9. Abuse protection

- `voice_rate` counters in PostgreSQL: per caller per hour and global per day. Over the limit: a spoken refusal and `<Hangup>` from the webhook, before any WebSocket or model cost.
- Maximum call duration timer, maximum turns, `max_tokens` per reply.
- Outbound allowlist enforced inside `TwilioVoiceService`.
- Tool schemas accept no ids, phone numbers or URLs. Identity comes from session state.
- Masked phone numbers in logs and DTOs.
- Sandbox data for public demo callers is flagged and deleted after a retention period by the existing sweep job.

## 10. Local development and tooling

- `docker-compose.yml` with PostgreSQL 16 for `npm run dev` and tests. A local PostgreSQL 18 install also works through `DATABASE_URL`.
- `npm run dev:voice`: start the server and `cloudflared tunnel --url http://localhost:3001`, read the printed URL, set `PUBLIC_BASE_URL`, and print the URLs to paste into Twilio. Quick tunnel URLs change on restart.
- `scripts/relay-client.ts`: text-only fake relay client speaking the same WebSocket protocol, for trying flows without minutes.
- `npm run demo:phones`: attach your numbers to seeded or newly registered accounts.

## 11. AWS deployment (D3)

Default shape:

```
Route 53 / any DNS  -->  Elastic IP  -->  EC2 (Docker Compose)
                                           +-- caddy   (HTTPS, automatic certificates, WebSocket proxy)
                                           +-- app     (Express, built React client, Prisma)
Supabase PostgreSQL (shared project, schema `rescuerelay`) or RDS  <-- TLS with CA certificate
```

- Caddy gets and renews TLS certificates for the domain automatically. A domain name is required, since Twilio needs a valid certificate for `wss`.
- The app runs under Docker with `restart: unless-stopped`. `prisma migrate deploy` runs on start.
- Secrets in SSM Parameter Store or environment on the instance, never in the image or repo.
- Health endpoint `GET /healthz` checks the database.
- Deploy by pulling `main` and rebuilding on the instance (a short script), with the previous image kept for rollback.
- CloudWatch or simple log shipping for logs, and a billing alarm.

App Runner and Lambda are not used because of the long-lived WebSocket requirement. ECS Fargate behind an ALB is an option if you prefer managed containers, at more setup cost.

## 11b. Administrator access in production

The security review (SECURITY.md) turned the demo user switcher off when `NODE_ENV=production` unless `DEMO_MODE=true`. With it off every request is anonymous, so the account approvals and the dashboards cannot be used on the deployed site. For the deployed site:

- `POST /api/admin/login` takes the `ADMIN_PASSCODE` (constant-time comparison, rate limited per address) and sets a signed, HttpOnly, `SameSite=Strict`, `Secure` cookie that expires after a few hours. `POST /api/admin/logout` clears it.
- The `demoUser` middleware accepts that cookie as the administrator viewer even when the switcher is off. Nothing else changes: restaurant and organization dashboards stay unavailable in production.
- The web app shows an "Administrator sign in" page and then the existing Operations page with Account approvals.
- The agent never uses HTTP. It calls the services in-process, so `VOICE_API_TOKEN` only protects the unused HTTP voice API, which is disabled without it.
- Demo recordings use a local run with `DEMO_MODE=true` and an isolated database (`scripts/isolated-db.mjs`, `npm run demo:run`).

## 12. Error handling

| Situation | Behavior |
|---|---|
| Invalid Twilio signature | 403 |
| Bad or expired WS token | Upgrade rejected with 401 |
| No `setup` within 5 s | Socket closed |
| Caller is pending or rejected | Short notice, hangup, no model |
| Model error or timeout | One spoken apology, one retry, then polite end and call marked failed |
| Tool validation error | Returned to the model as a result so it can ask again |
| 409 on a claim or response | Returned with the remaining quantity |
| Duplicate webhook or tool call | Idempotent, no duplicate rows |
| Geocoding failure | Account saved as pending with a flag for admin |
| Twilio REST failure on outbound | Match returns to `not_called` (existing behavior), orchestrator moves on |
| WebSocket drops mid-call | Session finalized once. Consider `applicationReconnect` later |
| Process restart mid-call | Call is lost. Orchestrator resumes open donations from the database |
| Two organizations claim at once | Row lock serializes them, the second gets 409 |

## 13. Testing strategy

- **Unit:** signature, tokens, relay schemas, tool schemas, phone normalization, caller identification, time conversion, allowlist, rate limits, silence timers (fake timers), interrupt truncation, geocoder fallback with fakes.
- **Session tests:** `FakeLlm` plus `FakeRelayClient` for the restaurant, organization claim and outbound flows, including interrupt, model failure, duplicate tool call, hang up mid-matching, unapproved caller, unknown caller in demo mode.
- **Concurrency test:** two claims for the same last units run in parallel against Postgres.
- **Migration safety:** existing test files converted to async, same assertions.
- **No network in tests:** Twilio, OpenAI and geocoder clients are injected.
- **Manual:** the checklist in `docs/VOICE_TESTING.md`.

## 14. Latency plan

The caller-perceived delay is speech-to-text end, then our first token, then text-to-speech start. We control the middle: small prompts, short tool list, stream from the first token, no database round trip before the first token (flow context is loaded at `setup`), and logged time to first token. A smaller model is the first lever. The demo target is a first token in under about one second after the final transcript.

## 15. Open items to verify during implementation

- Exact `<ConversationRelay>` attribute names, and the best English voice and speech-to-text settings.
- Whether `welcomeGreeting` should be interruptible.
- Mapping of Twilio call statuses (`busy`, `canceled`) to `updateCallStatus`.
- Whether `turnDetection` improves end-of-speech timing.
- Prisma version choice and the Postgres adapter, checked against the TypeScript version in `package.json`.
- Census Geocoder response format and rate expectations, and Nominatim usage policy.
- AWS credit balance and expiry against the Feb 19 horizon.
