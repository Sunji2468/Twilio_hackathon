# Live pickup tracking

A collector can choose to share their location while they drive to the restaurant. The restaurant's dashboard then shows where they are, how fresh the location is, and the straight-line distance to the restaurant. Sharing is opt-in for each pickup and stops automatically when the pickup ends.

GPS location is never proof of collection. Food is recorded as rescued only when the restaurant confirms the handover with the pickup code (`POST /api/pickups/:id/handover`), the same as before tracking existed.

## How it works

1. After an organization accepts and the restaurant confirms, the assigned organization (dashboard **Copy pickup link**) or the voice agent (`POST /api/voice/pickups/link`) issues a pickup link: `/collect#rrp_…`.
2. The collector opens the link on their phone. The page moves the token from the URL fragment into `sessionStorage` and removes it from the address bar, so it does not end up in browser history, server logs or `Referer` headers.
3. The page explains what will be shared and with whom. **Start pickup and share location** stays disabled until the collector ticks the consent box. **Start pickup without sharing location** is always available.
4. Only after consent does the page call `navigator.geolocation.watchPosition`. It sends the latest reading every `TRACKING_SEND_INTERVAL_MS` (5 s by default), not every reading.
5. The restaurant dashboard opens an authorized server-sent event stream and updates each collector's card and the coordinate view as positions arrive, without reloading.
6. Sharing ends at handover, cancellation, release, donation end or link expiry. The server closes the session, stops accepting positions (HTTP 410) and hides the last position.

## Display states

| State | Meaning |
|---|---|
| Not started | Link issued; the collector has not started the pickup |
| Live GPS | A real device reading arrived within `TRACKING_STALE_AFTER_MS` (45 s by default) |
| GPS stale | The last real reading is older than the stale window. The reason is shown when known (page in background, device offline) |
| GPS unavailable | Sharing is paused or stopped, permission was denied, the device has no fix, or no reading has arrived yet |
| Simulated GPS | Positions come from the labeled GPS simulator. Never shown as real |
| Tracking ended | The pickup was completed, cancelled or the link expired |

The dashboard never moves a real vehicle forward on its own. A stale vehicle stays at its last reported position. The 3D neighborhood's illustrative van animation is turned off for any pickup that has real GPS.

## Routing, distance and ETA

Each tracking card shows four figures, each labeled for what it is:

| Figure | Source | Label |
|---|---|---|
| Route ETA and time left | Routing provider, scaled to the part of the route still ahead | "Google route, traffic-aware" or "Simulated route (not real roads)" |
| Driving distance left | Routing provider, same scaling | "Google route" or "Simulated route" |
| Distance | Great-circle distance from the latest reading to the restaurant | "straight-line" and "Not a driving distance" |
| Arrival | Time the collector stated at acceptance or with **Report a delay** | "stated by collector" and "Not calculated from the route" |

When tracking is stale or paused, the route figures are marked "as of last update". Ended pickups show none.

### Providers (`server/services/routing/`)

- `RoutingService` keeps one route per tracking session in memory. It asks the provider for a route on the first accepted position, then projects every later position onto the route to get the remaining distance, remaining time and ETA (`receivedAt` + remaining time). Routes are requested only while the pickup is confirmed, preparing or en route. They are dropped at arrival and when the session ends.
- `GoogleRoutingProvider` calls the Routes API `directions/v2:computeRoutes` with `travelMode: DRIVE`, `routingPreference: TRAFFIC_AWARE`, the device heading when known, and the field mask `routes.duration,routes.distanceMeters,routes.polyline.encodedPolyline`. The polyline is decoded into road-following geometry. Auth, quota, no-route, malformed-response and timeout failures are mapped to clear messages that never contain the key.
- `MockRoutingProvider` is used when no Routes key is configured. It invents a street-grid path with turns, a fixed urban speed (9 m/s) and a delay per turn. Every mock route has `simulated: true` and is labeled "Simulated route" everywhere, dashed in the coordinate view and violet on the 3D map.

### Deviation and recalculation

A reading counts as off route when it is farther from the route than `ROUTING_DEVIATION_METERS` (75 m) or its own accuracy, whichever is larger. Readings less accurate than 100 m never count. After `ROUTING_OFF_ROUTE_READINGS` (2) consecutive off-route readings, the route is recalculated from the current position. Recalculation is limited in four ways:

- at most once per `ROUTING_MIN_RECALC_INTERVAL_MS` (30 s) per pickup, which is also the retry delay after a failure;
- at most `ROUTING_MAX_RECALCS_PER_PICKUP` (10) recalculations per pickup, after which the card says the figures may be inaccurate;
- at most `ROUTING_MAX_REQUESTS_PER_MINUTE` (60) provider requests per minute across all pickups;
- a failed recalculation keeps the previous route and says so.

Every pickup has its own route, so simultaneous pickups are routed independently.

## Photorealistic 3D map

The **Photorealistic 3D** mode (`src/components/tracking/photoreal/`) uses the same `VehicleTrack` data as the other views:

