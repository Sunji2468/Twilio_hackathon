import { useState } from 'react';
import { AlertTriangle, Crosshair, Home, LayoutGrid, Navigation, Radio, Wifi, WifiOff } from 'lucide-react';
import { useLiveTracks, type LiveTrack } from '../tracking/useLiveTracks';
import { TRACK_STATE_LABELS } from '../../shared/tracking';
import { fmtTime, pickupLabel } from '../lib/format';
import type { PickupStatus } from '../../shared/domain';
import { Card, CardHeader, Pill } from './ui';
import type { Tone } from '../lib/format';
import CoordinateTrackView, { type TrackFocus } from './tracking/CoordinateTrackView';
import { ago, distanceText, durationText, progressIndex, PROGRESS_STEPS, routeFreshness, routeSource } from '../tracking/trackFormat';
const TONE: Record<string, Tone> = { live: 'green', simulated: 'blue', stale: 'amber', unavailable: 'neutral', not_started: 'neutral', ended: 'neutral' };

/** Confirmed → en route → arrived → collected → handed over, from the existing pickup status. */
export function PickupProgress({ status }: { status: string }) {
  const at = progressIndex(status);
  if (at < 0) return <p className="text-xs font-semibold text-red-800">Pickup cancelled</p>;
  return <ol className="flex items-center gap-1" aria-label={`Pickup progress: ${pickupLabel(status as PickupStatus)}`}>
    {PROGRESS_STEPS.map((s, i) => <li key={s.key} className="flex min-w-0 flex-1 flex-col gap-0.5" aria-current={i === at ? 'step' : undefined}>
      <span className={`h-1.5 rounded-full ${i <= at ? 'bg-emerald-600' : 'bg-sage-200'}`} />
      <span className={`truncate text-[10px] ${i === at ? 'font-semibold text-forest-900' : 'text-forest-800/55'}`}>{s.label}</span>
    </li>)}
  </ol>;
}

