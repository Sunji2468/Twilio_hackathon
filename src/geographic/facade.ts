import type { GeoBuilding, XY } from './types';
import { centroid, distanceToPolyline, normalizeRing, pointInPolygon, signedArea } from './projection';

/**
 * Deterministic procedural architecture. Every value is a pure function of the OSM id and tags,
 * so a building never changes appearance between loads or snapshot updates. Generated details are
 * illustrative: they are not the building's verified real-world appearance.
 */
export function hash(id: string, salt: string): number {
  let h = 0x811c9dc5;
  const s = `${id}|${salt}`;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0) / 4294967296;
}
const pick = <T,>(id: string, salt: string, list: readonly T[]): T => list[Math.floor(hash(id, salt) * list.length)];

export type Archetype = 'brick-red' | 'brick-brown' | 'painted-brick' | 'stucco' | 'concrete' | 'wood-siding';
export type HeightSource = 'osm-height' | 'osm-levels' | 'estimated';
export type EdgeRole = 'storefront' | 'facade' | 'party' | 'blank';
export type BuildingKind = 'commercial' | 'residential' | 'shed' | 'other';
const HOUSE_TAGS = ['house', 'residential', 'detached', 'semidetached_house', 'bungalow'];
const SHED_TAGS = ['garage', 'garages', 'shed', 'carport', 'roof'];
/** Classifies a footprint. Small untyped buildings outside commercial landuse read as houses (estimated). */
export function buildingKind(b: GeoBuilding, area: number, commercial: boolean): BuildingKind {
  if (commercial) return 'commercial';
  if (SHED_TAGS.includes(b.building) || area < 32) return 'shed';
  if (HOUSE_TAGS.includes(b.building) || (b.building === 'yes' && area < 260)) return 'residential';
  return 'other';
}

export const PALETTES: Record<Archetype, { walls: string[]; trim: string; frame: string }> = {
  'brick-red': { walls: ['#9a4a36', '#a5553d', '#8c3f30', '#b0603f'], trim: '#e6d9bd', frame: '#2e3532' },
  'brick-brown': { walls: ['#6e4a3a', '#7a5443', '#5f4033', '#84604a'], trim: '#d9ccb0', frame: '#262a28' },
  'painted-brick': { walls: ['#7e9a83', '#c7a24c', '#4f7d7a', '#e3d3b0', '#a8b59a', '#b8735a'], trim: '#f4efe2', frame: '#24302b' },
  stucco: { walls: ['#c97a55', '#d9bf91', '#8f9a6b', '#e0c9a6', '#b98f6a'], trim: '#4b3f35', frame: '#3a312a' },
  concrete: { walls: ['#9c9a92', '#b3afa4', '#8a8a85', '#a59f92'], trim: '#232625', frame: '#1c1f1e' },
  'wood-siding': { walls: ['#6f8f8a', '#b9a77c', '#8a9a7b', '#c9c2b0', '#7a5c4e'], trim: '#f3efe6', frame: '#f3efe6' },
};
export const AWNINGS = ['#2f5d46', '#9b3b2f', '#1f4e5f', '#c6862f', '#4a4a48', '#7d2f43', '#5b6e3a'] as const;
const ROOFS = ['#7d807b', '#8f8c84', '#6a6d6a', '#9a9890', '#73706a', '#5f6563'] as const;
const SHINGLES = ['#3d3b38', '#5a4a40', '#4a5250', '#6b4a3a', '#2f3433'] as const;
const OSM_MATERIAL: Record<string, Archetype> = {
  brick: 'brick-red', concrete: 'concrete', cement_block: 'concrete', glass: 'concrete', metal: 'concrete',
  wood: 'wood-siding', timber_framing: 'wood-siding', stone: 'stucco', plaster: 'stucco', stucco: 'stucco',
};

