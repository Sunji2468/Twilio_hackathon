import type { RouteInfo, RouteStatus, TrackState } from '../../shared/tracking';
/**
 * Display rules shared by every tracking view (dashboard cards, coordinate view, photorealistic map panel).
 * - Straight-line distance is always labeled straight-line and never called driving distance.
 * - A route-based ETA is shown only when a routing provider produced a route, and names that provider.
 *   Simulated (mock) routes are labeled simulated.
 * - The collector's stated arrival time is always labeled as stated by the collector.
 */
export const ago = (ms: number | null) => ms == null ? '—' : ms < 60_000 ? `${Math.max(0, Math.round(ms / 1000))} s ago` : `${Math.round(ms / 60_000)} min ago`;
export const distanceText = (m: number | null | undefined) => m == null ? null : m < 1000 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(1)} km`;
export const durationText = (s: number) => s < 90 ? `${Math.max(1, Math.round(s / 60))} min` : s < 3600 ? `${Math.round(s / 60)} min` : `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min`;
export function routeSource(route: Pick<RouteInfo, 'provider' | 'simulated'> | Pick<RouteStatus, 'provider' | 'simulated'>): string {
  if (route.simulated || route.provider === 'mock') return 'Simulated route';
  if (route.provider === 'google') return 'Google route';
  return 'No route';
}
/** Whether the route figures can be shown as current. A stale or unavailable vehicle's ETA is "as of" its last update. */
export function routeFreshness(state: TrackState): 'current' | 'as_of_last_update' | 'hidden' {
  if (state === 'live' || state === 'simulated') return 'current';
  if (state === 'stale' || state === 'unavailable') return 'as_of_last_update';
  return 'hidden';
}
export const PROGRESS_STEPS = [
  { key: 'confirmed', label: 'Confirmed' },
  { key: 'en_route', label: 'En route' },
  { key: 'arrived', label: 'Arrived' },
  { key: 'food_collected', label: 'Collected' },
  { key: 'completed', label: 'Handed over' },
] as const;
/** Index of the last reached step for a pickup status; -1 when cancelled. */
export function progressIndex(pickupStatus: string): number {
  if (pickupStatus === 'cancelled') return -1;
  if (pickupStatus === 'preparing') return 0;
  const i = PROGRESS_STEPS.findIndex((s) => s.key === pickupStatus);
  return i < 0 ? 0 : i;
}
export const TRACK_COLOR: Record<TrackState, string> = { live: '#059669', simulated: '#2563eb', stale: '#d97706', unavailable: '#6b7280', not_started: '#9ca3af', ended: '#9ca3af' };
