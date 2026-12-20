import { segmentMeters } from '../../../../shared/routeGeometry';
import { TRACK_STATE_LABELS, type TrackState } from '../../../../shared/tracking';
import type { LiveTrack } from '../../../tracking/liveTrack';
import type { RescueScene, SceneNode } from '../scene';
/**
 * Pure presentation rules for the photorealistic map layers (no Google objects here, so they are unit-tested).
 */
export const VAN_MODEL_URL = '/models/rescue/van.glb';
/**
 * glTF is Y-up; Google's Model3DElement samples tilt glTF models by 270° to stand them upright. The van's nose points
 * along glTF −Z. Both constants are unverified until the map renders with a real key (see docs/LIVE_TRACKING.md).
 */
export const MODEL_TILT = 270;
export const MODEL_HEADING_OFFSET = 180;
/** Vehicles are drawn larger than life so they stay visible from city-scale camera ranges. */
export function modelScaleForRange(range: number | null | undefined): number {
  const r = range && Number.isFinite(range) ? range : 1500;
  return Math.round(Math.min(30, Math.max(1.5, r / 120)) * 10) / 10;
}
export function modelOrientation(heading: number | null): { heading: number; tilt: number; roll: number } {
  return { heading: (((heading ?? 0) + MODEL_HEADING_OFFSET) % 360 + 360) % 360, tilt: MODEL_TILT, roll: 0 };
}
/** States in which a vehicle is drawn. Not-started and ended pickups show no vehicle. */
export const DRAWN_STATES: TrackState[] = ['live', 'simulated', 'stale', 'unavailable'];
export const isDrawn = (t: LiveTrack) => !!t.position && DRAWN_STATES.includes(t.state);
/** Vehicles freeze on their last reported position unless live (or simulated) data is arriving. */
export const isFrozen = (state: TrackState) => state !== 'live' && state !== 'simulated';
export function vehicleLabel(t: LiveTrack, fmtTime: (iso: string) => string): string {
  const name = t.organizationName.split(' ').slice(0, 2).join(' ');
  if (t.state === 'stale' || t.state === 'unavailable') return `${name} · last known ${t.position ? fmtTime(t.position.receivedAt) : ''}`.trim();
  return `${name} · ${TRACK_STATE_LABELS[t.state]}`;
}
export const ROUTE_COLORS = { google: '#1d4ed8', simulated: '#7c3aed', offRoute: '#d97706', inactive: '#6b7280' } as const;
export function routeColor(t: LiveTrack): string {
  if (!t.route) return ROUTE_COLORS.inactive;
  if (isFrozen(t.state)) return ROUTE_COLORS.inactive;
  if (t.route.offRoute) return ROUTE_COLORS.offRoute;
  return t.route.simulated ? ROUTE_COLORS.simulated : ROUTE_COLORS.google;
}
export interface MapPlace { id: string; kind: 'restaurant' | 'recipient'; lat: number; lon: number; label: string }
const ASSIGNED = ['accepted', 'confirmed', 'en_route', 'arrived', 'collected', 'completed'];
/** The restaurant and the recipients that hold an allocation (where collected food is going). */
export function mapPlaces(scene: RescueScene): MapPlace[] {
  const places: MapPlace[] = [];
  const r = scene.restaurant;
  if (r.lat != null && r.lon != null) places.push({ id: r.id, kind: 'restaurant', lat: r.lat, lon: r.lon, label: `${r.name} · pickup` });
  for (const o of scene.organizations as SceneNode[]) {
    if (o.lat == null || o.lon == null || !ASSIGNED.includes(o.state)) continue;
    places.push({ id: o.id, kind: 'recipient', lat: o.lat, lon: o.lon, label: `${o.name} · recipient` });
  }
  return places;
}
export interface CameraTarget { center: { lat: number; lng: number; altitude: number }; range: number; tilt: number; heading: number }
export const RESTAURANT_RANGE = 1400;
export const FOLLOW_RANGE = 450;
/** A camera that frames every point, centered on their bounding box. */
export function fitCamera(points: { lat: number; lon: number }[], heading = 0, tilt = 55): CameraTarget | null {
  if (!points.length) return null;
  const lats = points.map((p) => p.lat), lons = points.map((p) => p.lon);
  const c = { lat: (Math.min(...lats) + Math.max(...lats)) / 2, lon: (Math.min(...lons) + Math.max(...lons)) / 2 };
  const radius = Math.max(...points.map((p) => segmentMeters([c.lat, c.lon], [p.lat, p.lon])));
  return { center: { lat: c.lat, lng: c.lon, altitude: 0 }, range: Math.round(Math.max(900, radius * 2.8)), tilt, heading };
}
