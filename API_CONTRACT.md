# API contract

Local application endpoints only. Base path `/api`. JSON in and out.

## Conventions

- **Demo user**: the web app sends `X-Demo-User: <users.id>`. Real authentication is a pre-deployment task.
  - Without a demo user you are anonymous, and every endpoint marked "scoped" below returns 403. Only the public landing statistics, `/organizations` (masked) and `/restaurants` (masked) are open.
  - In production (`NODE_ENV=production`) the header is ignored unless `DEMO_MODE=true`, and `/session/users` returns `[]` (or the signed-in administrator, see `/api/auth/login`). See [SECURITY.md](SECURITY.md).
- **Errors** always use:
  ```json
  { "error": { "code": "VALIDATION_ERROR", "message": "Request validation failed", "details": [{ "path": "items.0.quantity", "message": "..." }] } }
  ```
  Codes include `VALIDATION_ERROR` (400), `INVALID_ID` (400), `UNAUTHORIZED` (401), `FORBIDDEN` (403), `NOT_FOUND` (404), and conflicts (409) such as `INSUFFICIENT_AVAILABLE`, `EXCEEDS_ORG_CAPACITY`, `ORGANIZATION_NOT_ELIGIBLE`, `DONATION_UNDER_REVIEW`, `DONATION_CLOSED`, `DONATION_EXPIRED`, `ALREADY_RESERVED`, `NO_CALL_CONSENT`, `NOT_VERIFIED`, `CALL_IN_PROGRESS`, `EVENT_ID_REUSED`, `INVALID_TRANSITION`.
- **Idempotency** (voice routes): every mutating route requires a unique `eventId` (8 to 100 chars). A repeat with the same `eventId` and operation returns HTTP 200 with the stored result and `"duplicate": true`, and changes nothing. Reusing an `eventId` for a different operation returns 409 `EVENT_ID_REUSED`.
- **Voice token**: when `VOICE_API_TOKEN` is set, `/api/voice/*` requires `Authorization: Bearer <token>` (401 otherwise). In production without a token every voice route returns 503 `VOICE_API_DISABLED`.
- Times are ISO-8601 UTC. Distances are straight-line miles.

## Registration, sign-in and phone endpoints
| Method and path | Purpose |
|---|---|
| POST `/api/register/restaurant`, `/api/register/organization` | Public registration with address, authorized phone numbers and an optional `password` (8 or more characters; it creates the sign-in, 409 `EMAIL_IN_USE` if the email is taken). The account starts as pending and cannot use the phone line until an administrator approves it. Rate limited. |
| GET `/api/admin/accounts/pending`, POST `/api/admin/accounts/:type/:id/verification`, GET and POST `/api/admin/accounts/:type/:id/phones`, POST `.../coordinates` | Administrator only: review, approve, edit phone numbers and coordinates. |
| POST `/api/auth/login` `{ email, password }` | Restaurant or organization sign-in. Needs an approved account. Sets a signed HttpOnly cookie (`rr_user`, 7 days). 401 `WRONG_CREDENTIALS` is the same for a wrong password, an unknown email and the administrator account. 403 `ACCOUNT_PENDING` or `ACCOUNT_NOT_APPROVED`. 6 wrong tries per email and 20 per address in 15 minutes, then 429. |
| POST `/api/auth/login` `{ passcode }` | Administrator sign-in (`rr_admin` cookie, 8 hours). 8 wrong tries per address in 15 minutes, then 429. |
| POST `/api/auth/logout`, GET `/api/auth/me` | Clear the cookies. Who is signed in. |
| GET `/healthz` | `{ ok: true }` when the database answers, otherwise 503. |
| POST `/twilio/voice`, `/twilio/voice/outbound?callId=N`, `/twilio/status?callId=N` | Twilio webhooks (form encoded). Each needs a valid `X-Twilio-Signature`, otherwise 403. Not for browsers. |
| WebSocket `/twilio/relay?token=...` | Conversation Relay. The token is signed by the server when it answers the call. |

