/**
 * Browser GPS collection for the collector's pickup page, independent of React and the DOM so it can be tested.
 *
 * - Collection starts only when `start()` is called after the collector consents; `navigator.geolocation.watchPosition`
 *   is used, and `clearWatch` on pause/stop/end so the device stops collecting.
 * - Only the latest fix is kept and sent at most once per `intervalMs` (no history is queued offline).
 * - Browsers throttle or suspend pages in the background and when the screen locks; this cannot be relied on for
 *   background tracking. The tracker reports `hidden` so dashboards show the location as stale, not live.
 */
export interface Fix { lat: number; lon: number; accuracy: number; heading: number | null; speed: number | null; timestamp: number }
export interface GeoLike {
  watchPosition(ok: (p: { coords: { latitude: number; longitude: number; accuracy: number; heading: number | null; speed: number | null }; timestamp: number }) => void,
    err: (e: { code: number; message: string }) => void, opts?: { enableHighAccuracy?: boolean; maximumAge?: number; timeout?: number }): number;
  clearWatch(id: number): void;
}
export type SendResult = { ok: true; nextInMs?: number } | { ok: false; status: number; retryAfterMs?: number; code?: string; message?: string };
export type TrackerPhase = 'idle' | 'requesting' | 'tracking' | 'paused' | 'stopped' | 'denied' | 'unsupported' | 'ended';
export type ReportedState = 'ok' | 'denied' | 'unavailable' | 'timeout' | 'hidden';

export interface TrackerSnapshot {
  phase: TrackerPhase;
  lastFix: Fix | null; lastSentAt: number | null; sentCount: number;
  /** A newer fix is waiting to be sent (throttle window, offline, or retry). */
  pending: boolean; online: boolean; hidden: boolean;
  gps: 'ok' | 'unavailable' | 'timeout' | 'low_accuracy' | null;
  error: string | null; endedReason: string | null;
}
export interface TrackerOptions {
  geo: GeoLike | undefined;
  send: (fix: Fix) => Promise<SendResult>;
  report: (state: ReportedState) => Promise<unknown>;
  onChange: (s: TrackerSnapshot) => void;
  intervalMs: number;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
  lowAccuracyMeters?: number;
  online?: boolean;
}

export class GeoTracker {
  private watchId: number | null = null;
  private timer: unknown = null;
  private inFlight = false;
  private failures = 0;
  private s: TrackerSnapshot;
  private now: () => number; private setTimer: (fn: () => void, ms: number) => unknown; private clearTimer: (t: unknown) => void;

