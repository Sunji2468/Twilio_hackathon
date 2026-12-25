import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, getDemoUserId, setDemoUserId } from '../lib/api';
import { setTimeZone } from '../lib/format';
import type { ClockState, DemoUser } from '../lib/types';
import type { RescueEvent } from '../../shared/events';

interface Session {
  users: DemoUser[]; user: DemoUser | null; switchUser: (id: number | null) => void;
  /** False on the deployed site, where the demo user list is off and the administrator signs in with a passcode. */
  demoMode: boolean; adminSignedIn: boolean; signOut: () => Promise<void>;
  clock: ClockState | null; refreshClock: () => void; demoNow: () => Date;
  /** Increments whenever the server emits an event. Data hooks reload on change. */
  version: number; lastEvents: RescueEvent[]; connected: boolean; ready: boolean;
}
const Ctx = createContext<Session>(null as never);
export const useSession = () => useContext(Ctx);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [users, setUsers] = useState<DemoUser[]>([]);
  const [userId, setUserId] = useState<number | null>(getDemoUserId());
  const [clock, setClock] = useState<ClockState | null>(null);
  const [offset, setOffset] = useState(0);
  const [version, setVersion] = useState(0);
  const [lastEvents, setLastEvents] = useState<RescueEvent[]>([]);
  const [connected, setConnected] = useState(false);
  const [ready, setReady] = useState(false);
  const [demoMode, setDemoMode] = useState(true);
  const [adminSignedIn, setAdminSignedIn] = useState(false);
  const clockRef = useRef<ClockState | null>(null);

  const refreshClock = useCallback(() => {
    api<ClockState>('/clock').then((c) => {
      clockRef.current = c; setClock(c); setOffset(new Date(c.now).getTime() - Date.now());
    }).catch(() => undefined);
  }, []);

  useEffect(() => {
    api<{ timezone: string }>('/config').then((c) => setTimeZone(c.timezone)).catch(() => undefined);
    api<{ users: DemoUser[]; demoMode?: boolean; adminSignedIn?: boolean; signedIn?: boolean }>('/session/users').then((r) => {
      setUsers(r.users); setDemoMode(r.demoMode !== false); setAdminSignedIn(!!(r.signedIn ?? r.adminSignedIn));
      if ((r.signedIn ?? r.adminSignedIn) && r.users[0]) { setDemoUserId(r.users[0].id); setUserId(r.users[0].id); }
      setReady(true);
    }).catch(() => setReady(true));
    refreshClock();
    const i = setInterval(refreshClock, 30_000);
    return () => clearInterval(i);
  }, [refreshClock]);

  useEffect(() => {
    // The stream is filtered per viewer on the server; EventSource cannot send the demo-user header.
    const es = new EventSource(userId ? `/api/events?demoUser=${encodeURIComponent(String(userId))}` : '/api/events');
    es.onopen = () => setConnected(true);
    es.onerror = () => setConnected(false);
    es.addEventListener('rescue', (m) => {
      const ev = JSON.parse((m as MessageEvent).data) as RescueEvent;
      setLastEvents((prev) => [ev, ...prev].slice(0, 100));
      setVersion((v) => v + 1);
      if (ev.type === 'clock.changed' || ev.type === 'system.reset') refreshClock();
    });
    return () => es.close();
  }, [refreshClock, userId]);

  const user = useMemo(() => users.find((u) => u.id === userId) ?? null, [users, userId]);
  const switchUser = useCallback((id: number | null) => { setDemoUserId(id); setUserId(id); setVersion((v) => v + 1); }, []);
  const signOut = useCallback(async () => { await api('/auth/logout', { method: 'POST', body: {} }).catch(() => undefined); setDemoUserId(null); window.location.assign('/'); }, []);
  const demoNow = useCallback(() => {
    const c = clockRef.current;
    return c?.mode === 'demo' && c.frozen ? new Date(c.now) : new Date(Date.now() + offset);
  }, [offset]);

  const value = useMemo(() => ({ users, user, switchUser, demoMode, adminSignedIn, signOut, clock, refreshClock, demoNow, version, lastEvents, connected, ready }),
    [users, user, switchUser, demoMode, adminSignedIn, signOut, clock, refreshClock, demoNow, version, lastEvents, connected, ready]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** Ticks every second and returns the application (demo) time. */
export function useNow(intervalMs = 1000): Date {
  const { demoNow } = useSession();
  const [, setTick] = useState(0);
  useEffect(() => { const i = setInterval(() => setTick((t) => t + 1), intervalMs); return () => clearInterval(i); }, [intervalMs]);
  return demoNow();
}
