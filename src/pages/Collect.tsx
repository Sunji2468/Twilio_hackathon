import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AlertTriangle, CheckCircle2, Clock, Leaf, MapPin, Navigation, Pause, Play, ShieldCheck, Square, Truck, Utensils, XCircle } from 'lucide-react';
import { GeoTracker, type Fix, type SendResult, type TrackerSnapshot } from '../tracking/geoTracker';
import { fmtDateTime, fmtRemaining, fmtTime } from '../lib/format';
import { DECLINE_REASON_LABELS } from '../../shared/domain';

/**
 * Collector's pickup page, opened from a pickup link: /collect#rrp_…
 * The token lives in the URL fragment (never sent to servers or in Referer headers), then moves to sessionStorage.
 * No demo user and no RescueRelay login are involved: the token is the only credential, scoped to one pickup.
 */
const STORE = 'rescuerelay.collectToken';
type Session = {
  sessionId: number; sessionStatus: 'created' | 'active' | 'paused' | 'stopped' | 'closed' | 'expired'; consentAt: string | null; simulated: boolean; expiresAt: string;
  pickup: { id: number; status: string; quantity: number; unit: string; confirmationCode: string; estimatedPickupAt: string | null };
  organization: { name: string }; donation: { ref: string; pickupDeadline: string; pickupInstructions: string | null; specialHandling: string | null; simulated: boolean };
  restaurant: { name: string; address: string; contactName: string; phone: string; lat: number; lon: number };
  items: { name: string; quantity: number; unit: string; storage: string; allergenStatus: string; allergens: string[] }[];
  settings: { sendIntervalMs: number; staleAfterMs: number };
};
type Ended = { title: string; body: string; problem?: boolean };

function readToken(): string | null {
  const fromHash = window.location.hash.slice(1);
  if (fromHash.startsWith('rrp_')) { sessionStorage.setItem(STORE, fromHash); window.history.replaceState(null, '', '/collect'); return fromHash; }
  return sessionStorage.getItem(STORE);
}

