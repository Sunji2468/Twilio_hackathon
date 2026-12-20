import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { useSession } from '../context/Session';
import { computeTrackState, type VehicleTrack } from '../../shared/tracking';

import type { LiveTrack } from './liveTrack';
export type { LiveTrack } from './liveTrack';
let staleAfterMs = 45_000, sendIntervalMs = 5000;
let configLoaded: Promise<void> | null = null;
const loadConfig = () => configLoaded ??= api<{ tracking?: { staleAfterMs: number; sendIntervalMs: number } }>('/config').then((c) => { if (c.tracking) { staleAfterMs = c.tracking.staleAfterMs; sendIntervalMs = c.tracking.sendIntervalMs ?? sendIntervalMs; } }).catch(() => undefined);
/** Expected time between a collector's position reports (from /api/config), for visual smoothing. */
export const trackingIntervalMs = () => sendIntervalMs;

/**
 * Authorised live tracks for one donation. Opens an SSE stream with a single-use ticket and re-tickets on every reconnect
 * (EventSource cannot send auth headers). Staleness is recomputed every second against the server's clock.
 */
export function useLiveTracks(donationId: number | null) {
  const { user } = useSession();
  const [raw, setRaw] = useState<Map<number, VehicleTrack>>(new Map());
  const [connection, setConnection] = useState<'connecting' | 'live' | 'reconnecting' | 'unavailable'>('connecting');
  const [, setTick] = useState(0);
  const offset = useRef(0);

  useEffect(() => {
    if (!donationId || !user) return;
    let es: EventSource | null = null, retry: ReturnType<typeof setTimeout> | undefined, closed = false, attempt = 0;
    const absorb = (t: VehicleTrack) => { offset.current = Date.parse(t.serverNow) - Date.now(); setRaw((m) => new Map(m).set(t.pickupId, t)); };
    const connect = async () => {
      await loadConfig();
      try {
        const { ticket } = await api<{ ticket: string }>('/tracking/stream-ticket', { body: { donationId } });
        if (closed) return;
        es = new EventSource(`/api/tracking/stream?ticket=${encodeURIComponent(ticket)}`);
        es.addEventListener('snapshot', (m) => { attempt = 0; setConnection('live'); const { tracks } = JSON.parse((m as MessageEvent).data) as { tracks: VehicleTrack[] }; setRaw(new Map(tracks.map((t) => [t.pickupId, t]))); tracks[0] && (offset.current = Date.parse(tracks[0].serverNow) - Date.now()); });
        es.addEventListener('track', (m) => absorb(JSON.parse((m as MessageEvent).data)));
        es.addEventListener('heartbeat', (m) => { offset.current = Date.parse(JSON.parse((m as MessageEvent).data).serverNow) - Date.now(); });
        es.onerror = () => { es?.close(); es = null; if (!closed) { setConnection('reconnecting'); retry = setTimeout(connect, Math.min(15_000, 1500 * 2 ** attempt++)); } };
      } catch (e) {
        const status = (e as { status?: number }).status;
        if (status === 403) { setConnection('unavailable'); return; }
        if (!closed) { setConnection('reconnecting'); retry = setTimeout(connect, Math.min(15_000, 1500 * 2 ** attempt++)); }
      }
    };
    void connect();
    const tick = setInterval(() => setTick((x) => x + 1), 1000);
    return () => { closed = true; es?.close(); clearTimeout(retry); clearInterval(tick); };
  }, [donationId, user?.id]);

  const serverNow = Date.now() + offset.current;
  const tracks: LiveTrack[] = [...raw.values()].map((t) => ({ ...t, ...computeTrackState(t, serverNow, staleAfterMs), ageMs: t.position ? serverNow - Date.parse(t.position.receivedAt) : null }));
  return { tracks, connection };
}
