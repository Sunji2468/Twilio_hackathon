import { describe, expect, it } from 'vitest';
import { GeoTracker, type Fix, type GeoLike, type SendResult } from '../src/tracking/geoTracker';

/** Fake geolocation and clock so permission, throttling and failures can be driven deterministically. */
function harness(opts: { send?: (f: Fix) => SendResult | Promise<SendResult>; interval?: number; noGeo?: boolean } = {}) {
  let t = 1_000_000, nextId = 1;
  const watches = new Map<number, { ok: Parameters<GeoLike['watchPosition']>[0]; err: Parameters<GeoLike['watchPosition']>[1] }>();
  const timers: { at: number; fn: () => void; id: number }[] = [];
  const sent: Fix[] = [], reports: string[] = [], cleared: number[] = [];
  const geo: GeoLike = { watchPosition: (ok, err) => { const id = nextId++; watches.set(id, { ok, err }); return id; }, clearWatch: (id) => { cleared.push(id); watches.delete(id); } };
  const tracker = new GeoTracker({
    geo: opts.noGeo ? undefined : geo, intervalMs: opts.interval ?? 5000, now: () => t,
    setTimer: (fn, ms) => { const id = nextId++; timers.push({ at: t + ms, fn, id }); return id; },
    clearTimer: (id) => { const i = timers.findIndex((x) => x.id === id); if (i >= 0) timers.splice(i, 1); },
    send: async (f) => { sent.push(f); return opts.send ? opts.send(f) : { ok: true }; },
    report: async (s) => { reports.push(s); }, onChange: () => undefined,
  });
  const flush = () => new Promise((r) => setTimeout(r, 0));
  return {
    tracker, sent, reports, cleared, watches,
    fix: async (lat: number, accuracy = 8) => { for (const w of watches.values()) w.ok({ coords: { latitude: lat, longitude: -80.84, accuracy, heading: null, speed: null }, timestamp: t }); await flush(); },
    fail: async (code: number) => { for (const w of [...watches.values()]) w.err({ code, message: 'x' }); await flush(); },
    advance: async (ms: number) => { t += ms; for (const tm of timers.filter((x) => x.at <= t).sort((a, b) => a.at - b.at)) { timers.splice(timers.indexOf(tm), 1); tm.fn(); await flush(); } await flush(); },
  };
}

describe('GeoTracker', () => {
  it('does nothing until started (no collection before consent)', async () => {
    const h = harness();
    expect(h.watches.size).toBe(0);
    h.tracker.start(); expect(h.watches.size).toBe(1); expect(h.tracker.snapshot.phase).toBe('requesting');
  });
  it('sends the first fix immediately, then at most once per interval, always the latest', async () => {
    const h = harness({ interval: 5000 }); h.tracker.start();
    await h.fix(35.1); expect(h.sent.map((f) => f.lat)).toEqual([35.1]);
    await h.fix(35.2); await h.fix(35.3); expect(h.sent).toHaveLength(1);
    await h.advance(4999); expect(h.sent).toHaveLength(1);
    await h.advance(1); expect(h.sent.map((f) => f.lat)).toEqual([35.1, 35.3]);
    expect(h.tracker.snapshot.phase).toBe('tracking');
  });
  it('handles denied permission: stops watching and reports it', async () => {
    const h = harness(); h.tracker.start(); await h.fail(1);
    expect(h.tracker.snapshot.phase).toBe('denied'); expect(h.watches.size).toBe(0); expect(h.reports).toEqual(['denied']);
  });
  it('handles unavailable GPS and timeouts, then recovers', async () => {
    const h = harness(); h.tracker.start(); await h.fail(2);
    expect(h.tracker.snapshot.gps).toBe('unavailable'); expect(h.watches.size).toBe(1);
    await h.fail(3); expect(h.tracker.snapshot.gps).toBe('timeout');
    await h.fix(35.1); expect(h.tracker.snapshot.gps).toBe('ok'); expect(h.reports).toEqual(['unavailable', 'timeout', 'ok']);
  });
  it('flags inaccurate readings', async () => {
    const h = harness(); h.tracker.start(); await h.fix(35.1, 450); expect(h.tracker.snapshot.gps).toBe('low_accuracy');
  });
  it('holds only the newest fix while offline and sends it on reconnect', async () => {
    const h = harness(); h.tracker.start(); await h.fix(35.1);
    h.tracker.setOnline(false); await h.advance(6000); await h.fix(35.2); await h.fix(35.3); await h.advance(6000);
    expect(h.sent).toHaveLength(1);
    h.tracker.setOnline(true); await h.advance(0);
    expect(h.sent.map((f) => f.lat)).toEqual([35.1, 35.3]);
  });
  it('retries with backoff after a network failure', async () => {
    let fail = true; const h = harness({ send: () => (fail ? { ok: false, status: 0 } : { ok: true }) });
    h.tracker.start(); await h.fix(35.1); expect(h.sent).toHaveLength(1);
    await h.advance(1999); expect(h.sent).toHaveLength(1);
    fail = false; await h.advance(1); expect(h.sent).toHaveLength(2); expect(h.tracker.snapshot.sentCount).toBe(1);
  });
  it('respects the server’s retry-after on 429', async () => {
    let n = 0; const h = harness({ send: () => (n++ === 1 ? { ok: false, status: 429, retryAfterMs: 1500 } : { ok: true }) });
    h.tracker.start(); await h.fix(35.1); await h.advance(5000); await h.fix(35.2); // second send gets 429
    expect(h.sent).toHaveLength(2);
    await h.advance(1499); expect(h.sent).toHaveLength(2);
    await h.advance(1); expect(h.sent.map((f) => f.lat)).toEqual([35.1, 35.2, 35.2]);
  });
  it('pausing clears the watch so the device stops collecting, and resume restarts it', async () => {
    const h = harness(); h.tracker.start(); await h.fix(35.1);
    h.tracker.pause(); expect(h.watches.size).toBe(0); expect(h.cleared).toHaveLength(1);
    await h.advance(10_000); expect(h.sent).toHaveLength(1);
    h.tracker.resume(); expect(h.watches.size).toBe(1);
  });
  it('ends permanently when the server says the pickup is over (handover, cancellation, expiry)', async () => {
    const h = harness({ send: () => ({ ok: false, status: 410, message: 'Handover confirmed' }) });
    h.tracker.start(); await h.fix(35.1);
    expect(h.tracker.snapshot.phase).toBe('ended'); expect(h.tracker.snapshot.endedReason).toBe('Handover confirmed'); expect(h.watches.size).toBe(0);
    h.tracker.start(); expect(h.watches.size).toBe(0);
  });
  it('reports a hidden page and resumes sending when visible', async () => {
    const h = harness(); h.tracker.start(); await h.fix(35.1);
    h.tracker.setHidden(true); await h.advance(0); expect(h.reports).toContain('hidden');
    h.tracker.setHidden(false); await h.advance(0); expect(h.reports.at(-1)).toBe('ok');
  });
  it('reports unsupported browsers', () => {
    const h = harness({ noGeo: true }); expect(h.tracker.snapshot.phase).toBe('unsupported'); h.tracker.start(); expect(h.tracker.snapshot.phase).toBe('unsupported');
  });
});