export default function Collect() {
  const token = useMemo(readToken, []);
  const [s, setS] = useState<Session | null>(null);
  const [ended, setEnded] = useState<Ended | null>(token ? null : { title: 'Pickup link missing', body: 'Open the pickup link you were sent. It looks like …/collect#rrp_…', problem: true });
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);
  const [consent, setConsent] = useState(false);
  const [track, setTrack] = useState<TrackerSnapshot | null>(null);
  const tracker = useRef<GeoTracker | null>(null);
  const wake = useRef<{ release: () => Promise<void> } | null>(null);

  const call = useCallback(async (path: string, body?: unknown): Promise<{ status: number; json: any }> => {
    const res = await fetch(`/api/collect${path}`, { method: body === undefined ? 'GET' : 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), cache: 'no-store' });
    const json = await res.json().catch(() => null);
    if (res.status === 401 || res.status === 410) {
      const expired = json?.error?.code === 'TOKEN_EXPIRED';
      setEnded(res.status === 410 ? { title: 'This pickup has ended', body: `${json?.error?.message ?? 'The pickup is complete or was cancelled.'} Location sharing is off.` }
        : { title: expired ? 'This pickup link has expired' : 'This pickup link is not valid', body: expired ? 'Ask the coordinator for a new link.' : 'Check that you opened the full link you were sent.', problem: true });
      tracker.current?.end(json?.error?.message ?? 'Pickup ended');
    }
    return { status: res.status, json };
  }, [token]);

  const load = useCallback(async () => {
    if (!token) return;
    try { const r = await call('/session'); if (r.status === 200) setS(r.json); }
    catch { /* offline: keep the last known details; the tracker handles reconnection */ }
  }, [call, token]);
  useEffect(() => { void load(); const i = setInterval(() => void load(), 15_000); return () => clearInterval(i); }, [load]);

  // One tracker for the page's lifetime. It depends only on "loaded", never on each session refresh: re-running this
  // effect on refresh would stop the GPS watch. The device's GPS is touched only after start().
  const ready = !!s, intervalMs = s?.settings.sendIntervalMs;
  useEffect(() => {
    if (!ready || !intervalMs) return;
    const t = new GeoTracker({
      geo: typeof navigator !== 'undefined' ? navigator.geolocation : undefined, intervalMs, online: navigator.onLine, onChange: setTrack,
      send: async (f: Fix): Promise<SendResult> => {
        try {
          const r = await call('/positions', { lat: f.lat, lon: f.lon, accuracy: f.accuracy, heading: f.heading, speed: f.speed, timestamp: f.timestamp });
          return r.status === 202 ? { ok: true } : { ok: false, status: r.status, retryAfterMs: r.json?.error?.details?.retryAfterMs, code: r.json?.error?.code, message: r.json?.error?.message };
        } catch { return { ok: false, status: 0 }; }
      },
      report: (state) => call('/gps-state', { state }).catch(() => undefined),
    });
    tracker.current = t; setTrack(t.snapshot);
    const vis = () => t.setHidden(document.visibilityState === 'hidden');
    const on = () => t.setOnline(true), off = () => t.setOnline(false);
    document.addEventListener('visibilitychange', vis); window.addEventListener('online', on); window.addEventListener('offline', off);
    return () => { document.removeEventListener('visibilitychange', vis); window.removeEventListener('online', on); window.removeEventListener('offline', off); t.stop(); tracker.current = null; };
  }, [ready, intervalMs, call]);

  // Keep the screen on while sharing, where the browser supports it (it does not make background tracking reliable).
  const sharing = track?.phase === 'tracking' || track?.phase === 'requesting';
  useEffect(() => {
    const nav = navigator as Navigator & { wakeLock?: { request: (t: 'screen') => Promise<{ release: () => Promise<void> }> } };
    if (sharing && nav.wakeLock && !wake.current) nav.wakeLock.request('screen').then((w) => { wake.current = w; }).catch(() => undefined);
    if (!sharing && wake.current) { void wake.current.release().catch(() => undefined); wake.current = null; }
  }, [sharing]);

  const act = async (key: string, path: string, body: unknown, ok?: string) => {
    setBusy(key); setNotice(null);
    try {
      const r = await call(path, body);
      if (r.status >= 400 && r.status !== 401 && r.status !== 410) setNotice({ tone: 'err', text: r.json?.error?.message ?? 'Something went wrong. Try again.' });
      else if (ok) setNotice({ tone: 'ok', text: ok });
      await load(); return r;
    } catch { setNotice({ tone: 'err', text: 'No connection. Your action was not sent; try again when you are back online.' }); }
    finally { setBusy(null); }
  };
  const startSharing = async () => { const r = await act('start', '/start', { consent: true }); if (r && r.status === 200) tracker.current?.start(); };
  const startWithout = () => act('start-no', '/start', { consent: false }, 'Pickup started. Your location is not being shared.');
  const pause = async () => { tracker.current?.pause(); await act('pause', '/pause', {}); };
  const stop = async () => { tracker.current?.stop(); await act('stop', '/stop', {}, 'Location sharing stopped.'); };
  const resume = async () => { const r = await act('resume', '/resume', {}); if (r && r.status === 200) tracker.current?.resume(); };

  if (ended) return <Shell><div className="mt-16 rounded-3xl bg-white p-6 text-center shadow-sm" role={ended.problem ? 'alert' : 'status'}>{ended.problem ? <AlertTriangle className="mx-auto h-10 w-10 text-amber-700" aria-hidden /> : <CheckCircle2 className="mx-auto h-10 w-10 text-forest-700" aria-hidden />}<h1 className="mt-3 text-2xl font-semibold">{ended.title}</h1><p className="mt-2 text-forest-800/80">{ended.body}</p></div></Shell>;
  if (!s) return <Shell><p className="mt-16 text-center text-forest-800/75" role="status">Loading your pickup…</p></Shell>;

  const st = s.pickup.status, started = s.sessionStatus !== 'created', remaining = fmtRemaining(s.donation.pickupDeadline, new Date());
  const directions = `https://www.google.com/maps/dir/?api=1&destination=${s.restaurant.lat},${s.restaurant.lon}`;
  return <Shell>
    <SharingBar track={track} serverStatus={s.sessionStatus} onStop={stop} />
    <header className="mt-4 flex items-start justify-between gap-3">
      <div><p className="text-xs font-semibold uppercase tracking-widest text-forest-800/75">Pickup {s.donation.ref} · {s.organization.name}</p><h1 className="mt-1 text-3xl font-semibold leading-tight">{s.restaurant.name}</h1></div>
      {(s.simulated || s.donation.simulated) && <span className="rounded-full bg-amber-100 px-2.5 py-1 text-[11px] font-bold uppercase text-amber-900 ring-1 ring-amber-300">Demo pickup</span>}
    </header>

    <section className="mt-4 grid grid-cols-2 gap-3">
      <Tile icon={<Utensils className="h-4 w-4" />} label="To collect" value={`${s.pickup.quantity} ${s.pickup.unit}`} />
      <Tile icon={<Clock className="h-4 w-4" />} label="Pickup by" value={fmtTime(s.donation.pickupDeadline)} hint={remaining.passed ? 'Deadline passed' : `${remaining.text} left`} urgent={remaining.urgent} />
    </section>

    {notice && <p role={notice.tone === 'err' ? 'alert' : 'status'} className={`mt-4 rounded-2xl p-3 text-sm ${notice.tone === 'err' ? 'bg-red-50 text-red-800' : 'bg-emerald-50 text-emerald-900'}`}>{notice.text}</p>}

    {st === 'awaiting_confirmation' && <Panel tone="amber" title="Waiting for the restaurant">The restaurant has not confirmed this pickup yet. Don’t set off until it is confirmed; this page updates automatically.</Panel>}

    {['confirmed', 'preparing'].includes(st) && !started && <section className="mt-5 rounded-3xl bg-white p-5 shadow-sm">
      <h2 className="text-lg font-semibold">Ready to head out?</h2>
      <p className="mt-1 text-sm text-forest-800/80">You can share your location so the restaurant can see you are on the way. It’s optional.</p>
      <label className="mt-4 flex items-start gap-3 rounded-2xl bg-sage-50 p-3 text-sm">
        <input type="checkbox" className="mt-1 h-5 w-5" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
        <span>I agree to share my device’s location with <b>{s.restaurant.name}</b>, <b>{s.organization.name}</b> and RescueRelay coordinators <b>for this pickup only</b>, until the handover is confirmed or I stop sharing.</span>
      </label>
      <Big onClick={startSharing} disabled={!consent} busy={busy === 'start'} icon={<Navigation className="h-5 w-5" />}>Start pickup &amp; share location</Big>
      <button className="mt-3 w-full rounded-2xl py-3 text-sm font-semibold text-forest-800 underline" onClick={startWithout} disabled={!!busy}>Start pickup without sharing location</button>
    </section>}

    {started && ['en_route', 'arrived', 'food_collected', 'confirmed', 'preparing'].includes(st) && <section className="mt-5 rounded-3xl bg-white p-5 shadow-sm">
      <h2 className="text-lg font-semibold">Location sharing</h2>
      <GpsDetail track={track} serverStatus={s.sessionStatus} />
      <div className="mt-3 grid grid-cols-2 gap-3">
        {sharing && <Big secondary onClick={pause} busy={busy === 'pause'} icon={<Pause className="h-5 w-5" />}>Pause</Big>}
        {sharing && <Big danger onClick={stop} busy={busy === 'stop'} icon={<Square className="h-5 w-5" />}>Stop sharing</Big>}
      </div>
      {!sharing && track?.phase !== 'denied' && track?.phase !== 'unsupported' && (s.consentAt
        ? <Big onClick={resume} busy={busy === 'resume'} icon={<Play className="h-5 w-5" />}>{s.sessionStatus === 'active' ? 'Continue sharing location' : 'Resume sharing location'}</Big>
        : <><label className="mt-3 flex items-start gap-3 rounded-2xl bg-sage-50 p-3 text-sm"><input type="checkbox" className="mt-1 h-5 w-5" checked={consent} onChange={(e) => setConsent(e.target.checked)} /><span>I agree to share my location for this pickup only, until handover or until I stop.</span></label>
          <Big onClick={startSharing} disabled={!consent} busy={busy === 'start'} icon={<Navigation className="h-5 w-5" />}>Share my location</Big></>)}
    </section>}

    <section className="mt-5 grid gap-3">
      {st === 'en_route' && <Big onClick={() => act('arrived', '/arrived', {}, 'Arrival recorded. The restaurant has been notified.')} busy={busy === 'arrived'} icon={<MapPin className="h-5 w-5" />}>I’ve arrived</Big>}
      {st === 'arrived' && <Big onClick={() => act('collected', '/collected', {}, 'Marked as collected. Show the restaurant your code.')} busy={busy === 'collected'} icon={<Truck className="h-5 w-5" />}>Food collected</Big>}
      {['arrived', 'food_collected'].includes(st) && <div className="rounded-3xl bg-forest-900 p-5 text-center text-cream-50">
        <p className="text-sm text-cream-100/80">Show this code to the restaurant</p>
        <p className="mt-2 font-mono text-4xl font-bold tracking-[0.3em]">{s.pickup.confirmationCode}</p>
        <p className="mt-3 text-xs text-cream-100/75">The restaurant confirms the handover with this code. Being nearby is not enough: the food counts as rescued only after they confirm. Sharing ends automatically then.</p>
      </div>}
    </section>

    <section className="mt-5 rounded-3xl bg-white p-5 shadow-sm">
      <h2 className="flex items-center gap-2 text-lg font-semibold"><MapPin className="h-5 w-5 text-forest-700" />Pickup details</h2>
      <p className="mt-2 font-medium">{s.restaurant.address}</p>
      <a className="mt-1 inline-block text-sm font-semibold text-forest-700 underline" href={directions} target="_blank" rel="noreferrer noopener">Open directions (Google Maps)</a>
      <p className="mt-2 text-sm">Contact: {s.restaurant.contactName} · <a className="underline" href={`tel:${s.restaurant.phone.replace(/[^\d+]/g, '')}`}>{s.restaurant.phone}</a></p>
      {s.donation.pickupInstructions && <p className="mt-3 rounded-2xl bg-sage-50 p-3 text-sm"><b>Instructions:</b> {s.donation.pickupInstructions}</p>}
      {s.donation.specialHandling && <p className="mt-2 text-sm"><b>Handling:</b> {s.donation.specialHandling}</p>}
      <ul className="mt-3 divide-y divide-sage-100 text-sm">{s.items.map((i, k) => <li key={k} className="py-2"><b>{i.name}</b> · {i.quantity} {i.unit}<span className="block text-xs text-forest-800/75">{i.storage.replace('_', ' ')} · {i.allergenStatus === 'listed' ? `allergens: ${i.allergens.join(', ')}` : i.allergenStatus === 'none' ? 'no allergens reported' : 'allergens unknown'}</span></li>)}</ul>
      {s.pickup.estimatedPickupAt && <p className="mt-2 text-xs text-forest-800/75">Your stated arrival: {fmtTime(s.pickup.estimatedPickupAt)}</p>}
    </section>

    {['confirmed', 'preparing', 'en_route', 'arrived'].includes(st) && <Problems busy={busy} onDelay={(m) => act(`delay${m}`, '/delay', { minutes: m }, `Delay of ${m} min sent. Your new stated arrival time has been shared.`)}
      onCancel={(reason) => act('cancel', '/cancel', { reason })} />}

    <footer className="mt-6 space-y-2 pb-10 text-xs text-forest-800/75">
      <p className="flex gap-2"><ShieldCheck className="h-4 w-4 shrink-0" />Your location is visible only to the restaurant, your organization and RescueRelay coordinators, only for this pickup. Sharing ends at handover, cancellation or link expiry ({fmtDateTime(s.expiresAt)}), and stored points are deleted shortly after.</p>
      <p className="flex gap-2"><AlertTriangle className="h-4 w-4 shrink-0" />Keep this page open with the screen on while you drive. Browsers may pause location when this tab is in the background or the phone is locked, so the restaurant may see your location as stale.</p>
    </footer>
  </Shell>;
}