- **Places:** a marker for the restaurant and for each recipient organization holding an allocation.
- **Vehicles:** one 3D van (`/models/rescue/van.glb`, a `Model3DInteractiveElement`) per pickup with a position, plus a label marker with the organization and state. Vans are enlarged with camera distance so they stay visible. Heading comes from the device when it reports one, otherwise from the direction of the last real move of at least 8 m.
- **Routes:** the remaining route for each pickup as a `Polyline3DElement`. Blue is a Google route, violet a simulated route, amber off route, grey stale.
- **Motion:** `VehicleMotion` (`src/tracking/motion.ts`) glides a van from where it is drawn to the newly reported point over at most 1 s (and less than the reporting interval). It never moves past the reported point and never moves between reports. Gaps over 300 m are drawn as a jump. Stale and unavailable vehicles freeze at their last reported position, labeled "last known". Animation frames are requested only during a glide.
- **Camera:** **Restaurant view**, **Show all pickups** (frames the restaurant and every van), and **Follow** for one vehicle, from the panel or by clicking the van or its label. While following, the camera re-centers on each new reported position, not on a predicted one.
- **Panels:** the existing RescueRelay donation and recipient panels stay on the map. A **Pickup vehicles** panel reuses the dashboard `TrackRow`, with state, latest update, pickup progress and the labeled figures. Panels keep clear of the bottom strip where Google shows its logo and attribution.

Without a Maps key the mode shows the existing setup message, and the **Live pickup tracking** card still shows positions, routes, follow, all-pickups and restaurant views in its coordinate view.

Two model settings could not be checked without a key: `MODEL_TILT` (270°, from Google's glTF samples) and `MODEL_HEADING_OFFSET` (180°, from the van's nose pointing along glTF −Z). They live in `photorealModel.ts`. Check them the first time the map renders with a real key.

## Privacy and security

- **Who can see a location:** the donation's restaurant, the assigned organization for that pickup, and administrators. Any other viewer gets 403. Locations are never in public pages, `/api/events`, or `activity_logs`. The activity log records only lifecycle messages such as "agreed to share location" or "location permission was denied".
- **Pickup links:** `rrp_` plus 32 random bytes (base64url). Only the SHA-256 hash is stored. The token is shown once. Issuing a new link revokes the previous one, and there is one open session per pickup. Links expire after `TRACKING_LINK_TTL_MINUTES` (12 hours by default).
- **Collector authentication** uses only the bearer token, not the demo user. Requests are rate-limited per token (120 per minute), invalid tokens are rate-limited per client address (20 per 5 minutes), and positions arriving faster than `TRACKING_MIN_INTERVAL_MS` get HTTP 429.
- **Stream authentication:** `EventSource` cannot send headers, so the dashboard first gets a single-use ticket valid for 60 s (`POST /api/tracking/stream-ticket`) and opens `/api/tracking/stream?ticket=…`.
- **Validation:** latitude and longitude ranges, `0,0` rejected, accuracy worse than 2 km rejected, heading 0–360, device timestamps no more than 2 minutes in the future or 10 minutes old.
- **Retention:** only the last `TRACKING_MAX_TRAIL_POINTS` (30) positions are kept per session. All positions are deleted `TRACKING_RETENTION_MINUTES` (60) after the session ends. Session rows keep only status and timestamps.
- All tracking responses send `Cache-Control: no-store`.

## Browser limits (stated honestly)

- There is **no background tracking**. Browsers pause or throttle geolocation when the tab is hidden or the phone is locked. The page reports `hidden`, and the restaurant sees the location go stale. The collector page asks them to keep it open with the screen on.
- The page reports `denied`, `unavailable`, `timeout`, `low_accuracy`, `offline` and `hidden` so the restaurant sees a reason instead of a frozen dot.
- While offline the page keeps the newest reading and sends it when the connection returns. It does not replay a backlog.
- Geolocation needs a secure context. `localhost` works for development, but a phone on the LAN needs HTTPS.

## Simulated GPS

`/simulator` has a GPS simulator that drives a labeled simulated session along a path (`POST /api/simulator/pickups/:id/gps/start`, then `POST /api/simulator/tracking/:sessionId/position`). These sessions are flagged `simulated`, are shown as "Simulated GPS", and cannot submit positions to real sessions. The simulator is disabled in production unless `ENABLE_SIMULATOR=true`.

## Timekeeping

