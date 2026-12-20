# Geographic 3D visualization: tasks

Legend: [x] done · [ ] to do · ⏸ blocked on approval

## Phase 0: checkpoint
- [x] Commit the existing 3D neighborhood work on `main` (`cdab3e3`) and create `feature/geographic-3d`.
- [x] Remove the unused `maplibre-gl` dependency (superseded by the Overpass decision).

## Phase 1: data (R1 to R6)
- [x] `scripts/fetch-osm-area.mjs`: Overpass query, mirror fallback, retry with backoff, normalization, no business names.
- [x] Save `public/geo/plaza-midwood.json` (248 buildings, 372 roads, 80 areas, 204 trees, 5 lamps).
- [x] `public/geo/README.md`: ODbL notice and attribution.
- [x] `src/geographic/types.ts`, `provider.ts` (interface + static file provider).
- [x] `projection.ts`, `block.ts`.

## Phase 2: one detailed block (R7 to R16), the current milestone
- [x] `facade.ts`: height provenance, archetypes, palettes, edge roles, bays (deterministic).
- [x] `streets.ts`: widths, lane plans.
- [x] Extract `sceneryKit.ts` and `SceneLighting.tsx` from the neighborhood without behaviour changes.
- [x] `facadeTextures.ts`, `buildingGeometry.ts`, `facadeDetails.ts`, `streetGeometry.ts`, `GeoScenery.tsx`, `GeoCity3D.tsx`.
- [x] Add the third mode to `TrackingVisualization` (the neighborhood stays the default).
- [x] `tests/geographic.test.ts`.
- [x] Typecheck, tests, production build.
- [x] Browser screenshot of the block, and a neighborhood screenshot to confirm no regression (`docs/screenshots/geographic/`).
- ⏸ **Stop for visual approval.**

## Known issues found during the prototype
- The shared AO decal texture stores its falloff in the alpha channel, but `alphaMap` reads green, so it renders as a square. It is subtle in the neighborhood and was left unchanged there (out of scope); the geographic scene omits it.
- Tree species are hashed from projected position, so a projection change reshuffles species (still deterministic for a given dataset).

## Phase 3: whole area (after approval)
- ⏸ Render every building in the dataset with the same system; merge per material; check the draw-call budget.
- ⏸ Context fade at the dataset edge; camera bounds.

## Phase 4: tracking integration (after approval, R21 to R23)
- ⏸ Decide how stored coordinates relate to the area (vector tiles vs. labeled demo re-anchoring).
- ⏸ Markers using the six Blender models, labeled "fictional, approximate"; never placed on a real building.
- ⏸ Reuse `TrackingPanels`, `TrackingMetrics`, `RescueTimeline`; call arcs; assignments; completed state.
- ⏸ `RoutingProvider` interface with `SampleRoutingProvider`: road-following polylines snapped to the OSM graph, labeled "sample route".
- ⏸ Van animation along sample routes, kept behind the existing `canAnimatePickup` simulation gate.

## Phase 5: docs and verification
- ⏸ Update `docs/3D_TRACKING.md`, `README.md`, `ARCHITECTURE.md`.
- ⏸ Extend `scripts/browser-tracking.mjs` for the geographic mode.
