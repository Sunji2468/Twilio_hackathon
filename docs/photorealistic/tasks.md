# Photorealistic 3D: tasks

Legend: [x] done · [ ] to do · ⏸ waiting for approval

## Stage 1: minimal Charlotte map
- [x] Branch `feature/photorealistic-3d` from `feature/geographic-3d`.
- [x] Git-ignore `.env.local` / `.env.*.local`; add an empty `VITE_GOOGLE_MAPS_API_KEY` to `.env.example`.
- [x] `src/photoreal/config.ts`, `src/photoreal/loader.ts`.
- [x] `Photoreal3D.tsx`: Map3DElement (SATELLITE/HYBRID), angled home camera, reset view, error panels with mode switching.
- [x] Add the "Photorealistic 3D" mode to `TrackingVisualization`.
- [x] `tests/photoreal.test.ts`.
- [x] Typecheck, tests, production build.
- [x] Screenshot of the no-key fallback state.
- [x] Real loading path exercised with a deliberately invalid key: Google script and Map3DElement load; rejection is shown as "Google rejected the API key" with the code in about 0.9 s (`stage1-invalid-key.png`).
- [ ] Screenshot of the keyed map over Charlotte, and visual coverage check (**needs `VITE_GOOGLE_MAPS_API_KEY`**).
- ⏸ Approval.

## Stage 2: markers ⏸
## Stage 3: panels, call connections, pickup routes ⏸
## Stage 4: van model (Model3DElement) and camera animations ⏸
