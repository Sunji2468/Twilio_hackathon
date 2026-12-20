import type { GeoArea, GeoDataset, GeoRoad, XY } from './types';
import { buildFocalBlock, nearBlock, type BlockDefinition, type FocalBlock } from './block';
import { buildingSpec, hash, type BuildingSpec } from './facade';
import { FRONTAGE_CLASSES, isVehicleRoad, lanePlan, offsetPolyline } from './streets';
import { centroid, normalizeRing, pointInPolygon } from './projection';

/** Everything the renderer needs for one focal block, in projected metres. Pure and deterministic. */
export interface ScenePlan {
  block: FocalBlock;
  specs: BuildingSpec[];
  roads: { road: GeoRoad; line: XY[] }[];
  areas: { area: GeoArea; ring: XY[] }[];
  /** Real OSM tree positions. */
  trees: { id: string; at: XY }[];
  /** Real OSM street lamps, plus illustrative ones (flagged) at regular spacing along frontage streets. */
  lamps: { at: XY; facing: number; illustrative: boolean }[];
  /** Illustrative benches in front of storefronts. */
  benches: { at: XY; yaw: number }[];
  stats: { buildings: number; osmHeight: number; osmLevels: number; estimatedHeight: number; estimatedRoof: number; mappedTrees: number; mappedLamps: number; illustrativeLamps: number };
}

/** Splits a polyline into runs whose vertices are near the block (plus one neighbour either side). */
function clip(line: XY[], keep: (p: XY) => boolean): XY[][] {
  const flags = line.map(keep), runs: XY[][] = []; let run: XY[] = [];
  line.forEach((p, i) => {
    if (flags[i] || flags[i - 1] || flags[i + 1]) run.push(p);
    else if (run.length) { if (run.length > 1) runs.push(run); run = []; }
  });
  if (run.length > 1) runs.push(run);
  return runs;
}

export function planFocalBlock(data: GeoDataset, def?: BlockDefinition): ScenePlan {
  const block = buildFocalBlock(data, def);
  const P = block.projection.toXY;
  const near = (p: XY, m = block.contextMeters) => nearBlock(block, p, m);
  const footprints = data.buildings.map((b) => ({ id: b.id, ring: normalizeRing(b.footprint.map(P)) }));
  const streets = data.roads.filter((r) => FRONTAGE_CLASSES.includes(r.highway)).map((r) => r.line.map(P));
  const commercialAreas = data.areas.filter((a) => ['retail', 'commercial'].includes(a.kind)).map((a) => normalizeRing(a.ring.map(P)));
  const specs = data.buildings.filter((b) => block.buildingIds.has(b.id)).map((b) => {
    const self = footprints.find((f) => f.id === b.id)!;
    const neighbours = footprints.filter((f) => f.id !== b.id && Math.hypot(centroid(f.ring)[0] - centroid(self.ring)[0], centroid(f.ring)[1] - centroid(self.ring)[1]) < 80).map((f) => f.ring);
    return buildingSpec(b, b.footprint.map(P), { neighbours, streets, commercialAreas });
  });

  const roads = data.roads.flatMap((road) => clip(road.line.map(P), (p) => near(p, block.contextMeters + 25)).map((line) => ({ road, line })));
  const areas = data.areas.map((area) => ({ area, ring: area.ring.map(P) }))
    .filter(({ ring }) => ring.some((p) => near(p)) || near(centroid(ring)));
  const inBuilding = (p: XY) => footprints.some((f) => pointInPolygon(p, f.ring));
  const trees = data.trees.map((t) => ({ id: t.id, at: P([t.lon, t.lat]) })).filter((t) => near(t.at));

  const lamps: ScenePlan['lamps'] = data.lamps.map((l) => ({ at: P([l.lon, l.lat]), facing: 0, illustrative: false })).filter((l) => near(l.at));
  const mappedLamps = lamps.length;
  for (const { road, line } of roads) {
    if (!isVehicleRoad(road) || !['primary', 'secondary', 'tertiary'].includes(road.highway)) continue;
    const plan = lanePlan(road);
    for (const side of [1, -1]) {
      const edge = offsetPolyline(line, side * (plan.width / 2 + .7));
      let carry = hash(road.id, `lamp${side}`) * 30;
      for (let i = 1; i < edge.length; i++) {
        const a = edge[i - 1], b = edge[i], len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        for (let t = 30 - carry; t < len; t += 30) {
          const at: XY = [a[0] + ((b[0] - a[0]) * t) / len, a[1] + ((b[1] - a[1]) * t) / len];
          // Arm points toward the street centre.
          const facing = Math.atan2(b[1] - a[1], b[0] - a[0]) + (side > 0 ? -Math.PI / 2 : Math.PI / 2);
          if (near(at) && !inBuilding(at) && !lamps.some((l) => Math.hypot(l.at[0] - at[0], l.at[1] - at[1]) < 12)) lamps.push({ at, facing, illustrative: true });
        }
        carry = (carry + len) % 30;
      }
    }
  }
  const benches: ScenePlan['benches'] = [];
  for (const s of specs) s.edges.forEach((e, i) => {
    if (e.role !== 'storefront' || e.length < 7 || hash(s.id, `bench${i}`) > 0.55) return;
    const t = e.length * (0.25 + hash(s.id, `bench-at${i}`) * 0.5);
    const at: XY = [e.a[0] + ((e.b[0] - e.a[0]) * t) / e.length + e.normal[0] * 2.1, e.a[1] + ((e.b[1] - e.a[1]) * t) / e.length + e.normal[1] * 2.1];
    if (!inBuilding(at)) benches.push({ at, yaw: Math.atan2(e.b[1] - e.a[1], e.b[0] - e.a[0]) });
  });
  return {
    block, specs, roads, areas, trees, lamps, benches,
    stats: {
      buildings: specs.length, osmHeight: specs.filter((s) => s.heightSource === 'osm-height').length, osmLevels: specs.filter((s) => s.heightSource === 'osm-levels').length,
      estimatedHeight: specs.filter((s) => s.heightSource === 'estimated').length, estimatedRoof: specs.filter((s) => s.roofShape !== 'flat' && s.roofSource === 'estimated').length,
      mappedTrees: trees.length, mappedLamps, illustrativeLamps: lamps.length - mappedLamps,
    },
  };
}
