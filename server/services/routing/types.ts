import type { LatLon } from '../../../shared/routeGeometry';
import type { RoutingProviderId } from '../../../shared/tracking';

export interface RouteRequest {
  origin: { lat: number; lon: number; /** Device heading in degrees, when known. Helps the provider pick the right side of the road. */ heading?: number | null };
  destination: { lat: number; lon: number };
}
export interface ComputedRoute {
  /** Road-following path, [lat, lon], origin to destination. At least two points. */
  geometry: LatLon[];
  distanceMeters: number;
  durationSeconds: number;
}
/** A routing backend. Implementations must not log credentials or coordinates. */
export interface RoutingProvider {
  readonly id: RoutingProviderId;
  /** True when routes are generated locally for demonstration rather than from a real road network. */
  readonly simulated: boolean;
  computeRoute(req: RouteRequest, signal: AbortSignal): Promise<ComputedRoute>;
}
export type RoutingErrorKind = 'auth' | 'quota' | 'no_route' | 'invalid_request' | 'invalid_response' | 'network' | 'timeout';
export class RoutingError extends Error {
  constructor(public kind: RoutingErrorKind, message: string) { super(message); }
}
