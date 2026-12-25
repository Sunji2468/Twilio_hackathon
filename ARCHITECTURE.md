# Architecture

## Layers

```
React UI  ->  /api (Express routes)  ->  services  ->  domain (pure)  ->  PostgreSQL (Prisma)
                         ^                    |
 phone: Twilio -> /twilio/voice -> Conversation Relay WebSocket -> CallSession (OpenAI + tools) -> voiceOps (idempotent) -> same services
 simulator / external agent -> /api/voice -> voiceOps
                                              |
                              VoiceService (provider boundary: Mock or Twilio)
```

- **domain/**: pure functions with no I/O (`haversineMiles`, `isOpenAt`, `evaluateOrganizations`, donor rules). Fully unit tested.
- **services/**: transactional business logic. `reservationService`, `pickupService`, `matchingService`, `donationService`, `voiceOps`, `maintenance` (expiry sweep), `analytics`, `clock`.
- **routes/**: HTTP only. Validation with zod, consistent errors.
- **voice/**: `twilio/` (signature check, relay token, TwiML, WebSocket server, outbound webhooks), `agent/` (`CallSession`, prompts, flows, tools, orchestrator), `VoiceService`, `TwilioVoiceService`, `MockVoiceService`, `SimulationDriver` (automatic mode). See [VOICE_INTEGRATION.md](VOICE_INTEGRATION.md).
- **Client**: pages call the API through hooks that refetch on Server-Sent Events. The tracking visualization is isolated (see below).

The voice agent never writes to the database directly. Every change goes through `voiceOps` (idempotent on `eventId`), which uses the same services as the web app. The phone agent calls `voiceOps` in process; the simulator and external agents use `/api/voice/*`.

Accounts: restaurants and organizations register at `/api/register/*`, an administrator approves them, and `account_phones` maps each authorized number to an account for caller identification. Rate limits live in `voice_rate`. Production sign-in is a single administrator passcode (`/api/auth/*`); the demo user switcher exists only in development.

## Demo clock

All business logic reads time from `services/clock.ts`: real time, running demo time, or frozen demo time. The late-night scenario sets 11:02 PM so it works at any hour. Operating hours are evaluated in `APP_TIMEZONE` (default `America/New_York`).

## Database schema

PostgreSQL through Prisma. Schema in `prisma/schema.prisma`, migrations in `prisma/migrations`. Tables are named `rescuerelay_*` in the `rescuerelay` schema (the database is shared). Services use the raw-SQL executor in `server/db/connection.ts` (`getDb().prepare(sql).get/all/run/insert`, `tx()` for transactions); new code uses the typed Prisma client.

| Table | Purpose |
|---|---|
| `users` | Demo users (role, restaurant or organization link). No credentials. |
| `restaurants` | Name, contact, address, simulated coordinates |
| `organizations` | Profile, verification, consent, capacity, transport, storage, radius, availability, simulation behavior (demo only) |
| `organization_availability` | Operating windows per weekday in minutes. `close <= open` crosses midnight; `1440` is midnight. |
| `organization_food_preferences` | Accepted categories |
| `donations` | Status, total quantity, deadline, review reasons, warnings, unmatched reason, source, `source_event_id` (unique) |
| `donation_items` | Food, category, quantity/unit, servings, packaging, preparation time, storage, handling history, allergens (unknown is explicit) |
| `donation_matches` | One row per evaluated organization: eligibility, exclusion codes, score, breakdown, explanation, call status, response |
| `reservations` | Quantity held per organization: `reserved`, `confirmed`, `collected`, `released`, `expired`; `event_id` unique |
| `pickups` | One per reservation: pickup status, unique confirmation code, ETA, contact |
| `voice_calls` | Call record: direction, party, status, summary, structured response, accepted quantity, ETA, failure reason, `is_simulated`, provider |
| `call_events` | Per-call status/summary events with unique `event_id` |
| `processed_events` | Idempotency ledger for every voice operation |
| `activity_logs` | Audit history and live feed (also streamed over SSE) |
| `notifications` | In-app notifications |
| `settings` | Demo clock |
| `tracking_sessions` | One per pickup link: SHA-256 token hash, status, consent time, last GPS state, simulated flag, expiry, close reason |
| `tracking_positions` | Short trail of recent positions per session (max `TRACKING_MAX_TRAIL_POINTS`), deleted after the retention window |

## Donation lifecycle

```
                         incomplete info
 create ----------------------------------> needs_review --approve--> awaiting_match
   |                                                                       |
   | complete info                                                         v
   +-----------------------------------------------------------> awaiting_match
                                                                           |
    reservations: some -> partially_matched ; all -> matched               |
    no eligible org at max radius -> unmatched (operator can re-run)       |
    handover(s) confirmed, collected == offered -> completed
    deadline with some collected -> partially_completed ; none -> expired
    restaurant/admin cancel -> cancelled
```

Status is derived from reservations by `recomputeStatus`. `completed` happens only when confirmed handovers cover the full offered quantity.

### Quantities

`offered`, `reserved`, `confirmed`, `collected`, `available = offered - reserved - confirmed - collected`, `remaining = offered - collected`. Reservations are created inside an IMMEDIATE SQLite transaction, so two organizations cannot claim the same food. Unconfirmed reservations expire after `reservationTtlMinutes` (30). Cancelled, expired or short-collected quantity reopens and matching continues with the remaining candidates.

### Pickup statuses

`awaiting_confirmation -> confirmed -> preparing -> en_route -> arrived -> food_collected -> completed`, or `cancelled` before collection. The restaurant confirms (and later confirms handover with the code). The recipient moves preparing through food collected. `en_route` and `arrived` are status events only. There is no live location in this build.

## Matching algorithm

`domain/matching.ts`, called by `matchingService.runMatching`.

1. Take organizations within the search radius (Haversine, straight-line). Radii: 5, 10, 15 mi (`config.matching.radiiMiles`).
2. Estimate arrival = now + organization dispatch minutes + straight-line distance at an assumed 25 mph. This is a planning estimate only.
3. **Mandatory checks** (any failure excludes the organization and no score is computed): own max radius, verified, currently available, open at arrival or after-hours enabled, every item category accepted, capacity left, storage for each item's method, allergen information when the organization requires it, arrival before the deadline, transportation, consent to automated calls.
4. **Score** (eligible only, illustrative): distance 25%, deadline 30%, capacity 20%, availability 15%, need 10%. Weights are in `config.ts`.
5. Rank by score, then distance, then id. Every row stores a human-readable explanation.
6. If no eligible, uncontacted organization exists, expand to the next radius. If none at the last radius and nothing is reserved, mark the donation `unmatched` with a reason and wait for operator action. At the deadline the donation expires.

Unknown storage does not silently match. Such a donation is held for manual review first.

## Rules layer

`domain/policy.ts` holds donor-side rules. The defaults only detect missing information (unknown storage, unknown servings for non-portion units, unknown allergens, preparation time, handling history). They contain no invented safety limits. Add approved local policies with `registerDonorRule`. Recipient requirements are enforced as mandatory matching checks.

## Tracking visualization (replaceable)

```
GET /api/donations/:id  ->  buildScene() (pure)  ->  RescueScene  ->  <TrackingVisualization />
SSE RescueEvent stream  ------------------------------------------>  recentEvents (highlighting only)
```

- `src/components/tracking/scene.ts`: `RescueScene` model and `buildScene`.
- `src/components/tracking/SchematicMap2D.tsx`: current SVG renderer. Presentation only.
- `src/components/tracking/index.ts`: the single export `TrackingVisualization`, with a 2D/3D toggle and lazy-loaded neighborhood.
- `OsmMap.tsx`: the 2D map (Leaflet on OpenStreetMap tiles). It draws the restaurant, the organizations offered the donation and any vehicle positions a collector reported.

A 3D digital twin implements `VisualizationProps`, is exported from `index.ts`, and nothing else changes. The renderer must not fetch data or hold business state. See [docs/VISUALIZATION_EVENTS.md](docs/VISUALIZATION_EVENTS.md).

## Privacy

Phone numbers are masked for everyone except administrators, the owning party, and (for restaurant contact) an organization with a confirmed pickup. Voice-agent contact lookup is server-side, consent-gated, and verified-only. Pickup addresses are hidden from an organization until the restaurant confirms. Public landing data is aggregate only. Live pickup locations are opt-in per pickup, visible only to the restaurant, the assigned organization and administrators, streamed on a separate authorized channel (never `/api/events` or `activity_logs`), and deleted shortly after the pickup ends. See [docs/LIVE_TRACKING.md](docs/LIVE_TRACKING.md).
