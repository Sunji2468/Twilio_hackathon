import { BufferGeometry, Float32BufferAttribute } from 'three';
import type { GeoArea, GeoRoad, XY } from '../../../geographic/types';
import { dashes, isVehicleRoad, lanePlan, offsetPolyline } from '../../../geographic/streets';
import { normalizeRing, pointInPolygon } from '../../../geographic/projection';
import { hash } from '../../../geographic/facade';
import type { Instance } from '../sceneryKit';

/** Ground layers stack a few centimetres apart: grass < hardscape < parking < sidewalk < curb < asphalt < paint. */
/** Layers are separated by real height (no polygon offset), so markings always draw above asphalt. */
export const LEVEL = { grass: 0, hardscape: .04, parking: .08, sidewalk: .14, curb: .17, asphalt: .2, paint: .235 };
export type GroundLayer = 'hardscape' | 'parking' | 'sidewalk' | 'curb' | 'asphalt' | 'paint-white' | 'paint-yellow';

class Flat {
  pos: number[] = []; uv: number[] = [];
  tri(a: XY, b: XY, c: XY, y: number) {
    // Wind in scene space (z = -north) so the face normal points up (+y) and is not back-face culled.
    const ux = b[0] - a[0], uz = -(b[1] - a[1]), vx = c[0] - a[0], vz = -(c[1] - a[1]);
    const ny = uz * vx - ux * vz;
    const pts = ny >= 0 ? [a, b, c] : [a, c, b];
    for (const [x, z] of pts) { this.pos.push(x, y, -z); this.uv.push(x / 6, z / 6); }
  }
  ribbon(line: XY[], width: number, y: number) {
    if (line.length < 2) return;
    const l = offsetPolyline(line, width / 2), r = offsetPolyline(line, -width / 2);
    for (let i = 1; i < line.length; i++) { this.tri(l[i - 1], r[i - 1], r[i], y); this.tri(l[i - 1], r[i], l[i], y); }
    // Discs at every vertex fill joins, ends and intersections.
    for (const p of line) this.disc(p, width / 2, y);
  }
  disc([cx, cy]: XY, rad: number, y: number, seg = 14) {
    for (let i = 0; i < seg; i++) {
      const a0 = (i / seg) * Math.PI * 2, a1 = ((i + 1) / seg) * Math.PI * 2;
      this.tri([cx, cy], [cx + Math.cos(a0) * rad, cy + Math.sin(a0) * rad], [cx + Math.cos(a1) * rad, cy + Math.sin(a1) * rad], y);
    }
  }
  polygon(ring: XY[], y: number, triangulate: (ring: XY[]) => number[][]) { for (const [i, j, k] of triangulate(ring)) this.tri(ring[i], ring[j], ring[k], y); }
  geometry() {
    const g = new BufferGeometry(); const n = this.pos.length / 3;
    g.setAttribute('position', new Float32BufferAttribute(this.pos, 3)); g.setAttribute('uv', new Float32BufferAttribute(this.uv, 2));
    g.setAttribute('normal', new Float32BufferAttribute(new Array(n).fill(0).flatMap(() => [0, 1, 0]), 3)); g.computeBoundingSphere(); return g;
  }
}

export interface StreetBuild { ground: Partial<Record<GroundLayer, BufferGeometry>>; marks: Instance[]; yellowMarks: Instance[] }

const seg = (a: XY, b: XY, y: number, w: number, color?: string): Instance => {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  return { p: [(a[0] + b[0]) / 2, y, -(a[1] + b[1]) / 2], s: [len, .01, w], r: [0, Math.atan2(b[1] - a[1], b[0] - a[0]), 0], color };
};

