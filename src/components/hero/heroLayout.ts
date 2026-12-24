import type { Position } from '../tracking/neighborhood';
/**
 * Fixed, fictional layout for the landing-page rescue story. It sits on the same block grid as the miniature
 * neighborhood (blocks 10 wide by 11 deep, streets between them), so NeighborhoodEnvironment draws its streets,
 * trees, lamps and background buildings unchanged. Nothing here is read from, or written to, the application.
 */
export const RESTAURANT: Position = [0, 0, 5.5];
export const SHELTER: Position = [-10, 0, -5.5];
export const KITCHEN: Position = [10, 0, -5.5];
/** Blocks that hold the three detailed buildings; every other block is instanced background. */
export const BLOCKS: Position[] = [RESTAURANT, SHELTER, KITCHEN];
export const NO_LANDMARKS: Position[] = [];

export const STORY_NAMES = { restaurant: 'Maple Street Kitchen', shelter: 'Night Outreach Shelter', kitchen: 'Westside Community Kitchen' } as const;
/** Meals each organization accepts, in the order they answer. They add up to the restaurant's 45 meals. */
export const ACCEPTED_MEALS = [25, 20] as const;
export const TOTAL_MEALS = ACCEPTED_MEALS[0] + ACCEPTED_MEALS[1];
/** The three detailed buildings, with the existing GLB each one reuses. */
export const BUILDINGS = [
  { id: 'restaurant', asset: 'restaurant', at: RESTAURANT },
  { id: 'shelter', asset: 'shelter', at: SHELTER },
  { id: 'kitchen', asset: 'kitchen', at: KITCHEN },
] as const;

export const ROUTE_Y = 0.12;
/**
 * Decorative street positions from each recipient's door to a curb space in front of the restaurant, on the
 * miniature street grid. They are not real roads, distances or GPS, and carry no ETA.
 */
export const ROUTES: Position[][] = [
  [[-10, ROUTE_Y, 0], [-5, ROUTE_Y, 0], [-5, ROUTE_Y, 11], [-2.9, ROUTE_Y, 11]],
  [[10, ROUTE_Y, 0], [5, ROUTE_Y, 0], [5, ROUTE_Y, 11], [2.9, ROUTE_Y, 11]],
];

export type V3 = [number, number, number];
export const lerp3 = (a: readonly number[], b: readonly number[], t: number): V3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
export function polyLength(points: readonly (readonly number[])[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) total += Math.hypot(points[i][0] - points[i - 1][0], points[i][2] - points[i - 1][2]);
  return total;
}
/** Point and heading (unit x/z direction) a fraction `p` of the way along a polyline. */
export function routeSample(points: readonly (readonly number[])[], p: number): { point: V3; dir: [number, number] } {
  const q = Math.min(1, Math.max(0, p));
  const lengths = points.slice(1).map((pt, i) => Math.hypot(pt[0] - points[i][0], pt[2] - points[i][2]));
  let d = q * lengths.reduce((s, n) => s + n, 0), leg = 0;
  while (leg < lengths.length - 1 && d > lengths[leg]) { d -= lengths[leg]; leg++; }
  const a = points[leg], b = points[leg + 1], len = lengths[leg] || 1;
  return { point: lerp3(a, b, Math.min(1, d / len)), dir: [(b[0] - a[0]) / len, (b[2] - a[2]) / len] };
}
/** Where a van waits at the curb once it arrives: the last route point, facing along the last leg. */
export const parkingSpot = (route: number) => routeSample(ROUTES[route], 1);

/** Stack of nine collection boxes (five meals each) on the sidewalk by the restaurant door. */
export const BOX_COUNT = 9;
export const BOX_SLOTS: V3[] = Array.from({ length: BOX_COUNT }, (_, i) => {
  const layer = i < 6 ? 0 : 1, k = layer === 0 ? i : i - 6, col = k % 3, row = Math.floor(k / 3);
  return [(col - 1) * 0.5, 0.2 + 0.17 + layer * 0.35, 9.15 + row * 0.46 + (layer ? 0.23 : 0)];
});
/** Which van each box ends up in: the first five (25 meals) go to the shelter's van, the last four (20 meals) to the kitchen's. */
export const BOX_VAN = BOX_SLOTS.map((_, i) => (i < 5 ? 0 : 1));

/** Street-lamp positions, matching those NeighborhoodEnvironment places on every block (used only for the warm glow). */
export function lampPositions(blocks: readonly Position[] = BLOCKS): V3[] {
  const xs = blocks.map(p => p[0]), zs = blocks.map(p => p[2]);
  const minX = Math.min(...xs) - 10, maxX = Math.max(...xs) + 10, minZ = Math.min(...zs) - 11, maxZ = Math.max(...zs) + 11;
  const lamps: V3[] = [];
  for (let x = minX; x <= maxX; x += 10) for (let z = minZ; z <= maxZ; z += 11) lamps.push([x - 2.96, 2.9, z - 3.55]);
  return lamps;
}
