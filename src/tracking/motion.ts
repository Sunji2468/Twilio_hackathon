import { bearingDegrees, segmentMeters } from '../../shared/routeGeometry';
/**
 * Visual smoothing for reported vehicle positions.
 *
 * When a new reported position arrives the marker glides from where it is drawn now to the reported point over a
 * short time (at most SMOOTH_MS). It never moves past the reported point and never predicts where the vehicle will
 * be next: between reports it stands still. Large jumps (reconnects, GPS corrections) are drawn as jumps, not glides.
 * A frozen vehicle (stale or unavailable tracking) is drawn exactly at its last reported position.
 */
export const SMOOTH_MS = 1000;
/** Gaps longer than this are not animated: gliding across them would invent a path. */
export const MAX_GLIDE_METERS = 300;
/** Movement shorter than this does not change a computed heading (GPS jitter). */
export const MIN_HEADING_MOVE_METERS = 8;
export interface MotionPoint { lat: number; lon: number; heading: number | null }

/** Reported device heading if present, else the bearing of a real move between two reports, else the previous heading. */
export function resolveHeading(reported: number | null | undefined, prev: { lat: number; lon: number } | null, next: { lat: number; lon: number }, prevHeading: number | null): number | null {
  if (reported != null && Number.isFinite(reported)) return ((reported % 360) + 360) % 360;
  if (prev && segmentMeters([prev.lat, prev.lon], [next.lat, next.lon]) >= MIN_HEADING_MOVE_METERS) return bearingDegrees([prev.lat, prev.lon], [next.lat, next.lon]);
  return prevHeading;
}
const lerpAngle = (a: number, b: number, t: number) => { const d = ((b - a + 540) % 360) - 180; return (a + d * t + 360) % 360; };
const ease = (t: number) => t * (2 - t);

export class VehicleMotion {
  private from: MotionPoint | null = null;
  private to: MotionPoint | null = null;
  private startMs = 0;
  private durationMs = 0;
  private frozen = false;
  /** The last reported position (the glide target). */
  get target(): MotionPoint | null { return this.to; }
  /**
   * Accepts a newly reported position. `intervalMs` is the expected time to the next report; the glide is kept shorter
   * than that so the marker always comes to rest on a real reading before the next one arrives.
   */
  report(p: MotionPoint, nowMs: number, intervalMs = 5000): void {
    if (this.to && this.to.lat === p.lat && this.to.lon === p.lon && this.to.heading === p.heading) return;
    const current = this.sample(nowMs);
    this.frozen = false;
    const far = !current || segmentMeters([current.lat, current.lon], [p.lat, p.lon]) > MAX_GLIDE_METERS;
    this.from = far ? p : current;
    this.to = p;
    this.startMs = nowMs;
    this.durationMs = far ? 0 : Math.min(SMOOTH_MS, Math.max(0, intervalMs * 0.8));
  }
  /** Stops any glide and pins the marker to the last reported position. */
  freeze(): void { this.frozen = true; this.from = this.to; this.durationMs = 0; }
  isFrozen(): boolean { return this.frozen; }
  isAnimating(nowMs: number): boolean { return !this.frozen && this.durationMs > 0 && nowMs - this.startMs < this.durationMs; }
  sample(nowMs: number): MotionPoint | null {
    if (!this.to) return null;
    if (this.frozen || !this.from || this.durationMs <= 0) return this.to;
    const t = Math.min(1, Math.max(0, (nowMs - this.startMs) / this.durationMs));
    if (t >= 1) return this.to;
    const k = ease(t), a = this.from, b = this.to;
    const heading = a.heading == null ? b.heading : b.heading == null ? a.heading : lerpAngle(a.heading, b.heading, k);
    return { lat: a.lat + (b.lat - a.lat) * k, lon: a.lon + (b.lon - a.lon) * k, heading };
  }
}