/** Route-based ETA, driving distance, straight-line distance and the collector's stated arrival, each labeled for what it is. */
export function TrackFigures({ t, compact }: { t: LiveTrack; compact?: boolean }) {
  const fresh = routeFreshness(t.state), r = fresh === 'hidden' ? null : t.route;
  const asOf = fresh === 'as_of_last_update' ? ' · as of last update' : '';
  return <dl className={`mt-2 grid gap-x-4 gap-y-1.5 text-xs ${compact ? 'grid-cols-2' : 'grid-cols-2 sm:grid-cols-3'}`}>
    <div><dt className="text-forest-800/60">Last update</dt><dd className="font-semibold">{t.position ? `${ago(t.ageMs)} · ${fmtTime(t.position.receivedAt)}` : '—'}</dd></div>
    <div><dt className="text-forest-800/60">Accuracy</dt><dd className="font-semibold">{t.position ? `±${Math.round(t.position.accuracyM)} m` : '—'}</dd></div>
    <div><dt className="text-forest-800/60">Route ETA</dt>
      <dd className="font-semibold" data-testid="route-eta">{r ? `${fmtTime(r.etaAt)} · ${durationText(r.remainingSeconds)} left` : '—'}</dd>
      <dd className="text-[10px] text-forest-800/55">{r ? `${routeSource(r)}${r.simulated ? ' (not real roads)' : ', traffic-aware'}${asOf}` : 'No route-based ETA available'}</dd></div>
    <div><dt className="text-forest-800/60">Driving distance</dt>
      <dd className="font-semibold" data-testid="route-distance">{r ? `${distanceText(r.remainingMeters)} left` : '—'}</dd>
      <dd className="text-[10px] text-forest-800/55">{r ? `${routeSource(r)}${asOf}` : 'Needs a calculated route'}</dd></div>
    <div><dt className="text-forest-800/60">Distance</dt><dd className="font-semibold">{distanceText(t.straightLineMeters) ? `${distanceText(t.straightLineMeters)} straight-line` : '—'}</dd><dd className="text-[10px] text-forest-800/55">Not a driving distance</dd></div>
    <div><dt className="text-forest-800/60">Arrival</dt><dd className="font-semibold">{t.statedEta ? `${fmtTime(t.statedEta)} (stated by collector)` : '—'}</dd><dd className="text-[10px] text-forest-800/55">Not calculated from the route</dd></div>
  </dl>;
}
/** Route problems worth flagging (off route, recalculating, provider errors). */
export function RouteNote({ t }: { t: LiveTrack }) {
  const s = t.routeStatus;
  if (!s?.message || ['disabled', 'not_applicable', 'waiting'].includes(s.state) || t.state === 'ended') return null;
  const warn = ['error', 'limit_reached', 'recalculating'].includes(s.state) || t.route?.offRoute;
  return <p className={`mt-1.5 flex items-start gap-1 text-[11px] ${warn ? 'text-amber-800' : 'text-forest-800/70'}`} role="status"><AlertTriangle className="mt-px h-3 w-3 shrink-0" />{s.message}</p>;
}
export function TrackRow({ t, compact, selected, onFollow }: { t: LiveTrack; compact?: boolean; selected?: boolean; onFollow?: () => void }) {
  return <div className={`rounded-xl border bg-white p-3 text-sm ${selected ? 'border-forest-600 ring-2 ring-forest-600/20' : 'border-sage-200'}`} data-pickup-id={t.pickupId}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <b>{t.organizationName}</b>
      <span className="flex items-center gap-1.5">
        <Pill tone={TONE[t.state]}>{t.state === 'live' && <span className="relative mr-0.5 flex h-2 w-2"><span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-500 opacity-60" /><span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-600" /></span>}{TRACK_STATE_LABELS[t.state]}</Pill>
        <Pill>{pickupLabel(t.pickupStatus as PickupStatus)}</Pill>
        {onFollow && t.position && <button type="button" onClick={onFollow} aria-pressed={selected} className={`inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 text-[11px] font-semibold ${selected ? 'border-forest-700 bg-forest-700 text-white' : 'border-sage-300 text-forest-800 hover:bg-sage-50'}`}><Crosshair className="h-3 w-3" />{selected ? 'Following' : 'Follow'}</button>}
      </span>
    </div>
    <p className="mt-1 text-xs text-forest-800/75">{t.reason}</p>
    <div className="mt-2"><PickupProgress status={t.pickupStatus} /></div>
    <TrackFigures t={t} compact={compact} />
    <RouteNote t={t} />
  </div>;
}
/** Restaurant-facing live view for one donation's pickups. Only authorised viewers receive any location. */
export default function LiveTrackingPanel({ donationId, destination }: { donationId: number; destination: { lat: number; lon: number } }) {
  const { tracks, connection } = useLiveTracks(donationId);
  return <LiveTrackingView tracks={tracks} connection={connection} destination={destination} />;
}
export function LiveTrackingView({ tracks, connection, destination }: { tracks: LiveTrack[]; connection: ReturnType<typeof useLiveTracks>['connection']; destination: { lat: number; lon: number } }) {
  const [focus, setFocus] = useState<TrackFocus>({ kind: 'restaurant' });
  if (connection === 'unavailable') return null;
  const active = tracks.filter((t) => t.state !== 'ended'), ended = tracks.filter((t) => t.state === 'ended');
  const located = active.filter((t) => t.position);
  // Following a vehicle that has ended or lost its position falls back to the restaurant view.
  const effective: TrackFocus = focus.kind === 'vehicle' && !located.some((t) => t.pickupId === focus.pickupId) ? { kind: 'restaurant' } : focus;
  const btn = (on: boolean) => `inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-semibold ${on ? 'border-forest-700 bg-forest-700 text-white' : 'border-sage-300 bg-white text-forest-800 hover:bg-sage-50'}`;
  return <Card>
    <CardHeader title={<span className="flex items-center gap-2"><Navigation className="h-4 w-4 text-forest-700" />Live pickup tracking</span>}
      subtitle="Location appears only if the collector opens their pickup link and chooses to share it."
      action={<span className="flex items-center gap-1 text-xs text-forest-800/70">{connection === 'live' ? <><Wifi className="h-3.5 w-3.5 text-emerald-600" />Connected</> : <><WifiOff className="h-3.5 w-3.5 text-amber-600" />{connection === 'connecting' ? 'Connecting…' : 'Reconnecting…'}</>}</span>} />
    <div className="space-y-3 p-4">
      {tracks.length === 0 && <p className="text-sm text-forest-800/70"><Radio className="mr-1 inline h-4 w-4" />No pickup link has been issued yet. The assigned organization can copy one from its pickup card.</p>}
      {located.length > 0 && <>
        <div className="flex flex-wrap items-center gap-2" role="toolbar" aria-label="Map view">
          <button type="button" className={btn(effective.kind === 'restaurant')} aria-pressed={effective.kind === 'restaurant'} onClick={() => setFocus({ kind: 'restaurant' })}><Home className="h-3.5 w-3.5" />Restaurant view</button>
          <button type="button" className={btn(effective.kind === 'all')} aria-pressed={effective.kind === 'all'} onClick={() => setFocus({ kind: 'all' })}><LayoutGrid className="h-3.5 w-3.5" />All pickups ({located.length})</button>
          {effective.kind === 'vehicle' && <span className="text-xs text-forest-800/70">Following {located.find((t) => t.pickupId === effective.pickupId)?.organizationName}</span>}
        </div>
        <CoordinateTrackView destination={destination} tracks={located} focus={effective} onSelect={(pickupId) => setFocus({ kind: 'vehicle', pickupId })} />
      </>}
      {active.map((t) => <TrackRow key={t.pickupId} t={t} selected={effective.kind === 'vehicle' && effective.pickupId === t.pickupId}
        onFollow={() => setFocus(effective.kind === 'vehicle' && effective.pickupId === t.pickupId ? { kind: 'restaurant' } : { kind: 'vehicle', pickupId: t.pickupId })} />)}
      {ended.length > 0 && <p className="text-xs text-forest-800/65">{ended.map((t) => `${t.organizationName}: ${t.reason}`).join(' · ')}</p>}
      {tracks.some((t) => t.state === 'simulated') && <p className="text-xs text-blue-900">Simulated GPS comes from the developer GPS simulator, not a real device.</p>}
      {active.some((t) => t.route?.simulated) && <p className="text-xs text-blue-900">Simulated routes come from the offline mock routing provider (no Google Routes API key configured). They do not follow real roads.</p>}
    </div>
  </Card>;
}
/** Compact live status for one donation on the restaurant dashboard. Renders nothing until a link exists. */
export function DonationLiveSummary({ donationId, label }: { donationId: number; label: string }) {
  const { tracks } = useLiveTracks(donationId);
  const active = tracks.filter((t) => t.state !== 'ended');
  if (!active.length) return null;
  return <div className="space-y-2"><p className="text-xs font-semibold uppercase tracking-wide text-forest-800/70">{label}</p>{active.map((t) => <TrackRow key={t.pickupId} t={t} compact />)}</div>;
}
