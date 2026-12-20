import { projectOntoPath, remainingPath, type LatLon } from '../../../shared/routeGeometry';
import type { RouteInfo, RouteStatus } from '../../../shared/tracking';
import { RateLimiter } from '../rateLimit';
import { RoutingError, type ComputedRoute, type RoutingProvider } from './types';

export interface RoutingSettings {
  /** A reading farther than this from the route (or farther than its own accuracy, if larger) counts as off route. */
  deviationMeters: number;
  /** Consecutive off-route readings needed before the route is recalculated. */
  offRouteReadings: number;
  /** Minimum time between route requests for one session (also the retry delay after a failure). */
  minRecalcIntervalMs: number;
  /** Recalculations allowed per session after the first route. */
  maxRecalcsPerSession: number;
  /** Route requests allowed per minute across all sessions (protects the provider quota). */
  maxRequestsPerMinute: number;
  /** Readings less accurate than this never count toward deviation. */
  maxAccuracyForDeviationM: number;
}
export interface ObservedPosition { lat: number; lon: number; accuracyM: number; heading: number | null; receivedAt: string }
interface StoredRoute extends ComputedRoute { computedAt: number }
interface Entry {
  route: StoredRoute | null;
  inFlight: AbortController | null;
  offCount: number;
  recalculations: number;
  lastAttemptAt: number | null;
  lastError: string | null;
  limitReached: boolean;
}
export type RouteDecision = 'initial' | 'recalculate' | 'none';

/**
 * RoutingService: one driving route per tracking session, kept in memory.
 *
 * - The first valid position requests a route from the provider (Google Routes API or the mock).
 * - Each later position is projected onto the route. Remaining distance and time are scaled from the provider's
 *   totals by the share of the path still ahead; the ETA is the reading's receipt time plus that remaining time.
 * - `offRouteReadings` consecutive readings farther than the deviation threshold trigger a recalculation, at most
 *   once per `minRecalcIntervalMs` and `maxRecalcsPerSession` times per session, inside a global request budget.
 * - Results arrive asynchronously; `onChange(sessionId)` lets the tracking service publish the updated track.
 * Coordinates are never logged.
 */
export class RoutingService {
  private entries = new Map<number, Entry>();
  private budget: RateLimiter;
  private pending = new Set<Promise<void>>();
  constructor(
    private provider: RoutingProvider | null,
    private settings: RoutingSettings,
    private now: () => number,
    private onChange: (sessionId: number) => void = () => undefined,
  ) {
    this.budget = new RateLimiter(settings.maxRequestsPerMinute, 60_000, now);
  }
  get providerId(): RouteStatus['provider'] { return this.provider?.id ?? 'none'; }
  get simulated(): boolean { return !!this.provider?.simulated; }
  setProvider(p: RoutingProvider | null): void { this.reset(); this.provider = p; }
  setOnChange(fn: (sessionId: number) => void): void { this.onChange = fn; }
  reset(): void { for (const e of this.entries.values()) e.inFlight?.abort(); this.entries.clear(); this.budget.reset(); }
  forget(sessionId: number): void { this.entries.get(sessionId)?.inFlight?.abort(); this.entries.delete(sessionId); }
  /** Resolves when all in-flight route requests have settled (for tests and orderly shutdown). */
  async idle(): Promise<void> { while (this.pending.size) await Promise.allSettled([...this.pending]); }