/** `hardscape` is the paved focal-block ground (the block polygon from real street centerlines). */
export function buildStreets(roads: { road: GeoRoad; line: XY[] }[], areas: { area: GeoArea; ring: XY[] }[], triangulate: (ring: XY[]) => number[][], hardscape?: XY[]): StreetBuild {
  const L: Record<GroundLayer, Flat> = { hardscape: new Flat(), parking: new Flat(), sidewalk: new Flat(), curb: new Flat(), asphalt: new Flat(), 'paint-white': new Flat(), 'paint-yellow': new Flat() };
  const marks: Instance[] = [], yellowMarks: Instance[] = [];
  for (const { area, ring } of areas) {
    const r = normalizeRing(ring);
    if (area.kind === 'parking') { L.parking.polygon(r, LEVEL.parking, triangulate); parkingStripes(area.id, r, marks); }
  }
  // Landuse polygons can span several blocks, so only the focal block itself is paved.
  if (hardscape) L.hardscape.polygon(normalizeRing(hardscape), LEVEL.hardscape, triangulate);
  const vehicle = roads.filter((r) => isVehicleRoad(r.road));
  for (const { road, line } of vehicle) {
    const plan = lanePlan(road);
    if (plan.sidewalk > 0) L.sidewalk.ribbon(line, plan.width + plan.sidewalk * 2, LEVEL.sidewalk);
    if (road.highway !== 'service') L.curb.ribbon(line, plan.width + .36, LEVEL.curb);
    L.asphalt.ribbon(line, plan.width, LEVEL.asphalt);
  }
  // OSM-mapped sidewalks and paths (crossings are drawn as zebra markings below).
  for (const { road, line } of roads) {
    if (['footway', 'path', 'pedestrian', 'steps'].includes(road.highway) && road.footway !== 'crossing') L.sidewalk.ribbon(line, road.width ?? 1.8, LEVEL.sidewalk);
  }
  // Markings after all asphalt, so intersections do not hide them.
  for (const { road, line } of vehicle) {
    const plan = lanePlan(road);
    if (plan.doubleYellow) for (const off of [.12, -.12]) for (const [a, b] of dashes(offsetPolyline(line, off), 1e6, 0)) yellowMarks.push(seg(a, b, LEVEL.paint, .11));
    for (const off of plan.laneLineOffsets) for (const [a, b] of dashes(offsetPolyline(line, off), 3, 9)) marks.push(seg(a, b, LEVEL.paint, .12));
    // Solid white edge lines on wide streets.
    if (plan.lanes >= 3) for (const off of [plan.width / 2 - .45, -(plan.width / 2 - .45)]) for (const [a, b] of dashes(offsetPolyline(line, off), 1e6, 0)) marks.push(seg(a, b, LEVEL.paint, .12));
  }
  // Zebra crosswalks only where OSM maps a crossing.
  for (const { road, line } of roads) {
    if (road.footway !== 'crossing' && road.highway !== 'crossing') continue;
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1], b = line[i], len = Math.hypot(b[0] - a[0], b[1] - a[1]); if (len < 1) continue;
      const ux = (b[0] - a[0]) / len, uy = (b[1] - a[1]) / len, yaw = Math.atan2(uy, ux) + Math.PI / 2;
      for (let t = .6; t < len - .3; t += 1.2) marks.push({ p: [a[0] + ux * t, LEVEL.paint + .004, -(a[1] + uy * t)], s: [3, .01, .6], r: [0, yaw, 0] });
    }
  }
  const ground: StreetBuild['ground'] = {};
  for (const k of Object.keys(L) as GroundLayer[]) if (L[k].pos.length) ground[k] = L[k].geometry();
  return { ground, marks, yellowMarks };
}

/** Illustrative stall striping along the lot's longest edge (OSM does not map stall layout here). */
function parkingStripes(id: string, ring: XY[], out: Instance[]) {
  let best = 0, k = 0;
  ring.forEach((p, i) => { const q = ring[(i + 1) % ring.length], l = Math.hypot(q[0] - p[0], q[1] - p[1]); if (l > best) { best = l; k = i; } });
  if (best < 8) return;
  const a = ring[k], b = ring[(k + 1) % ring.length], ux = (b[0] - a[0]) / best, uy = (b[1] - a[1]) / best;
  const nx = -uy, ny = ux; // inward for a counter-clockwise ring
  for (let t = 1.2; t < best - 1; t += 2.7) {
    const s0: XY = [a[0] + ux * t + nx * .6, a[1] + uy * t + ny * .6], s1: XY = [s0[0] + nx * 5.2, s0[1] + ny * 5.2];
    if (pointInPolygon(s0, ring) && pointInPolygon(s1, ring)) out.push(seg(s0, s1, LEVEL.parking + .01, .12));
  }
  void hash(id, 'stalls');
}

/** Stall centres for illustrative parked cars (deterministic subset of stalls). */
export function parkingStalls(id: string, ring0: XY[]): { at: XY; yaw: number }[] {
  const ring = normalizeRing(ring0); let best = 0, k = 0;
  ring.forEach((p, i) => { const q = ring[(i + 1) % ring.length], l = Math.hypot(q[0] - p[0], q[1] - p[1]); if (l > best) { best = l; k = i; } });
  if (best < 8) return [];
  const a = ring[k], b = ring[(k + 1) % ring.length], ux = (b[0] - a[0]) / best, uy = (b[1] - a[1]) / best, nx = -uy, ny = ux;
  const out: { at: XY; yaw: number }[] = [];
  for (let t = 2.55, i = 0; t < best - 1.5; t += 2.7, i++) {
    const at: XY = [a[0] + ux * t + nx * 3.2, a[1] + uy * t + ny * 3.2];
    if (pointInPolygon(at, ring) && hash(id, `car${i}`) < .5) out.push({ at, yaw: Math.atan2(ny, nx) });
  }
  return out;
}
