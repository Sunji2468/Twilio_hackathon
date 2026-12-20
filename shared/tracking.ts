/**
 * Shared live-tracking model, used by the server, the restaurant dashboard and every visualization mode.
 * Times are real wall-clock ISO strings (GPS is real-world time), not the demo clock.
 */
export type SessionStatus = 'created' | 'active' | 'paused' | 'stopped' | 'closed' | 'expired';
/** What the collector's device last reported about its GPS. */
export type GpsDeviceState = 'ok' | 'denied' | 'unavailable' | 'timeout' | 'low_accuracy' | 'hidden' | 'offline';

/**
 * Display state for a vehicle:
 * - live: real GPS received within the stale window
 * - simulated: positions come from the labeled GPS simulator, never shown as real
 * - stale: last real position is older than the stale window
 * - unavailable: sharing paused/stopped, permission denied, GPS unavailable, or no fix yet
 * - not_started: link issued, collector has not started the pickup
 * - ended: pickup finished, cancelled or link expired; location collection has stopped
 */
export type TrackState = 'live' | 'simulated' | 'stale' | 'unavailable' | 'not_started' | 'ended';

export interface TrackPosition {
  lat: number; lon: number; accuracyM: number; heading: number | null; speedMps: number | null;
  /** Device time of the reading. */
  recordedAt: string;
  /** Server time it arrived; staleness is measured from this. */
  receivedAt: string;
  source: 'gps' | 'simulated';
}

/** Supplied by a future routing provider. Null today: no route-based ETA is computed. */
export interface RouteInfo {
  provider: string;
  /** [lat, lon] pairs following roads. */
  geometry: [number, number][];
  durationSeconds: number;
  distanceMeters: number;
  computedAt: string;
}

export interface VehicleTrack {
  pickupId: number; sessionId: number; donationId: number;
  organizationId: number; organizationName: string;
  pickupStatus: string; sessionStatus: SessionStatus; gpsState: GpsDeviceState | null;
  /** Why location collection ended (handover, cancellation, expiry…), once it has. */
  endedReason?: string | null;
  simulated: boolean; consentAt: string | null;
  position: TrackPosition | null;
  /** Recent positions, oldest first: [lat, lon, receivedAt]. */
  trail: [number, number, string][];
  /** ETA the collector stated (at acceptance or via a delay report). Not route-based. */
  statedEta: string | null;
  route: RouteInfo | null;
  /** Straight-line distance from the latest position to the restaurant. Never a driving distance. */
  straightLineMeters: number | null;
  destination: { lat: number; lon: number };
  serverNow: string;
}

export const TRACK_STATE_LABELS: Record<TrackState, string> = {
  live: 'Live GPS', simulated: 'Simulated GPS', stale: 'GPS stale', unavailable: 'GPS unavailable', not_started: 'Not started', ended: 'Tracking ended',
};

export function computeTrackState(t: Pick<VehicleTrack, 'sessionStatus' | 'gpsState' | 'position' | 'simulated'> & { endedReason?: string | null }, nowMs: number, staleAfterMs: number): { state: TrackState; reason: string } {
  if (t.sessionStatus === 'closed' || t.sessionStatus === 'expired') return { state: 'ended', reason: `Tracking ended: ${t.endedReason ?? (t.sessionStatus === 'expired' ? 'Pickup link expired' : 'location sharing has ended for this pickup')}` };
  if (t.sessionStatus === 'created') return { state: 'not_started', reason: 'The collector has not started the pickup' };
  if (t.sessionStatus === 'paused') return { state: 'unavailable', reason: 'The collector paused location sharing' };
  if (t.sessionStatus === 'stopped') return { state: 'unavailable', reason: 'The collector stopped location sharing' };
  if (t.gpsState === 'denied') return { state: 'unavailable', reason: 'Location permission was denied on the collector’s device' };
  if (t.gpsState === 'unavailable') return { state: 'unavailable', reason: 'The collector’s device cannot get a GPS fix' };
  if (!t.position) return { state: 'unavailable', reason: 'Waiting for the first location' };
  const age = nowMs - Date.parse(t.position.receivedAt);
  if (age > staleAfterMs) {
    const why = t.gpsState === 'hidden' ? ' (the pickup page is in the background)' : t.gpsState === 'offline' ? ' (the device is offline)' : '';
    return { state: 'stale', reason: `No update for ${Math.round(age / 1000)} s${why}` };
  }
  return t.simulated || t.position.source === 'simulated' ? { state: 'simulated', reason: 'Positions come from the GPS simulator' } : { state: 'live', reason: 'Receiving GPS updates' };
}

/** Great-circle distance in metres (straight line, not road distance). */
export function straightLineMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const r = (d: number) => (d * Math.PI) / 180, R = 6_371_008.8;
  const a = Math.sin(r(lat2 - lat1) / 2) ** 2 + Math.cos(r(lat1)) * Math.cos(r(lat2)) * Math.sin(r(lon2 - lon1) / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}
