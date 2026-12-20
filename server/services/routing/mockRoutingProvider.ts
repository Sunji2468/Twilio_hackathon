import { pathMeters, type LatLon } from '../../../shared/routeGeometry';
import type { ComputedRoute, RouteRequest, RoutingProvider } from './types';

/**
 * Offline routing for demos and tests, used when no Google Routes credentials are configured.
 * It invents a street-grid path (north/south then east/west legs with one jog), so the geometry has turns like a
 * real drive but does NOT follow real roads. Speed is a fixed urban average plus a delay per turn.
 * Every route it returns is flagged simulated and must be labeled that way.
 */
export const MOCK_SPEED_MPS = 9; // about 20 mph
export const MOCK_TURN_DELAY_S = 20;
export function mockRoute(req: RouteRequest): ComputedRoute {
  const a: LatLon = [req.origin.lat, req.origin.lon], b: LatLon = [req.destination.lat, req.destination.lon];
  const midLat = a[0] + (b[0] - a[0]) * 0.6, midLon = a[1] + (b[1] - a[1]) * 0.45;
  const raw: LatLon[] = [a, [midLat, a[1]], [midLat, midLon], [b[0], midLon], [b[0], b[1]]];
  // Drop zero-length legs (origin already on the same street as the destination).
  const geometry = raw.filter((p, i) => i === 0 || p[0] !== raw[i - 1][0] || p[1] !== raw[i - 1][1]);
  if (geometry.length < 2) geometry.push(b);
  const distanceMeters = Math.round(pathMeters(geometry));
  const turns = Math.max(0, geometry.length - 2);
  return { geometry, distanceMeters, durationSeconds: Math.round(distanceMeters / MOCK_SPEED_MPS + turns * MOCK_TURN_DELAY_S) };
}
export class MockRoutingProvider implements RoutingProvider {
  readonly id = 'mock' as const;
  readonly simulated = true;
  async computeRoute(req: RouteRequest, _signal?: AbortSignal): Promise<ComputedRoute> { return mockRoute(req); }
}
