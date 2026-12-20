import type { TrackState, VehicleTrack } from '../../shared/tracking';
/** A vehicle track with its display state computed against the server clock (see useLiveTracks). */
export type LiveTrack = VehicleTrack & { state: TrackState; reason: string; ageMs: number | null };
