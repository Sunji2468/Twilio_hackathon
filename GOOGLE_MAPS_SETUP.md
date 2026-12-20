# Google Maps Platform setup

RescueRelay works without any Google key. Keys turn on two optional features:

| Feature | Google service | Key variable | Where it is used | Without a key |
|---|---|---|---|---|
| Photorealistic 3D map (vehicles, routes, places) | **Maps JavaScript API**, 3D Maps (`maps3d` library, `Map3DElement`) | `VITE_GOOGLE_MAPS_API_KEY` | Browser. Read at **build time** by Vite | The Photorealistic 3D tab shows "Google Maps API key not configured" with buttons to switch to the 3D neighborhood or the 2D map. Live positions and routes still show in the Live pickup tracking card |
| Driving routes and route ETA | **Routes API** (`directions/v2:computeRoutes`) | `GOOGLE_ROUTES_API_KEY` | Server only. Read at **startup** | The labeled mock router is used: "Simulated route (not real roads)". Straight-line distance and the collector's stated arrival are always shown as well |

Use **two separate keys**. The browser key is public by design; the server key must stay secret.

## 1. Project and billing
1. Create or choose a project in the Google Cloud console and attach a billing account. Maps Platform APIs need billing even within free usage. A [Maps Demo Key](https://developers.google.com/maps/documentation/javascript/demo-key) works for quick prototyping of the browser map, with a small daily quota.
2. Enable the APIs:
   - **Maps JavaScript API** (`maps-backend.googleapis.com`) for the photorealistic map.
   - **Routes API** (`routes.googleapis.com`) for driving routes.
   ```bash
   gcloud services enable maps-backend.googleapis.com routes.googleapis.com --project PROJECT_ID
   ```
   If the map stays blank, the browser console shows Google's error code (for example `ApiNotActivatedMapError` or `RefererNotAllowedMapError`) and RescueRelay shows the matching message. The error code names what is missing.

## 2. Browser key: `VITE_GOOGLE_MAPS_API_KEY`
- **API restrictions:** Maps JavaScript API only.
- **Application restrictions:** HTTP referrers (websites). Add every origin that serves the app:
  - `http://localhost:5173/*` (Vite dev server)
  - `http://localhost:3001/*` (`npm start`)
  - `https://<your-production-host>/*`
- **Where to put it:** `.env.local` in the project root (git-ignored):
  ```
  VITE_GOOGLE_MAPS_API_KEY=AIza…
  ```
- **Reload:** restart `npm run dev`, or rebuild with `npm run build`. Vite embeds the value at build time, so a running build doesn't pick up changes.
- Anyone who loads the page can read this key. The referrer and API restrictions are what protect it. Also set a quota cap in the console.

## 3. Server key: `GOOGLE_ROUTES_API_KEY`
- **API restrictions:** Routes API only.
- **Application restrictions:** IP addresses of your server, if your host has stable outbound IPs. Otherwise rely on the API restriction plus a quota cap.
- **Where to put it:** `.env` in the project root (git-ignored), or the hosting platform's secret store:
  ```
  GOOGLE_ROUTES_API_KEY=AIza…
  # optional: ROUTING_PROVIDER=google   (default when the key is set)
  ```
- **Loading:** the server loads `.env` at startup (`server/env.ts`). Variables already set in the environment take precedence.
- **Exposure:** the key is sent only in the `X-Goog-Api-Key` header to `routes.googleapis.com`. It never appears in logs, `/api/config` or any API response. `/api/config` reports only `tracking.routingProvider` and `tracking.routingSimulated`.

Request settings and limits:
- Each request asks only for `routes.duration,routes.distanceMeters,routes.polyline.encodedPolyline`, with `travelMode: DRIVE` and `routingPreference: TRAFFIC_AWARE`.
- Each pickup gets one route, plus at most 10 recalculations (`ROUTING_MAX_RECALCS_PER_PICKUP`), no more than once per 30 s (`ROUTING_MIN_RECALC_INTERVAL_MS`).
- The whole server is capped at 60 requests per minute (`ROUTING_MAX_REQUESTS_PER_MINUTE`). See [docs/LIVE_TRACKING.md](docs/LIVE_TRACKING.md).

## 4. Environment variables
| Variable | Default | Notes |
|---|---|---|
| `VITE_GOOGLE_MAPS_API_KEY` | empty | Browser map key, in `.env.local`. Placeholder values such as `your-key-here` are treated as missing |
| `GOOGLE_ROUTES_API_KEY` | empty | Server routing key, in `.env` |
| `ROUTING_PROVIDER` | `google` if `GOOGLE_ROUTES_API_KEY` is set, else `mock` | `google`, `mock` or `none`. `google` without a key falls back to `mock` with a startup warning |
| `ROUTING_TIMEOUT_MS` | 8000 | Routes API timeout |
| `ROUTING_DEVIATION_METERS`, `ROUTING_OFF_ROUTE_READINGS`, `ROUTING_MIN_RECALC_INTERVAL_MS`, `ROUTING_MAX_RECALCS_PER_PICKUP`, `ROUTING_MAX_REQUESTS_PER_MINUTE` | 75, 2, 30000, 10, 60 | Recalculation and quota controls |

## 5. Keeping keys out of Git
- `.gitignore` excludes `.env` and every `.env.*` except `.env.example`. Never put a real value in `.env.example`.
- Run `npm run check:secrets` before committing. It fails on anything that looks like a Google, Twilio or OpenAI-style key, or a private key, in tracked or staged files, and on any tracked `.env` file.
- If a key is ever committed, rotate it in the Google Cloud console. Deleting the commit isn't enough.

## 6. Verification
1. **Without keys** (expected fallbacks):
   - `GET /api/config` shows `"routingProvider": "mock", "routingSimulated": true`.
   - The Photorealistic 3D tab shows the setup message.
   - Tracking cards label routes "Simulated route (not real roads)".
2. **Routes key:**
   - Restart the server. `GET /api/config` shows `"routingProvider": "google", "routingSimulated": false`.
   - Start a pickup with location sharing, for example with `npm run demo:run` or the GPS simulator. The tracking card shows "Google route, traffic-aware".
   - If Google rejects the key, the card shows the error message (for example "Google rejected the Routes API key (PERMISSION_DENIED)…"), and the previous route, if any, stays labeled.
   - Direct check:
     ```bash
     curl -s -X POST https://routes.googleapis.com/directions/v2:computeRoutes \
       -H 'Content-Type: application/json' -H "X-Goog-Api-Key: $GOOGLE_ROUTES_API_KEY" \
       -H 'X-Goog-FieldMask: routes.duration,routes.distanceMeters' \
       -d '{"origin":{"location":{"latLng":{"latitude":35.2271,"longitude":-80.8431}}},"destination":{"location":{"latLng":{"latitude":35.215,"longitude":-80.845}}},"travelMode":"DRIVE"}'
     ```
3. **Browser key:**
   - Restart `npm run dev` and open a donation's tracking page. Choose **Photorealistic 3D**.
   - Imagery around the restaurant should load, with Google's logo and attribution at the bottom.
   - With a pickup sharing location, check that each van sits on its reported position, faces its direction of travel, and stays readable at city zoom.
   - The van's orientation constants (`MODEL_TILT`, `MODEL_HEADING_OFFSET` in `src/components/tracking/photoreal/photorealModel.ts`) were set without a real render. Adjust them if the van lies on its side or drives backwards.

## 7. What has not been verified
No Google key was available while this was built.
- **Integration code:** the photorealistic map integration was tested against a stub of the Maps JavaScript API (`scripts/verify-map-routing.mjs`).
- **Routes provider:** tested against Google's documented request and response shapes (`tests/routing.test.ts`).
- **Never observed:** real imagery, van placement, scale and orientation, and live Routes API responses, including quota and error behavior.
