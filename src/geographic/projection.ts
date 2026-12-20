import type { LonLat, XY } from './types';

/** Local equirectangular projection around an origin. Error < 0.5 m within ~1 km of the origin. */
export interface Projection { toXY(p: LonLat): XY; toLonLat(p: XY): LonLat; origin: { lat: number; lon: number } }

/** WGS84 lengths of one degree of latitude and longitude at a given latitude (standard series). */
export function metresPerDegree(latDeg: number): { lat: number; lon: number } {
  const φ = (latDeg * Math.PI) / 180;
  return {
    lat: 111132.954 - 559.822 * Math.cos(2 * φ) + 1.175 * Math.cos(4 * φ),
    lon: 111412.84 * Math.cos(φ) - 93.5 * Math.cos(3 * φ) + 0.118 * Math.cos(5 * φ),
  };
}

export function createProjection(origin: { lat: number; lon: number }): Projection {
  const k = metresPerDegree(origin.lat);
  return {
    origin,
    toXY: ([lon, lat]) => [(lon - origin.lon) * k.lon, (lat - origin.lat) * k.lat],
    toLonLat: ([x, y]) => [origin.lon + x / k.lon, origin.lat + y / k.lat],
  };
}

/** Signed area (positive = counter-clockwise). */
export function signedArea(ring: XY[]): number {
  let a = 0;
  for (let i = 0, n = ring.length; i < n; i++) { const [x1, y1] = ring[i], [x2, y2] = ring[(i + 1) % n]; a += x1 * y2 - x2 * y1; }
  return a / 2;
}
/** Removes the closing duplicate and returns a counter-clockwise ring. */
export function normalizeRing(ring: XY[]): XY[] {
  const r = ring.length > 1 && ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1] ? ring.slice(0, -1) : ring.slice();
  return signedArea(r) < 0 ? r.reverse() : r;
}
export function centroid(ring: XY[]): XY {
  let x = 0, y = 0; for (const p of ring) { x += p[0]; y += p[1]; } return [x / ring.length, y / ring.length];
}
export function pointInPolygon([x, y]: XY, ring: XY[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
export function distanceToSegment([px, py]: XY, [ax, ay]: XY, [bx, by]: XY): number {
  const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
  const t = len2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}
export function distanceToPolyline(p: XY, line: XY[]): number {
  let d = Infinity; for (let i = 1; i < line.length; i++) d = Math.min(d, distanceToSegment(p, line[i - 1], line[i])); return d;
}