function Shell({ children }: { children: ReactNode }) {
  return <div className="min-h-screen bg-cream-100"><div className="mx-auto max-w-md px-4 pt-4">
    <div className="flex items-center gap-2 font-display text-lg font-semibold text-forest-900"><span className="flex h-7 w-7 items-center justify-center rounded-lg bg-forest-900 text-lime-300"><Leaf className="h-4 w-4" /></span>RescueRelay pickup</div>
    {children}</div></div>;
}
function Tile({ icon, label, value, hint, urgent }: { icon: ReactNode; label: string; value: string; hint?: string; urgent?: boolean }) {
  return <div className={`rounded-3xl p-4 shadow-sm ${urgent ? 'bg-orange-50 ring-1 ring-ember-400' : 'bg-white'}`}><p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-forest-800/75">{icon}{label}</p><p className="mt-1 font-display text-2xl font-semibold">{value}</p>{hint && <p className={`text-xs ${urgent ? 'font-semibold text-orange-800' : 'text-forest-800/75'}`}>{hint}</p>}</div>;
}
function Panel({ tone, title, children }: { tone: 'amber'; title: string; children: ReactNode }) {
  return <div className={`mt-5 rounded-3xl p-5 ${tone === 'amber' ? 'bg-amber-50 text-amber-950 ring-1 ring-amber-300' : ''}`}><p className="font-semibold">{title}</p><p className="mt-1 text-sm">{children}</p></div>;
}
function Big({ children, onClick, disabled, busy, icon, secondary, danger }: { children: ReactNode; onClick: () => void; disabled?: boolean; busy?: boolean; icon?: ReactNode; secondary?: boolean; danger?: boolean }) {
  const tone = danger ? 'bg-white text-red-700 ring-2 ring-red-300' : secondary ? 'bg-white text-forest-900 ring-2 ring-sage-300' : 'bg-forest-800 text-white';
  return <button onClick={onClick} disabled={disabled || busy} className={`mt-3 flex min-h-[56px] w-full items-center justify-center gap-2 rounded-2xl px-4 text-base font-semibold shadow-sm transition active:scale-[.99] disabled:opacity-45 ${tone}`}>{icon}{busy ? 'Working…' : children}</button>;
}

