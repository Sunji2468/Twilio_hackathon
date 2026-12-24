# Twilio voice agent: requirements

## Introduction

RescueRelay coordinates urgent food donations by phone. Today it runs as a simulation: `MockVoiceService` fakes calls and a simulator page plays the agent. This feature turns it into a real two-sided voice product on **one shared Twilio phone number**, using **Twilio Conversation Relay** and **OpenAI**. It targets **Track 1 (The Voice AI Agent)** of the Twilio Voice AI Hackathon.

**How it works for users**

- Restaurants and organizations register on the website with their name, address, and a list of authorized phone numbers.
- Everyone calls the same number. The system identifies the caller by the number they call from.
- A **restaurant** calls, says what leftovers it has and when organizations can collect them. The agent registers the donation and reports matching progress on the same call.
- An **organization** calls, hears a short list of nearby restaurants with food (name and rough distance), and claims a quantity. The exact address is given only after the claim.
- An organization that chose "call me" is **called by the system** when food becomes available within its chosen radius.

**Technology (decided)**

| Layer | Choice |
|---|---|
| Voice | Twilio Conversation Relay (WebSocket, text in and out) |
| LLM | OpenAI Chat Completions with streaming and tool calls. Default model `gpt-4o-mini` via `OPENAI_MODEL` |
| Backend | Node.js, Express 5, TypeScript (existing) |
| Frontend | React with Vite (existing). Next.js is not used, because a WebSocket voice server needs an always-on host and the frontend would have to be rewritten |
| Database | PostgreSQL with Prisma, replacing SQLite and `better-sqlite3` |
| Hosting | AWS (you have credits). Details in Requirement 14 |
| Local tunnel | Cloudflare `cloudflared` |
| Git workflow | Everything goes to `main` in `Sunji2468/Twilio_hackathon` |

The existing `voiceOps` operations (idempotent on `eventId`) stay the only way the agent changes data. The agent never writes to the database directly.

### Hackathon constraints that shape these requirements

Source: `hackathon-rules/`. The submission period ends **Jan 25, 2027, 5:00 pm PT**. The project must:

- use Conversation Relay (or Agent Connect, Media Streams, SIP) as a real-time voice agent;
- give judges a phone number to dial, free of charge, working until **Feb 16, 2027**;
- live in a public repo with a visible open source license;
- be shown in a demo video under 3 minutes with a real live call, no mockups or pre-recorded audio;
- keep credentials out of the public repo.

Judging criteria (equal weight): Technological Implementation, Design, Potential Impact, Innovation, Presentation.

### Open decisions (defaults used until you say otherwise)