export interface Bay { center: number; width: number; door: boolean }
export interface EdgeSpec { a: XY; b: XY; length: number; normal: XY; role: EdgeRole; street: boolean; bays: Bay[] }
export interface RooftopUnit { at: XY; w: number; d: number; h: number }
export interface BuildingSpec {
  id: string; ring: XY[]; area: number; commercial: boolean;
  height: number; heightSource: HeightSource; floors: number; groundFloorHeight: number; upperFloorHeight: number;
  archetype: Archetype; wall: string; trim: string; frame: string; awning: string; roof: string; awnings: boolean;
  kind: BuildingKind; roofShape: 'flat' | 'hipped' | 'gabled'; roofSource: 'osm' | 'estimated'; roofRise: number; parapet: number;
  edges: EdgeSpec[]; rooftop: RooftopUnit[];
}
export interface FacadeContext {
  /** Other footprints (projected) used to detect shared party walls. */
  neighbours: XY[][];
  /** Vehicle street centerlines (projected) used to find street fronts. */
  streets: XY[][];
  /** Commercial/retail landuse polygons (projected). */
  commercialAreas: XY[][];
}

const GROUND_COMMERCIAL = 4.4, UPPER = 3.4;

export function resolveHeight(b: GeoBuilding, area: number, kind: BuildingKind): { height: number; source: HeightSource; floors: number } {
  if (b.height && b.height > 2) return { height: b.height, source: 'osm-height', floors: Math.max(1, Math.round((b.height - 0.9) / UPPER)) };
  if (b.levels && b.levels > 0) return { height: b.levels * 3.6 + 0.9, source: 'osm-levels', floors: b.levels };
  if (kind === 'shed') return { height: 2.8 + hash(b.id, 'h') * 0.5, source: 'estimated', floors: 1 };
  // Residential height is to the eaves; the pitched roof adds its own rise.
  if (kind === 'residential') { const two = hash(b.id, 'storeys') < (area > 140 ? 0.55 : 0.25); return { height: two ? 5.8 : 3.3, source: 'estimated', floors: two ? 2 : 1 }; }
  if (kind === 'commercial') {
    const two = area > 450 ? hash(b.id, 'storeys') < 0.45 : hash(b.id, 'storeys') < 0.22;
    return two ? { height: GROUND_COMMERCIAL + UPPER + 0.9 + hash(b.id, 'h') * 0.4, source: 'estimated', floors: 2 }
      : { height: 4.9 + hash(b.id, 'h') * 0.8, source: 'estimated', floors: 1 };
  }
  return { height: 5.5 + hash(b.id, 'h') * 1.2, source: 'estimated', floors: 2 };
}

function chooseArchetype(b: GeoBuilding, kind: BuildingKind, area: number): Archetype {
  if (b.material && OSM_MATERIAL[b.material]) return OSM_MATERIAL[b.material];
  const r = hash(b.id, 'archetype');
  if (kind === 'residential') return r < 0.62 ? 'wood-siding' : r < 0.84 ? 'painted-brick' : 'brick-red';
  if (kind === 'shed') return r < 0.5 ? 'wood-siding' : 'painted-brick';
  if (kind === 'commercial') {
    if (area > 1500 && r < 0.45) return 'concrete';
    return r < 0.32 ? 'brick-red' : r < 0.56 ? 'painted-brick' : r < 0.72 ? 'brick-brown' : r < 0.88 ? 'stucco' : 'concrete';
  }
  return r < 0.4 ? 'stucco' : r < 0.7 ? 'painted-brick' : 'concrete';
}

function bays(id: string, edgeIndex: number, length: number, storefront: boolean, frontDoor: boolean): Bay[] {
  if (length < 2.2) return [];
  const width = storefront ? 3.6 + hash(id, `bw${edgeIndex}`) * 1.0 : 3.0 + hash(id, `ww${edgeIndex}`) * 1.0;
  const count = Math.max(1, Math.floor(length / width));
  const start = (length - count * width) / 2 + width / 2;
  const doorAt = storefront || frontDoor ? Math.floor(hash(id, `door${edgeIndex}`) * count) : -1;
  return Array.from({ length: count }, (_, i) => ({ center: start + i * width, width, door: i === doorAt }));
}

