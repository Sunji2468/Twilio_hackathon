import { decodePolyline } from '../../../shared/routeGeometry';
import { RoutingError, type ComputedRoute, type RouteRequest, type RoutingProvider } from './types';

/**
 * Google Routes API provider (https://developers.google.com/maps/documentation/routes/compute_route_directions).
 * Calls `directions/v2:computeRoutes` with a DRIVE, traffic-aware request and a minimal field mask
 * (distance, duration, encoded polyline). The key stays on the server; it is sent only in the X-Goog-Api-Key header
 * and never logged or returned to clients.
 */
export const ROUTES_ENDPOINT = 'https://routes.googleapis.com/directions/v2:computeRoutes';
export const ROUTES_FIELD_MASK = 'routes.duration,routes.distanceMeters,routes.polyline.encodedPolyline';
export interface GoogleRoutingOptions { apiKey: string; timeoutMs?: number; fetchImpl?: typeof fetch; endpoint?: string }

export function buildRoutesRequestBody(req: RouteRequest) {
  const heading = req.origin.heading;
  return {
    origin: { location: { latLng: { latitude: req.origin.lat, longitude: req.origin.lon }, ...(heading != null && Number.isFinite(heading) ? { heading: Math.round(heading) % 360 } : {}) } },
    destination: { location: { latLng: { latitude: req.destination.lat, longitude: req.destination.lon } } },
    travelMode: 'DRIVE',
    routingPreference: 'TRAFFIC_AWARE',
    computeAlternativeRoutes: false,
    units: 'METRIC',
  };
}
/** Parses a protobuf Duration string such as "165s" or "12.5s". */
export function parseDurationSeconds(v: unknown): number | null {
  if (typeof v !== 'string') return null;
  const m = /^(\d+(?:\.\d+)?)s$/.exec(v.trim());
  return m ? Number(m[1]) : null;
}
/** Validates a computeRoutes response body. Exported for tests. */
export function parseRoutesResponse(body: unknown): ComputedRoute {
  const routes = (body as { routes?: unknown[] } | null)?.routes;
  if (routes === undefined || (Array.isArray(routes) && routes.length === 0)) throw new RoutingError('no_route', 'Google found no driving route between these points.');
  if (!Array.isArray(routes)) throw new RoutingError('invalid_response', 'Unexpected Routes API response.');
  const r = routes[0] as { distanceMeters?: unknown; duration?: unknown; polyline?: { encodedPolyline?: unknown } };
  const duration = parseDurationSeconds(r.duration);
  const distance = r.distanceMeters === undefined ? 0 : r.distanceMeters; // proto3 omits zero values
  const encoded = r.polyline?.encodedPolyline;
  if (duration == null || typeof distance !== 'number' || !Number.isFinite(distance) || distance < 0 || typeof encoded !== 'string')
    throw new RoutingError('invalid_response', 'The Routes API response is missing distance, duration or geometry.');
  let geometry;
  try { geometry = decodePolyline(encoded); } catch { throw new RoutingError('invalid_response', 'The Routes API returned an unreadable polyline.'); }
  if (geometry.length < 2) throw new RoutingError('no_route', 'The Routes API returned an empty route.');
  return { geometry, distanceMeters: distance, durationSeconds: duration };
}
/** Maps an HTTP error from Google to a RoutingError without echoing the key. */
export function classifyRoutesError(status: number, body: unknown): RoutingError {
  const err = (body as { error?: { status?: string; message?: string } } | null)?.error;
  const detail = err?.status ? ` (${err.status})` : '';
  if (status === 401 || status === 403 || err?.status === 'PERMISSION_DENIED' || err?.status === 'UNAUTHENTICATED')
    return new RoutingError('auth', `Google rejected the Routes API key${detail}. Check the key, that the Routes API is enabled, and its API restrictions.`);
  if (status === 429 || err?.status === 'RESOURCE_EXHAUSTED') return new RoutingError('quota', `Routes API quota exceeded${detail}.`);
  if (status === 400) return new RoutingError('invalid_request', `Google could not route this request${detail}.`);
  return new RoutingError('network', `Routes API returned HTTP ${status}${detail}.`);
}
export class GoogleRoutingProvider implements RoutingProvider {
  readonly id = 'google' as const;
  readonly simulated = false;
  private readonly fetchImpl: typeof fetch;
  constructor(private readonly opts: GoogleRoutingOptions) {
    if (!opts.apiKey) throw new Error('GoogleRoutingProvider needs an API key.');
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }
  async computeRoute(req: RouteRequest, signal: AbortSignal): Promise<ComputedRoute> {
    const timeout = AbortSignal.timeout(this.opts.timeoutMs ?? 8000);
    let res: Response;
    try {
      res = await this.fetchImpl(this.opts.endpoint ?? ROUTES_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': this.opts.apiKey, 'X-Goog-FieldMask': ROUTES_FIELD_MASK },
        body: JSON.stringify(buildRoutesRequestBody(req)),
        signal: AbortSignal.any([signal, timeout]),
      });
    } catch (e) {
      if (timeout.aborted) throw new RoutingError('timeout', 'The Routes API did not respond in time.');
      throw new RoutingError('network', `The Routes API could not be reached${e instanceof Error && e.name !== 'AbortError' ? `: ${e.message}` : ''}.`);
    }
    let body: unknown = null;
    try { body = await res.json(); } catch { /* handled below */ }
    if (!res.ok) throw classifyRoutesError(res.status, body);
    return parseRoutesResponse(body);
  }
}
