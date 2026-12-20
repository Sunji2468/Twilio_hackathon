# Photorealistic 3D: design

## Modules

```
src/photoreal/config.ts        pure: read and validate VITE_GOOGLE_MAPS_API_KEY; Charlotte home camera
src/photoreal/loader.ts        load Maps JS once via @googlemaps/js-api-loader (setOptions + importLibrary('maps3d'));
                               translate gm_authFailure, network errors and timeouts into typed MapLoadError kinds
src/components/tracking/photoreal/
  Photoreal3D.tsx              lazy chunk: creates Map3DElement imperatively, mode toggle, reset view,
                               status and error panels; receives onSwitchMode from TrackingVisualization
  photoreal.css                overlay styling in the RescueRelay identity; keeps the bottom edge clear for Google attribution
```

## Loading

1. `resolveMapsKey(import.meta.env)` returns `{ ok: true, key }` or `{ ok: false, kind: 'missing-key' }`. Obvious placeholders such as `YOUR_API_KEY` are rejected.
2. `loadMaps3d(key)` calls `setOptions({ key, v: 'weekly' })` once per page, installs `window.gm_authFailure` before the first import, and races `importLibrary('maps3d')` against a 20 s timeout.
3. Errors are mapped to `missing-key`, `auth`, `quota`, `network`, `timeout` and `init` (the `gmp-error` event). Each kind has its own message in the UI.

**Verified finding:** with a rejected key, `Map3DElement` does **not** call `gm_authFailure`, does not fire `gmp-error`, and never reaches a steady state. Google reports the problem only as a console error with a documented code (for example `InvalidKeyMapError`). The view therefore:
- watches `console.error` while it is open (every message is passed through unchanged, and the original is restored on unmount) and maps documented codes to `auth` or `quota` (`OverQuotaMapError`, relevant to the Demo Key's daily limit);
- arms a 25 s watchdog after creating the map. With no steady render by then it shows a non-destructive overlay ("Keep waiting", 3D neighborhood, 2D map), so slow connections are not misreported as errors.

The loader is a singleton. After one failure the page must reload before trying another key, because the Maps API loads only once per page. The UI states this.

## Camera

- Home: the centre of Uptown Charlotte (35.2271, −80.8431), range 1 800 m, tilt 60°, heading 30°.
- Reset: `flyCameraTo({ endCamera: home, durationMillis: 1500 })`.
- Gestures: the native defaults (greedy), matching the existing 3D modes, which also capture the wheel.

## Attribution and policy

The map element renders Google's logo, imagery attribution and terms. Overlays sit at the top-left and top-right, and nothing is placed along the bottom edge. Business labels appear only in HYBRID mode and are Google's basemap. Fictional RescueRelay organizations are added in Stage 2 with explicit labels.

## Testing

- Unit (`tests/photoreal.test.ts`): key resolution (missing, blank, placeholder, valid) and error classification.
- Browser: Stage 1 screenshots of the no-key state (checked here) and the keyed map (needs a key).
