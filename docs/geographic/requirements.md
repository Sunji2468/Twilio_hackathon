# Geographic 3D visualization: requirements

Status: **prototype (one block) awaiting visual approval.** Branch `feature/geographic-3d`.

## Goal

Add a third tracking view, **Geographic 3D**, that renders a real Charlotte neighborhood from OpenStreetMap data. It should look like a colourful, realistic miniature city, with the visual quality of the existing 3D neighborhood applied to real road geometry and building footprints.

## Scope of the prototype (this phase)

One block only: the north side of **Central Avenue between Pecan Avenue and Thomas Avenue, Plaza Midwood**, plus the streets that bound it. Tracking overlays (markers, calls, routes, vehicles) are **out of scope until the appearance is approved**.

## Requirements

Each requirement has an ID that `design.md` and `tasks.md` reference.

### Data

- **R1. Source.** Geometry comes from OpenStreetMap, fetched once through the Overpass API by `scripts/fetch-osm-area.mjs` and saved to `public/geo/<area>.json`. The app never calls Overpass at runtime. There are no API keys or paid services.
- **R2. Provider boundary.** The scene reads data only through a `GeoDataProvider` interface, so larger areas, live Overpass (development only) or vector tiles can be added later without changing the renderer.
- **R3. Fidelity.** Road centerlines, building footprints, parking areas and mapped tree positions keep their real geometry. Projection error inside the area is under 0.5 m.
- **R4. Heights.** Every building records where its height came from: `osm-height`, `osm-levels` or `estimated`. Estimates are deterministic and are disclosed in the UI.
- **R5. No real businesses.** The dataset does not store business names, `shop` or `amenity` names. Storefront signs are blank or generic. Fictional demo organizations are always labeled "fictional, approximate location" and never presented as occupying a real business.
- **R6. Attribution.** "© OpenStreetMap contributors" with a link to the copyright page is always visible in the view. The saved dataset is a derived database under ODbL 1.0 (see `public/geo/README.md`).

### Appearance

- **R7. Materials.** Buildings use realistic materials (red and brown brick, painted brick, stucco, concrete, stone, wood siding, glass), never plain white. OSM `building:material` and `building:colour` are honoured when present.
- **R8. Variation.** Colours, materials, window rhythm, storefronts, awnings and roof equipment vary per building.
- **R9. Determinism.** Variation is a pure function of the OSM id and tags. A building looks identical on every load and every snapshot update.
- **R10. Adaptive facades.** Procedural facades fit any footprint polygon. Street-facing ground floors of commercial buildings get storefronts (glass, mullions, door, kick plate, sign band, awning). Upper floors and other walls get windows with frames, sills and lintels. Shared party walls get no windows.
- **R11. Roofs.** Flat roofs get a parapet, coping, membrane colour and rooftop units. OSM `roof:shape` is honoured when present. Without it, small untyped non-commercial footprints (under 260 m², outside commercial landuse) are treated as houses with an *estimated* hipped or gabled roof, and footprints under 32 m² as sheds. Roof provenance (`osm` or `estimated`) is shown in the building inspector.
- **R12. Streets.** Streets have dark asphalt with US markings: a double yellow centre line on multi-lane roads, white dashed lane lines, and zebra crosswalks drawn only where OSM maps a crossing. They also get light concrete sidewalks and curbs.
- **R13. Ground.** Parking lots are asphalt with stall striping. Commercial lots are hardscape. Everything else is natural green.
- **R14. Vegetation and furniture.** Mapped OSM trees use the existing species variety (round, conical, columnar). Mapped street lamps are placed. Additional lamps and parked cars are illustrative.
- **R15. Lighting.** Warm low sun, soft shadows, a cool sky fill and natural saturation, reusing the existing lighting rig.
- **R16. Disclosure.** The view states that facade details, colours, extra lamps and parked cars are illustrative, not verified real-world appearance.

### Integration

- **R17. Third mode.** The tracking visualization offers three modes: Geographic 3D, 3D neighborhood and 2D map. The existing 3D neighborhood and 2D map are unchanged and remain the default.
- **R18. Reuse.** The view reuses the existing materials (`architecturalMaterials.ts`), lighting, instanced scenery (trees, benches, cars) and, at the tracking stage, the six Blender models and the existing overlays.
- **R19. Isolation.** No changes to the backend, database, matching, events, simulation or unrelated pages. Three.js loads lazily, only when the view is opened.
- **R20. Failure.** If the dataset or WebGL fails, the view falls back to the existing 2D map with a message.

### Deferred until approval

- **R21.** Markers for the restaurant and organizations at their stored coordinates.
- **R22.** Call arcs, assignments, completed rescues and van animation.
- **R23.** Road-following sample routes, labeled as samples, behind a routing-provider interface.
- **R24.** The rest of the area and larger areas.

## Known constraint to resolve before R21

The seeded demo organizations are stored around 35.215, −80.845 (South End/Dilworth), up to 12 miles apart. Plaza Midwood is about 2 miles from that point. Before tracking integration we must choose either a city-scale provider (vector tiles) to show stored coordinates as they are, or a clearly labeled demo re-anchoring. The seed data will not be changed silently.
