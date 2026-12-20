# Photorealistic 3D (Google Maps 3D): requirements

Status: **Stage 1 implemented, awaiting a key-verified screenshot and approval.** Branch `feature/photorealistic-3d` (based on `feature/geographic-3d`).

## Decision

Use Google's photorealistic 3D imagery through the Maps JavaScript API (`Map3DElement`, `maps3d` library) instead of extending the procedural geographic city. CesiumJS is not used unless the native API proves insufficient.

## Requirements

### Map (Stage 1)
- **P1.** Render Google photorealistic 3D buildings, streets, trees and surroundings with `Map3DElement` in `SATELLITE` mode, switchable to `HYBRID` (labels).
- **P2.** Start centred on Charlotte, NC with an angled aerial camera (tilt about 60°, range about 1.8 km).
- **P3.** Zoom, rotate and pan use the native 3D gestures and controls. A **Reset view** control flies back to the home camera.
- **P4.** Coverage is verified visually; the API exposes no coverage signal. Where mesh coverage is missing, Google drapes imagery over terrain, and the UI says so.

### Configuration and safety
- **P5.** The key comes only from `VITE_GOOGLE_MAPS_API_KEY` (for example in `.env.local`). It is never hardcoded or committed. `.env.local` and `.env.*.local` are git-ignored. `.env.example` has an empty placeholder.
- **P6.** A Google Maps **Demo Key** works the same way. It is a real API key obtained while signed in to a personal Google account, limited to about 100 requests per API per day, for prototyping only.
- **P7.** A Maps JavaScript key is public by design (it ships to the browser). Documentation tells users to restrict it by HTTP referrer and API.
- **P8.** Google's logo, attribution and terms links stay visible and are never covered by RescueRelay overlays.

### Failure handling
- **P9.** Missing key, invalid or unauthorised key (`gm_authFailure`), script load failure, timeout and map initialisation failure (`gmp-error`) each show a specific message with how to fix it, plus buttons to switch to the 3D neighborhood or the 2D map.
- **P10.** The Maps script loads only when the Photorealistic 3D mode is opened. No other mode makes Google requests.

### Integration
- **P11.** The visualization switch offers Photorealistic 3D alongside Geographic 3D (prototype), 3D neighborhood (still the default) and 2D map. None of the existing modes change.
- **P12.** No backend, matching, database or voice simulator changes. The development database is not reset.

### Later stages (not started; each needs approval)
- **Stage 2.** Restaurant and organization markers at stored coordinates, labeled "fictional, approximate"; camera focus on selection.
- **Stage 3.** The existing panels (donation, counters, responses, call status, timeline, pickup confirmation, simulation badge), blue call connections, green confirmed pickup routes, arrival and completion indicators.
- **Stage 4.** The existing van GLB via `Model3DElement` (simulated movement only, labeled), and camera animations.
- No invented traffic or verified routes. Road-following routes come only from a future routing provider, labeled as samples until then.
