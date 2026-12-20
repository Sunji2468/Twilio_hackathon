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

## Distance and ETA

- Distance is the great-circle distance from the latest reading to the restaurant, always labeled "straight-line" and "Not a driving distance".
- No route-based ETA is computed. The dashboard shows the arrival time the collector stated (at acceptance, or updated with **Report a delay**), labeled "stated by collector".
- `VehicleTrack.route` is a seam for a future routing provider and is always `null` today. No external routing API is called.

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

## Verification

`scripts/verify-live-tracking.mjs` runs a two-session browser test with Playwright: one restaurant context and two collector contexts using emulated geolocation. It must run against an isolated database:

```sh
PORT=3077 DATABASE_PATH=/tmp/rr-live-e2e.db TRACKING_STALE_AFTER_MS=12000 TRACKING_SEND_INTERVAL_MS=3000 npx tsx server/index.ts &
RESTART_CMD=/path/to/restart-script.sh node scripts/verify-live-tracking.mjs
```

It checks live updates without a page reload, permission denial, staleness while offline, recovery after reconnecting, dashboard stream reconnection after a server restart, cancellation, arrival not counting as rescue, handover ending the session (HTTP 410 for later positions), cross-restaurant access denial, and the absence of coordinates in the public activity log. Results and screenshots go to `docs/screenshots/live-tracking/`.

**What this verifies:** browser behavior with emulated geolocation in desktop Chromium.

**Not verified:** GPS on a physical phone, behavior with a locked phone or backgrounded tab on real iOS or Android, accuracy in the field, Google Maps rendering of tracked vehicles (the photorealistic view has no API key in this repository and does not yet draw vehicles), and any route-based ETA (none exists).