## Editing from the dashboards
| Method and path | Who | Purpose |
|---|---|---|
| PATCH `/api/donations/:id` | the donating restaurant, admin | Change contact, pickup window and deadline, instructions, special handling. Only while the donation is open (409 `NOT_EDITABLE` otherwise). A deadline before a promised arrival is refused (409 `DEADLINE_BEFORE_PICKUP`); a changed deadline re-runs matching. Audited as `donation.edited`. |
| PATCH `/api/pickups/:id` `{ estimatedPickupAt }` | the assigned organization, admin | Change the expected arrival, inside the pickup window. Audited as `pickup.eta_changed`. |
| POST `/api/pickups/:id/cancel`, POST `/api/donations/:id/cancel` | either side of the pickup, the donating restaurant | Cancel with a reason; the quantity reopens. |

## Voice agent operations: `/api/voice`

| Method and path | Purpose | Body (zod schema in `server/schemas.ts`) | Response |
|---|---|---|---|
| POST `/incoming-call` | Register an inbound restaurant call | `eventId, callerNumber, restaurantId?, externalCallId?, simulated` | 201 `{ duplicate, callId, restaurantId, restaurantName }` |
| POST `/calls/:id/conversation-completed` | End the restaurant conversation | `eventId, summary?, structuredResponse?` | `{ duplicate, callId, status }` |
| POST `/donations` | Create a donation and run matching | `eventId, callId?, simulated, donation` (see below) | 201 donation status object |
| GET `/donations/:id` | Query status | | `{ donationId, ref, status, quantities, pickupDeadline, simulated, unmatchedReason, reviewReasons, organizations[] }` |
| GET `/donations/:id/eligible-organizations` | Ranked eligible organizations (no phone numbers) | | `{ organizations: [{ organizationId, name, rank, score, distanceMiles, estimatedArrival, callStatus, explanation }] }` |
| GET `/organizations/:id/contact` | Server-side contact lookup. 409 without call consent or verification | | `{ organizationId, name, contactName, phone }` |
| POST `/calls/outbound` | Request an outbound call through the VoiceService | `eventId, donationId, organizationId` | 201 `{ duplicate, callId, simulated }` |
| POST `/calls/:id/status` | Call status update | `eventId, status: ringing, in_progress, no_answer, failed, completed; reason?` | `{ duplicate, callId, status }` |
| POST `/calls/:id/summary` | Add a call summary | `eventId, summary, structuredResponse?` | `{ duplicate, callId }` |
| POST `/responses` | Organization response, reserves quantity on accept | see below | `{ duplicate, outcome, reservationId?, pickupId?, confirmationCode?, acceptedQuantity?, availableAfter }` |
| POST `/pickups/confirm` | Restaurant confirmation received | `eventId, pickupId` | `{ duplicate, pickupId, status, confirmationCode }` |
| POST `/pickups/cancel` | Cancel a pickup, reopen quantity | `eventId, pickupId, reason` | `{ duplicate, pickupId, status }` |
| POST `/pickups/link` | Issue the collector's pickup link (to be sent by SMS later; no SMS is sent now) | `eventId, pickupId` | 201 `{ duplicate, sessionId, expiresAt, token, path }`. `token` and `path` are returned only on the first call, `null` on a repeat |

### Donation payload

```json
{
  "restaurantId": 1, "contactName": "Dana Whitfield", "contactPhone": "(704) 555-0111",
  "pickupAddress": "412 Maple St", "pickupDeadline": "2025-01-15T05:00:00.000Z",
  "items": [{
    "name": "Roasted chicken with rice", "category": "prepared_meals", "quantity": 30, "unit": "meals",
    "servings": 30, "packaging": "trays", "preparedAt": null, "storageMethod": "hot_held",
    "handlingHistory": null, "allergenStatus": "listed", "allergens": ["milk"]
  }],
  "specialHandling": null, "pickupInstructions": "Rear door", "notes": null
}
```

`allergenStatus` is `listed`, `none` or `unknown`. `storageMethod` includes `unknown`. Omitted or null `preparedAt`, `servings` and `handlingHistory` mean unknown.

### Organization response payload

```json
{
  "eventId": "evt-0001-abcd", "donationId": 18, "organizationId": 4, "callId": 7,
  "outcome": "accepted",
  "quantity": 25, "estimatedPickupAt": "2025-01-15T04:25:00.000Z", "pickupContact": "Dispatch",
  "handlingConfirmed": true, "channel": "voice"
}
```

