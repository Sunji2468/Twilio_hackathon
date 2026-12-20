import type { GeoDataset, XY } from './types';
import { centroid, createProjection, distanceToPolyline, normalizeRing, pointInPolygon, type Projection } from './projection';

/**
 * A focal block defined from real data: two side streets, a front street and a rear latitude
 * (the rear lot line of an OSM landuse polygon). No hand-drawn coordinates.
 */
export interface BlockDefinition { id: string; label: string; front: string; west: string; east: string; rearLat: number; rearSource: string }

export const PLAZA_MIDWOOD_BLOCK: BlockDefinition = {
  id: 'central-pecan-thomas', label: 'Central Ave · Pecan Ave to Thomas Ave (north side)',
  front: 'Central Avenue', west: 'Pecan Avenue', east: 'Thomas Avenue', rearLat: 35.22139, rearSource: 'rear lot line of OSM landuse=retail w1169188273',
};

/** Longitude where a named street's centerline crosses a latitude (interpolated on its segments). */
function streetLonAt(data: GeoDataset, name: string, lat: number): number {
  for (const road of data.roads) {
    if (road.name !== name) continue;
    for (let i = 1; i < road.line.length; i++) {
      const [lo1, la1] = road.line[i - 1], [lo2, la2] = road.line[i];
      if ((la1 - lat) * (la2 - lat) <= 0 && la1 !== la2) return lo1 + ((lat - la1) / (la2 - la1)) * (lo2 - lo1);
    }
  }
  throw new Error(`Street "${name}" does not cross latitude ${lat}`);
}
/** Latitude of the front street's centerline at a longitude. */
function streetLatAt(data: GeoDataset, name: string, lon: number): number {
  for (const road of data.roads) {
    if (road.name !== name) continue;
    for (let i = 1; i < road.line.length; i++) {
      const [lo1, la1] = road.line[i - 1], [lo2, la2] = road.line[i];
      if ((lo1 - lon) * (lo2 - lon) <= 0 && lo1 !== lo2) return la1 + ((lon - lo1) / (lo2 - lo1)) * (la2 - la1);
    }
  }
  throw new Error(`Street "${name}" does not cross longitude ${lon}`);
}

export interface FocalBlock {
  definition: BlockDefinition; projection: Projection; polygon: XY[]; center: XY;
  buildingIds: Set<string>;
  /** Everything within this distance of the block polygon is rendered as context (streets, areas, trees). */
  contextMeters: number;
}

export function buildFocalBlock(data: GeoDataset, def: BlockDefinition = PLAZA_MIDWOOD_BLOCK, contextMeters = 45): FocalBlock {
  // Sample each side street from the front street up to the rear line, so the polygon follows real geometry.
  const frontLatW = streetLatAt(data, def.front, streetLonAt(data, def.west, def.rearLat - 0.0006));
  const frontLatE = streetLatAt(data, def.front, streetLonAt(data, def.east, def.rearLat - 0.0006));
  const sample = (name: string, from: number, to: number) => Array.from({ length: 6 }, (_, i) => { const lat = from + ((to - from) * i) / 5; return [streetLonAt(data, name, lat), lat] as [number, number]; });
  const west = sample(def.west, frontLatW + 0.00002, def.rearLat);
  const east = sample(def.east, def.rearLat, frontLatE + 0.00002);
  const lonLat = [...west, ...east];
  const center0 = { lon: lonLat.reduce((s, p) => s + p[0], 0) / lonLat.length, lat: lonLat.reduce((s, p) => s + p[1], 0) / lonLat.length };
  const projection = createProjection(center0);
  const polygon = normalizeRing(lonLat.map(projection.toXY));
  const buildingIds = new Set(data.buildings.filter((b) => pointInPolygon(centroid(normalizeRing(b.footprint.map(projection.toXY))), polygon)).map((b) => b.id));
  return { definition: def, projection, polygon, center: centroid(polygon), buildingIds, contextMeters };
}

/** True when a point is inside the block or within `meters` of its boundary. */
export function nearBlock(block: FocalBlock, p: XY, meters = block.contextMeters): boolean {
  return pointInPolygon(p, block.polygon) || distanceToPolyline(p, [...block.polygon, block.polygon[0]]) <= meters;
}