export function buildingSpec(b: GeoBuilding, ringLL: XY[], ctx: FacadeContext): BuildingSpec {
  const ring = normalizeRing(ringLL);
  const area = Math.abs(signedArea(ring));
  const c = centroid(ring);
  const commercial = b.commercial || ctx.commercialAreas.some((poly) => pointInPolygon(c, poly));
  const kind = buildingKind(b, area, commercial);
  const { height, source, floors } = resolveHeight(b, area, kind);
  const archetype = chooseArchetype(b, kind, area);
  const palette = PALETTES[archetype];
  const edges: EdgeSpec[] = ring.map((a, i) => {
    const bPt = ring[(i + 1) % ring.length];
    const dx = bPt[0] - a[0], dy = bPt[1] - a[1], length = Math.hypot(dx, dy);
    const normal: XY = length ? [dy / length, -dx / length] : [0, 0]; // outward for a counter-clockwise ring
    const mid: XY = [(a[0] + bPt[0]) / 2, (a[1] + bPt[1]) / 2];
    const probe: XY = [mid[0] + normal[0] * 0.6, mid[1] + normal[1] * 0.6];
    let role: EdgeRole, street = false;
    if (length < 1.5) role = 'blank';
    else if (ctx.neighbours.some((n) => pointInPolygon(probe, n))) role = 'party';
    else {
      const here = Math.min(...ctx.streets.map((s) => distanceToPolyline(mid, s)));
      const out = Math.min(...ctx.streets.map((s) => distanceToPolyline([mid[0] + normal[0] * 8, mid[1] + normal[1] * 8], s)));
      street = here <= 22 && out < here - 4;
      role = street && commercial ? 'storefront' : 'facade';
    }
    return { a, b: bPt, length, normal, role, street,
      bays: role === 'party' || role === 'blank' || kind === 'shed' ? [] : bays(b.id, i, length, role === 'storefront', street && kind === 'residential' && length >= 4) };
  });
  const osmRoof = b.roofShape && ['flat', 'hipped', 'gabled'].includes(b.roofShape) ? b.roofShape as 'flat' | 'hipped' | 'gabled' : null;
  const roofShape = osmRoof ?? (kind === 'residential' ? (hash(b.id, 'roof-shape') < 0.55 ? 'hipped' : 'gabled') : 'flat');
  const roofSource = osmRoof ? 'osm' : 'estimated';
  const rooftop: RooftopUnit[] = [];
  if (roofShape === 'flat' && kind !== 'shed' && area > 60) {
    const n = Math.min(4, 1 + Math.floor(area / 260));
    for (let k = 0, tries = 0; k < n && tries < 24; tries++) {
      const r = Math.sqrt(hash(b.id, `ru${tries}`)) * Math.sqrt(area) * 0.32, t = hash(b.id, `rt${tries}`) * Math.PI * 2;
      const at: XY = [c[0] + Math.cos(t) * r, c[1] + Math.sin(t) * r];
      const w = 1.4 + hash(b.id, `rw${tries}`) * 1.4, d = 1.2 + hash(b.id, `rd${tries}`) * 1.0;
      const corners: XY[] = [[at[0] - w, at[1] - d], [at[0] + w, at[1] - d], [at[0] + w, at[1] + d], [at[0] - w, at[1] + d]];
      if (corners.every((p) => pointInPolygon(p, ring))) { rooftop.push({ at, w, d, h: 0.9 + hash(b.id, `rh${tries}`) * 0.7 }); k++; }
    }
  }
  return {
    id: b.id, ring, area, commercial, height, heightSource: source, floors,
    groundFloorHeight: commercial ? GROUND_COMMERCIAL : UPPER, upperFloorHeight: UPPER,
    archetype, wall: b.colour ?? pick(b.id, 'wall', palette.walls), trim: palette.trim, frame: palette.frame,
    awning: pick(b.id, 'awning', AWNINGS), awnings: commercial && hash(b.id, 'has-awning') < 0.7,
    roof: b.roofColour ?? (roofShape === 'flat' ? pick(b.id, 'roof', ROOFS) : pick(b.id, 'shingle', SHINGLES)),
    kind, roofShape, roofSource, roofRise: roofShape === 'flat' ? 0 : 2.2 + hash(b.id, 'rise') * 1.0,
    parapet: roofShape === 'flat' && kind !== 'shed' ? 0.9 : 0, edges, rooftop,
  };
}