`outcome`: `accepted | partial | declined | callback_requested`. Accepting requires `quantity`, `estimatedPickupAt` and `handlingConfirmed: true`. Declining accepts `declineReason` (`no_transportation, organization_closed, insufficient_storage, category_not_accepted, outside_pickup_window, no_capacity, other`) and `note`. The server decides `accepted` versus `partial` by comparing the quantity with what was available.

## Application API

| Method and path | Role | Purpose |
|---|---|---|
| GET `/session/users`, `/config`, `/clock` | any | Demo users, matching configuration, clock |
| GET `/public/stats` | public | Aggregate demonstration statistics |
| GET `/events?demoUser=<id>` | any | SSE stream of `RescueEvent` (`event: rescue`), filtered per viewer like `/activity`. `EventSource` cannot send headers, hence the query parameter. Anonymous viewers receive only `{ id, type, at }` |
| GET `/donations`, `/donations/:id` | scoped | Donation list and full tracking snapshot |
| POST `/donations` | restaurant, admin | Create (manual). Same schema as the voice donation payload plus `restaurantId` |
| POST `/donations/:id/approve-review` | admin | Release a held donation (audited) |
| POST `/donations/:id/cancel` `{ reason }` | restaurant, admin | Cancel donation and release reservations |
| POST `/donations/:id/rematch` `{ expand }` | admin | Re-run matching, optionally at the next radius |
| POST `/donations/:id/contact-next` | admin | Request a call to the next ranked organization |
| POST `/donations/:id/respond` | organization, admin | Dashboard accept/decline (same body as `/voice/responses`, `eventId` required) |
| GET `/pickups` | scoped | Pickups with codes, ETA, status |
| POST `/pickups/:id/confirm` | restaurant | Confirm a pending pickup |
| POST `/pickups/:id/status` `{ status }` | organization | `preparing, en_route, arrived, food_collected` |
| POST `/pickups/:id/handover` `{ code, collectedQuantity? }` | restaurant | Confirm handover. Only this records food as rescued |
| POST `/pickups/:id/cancel` `{ reason }` | restaurant, organization | Cancel with a required reason |
| POST `/pickups/:id/contact` | restaurant | Simulated contact (needs confirmed pickup and recipient consent) |
| GET `/organizations?q=`, `/organizations/:id` | any | Directory (contact details only for admin and the organization) |
| PATCH `/organizations/:id` | organization (own), admin | Hours, categories, capacity, storage, transport, consent, availability |
| POST `/organizations/:id/verification` `{ status }` | admin | `pending, verified, rejected` |
| GET `/organizations/:id/dashboard` | organization, admin | Incoming, opportunities, accepted, upcoming, completed, history |
| GET `/restaurants` | any | Restaurant list with masked phone numbers |
| GET `/restaurants/:id` | restaurant (own), admin | Full contact details |
| GET `/calls`, `/activity`, `/notifications` | scoped | Lists |
| GET `/analytics` | restaurant (own), admin; 403 for organizations and anonymous | Impact metrics. Optional `?range=7d\|30d\|90d\|all\|custom` (`custom` needs `from` and `to`, `YYYY-MM-DD`, app time zone); no parameters means all time; a bad range is `400`. Adds `range`, `headline` (`mealsRescued`, `otherQuantities`, `donations` {`relevant`, `completed`, `partial`, `inProgress`, `unsuccessful`, `cancelled`}, `avgMatchingMinutes`) and `rescuedByDay`; earlier fields are unchanged. A donation belongs to the period it was created in |

## Live pickup tracking
See [docs/LIVE_TRACKING.md](docs/LIVE_TRACKING.md) for behavior, privacy and limits. All responses send `Cache-Control: no-store`.

### Viewer and coordinator endpoints (demo-user authenticated)
| Method and path | Role | Response |
|---|---|---|
| POST `/pickups/:id/tracking-link` | assigned organization, admin | 201 `{ sessionId, token, path, expiresAt }`. The token is shown once and revokes any earlier link |
| GET `/pickups/:id/tracking` | restaurant (own), assigned organization, admin | `{ track: VehicleTrack \| null }` |
| GET `/donations/:id/tracking` | restaurant (own), assigned organizations (own pickups only), admin | `{ tracks: VehicleTrack[] }` |
| POST `/tracking/stream-ticket` `{ donationId }` | same as above | 201 `{ ticket, expiresInMs }`. Single use, valid 60 s |
| GET `/tracking/stream?ticket=` | ticket holder | SSE: `snapshot` `{ tracks }`, then `track` (one `VehicleTrack`) per change, `heartbeat` `{ serverNow }` every 15 s |

