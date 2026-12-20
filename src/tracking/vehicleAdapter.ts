import type { TrackState, VehicleTrack } from '../../shared/tracking';

/**
 * Map integration adapter: one vehicle model for every visualization mode.
 * - 2D schematic: plots east/north offsets from the restaurant.
 * - Photorealistic 3D (Google): will place markers at lat/lon (Stage 2, needs an API key).
 * - 3D neighborhood: layout is not geographic, so it never plots these coordinates; a real GPS track only
 *   switches off its illustrative van animation for that pickup.
 * Only reported positions are exposed; nothing is extrapolated or animated forward.
 */
export interface SceneVehicle {
  pickupId: number; organizationId: number; label: string;
  lat: number; lon: number; eastMiles: number; northMiles: number;
  accuracyM: number; heading: number | null; state: TrackState; simulated: boolean; receivedAt: string;
}
const MILES_PER_DEG_LAT = 69.0;
export function toSceneVehicles(tracks: (VehicleTrack & { state: TrackState })[], origin: { lat: number; lon: number }): SceneVehicle[] {
  const cos = Math.cos((origin.lat * Math.PI) / 180);
  return tracks.filter((t) => t.position && (t.state === 'live' || t.state === 'stale' || t.state === 'simulated')).map((t) => ({
    pickupId: t.pickupId, organizationId: t.organizationId, label: t.organizationName,
    lat: t.position!.lat, lon: t.position!.lon,
    eastMiles: (t.position!.lon - origin.lon) * cos * 69.17, northMiles: (t.position!.lat - origin.lat) * MILES_PER_DEG_LAT,
    accuracyM: t.position!.accuracyM, heading: t.position!.heading, state: t.state, simulated: t.state === 'simulated' || t.position!.source === 'simulated', receivedAt: t.position!.receivedAt,
  }));
}
/** Organizations with a real (non-simulated) GPS track: illustrative motion must not be shown for them. */
export const realGpsOrganizations = (vehicles: SceneVehicle[] | undefined) => new Set((vehicles ?? []).filter((v) => !v.simulated).map((v) => v.organizationId));
