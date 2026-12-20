# Visualization event contract

For the existing 2D schematic and the interactive Three.js / React Three Fiber neighborhood. See [3D_TRACKING.md](3D_TRACKING.md) for assets, interactions and verification.

## Rule

A renderer is a pure view. It receives a `RescueScene` (built from a snapshot) and a stream of `RescueEvent`s. It does not fetch data, call the API, or store business state. Swap renderers in `src/components/tracking/index.ts` by exporting a component with `VisualizationProps`.

```ts
interface VisualizationProps {
  scene: RescueScene;                       // snapshot-derived state
  recentEvents: RescueEvent[];              // newest first, for animation triggers
  selectedOrganizationId?: number | null;
  onSelectOrganization?: (id: number | null) => void;
}
```

## Inputs

1. **Snapshot**: `GET /api/donations/:id` (full state: items, quantities, matches, reservations and pickups, calls, activity). Refetch on any event for the donation, or on reconnect.
2. **Stream**: `GET /api/events` (SSE, `event: rescue`, `id: <activity id>`). Each message is a `RescueEvent`:

```ts
{ id: number; type: RescueEventType; donationId: number | null; at: string /* app clock, ISO */;
  actor: string; message: string; data: Record<string, unknown>; simulated: boolean }
```

`id` is monotonic. De-duplicate with it. After reconnecting, refetch the snapshot and discard events with `id` already applied. Events are filtered client-side by `donationId`.

## RescueScene

Built by `buildScene` in `src/components/tracking/scene.ts`.

- `restaurant` and `organizations[]`: `eastMiles`, `northMiles` offsets from the restaurant (simulated coordinates, planar approximation), `distanceMiles` (straight-line), `state`, `quantity`, `detail`.
- `estimatedPickupAt` (optional, on nodes): copied from the existing reservation estimate for the vehicle label; no route-derived ETA is calculated.
- `state` values: `source, excluded, eligible, contacting, declined, no_answer, callback, accepted, confirmed, en_route, arrived, collected, completed, cancelled`.
- `links[]`: `call` (outbound call in progress) and `assignment` (reserved or confirmed quantity).
- `totals`: offered, matched, collected, unit.
- `urgent` (optional): active donation within one hour of its deadline, derived using snapshot `now`.
- `simulated`: copied from the donation snapshot; the 3D renderer gates vehicle motion on it.

## Movement rule

Never animate an organization as moving unless a status event reports it. `en_route` and `arrived` are status events, not positions. No real location data exists. A renderer may show a stationary "en route" marker, or a clearly labeled simulated demo path started by the `pickup.status_changed` event. It must not interpolate a vehicle along a route as if it were tracked, and it must keep the "Simulation mode" label and the straight-line distance caveat.

## Event catalog

`data` fields are in addition to the common envelope. Types come from `shared/events.ts`.

| Type | Meaning | `data` | Suggested visual |
|---|---|---|---|
| `call.inbound_received` | Restaurant called | `callId, restaurantId` | Pulse at restaurant |
| `donation.created` | Donation registered | `source, totalQuantity, itemCount, warnings` | Food cargo appears at restaurant |
| `donation.needs_review` | Held for manual review | `reasons[]` | Restaurant marker amber, no outbound activity |
| `donation.review_approved` | Operator released it | `note` | Clear hold |
| `matching.completed` | Candidates evaluated | `eligible, excluded, radiusMiles` | Show organizations, grey out excluded |
| `matching.expanded` | Radius widened | `radiusMiles` | Expand range ring |
| `matching.unmatched` | None eligible | `reason` | Range ring with no eligible nodes |
| `call.outbound_initiated` | Call placed (simulated) | `callId, organizationId` | Animated link restaurant to organization |
| `call.ringing` / `call.answered` | Call progress | `callId` | Link state |
| `call.no_answer` / `call.failed` | Not reached | `callId, reason` | Link ends, node amber |
| `call.declined` | Declined | `organizationId, reason, declineReason, callId` | Node red, show reason |
| `call.accepted` / `call.partial_accepted` | Accepted all or part | `organizationId, quantity, estimatedPickupAt, callId` | Split portion of cargo toward node |
| `call.callback_requested` | Asked for callback | `organizationId, callId` | Node amber |
| `call.summary_added` | Summary stored | `callId` | None |
| `reservation.created` | Quantity held | `organizationId, reservationId, quantity, expiresAt, estimatedPickupAt` | Reserved portion, countdown to `expiresAt` |
| `reservation.confirmed` | Restaurant confirmed | `organizationId, reservationId, quantity` | Solid assignment link |
| `reservation.expired` / `reservation.released` | Held quantity freed | `organizationId, reservationId, quantity, reason` | Portion returns to restaurant |
| `pickup.status_changed` | Recipient progress | `organizationId, pickupId, status, locationSource: "status_event_only"` | Node state change (see Movement rule) |
| `pickup.handover_completed` | Handover confirmed | `organizationId, pickupId, collectedQuantity, reservedQuantity` | Portion delivered, count as rescued |
| `pickup.cancelled` | Pickup cancelled | `organizationId, reservationId, quantity, reason` | Portion returns to restaurant |
| `donation.reopened` | Quantity reopened | `quantity, previousStatus` | Unclaimed portion highlighted |
| `donation.completed` | All food collected | `collected` | Completion state |
| `donation.partially_completed` | Deadline with partial collection | `collected, reason` | Partial state |
| `donation.expired` | Deadline passed | `collected, reason` | Expired state |
| `donation.cancelled` | Cancelled | `reason` | Cancelled state |
| `contact.simulated` | Simulated restaurant-to-recipient contact | `pickupId, organizationId` | Optional |
| `clock.changed` | Demo clock changed | `now` | Update displayed time |
| `organization.verified`, `system.reset` | Admin / reset | | Refetch everything on `system.reset` |

## State derivation

Prefer the snapshot over replaying events: each event is a hint to animate a transition, and the snapshot is the truth. Quantities: `quantities.offered, reserved, confirmed, collected, available, remaining`. Rescued food is `collected` only.

## Time

`at` and snapshot `now` use the application (demo) clock, which can be frozen or shifted. Do not use the browser clock for deadlines. Use the session clock.
