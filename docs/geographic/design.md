# Geographic 3D visualization: design

## Layers

```
scripts/fetch-osm-area.mjs  ->  public/geo/plaza-midwood.json   (offline, committed, ODbL)
                                         |
src/geographic/ (pure, no Three.js, unit tested)
  types.ts        GeoDataset schema v1
  provider.ts     GeoDataProvider interface + StaticFileGeoProvider
  projection.ts   lon/lat <-> local metres (east, north) around the area centre
  block.ts        focal block polygon from real street centerlines, point-in-polygon, selection
  facade.ts       deterministic BuildingSpec: height + provenance, archetype, palette,
                  per-edge role (storefront / windows / party wall / blank)
  streets.ts      road widths, lane offsets, marking plans
                                         |
src/components/tracking/geo/ (Three.js, lazy)
  GeoCity3D.tsx         Canvas, camera, controls, panels, attribution, mode label
  buildingGeometry.ts   walls/roof/parapet meshes from footprint + spec
  facadeDetails.ts      instanced windows, storefronts, awnings, rooftop units
  streetGeometry.ts     asphalt/sidewalk/curb ribbons, markings, crosswalks, parking stripes
  GeoScenery.tsx        trees, lamps, parked cars via the shared scenery kit
  facadeTextures.ts     small procedural brick / siding / stucco textures (canvas, cached)
shared with the neighborhood:
  architecturalMaterials.ts  (surfaceMaterials, grain, AO texture)
  sceneryKit.ts              Batch + tree/bench/car builders, extracted unchanged from NeighborhoodEnvironment
  SceneLighting.tsx          the existing key/fill/environment rig, extracted with props
```

## Coordinates

Local equirectangular projection around the dataset centre, using the WGS84 lengths of a degree at the origin latitude (about 91 037 m of longitude and 110 945 m of latitude at 35.22° N). Tests check it against Vincenty's ellipsoidal distance: the error stays under 0.5 m across the whole extract (R3). Scene axes: x = east, y = up, z = −north. One scene unit is one metre, so the neighborhood assets are scaled by a documented factor when reused.

## Data provider (R2)

```ts
interface GeoDataProvider {
  readonly id: string;
  load(area: string, signal?: AbortSignal): Promise<GeoDataset>;
}
```

`StaticFileGeoProvider` fetches `/geo/<area>.json` and validates `schema === 1`. Future providers (`VectorTileGeoProvider`, a development-only `OverpassGeoProvider`) return the same `GeoDataset`, so geometry code never knows where data came from.

## Focal block (prototype)

The polygon is built at load time from real data, not drawn by hand. It is bounded by the Pecan Avenue and Thomas Avenue centerlines, the Central Avenue centerline, and the rear lot line of OSM retail landuse `w1169188273` (latitude 35.22139). Buildings whose centroid is inside are rendered in full detail. Roads, areas and trees within 45 m of the block are rendered so the bounding streets and their intersections are complete.

## Buildings

### Height and provenance (R4)

1. `height` tag: used as is, provenance `osm-height`.
2. `building:levels`: `levels × 3.6 m + 0.9 m` parapet, provenance `osm-levels`.
3. Otherwise estimated, provenance `estimated`, by kind. **Commercial** (inside OSM retail/commercial landuse, or shop/amenity tags) gets one storey (4.9 to 5.7 m) or two (about 9 m). **Residential** (house tags, or untyped and under 260 m² outside commercial landuse) gets 3.3 or 5.8 m to the eaves plus a pitched roof of 2.2 to 3.2 m. **Shed** (garage or shed tags, or under 32 m²) is about 3 m. Storey count and jitter come from the id hash and footprint area.

Roof: OSM `roof:shape` if present, otherwise flat for commercial and estimated hipped or gabled for residential. Pitched roofs are built on the footprint's minimum-area bounding rectangle with eave overhang. This is accurate for rectangular houses and illustrative for irregular ones.

### Deterministic variation (R9)

`hash(osmId, salt)` is FNV-1a mapped to [0, 1). Every choice uses a different salt: archetype, palette, bay width, awning colour, rooftop units. There is no `Math.random` anywhere. Tests assert identical specs across calls.

### Archetypes (R7, R8)