Tracking uses real wall-clock time, not the demo clock, because GPS readings are real-world events. With a frozen or shifted demo clock the "Last update" times on tracking cards can therefore differ from other demo timestamps on the page.

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `TRACKING_SEND_INTERVAL_MS` | 5000 | How often the collector page sends its latest reading |
| `TRACKING_MIN_INTERVAL_MS` | 2000 | Faster submissions get HTTP 429 |
| `TRACKING_STALE_AFTER_MS` | 45000 | A live position older than this is shown as stale |
| `TRACKING_LINK_TTL_MINUTES` | 720 | Pickup link lifetime |
| `TRACKING_MAX_TRAIL_POINTS` | 30 | Positions kept per session |
| `TRACKING_RETENTION_MINUTES` | 60 | Positions deleted this long after a session ends |
| `ROUTING_PROVIDER` | `google` with a key, else `mock` | `google`, `mock` or `none` (`none` shows straight-line distance and stated arrival only) |
| `GOOGLE_ROUTES_API_KEY` | empty | Server-side Routes API key. Never sent to browsers. `google` without it falls back to `mock` with a startup warning |
| `ROUTING_TIMEOUT_MS` | 8000 | Routes API request timeout |
| `ROUTING_DEVIATION_METERS` | 75 | Off-route threshold |
| `ROUTING_OFF_ROUTE_READINGS` | 2 | Consecutive off-route readings before recalculating |
| `ROUTING_MIN_RECALC_INTERVAL_MS` | 30000 | Minimum time between route requests per pickup |
| `ROUTING_MAX_RECALCS_PER_PICKUP` | 10 | Recalculation cap per pickup |
| `ROUTING_MAX_REQUESTS_PER_MINUTE` | 60 | Provider request budget across all pickups |
| `VITE_GOOGLE_MAPS_API_KEY` | empty | Browser key for the photorealistic map (Maps JavaScript API). Public by design; restrict it by HTTP referrer |

### Google keys

Use two keys. The browser key (`VITE_GOOGLE_MAPS_API_KEY`, in `.env.local`) is visible to anyone who loads the page, so restrict it to the Maps JavaScript API and your site's referrers. The server key (`GOOGLE_ROUTES_API_KEY`) should be restricted to the Routes API, and to your server's IP addresses where possible. Put it in `.env` (git-ignored), which the server loads at startup (`server/env.ts`; variables already set in the shell take precedence), or export it in the environment. It is read only by the server and never appears in `/api/config` or any response. `/api/config` reports only `tracking.routingProvider` and `tracking.routingSimulated`.

## Verification

### Live tracking: `scripts/verify-live-tracking.mjs`

A two-session browser test with Playwright: one restaurant context and two collector contexts using emulated geolocation. It must run against an isolated database:

```sh
PORT=3077 DATABASE_PATH=/tmp/rr-live-e2e.db TRACKING_STALE_AFTER_MS=12000 TRACKING_SEND_INTERVAL_MS=3000 npx tsx server/index.ts &
RESTART_CMD=/path/to/restart-script.sh node scripts/verify-live-tracking.mjs
```

It checks live updates without a page reload, permission denial, staleness while offline, recovery after reconnecting, dashboard stream reconnection after a server restart, cancellation, arrival not counting as rescue, handover ending the session (HTTP 410 for later positions), cross-restaurant access denial, and the absence of coordinates in the public activity log. Results go to `docs/screenshots/live-tracking/`.

### Map and routing: `scripts/verify-map-routing.mjs`

This test uses one restaurant session and two collector sessions with emulated GPS, the mock routing provider, and `scripts/e2e/google-maps-stub.js` in place of the Google Maps script. The stub is a test double. It renders no imagery and only records what the app asks the map to draw. The page and screenshots show a "TEST STUB" banner.

```sh
VITE_GOOGLE_MAPS_API_KEY=e2e-stub-not-a-real-key npm run build
PORT=3078 DATABASE_PATH=/tmp/rr-map-e2e.db ROUTING_PROVIDER=mock ROUTING_MIN_RECALC_INTERVAL_MS=4000 \
  TRACKING_STALE_AFTER_MS=12000 TRACKING_SEND_INTERVAL_MS=2000 TRACKING_MIN_INTERVAL_MS=1000 npx tsx server/index.ts &
BASE=http://localhost:3078 node scripts/verify-map-routing.mjs
npm run build   # rebuild afterwards without the stub key
```

It checks markers at the restaurant and recipient coordinates, and two independent vans at the reported positions. It checks separate labeled routes ending at the restaurant, and the labeled route ETA, driving distance, straight-line distance and stated arrival. It checks a glide to each report with no overshoot and no movement between reports, and a heading that follows travel. It checks follow (from the panel and by clicking the van), show all pickups and restaurant view. It checks off-route detection, one controlled recalculation and none while back on route. It checks a frozen "last known" van and grey route when stale, GPS unavailable when paused, recovery after reconnecting, the coordinate view's routes and focus modes, and route removal at arrival and van removal at handover. Results go to `docs/screenshots/map-routing/`.

Unit tests cover polyline decoding and path projection, the mock and Google providers (request body, headers, field mask, parsing, error mapping without the key, timeout), the routing service (first route, remaining figures, deviation, cooldown, recalculation cap, global budget, failures, separate sessions), vehicle motion, and the map layer manager against fake map elements.

**What this verifies:** RescueRelay's tracking, routing and map-integration code in desktop Chromium with emulated geolocation.

**Not verified:**
- GPS on a physical phone, or behavior with a locked phone or background tab on real iOS or Android.
- Google's photorealistic rendering: tiles, van placement, scale, orientation (`MODEL_TILT`, `MODEL_HEADING_OFFSET`) and occlusion. No Maps key is available in this repository.
- Real Google Routes API responses. No Routes key is available. The provider is tested only against Google's documented request and response shapes.
