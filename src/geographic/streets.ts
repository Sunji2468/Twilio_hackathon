import type { GeoRoad, XY } from './types';

export const VEHICLE_CLASSES = ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'living_street', 'service',
  'primary_link', 'secondary_link', 'tertiary_link'] as const;
/** Streets that define addresses and storefront fronts (excludes alleys and parking aisles). */
export const FRONTAGE_CLASSES = ['primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'living_street', 'primary_link', 'secondary_link', 'tertiary_link'];
export const isVehicleRoad = (r: GeoRoad) => (VEHICLE_CLASSES as readonly string[]).includes(r.highway);

export function roadWidth(r: GeoRoad): number {
  if (r.width && r.width > 2) return r.width;
  switch (r.highway) {
    case 'primary': case 'secondary': case 'primary_link': case 'secondary_link': return Math.max(13, (r.lanes ?? 4) * 3.3);
    case 'tertiary': case 'tertiary_link': return Math.max(10, (r.lanes ?? 2) * 3.4 + 2.4);
    case 'residential': case 'unclassified': case 'living_street': return 8;
    case 'service': return r.service === 'parking_aisle' ? 6 : 4.5;
    default: return 3;
  }
}
export interface LanePlan { width: number; lanes: number; doubleYellow: boolean; laneLineOffsets: number[]; sidewalk: number }
/** US-style marking plan: double yellow centre on two-way multi-lane streets, white dashed lane lines. */
export function lanePlan(r: GeoRoad): LanePlan {
  const width = roadWidth(r);
  const lanes = r.lanes ?? (['primary', 'secondary'].includes(r.highway) ? 4 : ['tertiary'].includes(r.highway) ? 2 : 1);
  const major = FRONTAGE_CLASSES.includes(r.highway);
  const twoWay = !r.oneway;
  const doubleYellow = major && twoWay && lanes >= 2 && r.highway !== 'residential';
  const laneLineOffsets: number[] = [];
  if (major && lanes >= 3) {
    const perSide = twoWay ? Math.floor(lanes / 2) : lanes, laneW = width / lanes;
    for (let k = 1; k < perSide; k++) { if (twoWay) laneLineOffsets.push(k * laneW, -k * laneW); else laneLineOffsets.push(-width / 2 + k * laneW); }
  }
  return { width, lanes, doubleYellow, laneLineOffsets, sidewalk: major ? 2.6 : r.highway === 'service' ? 0 : 1.8 };
}

/** Polyline offset to the left (positive) with mitred joins limited to 2x the offset. */
export function offsetPolyline(line: XY[], d: number): XY[] {
  if (line.length < 2) return line.slice();
  const normals = line.slice(1).map((p, i) => { const dx = p[0] - line[i][0], dy = p[1] - line[i][1], l = Math.hypot(dx, dy) || 1; return [-dy / l, dx / l] as XY; });
  return line.map((p, i) => {
    const n0 = normals[Math.max(0, i - 1)], n1 = normals[Math.min(normals.length - 1, i)];
    let nx = n0[0] + n1[0], ny = n0[1] + n1[1]; const l = Math.hypot(nx, ny) || 1; nx /= l; ny /= l;
    const scale = Math.min(2, 1 / Math.max(0.5, nx * n1[0] + ny * n1[1]));
    return [p[0] + nx * d * scale, p[1] + ny * d * scale];
  });
}
/** Splits a polyline into dash segments [start, end] of the given dash and gap lengths. */
export function dashes(line: XY[], dash: number, gap: number, phase = 0): [XY, XY][] {
  const out: [XY, XY][] = []; let t = -phase;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1], b = line[i], len = Math.hypot(b[0] - a[0], b[1] - a[1]); if (!len) continue;
    const at = (s: number): XY => [a[0] + ((b[0] - a[0]) * s) / len, a[1] + ((b[1] - a[1]) * s) / len];
    let s = 0;
    while (s < len) {
      const cycle = ((t % (dash + gap)) + dash + gap) % (dash + gap);
      if (cycle < dash) { const e = Math.min(len, s + dash - cycle); out.push([at(s), at(e)]); t += e - s; s = e; }
      else { const e = Math.min(len, s + dash + gap - cycle); t += e - s; s = e; }
    }
  }
  return out;
}