function SharingBar({ track, serverStatus, onStop }: { track: TrackerSnapshot | null; serverStatus: Session['sessionStatus']; onStop: () => void }) {
  const p = track?.phase;
  if (p === 'tracking' || p === 'requesting') return <div className="sticky top-2 z-10 mt-3 flex items-center justify-between gap-2 rounded-2xl bg-emerald-700 px-4 py-3 text-white shadow-lg" role="status">
    <span className="flex items-center gap-2 text-sm font-semibold"><span className="relative flex h-3 w-3"><span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-white/70" /><span className="relative inline-flex h-3 w-3 rounded-full bg-white" /></span>{p === 'requesting' ? 'Getting your location…' : 'Sharing your location'}</span>
    <button onClick={onStop} className="rounded-xl bg-white/15 px-3 py-1.5 text-sm font-semibold ring-1 ring-white/40">Stop</button></div>;
  if (p === 'denied') return <div className="mt-3 rounded-2xl bg-red-700 px-4 py-3 text-sm font-semibold text-white" role="alert">Location permission denied: not sharing</div>;
  if (serverStatus === 'active' && p !== 'ended') return <div className="mt-3 rounded-2xl bg-amber-500 px-4 py-3 text-sm font-semibold text-white" role="status">Sharing is paused on this device. Tap “Continue sharing location” to resume.</div>;
  if (serverStatus === 'paused' || p === 'paused') return <div className="mt-3 rounded-2xl bg-amber-500 px-4 py-3 text-sm font-semibold text-white" role="status">Location sharing paused</div>;
  return null;
}
function GpsDetail({ track, serverStatus }: { track: TrackerSnapshot | null; serverStatus: Session['sessionStatus'] }) {
  if (!track) return null;
  const lines: string[] = [];
  if (track.phase === 'denied') return <div className="mt-2 rounded-2xl bg-red-50 p-3 text-sm text-red-900"><b>Location is blocked for this site.</b> To share, allow location for this page in your browser’s site settings, then reload. You can still complete the pickup without sharing.</div>;
  if (track.phase === 'unsupported') return <p className="mt-2 rounded-2xl bg-amber-50 p-3 text-sm text-amber-950">This browser can’t share location. You can still complete the pickup.</p>;
  if (track.lastFix) lines.push(`Accuracy ±${Math.round(track.lastFix.accuracy)} m`);
  if (track.lastSentAt) lines.push(`last sent ${fmtTime(new Date(track.lastSentAt).toISOString())}`);
  return <div className="mt-2 space-y-1 text-sm">
    <p className="text-forest-800/80">{track.phase === 'tracking' ? lines.join(' · ') || 'Waiting for the first fix…' : serverStatus === 'stopped' ? 'Not sharing.' : serverStatus === 'paused' ? 'Paused.' : 'Not sending from this device.'}</p>
    {track.gps === 'low_accuracy' && <p className="text-amber-800">GPS accuracy is low. Moving outdoors or away from tall buildings helps.</p>}
    {track.error && track.phase === 'tracking' && <p className="text-amber-800">{track.error}</p>}
    {!track.online && <p className="text-amber-800">You’re offline. Your latest location will be sent when the connection returns.</p>}
    {track.hidden && <p className="text-amber-800">This page is in the background, so updates may pause.</p>}
  </div>;
}
function Problems({ busy, onDelay, onCancel }: { busy: string | null; onDelay: (m: number) => void; onCancel: (reason: string) => void }) {
  const [cancelOpen, setCancelOpen] = useState(false); const [reason, setReason] = useState('');
  return <section className="mt-5 rounded-3xl bg-white p-5 shadow-sm">
    <h2 className="text-lg font-semibold">Running late or can’t make it?</h2>
    <p className="mt-1 text-sm text-forest-800/80">Report a delay:</p>
    <div className="mt-2 grid grid-cols-4 gap-2">{[5, 10, 15, 30].map((m) => <button key={m} disabled={!!busy} onClick={() => onDelay(m)} className="min-h-[48px] rounded-2xl bg-sage-100 text-sm font-semibold">+{m} min</button>)}</div>
    {!cancelOpen ? <button className="mt-4 flex w-full items-center justify-center gap-2 rounded-2xl py-3 text-sm font-semibold text-red-700 ring-1 ring-red-200" onClick={() => setCancelOpen(true)}><XCircle className="h-4 w-4" />Cancel this pickup</button>
      : <div className="mt-4 rounded-2xl bg-red-50 p-3"><label className="text-sm font-semibold text-red-900" htmlFor="cancel-reason">Why are you cancelling?</label>
        <select id="cancel-reason" className="mt-2 w-full rounded-xl border border-red-200 bg-white p-3 text-sm" value={reason} onChange={(e) => setReason(e.target.value)}>
          <option value="">Choose a reason…</option>{['no_transportation', 'no_capacity', 'outside_pickup_window', 'other'].map((r) => <option key={r} value={DECLINE_REASON_LABELS[r as keyof typeof DECLINE_REASON_LABELS]}>{DECLINE_REASON_LABELS[r as keyof typeof DECLINE_REASON_LABELS]}</option>)}</select>
        <p className="mt-2 text-xs text-red-900/80">The food will be offered to another organization.</p>
        <div className="mt-2 grid grid-cols-2 gap-2"><button className="min-h-[48px] rounded-2xl bg-white text-sm font-semibold" onClick={() => setCancelOpen(false)}>Keep pickup</button>
          <button className="min-h-[48px] rounded-2xl bg-red-700 text-sm font-semibold text-white disabled:opacity-50" disabled={!reason || busy === 'cancel'} onClick={() => onCancel(reason)}>Cancel pickup</button></div></div>}
  </section>;
}