  constructor(private o: TrackerOptions) {
    this.now = o.now ?? Date.now;
    this.setTimer = o.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = o.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>));
    this.s = { phase: o.geo ? 'idle' : 'unsupported', lastFix: null, lastSentAt: null, sentCount: 0, pending: false, online: o.online ?? true, hidden: false, gps: null, error: o.geo ? null : 'This browser does not support location.', endedReason: null };
  }
  get snapshot(): TrackerSnapshot { return this.s; }
  private set(patch: Partial<TrackerSnapshot>) { this.s = { ...this.s, ...patch }; this.o.onChange(this.s); }
  private watching() { return this.watchId !== null; }

  /** Begin collecting. Call only after the collector has explicitly agreed to share location. */
  start(): void {
    if (!this.o.geo || this.s.phase === 'ended' || this.watching()) return;
    this.set({ phase: this.s.lastFix ? 'tracking' : 'requesting', error: null });
    this.watchId = this.o.geo.watchPosition(
      (p) => this.onFix({ lat: p.coords.latitude, lon: p.coords.longitude, accuracy: p.coords.accuracy, heading: p.coords.heading ?? null, speed: p.coords.speed ?? null, timestamp: p.timestamp }),
      (e) => this.onError(e),
      { enableHighAccuracy: true, maximumAge: 5_000, timeout: 30_000 },
    );
  }
  pause(): void { this.halt('paused'); }
  stop(): void { this.halt('stopped'); }
  resume(): void { if (this.s.phase === 'paused' || this.s.phase === 'stopped' || this.s.phase === 'denied') this.start(); }
  /** The server ended the session (handover, cancellation, expiry): stop collecting permanently. */
  end(reason: string): void { this.halt('ended'); this.set({ endedReason: reason, pending: false }); }

  private halt(phase: TrackerPhase) {
    if (this.watchId !== null) { this.o.geo?.clearWatch(this.watchId); this.watchId = null; }
    if (this.timer) { this.clearTimer(this.timer); this.timer = null; }
    this.set({ phase, pending: false });
  }

  private onFix(fix: Fix) {
    if (!this.watching()) return; // late callback after pause/stop
    const low = fix.accuracy > (this.o.lowAccuracyMeters ?? 100);
    const recovered = this.s.gps === 'unavailable' || this.s.gps === 'timeout';
    this.set({ lastFix: fix, phase: 'tracking', pending: true, gps: low ? 'low_accuracy' : 'ok', error: null });
    if (recovered) void this.o.report('ok').catch(() => undefined);
    this.schedule();
  }
  private onError(e: { code: number; message: string }) {
    if (e.code === 1) { // PERMISSION_DENIED: the watch is dead; the collector must re-enable it in browser settings
      if (this.watchId !== null) { this.o.geo?.clearWatch(this.watchId); this.watchId = null; }
      this.set({ phase: 'denied', error: 'Location permission was denied.', pending: false });
      void this.o.report('denied').catch(() => undefined);
    } else {
      const gps = e.code === 3 ? 'timeout' : 'unavailable';
      this.set({ gps, error: gps === 'timeout' ? 'Waiting for a GPS fix is taking longer than usual.' : 'Your device cannot determine its location right now.' });
      void this.o.report(gps).catch(() => undefined);
    }
  }

  /** Sends the latest fix now, or when the throttle window opens. */
  private schedule(delay?: number) {
    if (this.timer || this.inFlight || !this.s.pending || !this.s.online || this.s.phase !== 'tracking') return;
    const wait = delay ?? (this.s.lastSentAt === null ? 0 : Math.max(0, this.o.intervalMs - (this.now() - this.s.lastSentAt)));
    if (wait > 0) { this.timer = this.setTimer(() => { this.timer = null; this.schedule(0); }, wait); return; }
    void this.flush();
  }
  private async flush() {
    const fix = this.s.lastFix; if (!fix) return;
    this.inFlight = true; this.set({ pending: false });
    let r: SendResult;
    try { r = await this.o.send(fix); } catch { r = { ok: false, status: 0 }; }
    this.inFlight = false;
    if (r.ok) {
      this.failures = 0; this.set({ lastSentAt: this.now(), sentCount: this.s.sentCount + 1 });
      if (this.s.lastFix !== fix) { this.set({ pending: true }); this.schedule(); }
      return;
    }
    if (r.status === 401 || r.status === 410) { this.end(r.message ?? 'This pickup has ended.'); return; }
    if (r.status === 400) { return; } // the server rejected this reading (e.g. too old after reconnecting); wait for the next fix
    if (r.status === 409) { this.halt('stopped'); this.set({ error: r.message ?? 'Location sharing is not active.' }); return; }
    // 429 or network failure: keep the newest fix and retry with backoff.
    this.failures++;
    if (this.s.lastFix === fix) this.set({ pending: true });
    else this.set({ pending: true });
    const backoff = r.status === 429 ? (r.retryAfterMs ?? this.o.intervalMs) : Math.min(30_000, 2_000 * 2 ** (this.failures - 1));
    this.schedule(backoff);
  }

  setOnline(online: boolean) { this.set({ online }); if (online) this.schedule(); }
  setHidden(hidden: boolean) {
    this.set({ hidden });
    if (this.s.phase !== 'tracking' && this.s.phase !== 'requesting') return;
    void this.o.report(hidden ? 'hidden' : 'ok').catch(() => undefined);
    if (!hidden) this.schedule();
  }
}
