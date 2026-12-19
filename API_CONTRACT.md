# API contract

Local application endpoints only. Base path `/api`. JSON in and out.

## Conventions

- **Demo user**: the web app sends `X-Demo-User: <users.id>`. Real authentication is a pre-deployment task.
- **Errors** always use:
  ```json
  { "error": { "code": "VALIDATION_ERROR", "message": "Request validation failed", "details": [{ "path": "items.0.quantity", "message": "..." }] } }
  ```
  Codes include `VALIDATION_ERROR` (400), `INVALID_ID` (400), `UNAUTHORIZED` (401), `FORBIDDEN` (403), `NOT_FOUND` (404), and conflicts (409) such as `INSUFFICIENT_AVAILABLE`, `EXCEEDS_ORG_CAPACITY`, `ORGANIZATION_NOT_ELIGIBLE`, `DONATION_UNDER_REVIEW`, `DONATION_CLOSED`, `DONATION_EXPIRED`, `ALREADY_RESERVED`, `NO_CALL_CONSENT`, `NOT_VERIFIED`, `CALL_IN_PROGRESS`, `EVENT_ID_REUSED`, `INVALID_TRANSITION`.
- **Idempotency** (voice routes): every mutating route requires a unique `eventId` (8 to 100 chars). A repeat with the same `eventId` and operation returns HTTP 200 with the stored result and `"duplicate": true`, and changes nothing. Reusing an `eventId` for a different operation returns 409 `EVENT_ID_REUSED`.
- **Optional token**: when `VOICE_API_TOKEN` is set, `/api/voice/*` requires `Authorization: Bearer <token>`.
- Times are ISO-8601 UTC. Distances are straight-line miles.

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
| GET `/events` | any | SSE stream of `RescueEvent` (`event: rescue`) |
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
| GET `/restaurants`, `/calls`, `/activity`, `/notifications` | scoped | Lists |
| GET `/analytics` | restaurant (own), admin | Metrics and chart data |

## Simulator (development only): `/api/simulator`

Disabled automatically when `NODE_ENV=production` unless `ENABLE_SIMULATOR=true`.

`POST /late-night-scenario`, `POST /donations/:id/auto-run`, `POST /donations/:id/complete-pickups`, `POST /pickups/:id/advance`, `GET /donations`, `GET /donations/:id`, `GET|POST /clock`, `POST /clock/advance`, `POST /reset`.