| Archetype | Wall | Trim | Used for |
|---|---|---|---|
| `brick-red` | running-bond brick, warm reds | cream stone lintels and sills | commercial, the historic default |
| `brick-brown` | darker brown brick | dark metal | commercial |
| `painted-brick` | brick texture tinted sage, mustard, teal or cream | white | commercial |
| `stucco` | smooth stucco, terracotta, sand or olive | dark bronze | commercial and mixed |
| `concrete` | board-formed concrete | black metal, large glazing | newer or larger footprints |
| `wood-siding` | horizontal lap siding, muted colours | white | houses |

OSM `building:material` (brick, concrete, wood, stone, glass) forces the matching archetype. `building:colour` overrides the palette.

### Edge roles (R10)

For each footprint edge (outward normal from the polygon winding):

- **Party wall:** a point 0.6 m outward lies inside another footprint. No openings.
- **Street front:** the outward point is closer to a vehicle road than the edge midpoint is, within 22 m.
- **Side or rear:** everything else. Sparse windows, and a service door on long edges.

Commercial street fronts get storefront bays on the ground floor. All non-party edges of every building get window bays on the upper floors. Bay width is 3.2 to 4.2 m; the count is `floor(length / bay)`, centred, and edges shorter than 2.2 m get nothing.

### Geometry

- **Walls:** one quad per edge with UVs in metres (u along the edge, v up), so textures keep real-world scale on any footprint. Merged per archetype material.
- **Roof:** footprint `ShapeGeometry` at the roof height, plus a parapet (0.9 m, thickness 0.25 m) with a stone or metal coping.
- **Details** are instanced with the existing `Batch` (one draw call per kind): window glass (the shared glass material), frames, sills, lintels, storefront glass, mullions, doors, kick plates, sign bands, awnings (canvas colours), and rooftop HVAC units.

## Streets (R12, R13)

| Class | Default width |
|---|---|
| primary / secondary | lanes × 3.3 m, at least 13 m |
| tertiary | 10 m |
| residential / unclassified | 8 m |
| service | 4.5 m |

OSM `width` wins when present. Layers from bottom to top: ground, then sidewalks (road width + 2 × 2.4 m, concrete), then curb strips (road width + 0.3 m, light grey), then asphalt (dark #3b3f3f with aggregate grain), then markings. Joins and intersections are filled with discs at the vertices. Markings are offset polylines: double yellow at the centre where there are 2 or more lanes, and white lane dashes 3 m long with 9 m gaps. Crosswalks are drawn only along OSM `footway=crossing` ways.

## Scenery (R14)

The tree, bench and car builders move from `NeighborhoodEnvironment.tsx` into `sceneryKit.ts` without behaviour changes, and the neighborhood imports them back. Geographic trees use the OSM positions with a metre scale factor; species choice stays hash-based on position (illustrative, since most OSM trees have no species). Mapped lamps are real. Extra lamps every 28 m along major-road sidewalks, and parked cars inside parking polygons, are illustrative.

## Lighting (R15)

The existing rig is extracted into `SceneLighting` with props for the shadow-camera extent (36 units for the neighborhood, about 160 m here). The neighborhood passes its current values, so its output is unchanged. Neutral tone mapping, the same Lightformer environment and soft shadows are used. The camera is perspective with a 35° field of view, pitched about 55°, using OrbitControls with damping and a clamped polar angle.

## UI (R6, R16, R17, R20)

- Mode switch: `Geographic 3D (prototype)`, `3D neighborhood` (still the default) and `2D map`.
- Top-left badge: "Real streets & footprints · Plaza Midwood, Charlotte". The tracking overlays are not shown yet.
- Bottom panel: data date, counts, height provenance (n from OSM, n estimated), and the illustrative-details notice.
- Click a building to see its footprint area, height source and generated archetype, explicitly labeled illustrative. No business names.
- Attribution: "© OpenStreetMap contributors" linking to the copyright page, always visible.
- Failure: the existing `SceneBoundary` pattern falls back to the 2D map.

## Performance budget (full area, after approval)

About 250 buildings. Walls and roofs merge into about 12 meshes, and details are instanced, so there are roughly 60 draw calls. Datasets stay under 1 MB per area and are lazy-loaded with the chunk.

## Tests

Pure modules in `tests/geographic.test.ts`:

- projection round-trip under 0.5 m
- the block contains the storefront row and excludes houses north of it
- specs are deterministic and differ between buildings
- height provenance
- party-wall detection on attached shops
- street-front detection along Central Avenue
- the dataset stores no business names