  private entry(sessionId: number): Entry {
    let e = this.entries.get(sessionId);
    if (!e) { e = { route: null, inFlight: null, offCount: 0, recalculations: 0, lastAttemptAt: null, lastError: null, limitReached: false }; this.entries.set(sessionId, e); }
    return e;
  }
  /** Pure decision for one new reading. Updates the off-route counter. Exported behaviour is covered by tests. */
  decide(e: Entry, pos: ObservedPosition): RouteDecision {
    const s = this.settings, t = this.now();
    const cooled = e.lastAttemptAt == null || t - e.lastAttemptAt >= s.minRecalcIntervalMs;
    if (!e.route) return e.inFlight || !cooled ? 'none' : 'initial';
    if (pos.accuracyM <= s.maxAccuracyForDeviationM) {
      const off = projectOntoPath(e.route.geometry, [pos.lat, pos.lon]).offsetMeters > Math.max(s.deviationMeters, pos.accuracyM);
      e.offCount = off ? e.offCount + 1 : 0;
    }
    if (e.offCount < s.offRouteReadings || e.inFlight || !cooled) return 'none';
    if (e.recalculations >= s.maxRecalcsPerSession) { e.limitReached = true; return 'none'; }
    return 'recalculate';
  }
  /** Called for every accepted position of a session whose pickup is still heading to the restaurant. */
  observe(sessionId: number, pos: ObservedPosition, destination: { lat: number; lon: number }): void {
    if (!this.provider) return;
    const e = this.entry(sessionId);
    const decision = this.decide(e, pos);
    if (decision === 'none') return;
    if (!this.budget.hit('routes')) { e.lastError = 'Route requests are temporarily limited to protect the provider quota.'; return; }
    const provider = this.provider, ctrl = new AbortController();
    e.inFlight = ctrl; e.lastAttemptAt = this.now();
    if (decision === 'recalculate') e.recalculations++;
    this.onChange(sessionId); // shows "calculating" / "recalculating"
    const job = provider.computeRoute({ origin: { lat: pos.lat, lon: pos.lon, heading: pos.heading }, destination }, ctrl.signal).then(
      (r) => { if (this.entries.get(sessionId) !== e || ctrl.signal.aborted) return; e.route = { ...r, computedAt: this.now() }; e.offCount = 0; e.lastError = null; },
      (err) => { if (this.entries.get(sessionId) !== e || ctrl.signal.aborted) return; e.lastError = err instanceof RoutingError ? err.message : 'The route could not be calculated.'; },
    ).finally(() => {
      if (e.inFlight === ctrl) e.inFlight = null;
      this.pending.delete(job);
      if (this.entries.get(sessionId) === e && !ctrl.signal.aborted) this.onChange(sessionId);
    });
    this.pending.add(job);
  }
  /**
   * Route and status for display. `pos` is the latest reported position (null before the first one);
   * `applicable` is false once the collector has arrived or finished.
   */
  view(sessionId: number, pos: ObservedPosition | null, applicable: boolean): { route: RouteInfo | null; status: RouteStatus } {
    const base = { provider: this.providerId, simulated: this.simulated };
    if (!this.provider) return { route: null, status: { ...base, state: 'disabled', message: 'No routing provider is configured.' } };
    if (!applicable) return { route: null, status: { ...base, state: 'not_applicable', message: null } };
    if (!pos) return { route: null, status: { ...base, state: 'waiting', message: 'A route is calculated after the first location update.' } };
    const e = this.entries.get(sessionId);
    if (!e?.route) {
      if (e?.inFlight) return { route: null, status: { ...base, state: 'pending', message: 'Calculating the driving route…' } };
      return { route: null, status: { ...base, state: e?.lastError ? 'error' : 'waiting', message: e?.lastError ?? 'Waiting for the next location update to calculate a route.' } };
    }
    const r = e.route, proj = projectOntoPath(r.geometry, [pos.lat, pos.lon]);
    const pathTotal = proj.alongMeters + proj.remainingMeters;
    const share = pathTotal > 0 ? proj.remainingMeters / pathTotal : 0;
    const remainingSeconds = Math.round(r.durationSeconds * share);
    const route: RouteInfo = {
      provider: this.provider.id, simulated: this.provider.simulated,
      geometry: remainingPath(r.geometry, proj).map(([a, b]) => [round6(a), round6(b)] as LatLon),
      distanceMeters: Math.round(r.distanceMeters), durationSeconds: Math.round(r.durationSeconds), computedAt: new Date(r.computedAt).toISOString(),
      remainingMeters: Math.round(r.distanceMeters * share), remainingSeconds,
      etaAt: new Date(Date.parse(pos.receivedAt) + remainingSeconds * 1000).toISOString(),
      deviationMeters: Math.round(proj.offsetMeters), offRoute: e.offCount >= this.settings.offRouteReadings, recalculations: e.recalculations,
    };
    const state: RouteStatus['state'] = e.inFlight ? 'recalculating' : e.limitReached && route.offRoute ? 'limit_reached' : 'ok';
    const message = state === 'recalculating' ? 'The collector left the route. Recalculating…'
      : state === 'limit_reached' ? 'The collector is off the route and the recalculation limit for this pickup was reached. Remaining distance and ETA may be inaccurate.'
      : e.lastError ? `Last recalculation failed: ${e.lastError} Showing the previous route.`
      : route.offRoute ? 'The collector is off the route. A new route will be requested shortly.' : null;
    return { route, status: { ...base, state, message } };
  }
}
const round6 = (x: number) => Math.round(x * 1e6) / 1e6;