### Collector endpoints: `/api/collect` (`Authorization: Bearer rrp_…`)
| Method and path | Body | Response |
|---|---|---|
| GET `/session` | | Collector view: pickup, restaurant address and instructions, quantities, session status, intervals, expiry |
| POST `/start` | `{ consent: boolean }` (required) | Collector view. Moves a confirmed pickup to `en_route`. `false` starts without sharing |
| POST `/positions` | `{ lat, lon, accuracy, heading?, speed?, timestamp }` (ms epoch, device time) | 202 `{ acceptedAt, nextInMs }` |
| POST `/gps-state` | `{ state: ok, denied, unavailable, timeout, low_accuracy, hidden, offline }` | `{ ok }` |
| POST `/pause`, `/resume`, `/stop` | | `{ ok, status }`. Requires earlier consent |
| POST `/arrived`, `/collected` | | `{ status }`. Neither records food as rescued |
| POST `/delay` | `{ minutes, note? }` | `{ statedEta }` |
| POST `/cancel` | `{ reason }` | `{ ok }`. Cancels the pickup and reopens its quantity |

Errors: 401 unknown or revoked token; 410 session closed or expired; 409 `SHARING_NOT_ACTIVE`, `NO_CONSENT`, `AWAITING_CONFIRMATION`; 400 `CONSENT_REQUIRED`, `INVALID_POSITION`, `INVALID_GPS_STATE`; 429 `RATE_LIMITED`, `TOO_MANY_ATTEMPTS`, or positions sent faster than `TRACKING_MIN_INTERVAL_MS`.

### `VehicleTrack`
Defined in `shared/tracking.ts`: `pickupId, sessionId, donationId, organizationId, organizationName, pickupStatus, sessionStatus, gpsState, endedReason, simulated, consentAt, position { lat, lon, accuracyM, heading, speedMps, recordedAt, receivedAt, source }, trail [[lat, lon, receivedAt]], statedEta, route, routeStatus, straightLineMeters, destination { lat, lon }, serverNow`. Clients derive the display state with `computeTrackState`. `position`, `trail` and `route` are empty once the session ends.

- `route` (`RouteInfo | null`): `provider` (`google` | `mock`), `simulated`, `geometry` (remaining path `[[lat, lon]]` from the vehicle's projected position to the restaurant), `distanceMeters`, `durationSeconds`, `computedAt`, `remainingMeters`, `remainingSeconds`, `etaAt`, `deviationMeters`, `offRoute`, `recalculations`. It is present only while the pickup is confirmed, preparing or en route and has a position. Routes arrive asynchronously and are pushed as a normal `track` stream event.
- `routeStatus`: `{ state, provider, simulated, message }` with `state` one of `disabled`, `waiting`, `pending`, `ok`, `recalculating`, `error`, `limit_reached`, `not_applicable`.
- `statedEta` is the collector's own estimate. It is never derived from the route.

`GET /config` includes `tracking.routingProvider` (`google`, `mock` or `none`) and `tracking.routingSimulated`. It never includes a key.

## Simulator (development only): `/api/simulator`

Disabled automatically when `NODE_ENV=production` unless `ENABLE_SIMULATOR=true`.

`POST /reset` wipes every record and re-seeds. `POST /reset-demo-records` `{ dryRun? }` removes only demo-created records and returns `{ dryRun, removed: { donations, calls, trackingSessions, activity, processedEvents } }` (see [DEMO_GUIDE.md](DEMO_GUIDE.md)). Other routes: `POST /late-night-scenario`, `POST /donations/:id/auto-run`, `POST /donations/:id/complete-pickups`, `POST /pickups/:id/advance`, `GET /donations`, `GET /donations/:id`, `GET|POST /clock`, `POST /clock/advance`, `POST /reset`, `POST /pickups/:id/gps/start` (labeled simulated tracking session), `POST /tracking/:sessionId/position` `{ lat, lon, accuracy, heading?, speed? }` (simulated sessions only).