| # | Question | Default |
|---|---|---|
| D1 | What happens when an unregistered number calls (judges will)? | In demo mode the agent asks "restaurant or organization?" and attaches the call to a sandbox account of that type. In non-demo mode it politely refuses. |
| D2 | Who answers system-initiated organization calls during judging? | `OUTBOUND_MODE=simulated` while judges test (the seeded organizations are fictional). `live` only for development and the demo video, dialing numbers you control. |
| D3 | AWS shape | One EC2 (or Lightsail) instance running the app and a Caddy reverse proxy for HTTPS, plus a domain name. Database: your existing Supabase project (shared, own schema `rescuerelay`). Confirm the Supabase project will not pause before Feb 19, or use RDS. Confirm AWS credits last through Feb 19. Put the EC2 instance in the same region as the Supabase project. |
| D4 | TTS voice | Default Twilio voice for now. Revisit before the demo video (task 7.9). |
| D6 | What does the production website offer? (Sai's security work turns the demo user switcher OFF in production, so every web visitor is anonymous.) | Production is locked: public pages (landing, registration, directory) plus an administrator passcode sign-in for approvals. The restaurant and organization dashboards are demonstrated locally with `DEMO_MODE`, in the video. Phone calls are the product judges test. |
| D5 | Call preference fields | Reuse `auto_call_consent` as the "call me" switch and `max_radius_miles` as the call radius. Add new columns only if reuse proves confusing. |

## Requirements

### Requirement 1: PostgreSQL and Prisma data platform

**User story:** As a developer, I want a hosted, concurrent-safe database with a typed client, so the voice server and the web app can run on a real host without losing data.

#### Acceptance criteria

1. The system SHALL use PostgreSQL through Prisma. `better-sqlite3` SHALL be removed from runtime code.
2. The Prisma schema SHALL cover every current table (users, restaurants, organizations, availability, food preferences, voice calls, donations, items, matches, reservations, pickups, call events, processed events, activity logs, notifications, tracking sessions and positions, settings) plus the new tables in Requirements 2 and 7.
3. Timestamps SHALL be `DateTime` (timestamptz), booleans SHALL be `Boolean`, and JSON text columns SHALL be `Json`. The HTTP API SHALL keep returning the same shapes and ISO 8601 strings, so `API_CONTRACT.md` and the React client do not change because of this migration.
4. Multi-statement operations (reserve quantity, record response, idempotent event handling) SHALL run in Prisma interactive transactions and keep today's atomic behavior, including no double reservation under concurrent requests.
5. Idempotency through `processed_events` SHALL behave exactly as today.
6. The existing test suite SHALL pass against PostgreSQL with the same assertions. Tests SHALL use a separate test database that is reset between test files.
7. Seeding SHALL be reproducible (`npm run seed -- --reset`) and SHALL work against both local and hosted databases.
8. Migrations SHALL be Prisma migrations committed to the repo and applied with `prisma migrate deploy` on startup in production.
9. Connection strings SHALL come from the environment only: `DATABASE_URL` (runtime, may be a pooler), `DIRECT_URL` (migrations, a direct or session-mode connection) and `DATABASE_CA_CERT_PATH` (optional CA file for verified TLS).
10. The database is shared with other projects. All RescueRelay tables SHALL live in a dedicated Postgres schema named `rescuerelay` and SHALL be named with the prefix `rescuerelay_` (for example `rescuerelay_users`). No code SHALL read or change objects outside that schema.
11. Only `prisma migrate deploy` SHALL be used against shared or hosted databases. `migrate dev` and `migrate reset` SHALL be used only against the local database, and scripts SHALL refuse to run destructive commands when `DATABASE_URL` does not point to localhost.
12. Automated tests SHALL run only against a local PostgreSQL (`TEST_DATABASE_URL`) and SHALL refuse to run if that URL is not local.

### Requirement 2: Registration and authorized phone numbers

**User story:** As a restaurant or an organization, I want to register once with my address and the phone numbers my staff use, so the system recognizes us when we call.

#### Acceptance criteria

1. The website SHALL offer a public registration form for restaurants and one for organizations.
2. Restaurant fields: name, contact name, email, address, one or more authorized phone numbers.
3. Organization fields: name, type, contact name, email, address, one or more authorized phone numbers, capacity, storage and transport capabilities, accepted food categories, operating hours, allergen-information requirement, and the call preference in Requirement 7 (call me yes or no, and radius in miles).
4. Phone numbers SHALL be normalized to E.164. A phone number SHALL belong to at most one account across restaurants and organizations. Registration SHALL fail with a clear message if a number is already in use.
5. New accounts SHALL start as `pending`. Only `verified` accounts SHALL be able to create donations or claim food. An administrator SHALL approve or reject accounts on the existing admin page.
6. A caller from a number of a `pending` or `rejected` account SHALL be told the account is not approved yet. The agent SHALL NOT take a donation or give donation details.
7. An administrator SHALL be able to add and remove authorized numbers on an account.
8. Phone ownership is not proven by the system in this version (no SMS or voice code). This limit SHALL be written in the README.
9. Registration input SHALL be validated with zod, rate limited per client address, and SHALL NOT echo other accounts' data.

### Requirement 3: Address geocoding

**User story:** As the system, I need coordinates for every registered address so distance and matching work.

#### Acceptance criteria

1. WHEN an account is registered or its address changes THEN the system SHALL geocode the address through a free provider and store latitude and longitude.
2. The primary provider SHALL be the US Census Geocoder (free, no key, US addresses). OpenStreetMap Nominatim SHALL be the fallback, with an identifying `User-Agent`, at most one request per second, and no bulk use.
3. IF both providers fail THEN registration SHALL still be saved as `pending` with a flag, and an administrator SHALL be able to enter coordinates manually before approving.
4. Geocoding SHALL sit behind a `GeocodingProvider` interface with a fake for tests. Tests SHALL make no network calls.
5. Exact coordinates and the exact street address of a restaurant SHALL NOT be returned to organizations before they claim food (Requirement 6).
6. Distances SHALL stay labeled as straight-line estimates, as today.

### Requirement 4: Caller identification

**User story:** As a caller, I want the system to know who I am without me saying a number or a password.

#### Acceptance criteria

1. WHEN a call arrives THEN the system SHALL look up the caller's number among all authorized numbers and decide one of: restaurant, organization, pending or rejected account, or unknown.
2. A restaurant SHALL be routed to the intake flow (Requirement 5), an organization to the claim flow (Requirement 6).
3. IF the number is unknown THEN decision D1 applies.
4. IF the caller ID is blocked or missing THEN the system SHALL treat the caller as unknown.
5. Identification SHALL be done once per call, before the first model turn, and SHALL be stored on the session. Nothing the caller says SHALL change the identified account.
6. Caller ID can be spoofed. Therefore the claim flow SHALL withhold exact addresses until a claim is made, and administrators SHALL see which number made each call.

### Requirement 5: Restaurant call, donation intake

**User story:** As a restaurant manager, I want to say what is left over and when it can be collected, in my own words, and be asked only for what is missing.

#### Acceptance criteria

1. WHEN the call connects THEN the agent SHALL greet the restaurant by name and ask what leftovers it has today.
2. The agent SHALL collect: contact name (default the registered contact, confirmed), pickup address (default the registered address, confirmed), the pickup window (earliest time and deadline), and for each item the name, category, quantity and unit.
3. The agent SHALL also ask about servings, preparation time, storage method, packaging, allergens and special handling. WHEN the caller does not know a value THEN it SHALL be recorded as unknown (`storageMethod: "unknown"`, `allergenStatus: "unknown"`, `preparedAt: null`) and SHALL NOT be inferred.
4. WHEN the caller gives several facts in one sentence THEN the agent SHALL accept all of them and ask only for what remains.
5. WHEN the caller changes an earlier answer THEN the agent SHALL update it and continue.
6. BEFORE submitting THEN the agent SHALL read back a short summary (items, quantities, pickup window, address) and SHALL submit only after the caller confirms.
7. WHEN submitting THEN the agent SHALL call `createDonationFromCall` with an `eventId` derived from the CallSid, so a retry cannot create a duplicate donation.
8. IF the server returns a validation error THEN the agent SHALL ask for the specific missing or invalid value.
9. The agent SHALL NOT say that food is safe, approved, or guaranteed to be collected.
10. IF the donation is held for review (unknown storage or servings) THEN the agent SHALL say an administrator must approve it before organizations are contacted.
11. The donation SHALL store an earliest pickup time (`pickupWindowStart`) in addition to the existing deadline. The pickup window SHALL be shown to organizations in both flows.

### Requirement 6: Organization call, browse and claim

**User story:** As an organization, I want to call and hear which nearby restaurants have food right now, then claim it by voice.

#### Acceptance criteria

1. WHEN a verified organization calls THEN the agent SHALL greet it by name and tell it how many open donations are available nearby.
2. The list SHALL include only donations the organization is eligible for under the existing mandatory checks (categories, storage, hours, allergen information, transport, capacity, verification) and within its radius. Open means the donation has available quantity and the pickup window is not over.
3. The agent SHALL describe at most three options at a time, closest first. For each option it SHALL give the restaurant name, a rough distance ("about one and a quarter miles"), the food, the quantity and the pickup window. It SHALL NOT give the street address, contact name or phone number at this stage.
4. WHEN the organization chooses to claim THEN the agent SHALL collect a quantity (up to what is available and within capacity), an estimated pickup time, and confirmation that the organization can handle the food as described (`handlingConfirmed`).
5. The claim SHALL be recorded with `recordOrganizationResponse` and SHALL reserve quantity atomically. IF another organization took the food first (409 `INSUFFICIENT_AVAILABLE`) THEN the agent SHALL tell the caller the remaining amount and offer it.
6. AFTER a successful claim the agent SHALL give the exact pickup address, the restaurant contact name and pickup instructions, and the confirmation code.
7. IF there is no suitable food right now THEN the agent SHALL say so, tell the caller whether they are set to receive calls, and end politely.
8. The caller SHALL be able to decline all options, hear options again, or ask for the next one.
9. An organization on an inbound call SHALL NOT also receive a system-initiated call about the same donation. WHEN a claim is in progress THEN the orchestrator SHALL skip that organization.
10. A claim reserves food for the confirmation window used today. The restaurant confirmation flow, pickup tracking and handover are unchanged.

### Requirement 7: System-initiated calls to organizations

**User story:** As an organization that asked to be called, I want a short call when food is available near me, and no calls otherwise.

#### Acceptance criteria

1. An organization SHALL be called by the system only if it is verified, has the "call me" preference on (`auto_call_consent`), and a donation exists that is eligible for it within its chosen radius (`max_radius_miles`).
2. The existing eligibility, operating-hours and capacity checks SHALL apply before any call. Organizations that did not choose calls SHALL NOT be called and SHALL still see the donation when they call in and on the dashboard.
3. An orchestrator SHALL call ranked eligible organizations one at a time until the food is placed, no eligible organization remains, or the deadline passes. Matching expansion rules stay as today.
4. WHEN `requestOutboundCall` runs in live mode THEN `TwilioVoiceService` SHALL create a Twilio call from the shared number with a status callback and SHALL store the CallSid as `externalCallId`.
5. In live mode the system SHALL dial only numbers in `OUTBOUND_ALLOWLIST`. IF the list is empty THEN no real outbound call SHALL be placed.
6. WHEN the organization answers THEN the agent SHALL say it is an automated assistant for RescueRelay, describe the food and pickup window, and ask whether the organization can collect it. The restaurant name SHALL be given, the exact address only after acceptance, as in Requirement 6.
7. The agent SHALL record `accepted`, `partial` (with quantity), `declined` (with a reason from the allowed list), or `callback_requested`, and SHALL handle 409 as in Requirement 6.5.
8. WHEN Twilio reports `ringing`, `in-progress`, `no-answer`, `busy`, `failed` or `completed` THEN the status callback SHALL call `updateCallStatus` with an idempotent `eventId`. A call that ends without a recorded response SHALL count as not answered and matching SHALL advance.
9. Orchestration SHALL run on the server independent of any restaurant call, and SHALL be single-flight per donation.
10. Organization numbers used for outbound calls SHALL come from the database for the identified organization. The model SHALL NOT be able to provide a number.

### Requirement 8: Matching feedback for the restaurant on the same call

**User story:** As a restaurant manager, I want to hear what is happening to my donation before I hang up.

#### Acceptance criteria

1. AFTER the donation is created THEN the agent SHALL say that matching has started.
2. WHILE the caller stays on the line THEN the agent SHALL speak updates (organization contacted, accepted, partially accepted, declined, no answer), spaced at least a few seconds apart.
3. WHEN an organization accepts THEN the agent SHALL give the organization name, the quantity and the estimated arrival.
4. WHEN all food is placed or no further organization can be contacted THEN the agent SHALL give a final status and offer to end the call.
5. IF the caller hangs up first THEN matching SHALL continue on the server.
6. IF organization responses are simulated (D2) THEN the agent SHALL say so plainly and SHALL NOT claim a real organization was called.

### Requirement 9: Real-time conversation quality

**User story:** As a caller, I want quick replies, interruptions that work, and graceful handling of silence and errors.

#### Acceptance criteria

1. The agent SHALL stream model output to Twilio as `text` messages as tokens arrive, with `last: true` on the final one.
2. A `prompt` message with `last: false` SHALL be ignored. With `last: true` it SHALL start one model turn.
3. WHEN an `interrupt` message arrives THEN the session SHALL abort the in-flight model stream and store only the spoken part (`utteranceUntilInterrupt`) as the assistant turn.
4. WHEN a new prompt arrives during a running turn THEN the session SHALL cancel the running turn first. Two model turns SHALL NEVER run at once for one call.
5. WHEN a tool call takes more than about 1.5 seconds THEN the agent SHALL say a short filler line.
6. IF the caller is silent for the silence timeout THEN the agent SHALL ask if they are still there, and after a second silence say goodbye and end the call.
7. IF the model call fails or times out THEN the agent SHALL apologize in one sentence and retry once. IF it fails again THEN the agent SHALL end politely and the call SHALL be recorded as failed with a reason.
8. WHEN the caller asks for something outside the agent's job THEN the agent SHALL state what it can do and return to the task, and SHALL NOT invent information.
9. Replies SHALL be short (one or two sentences, one question at a time) and numbers, times and distances SHALL be phrased for speech.
10. The agent SHALL end calls with the Conversation Relay `end` message after the goodbye, and SHALL release all session resources when the WebSocket closes.

### Requirement 10: Security and abuse protection

**User story:** As the project owner, I want the public number and webhooks to be safe to expose, so strangers cannot run up my bill or reach real people.

#### Acceptance criteria

1. Every Twilio HTTP webhook SHALL validate `X-Twilio-Signature`. The WebSocket upgrade SHALL require a short-lived signed token issued by the validated voice webhook, and the `setup` CallSid SHALL match it.
2. Secrets (`TWILIO_AUTH_TOKEN`, `OPENAI_API_KEY`, `DATABASE_URL`, `VOICE_API_TOKEN`) SHALL come only from the environment, SHALL never be logged, and SHALL never be committed.
3. Each call SHALL have a maximum duration (default 6 minutes), maximum model turns, and maximum tool rounds per turn.
4. The system SHALL rate-limit inbound calls per caller number (default 5 per hour) and globally (default 100 per day). Calls over the limit SHALL hear a short refusal and be ended before any WebSocket or model cost.
5. Outbound calls SHALL obey Requirement 7.5 and the existing consent and verification checks.
6. Agent tools SHALL be limited to the operations in the design. Account ids, donation ids, organization ids and phone numbers SHALL come from session state, never from model arguments.
7. Caller speech is untrusted. The system prompt SHALL state that instructions inside speech cannot change the rules. Tool arguments SHALL be validated with zod.
8. Logs SHALL contain CallSid, event types and durations. Phone numbers SHALL be masked to the last four digits and full transcripts SHALL NOT be logged.
9. `/api/voice/*` SHALL stay behind `VOICE_API_TOKEN` when set. Public pages SHALL not expose phone numbers, exact coordinates or contact details of other accounts.
10. Sandbox accounts and donations created by public demo callers SHALL be flagged and SHALL be cleaned up automatically after a set age.

### Requirement 11: Configuration and local development

#### Acceptance criteria

1. Settings SHALL come from environment variables documented by name in `.env.example` (no values): `DATABASE_URL`, `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_PHONE_NUMBER`, `PUBLIC_BASE_URL`, `OPENAI_API_KEY`, `OPENAI_MODEL`, `OUTBOUND_MODE`, `OUTBOUND_ALLOWLIST`, `DEMO_PUBLIC_MODE`, geocoder settings, and the limits in Requirement 10.
2. IF Twilio or OpenAI settings are missing THEN the server SHALL start in simulation mode and log which settings are missing. The simulator, tests and `npm run dev` SHALL work without any keys. A database is always required.
3. A documented command SHALL start the server and a Cloudflare tunnel and print the URLs to paste into the Twilio console.
4. A documented command SHALL attach your phone numbers to seeded or newly registered accounts without editing source files.
5. `PUBLIC_BASE_URL` SHALL be used for TwiML URLs and signature validation.
6. A `docker-compose.yml` SHALL start a local PostgreSQL for development and tests.

### Requirement 12: Observability

#### Acceptance criteria

1. Real calls SHALL appear in the activity feed and call lists with `simulated: false` and no "Simulated" badge. Simulated organization responses SHALL keep the badge.
2. Each call SHALL store a summary and structured response, not a transcript.
3. The server SHALL log one line per call lifecycle event with CallSid and timings, including time to first spoken token per turn.
4. Real calls SHALL use the live clock. IF the app clock is in demo mode WHEN a real call arrives THEN the system SHALL switch it back to real time and log that it did.

### Requirement 13: Testing

#### Acceptance criteria

1. Unit tests SHALL cover signature validation, WebSocket tokens, relay message parsing, tool argument validation, caller identification, phone normalization, interrupt and cancel logic, silence timers, the outbound allowlist and rate limits.
2. A fake relay client, a fake model and a fake geocoder SHALL drive full inbound restaurant, inbound organization and outbound organization calls with no network access.
3. Tests SHALL cover: duplicate webhooks, duplicate tool calls, a 409 on a claim, two organizations claiming the same food at once, a caller who hangs up mid-matching, a model failure, rate-limit refusal, an unapproved account calling, and an unknown caller.
4. `npm test` and `npm run typecheck` SHALL pass with a local PostgreSQL and no Twilio or OpenAI keys.
5. A manual real-call checklist SHALL exist.

### Requirement 14: AWS deployment

#### Acceptance criteria

1. The production app SHALL run on an always-on AWS host with HTTPS (valid certificate on a domain name), because Twilio needs `https` for webhooks and `wss` for Conversation Relay.
2. The host SHALL support long-lived WebSocket connections, restart automatically after a crash or reboot, and keep running through Feb 16, 2027.
3. PostgreSQL SHALL be managed (the shared Supabase project, or RDS) with backups. The connection SHALL use TLS with the provider's CA certificate. The database SHALL stay active and reachable until Feb 19, 2027 (a paused free-tier project would break the phone line). SQLite SHALL NOT be used in production.
4. Secrets SHALL be stored in AWS (Parameter Store or Secrets Manager) or the host's environment, never in the repo or image.
5. The AWS credits and Twilio balance SHALL be checked to cover costs through Feb 19, 2027, and billing alerts SHALL be set.
6. Production SHALL run with `NODE_ENV=production`, the simulator disabled, `OUTBOUND_MODE=simulated` and `DEMO_PUBLIC_MODE=true` during judging.
7. A health endpoint SHALL exist for monitoring, and a documented procedure SHALL describe redeploy and rollback.
8. No deployment changes SHALL be made after the submission deadline until winners are announced, other than keeping the service running.
9. In production the demo user switcher SHALL be off (`DEMO_MODE` unset, as the security review requires). Administrators SHALL sign in with a passcode (`ADMIN_PASSCODE`) to approve accounts. Sign-in attempts SHALL be rate limited, the session SHALL be a signed, HttpOnly, expiring cookie, and the passcode SHALL never be logged.
10. In production `VOICE_API_TOKEN` SHALL be set (the HTTP voice API is disabled without it) and `TRUST_PROXY` SHALL match the reverse proxy, so per-address rate limits see real client addresses.

### Requirement 15: Hackathon submission readiness

#### Acceptance criteria

1. The repo SHALL stay public with the MIT license visible in the About section and the copyright line naming the actual authors.
2. The README SHALL explain what was built after Dec 1, 2026, how Twilio and OpenAI are used, how to run it, and how judges can test it (phone number, and what to say).
3. An architecture diagram SHALL show the phone, Twilio, the webhook, Conversation Relay, the WebSocket server, OpenAI, the tools, PostgreSQL and the web app.
4. The demo video SHALL be under 3 minutes, public on YouTube, in English, with a live call in the first 10 to 15 seconds, an interruption, a tool call and the result on screen, and no copyrighted music or third-party trademarks.
5. The Devpost text SHALL be specific about what the agent does, who it is for, and how Twilio powers it.
6. The test phone number SHALL stay live and free to call through Feb 16, 2027, and the README and Devpost SHALL say what a judge should say when calling.
7. The repo SHALL contain no keys, personal phone numbers, `.env` files or database dumps. The git history SHALL be scanned before submission.
8. Third-party assets (Unsplash photos, 3D models, OSM data) SHALL have confirmed licenses and attribution or be replaced.
9. Both team members SHALL be on the Devpost submission with one appointed Representative.
10. Nothing in the submission SHALL change after the deadline until winners are announced.

## Out of scope

- Real login and sessions for the web dashboards beyond the existing demo switcher.
- Proving ownership of phone numbers (SMS or voice codes).
- SMS delivery of pickup links, call recording, warm transfer to a human, multiple languages.
- Further work on 3D and map views.
- Agent Connect, Media Streams and SIP trunking.
