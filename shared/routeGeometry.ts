/**
 * Route geometry helpers shared by the server (routing service) and the client (map layers).
 * Paths are arrays of [lat, lon]. Distances use a local equirectangular projection per segment, which is accurate
 * to well under 1% at city scale; the great-circle `straightLineMeters` in shared/tracking.ts is used for point pairs.
 */
export type LatLon = [number, number];
const R = 6_371_008.8;
const rad = (d: number) => (d * Math.PI) / 180;

/** Decodes a Google encoded polyline (precision 5), as returned by the Routes API `polyline.encodedPolyline`. */
export function decodePolyline(encoded: string, precision = 5): LatLon[] {
  const factor = 10 ** precision, out: LatLon[] = [];
  let i = 0, lat = 0, lon = 0;
  const next = () => {
    let result = 0, shift = 0, b: number;
    do {
      if (i >= encoded.length) throw new Error('Malformed encoded polyline.');
      b = encoded.charCodeAt(i++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    return result & 1 ? ~(result >> 1) : result >> 1;
  };
  while (i < encoded.length) {
    lat += next(); lon += next();
    out.push([lat / factor, lon / factor]);
  }
  return out;
}

/** Metres east/north of `origin`. */
function toXY(p: LatLon, origin: LatLon): [number, number] {
  return [rad(p[1] - origin[1]) * R * Math.cos(rad(origin[0])), rad(p[0] - origin[0]) * R];
}
function fromXY(xy: [number, number], origin: LatLon): LatLon {
  return [origin[0] + (xy[1] / R) * (180 / Math.PI), origin[1] + (xy[0] / (R * Math.cos(rad(origin[0])))) * (180 / Math.PI)];
}
export function segmentMeters(a: LatLon, b: LatLon): number {
  const [x, y] = toXY(b, a);
  return Math.hypot(x, y);
}
export function pathMeters(path: LatLon[]): number {
  let total = 0;
  for (let k = 1; k < path.length; k++) total += segmentMeters(path[k - 1], path[k]);
  return total;
}

export interface PathProjection {
  /** Closest point on the path. */
  point: LatLon;
  /** Index of the segment start the point lies on (segment `index` → `index + 1`). */
  index: number;
  /** Distance from the query point to the path (metres). */
  offsetMeters: number;
  /** Path length from the start to `point` (metres). */
  alongMeters: number;
  /** Path length from `point` to the end (metres). */
  remainingMeters: number;
}
/** Projects `p` onto the closest segment of `path`. Requires at least one point. */
export function projectOntoPath(path: LatLon[], p: LatLon): PathProjection {
  if (!path.length) throw new Error('Empty path.');
  if (path.length === 1) return { point: path[0], index: 0, offsetMeters: segmentMeters(p, path[0]), alongMeters: 0, remainingMeters: 0 };
  const lengths = path.slice(1).map((q, k) => segmentMeters(path[k], q));
  const total = lengths.reduce((s, x) => s + x, 0);
  let best = { d: Infinity, index: 0, t: 0, point: path[0] as LatLon }, before = 0, bestBefore = 0;
  for (let k = 0; k < path.length - 1; k++) {
    const a = path[k], [bx, by] = toXY(path[k + 1], a), [px, py] = toXY(p, a);
    const len2 = bx * bx + by * by;
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, (px * bx + py * by) / len2));
    const d = Math.hypot(px - t * bx, py - t * by);
    if (d < best.d) { best = { d, index: k, t, point: fromXY([t * bx, t * by], a) }; bestBefore = before; }
    before += lengths[k];
  }
  const along = bestBefore + best.t * lengths[best.index];
  return { point: best.point, index: best.index, offsetMeters: best.d, alongMeters: along, remainingMeters: Math.max(0, total - along) };
}
/** The part of `path` after a projection: the projected point followed by the rest of the path. */
export function remainingPath(path: LatLon[], proj: PathProjection): LatLon[] {
  return [proj.point, ...path.slice(proj.index + 1)];
}
/** Initial compass bearing from a to b, degrees clockwise from north [0, 360). */
export function bearingDegrees(a: LatLon, b: LatLon): number {
  const f1 = rad(a[0]), f2 = rad(b[0]), dl = rad(b[1] - a[1]);
  const y = Math.sin(dl) * Math.cos(f2), x = Math.cos(f1) * Math.sin(f2) - Math.sin(f1) * Math.cos(f2) * Math.cos(dl);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}
