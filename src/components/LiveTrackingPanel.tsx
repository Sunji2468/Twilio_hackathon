import { Navigation, Radio, Wifi, WifiOff } from 'lucide-react';
import { useLiveTracks, type LiveTrack } from '../tracking/useLiveTracks';
import { TRACK_STATE_LABELS } from '../../shared/tracking';
import { fmtTime, pickupLabel } from '../lib/format';
import type { PickupStatus } from '../../shared/domain';
import { Card, CardHeader, Pill } from './ui';
import type { Tone } from '../lib/format';
import CoordinateTrackView from './tracking/CoordinateTrackView';

const TONE: Record<string, Tone> = { live: 'green', simulated: 'blue', stale: 'amber', unavailable: 'neutral', not_started: 'neutral', ended: 'neutral' };
const ago = (ms: number | null) => ms == null ? '—' : ms < 60_000 ? `${Math.max(0, Math.round(ms / 1000))} s ago` : `${Math.round(ms / 60_000)} min ago`;
const distance = (m: number | null) => m == null ? null : m < 1000 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(1)} km`;

export function TrackRow({ t, compact }: { t: LiveTrack; compact?: boolean }) {
  return <div className="rounded-xl border border-sage-200 bg-white p-3 text-sm">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <b>{t.organizationName}</b>
      <span className="flex items-center gap-1.5">
        <Pill tone={TONE[t.state]}>{t.state === 'live' && <span className="relative mr-0.5 flex h-2 w-2"><span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-500 opacity-60" /><span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-600" /></span>}{TRACK_STATE_LABELS[t.state]}</Pill>
        <Pill>{pickupLabel(t.pickupStatus as PickupStatus)}</Pill>
      </span>
    </div>
    <p className="mt-1 text-xs text-forest-800/75">{t.reason}</p>
    <dl className={`mt-2 grid gap-x-4 gap-y-1 text-xs ${compact ? 'grid-cols-2' : 'grid-cols-2 sm:grid-cols-4'}`}>
      <div><dt className="text-forest-800/60">Last update</dt><dd className="font-semibold">{t.position ? `${ago(t.ageMs)} · ${fmtTime(t.position.receivedAt)}` : '—'}</dd></div>
      <div><dt className="text-forest-800/60">Accuracy</dt><dd className="font-semibold">{t.position ? `±${Math.round(t.position.accuracyM)} m` : '—'}</dd></div>
      <div><dt className="text-forest-800/60">Arrival</dt><dd className="font-semibold">{t.route ? `${fmtTime(new Date(Date.parse(t.route.computedAt) + t.route.durationSeconds * 1000).toISOString())} (route, ${t.route.provider})` : t.statedEta ? `${fmtTime(t.statedEta)} (stated by collector)` : '—'}</dd>
        {!t.route && <dd className="text-[10px] text-forest-800/55">No route-based ETA available</dd>}</div>
      <div><dt className="text-forest-800/60">Distance</dt><dd className="font-semibold">{distance(t.straightLineMeters) ? `${distance(t.straightLineMeters)} straight-line` : '—'}</dd><dd className="text-[10px] text-forest-800/55">Not a driving distance</dd></div>
    </dl>
  </div>;
}

/** Restaurant-facing live view for one donation's pickups. Only authorised viewers receive any location. */
export default function LiveTrackingPanel({ donationId, destination }: { donationId: number; destination: { lat: number; lon: number } }) {
  const { tracks, connection } = useLiveTracks(donationId);
  return <LiveTrackingView tracks={tracks} connection={connection} destination={destination} />;
}
export function LiveTrackingView({ tracks, connection, destination }: { tracks: LiveTrack[]; connection: ReturnType<typeof useLiveTracks>['connection']; destination: { lat: number; lon: number } }) {
  if (connection === 'unavailable') return null;
  const active = tracks.filter((t) => t.state !== 'ended'), ended = tracks.filter((t) => t.state === 'ended');
  return <Card>
    <CardHeader title={<span className="flex items-center gap-2"><Navigation className="h-4 w-4 text-forest-700" />Live pickup tracking</span>}
      subtitle="Location appears only if the collector opens their pickup link and chooses to share it."
      action={<span className="flex items-center gap-1 text-xs text-forest-800/70">{connection === 'live' ? <><Wifi className="h-3.5 w-3.5 text-emerald-600" />Connected</> : <><WifiOff className="h-3.5 w-3.5 text-amber-600" />{connection === 'connecting' ? 'Connecting…' : 'Reconnecting…'}</>}</span>} />
    <div className="space-y-3 p-4">
      {tracks.length === 0 && <p className="text-sm text-forest-800/70"><Radio className="mr-1 inline h-4 w-4" />No pickup link has been issued yet. The assigned organization can copy one from its pickup card.</p>}
      {active.some((t) => t.position) && <CoordinateTrackView destination={destination} tracks={active.filter((t) => t.position)} />}
      {active.map((t) => <TrackRow key={t.pickupId} t={t} />)}
      {ended.length > 0 && <p className="text-xs text-forest-800/65">{ended.map((t) => `${t.organizationName}: ${t.reason}`).join(' · ')}</p>}
      {tracks.some((t) => t.state === 'simulated') && <p className="text-xs text-blue-900">Simulated GPS comes from the developer GPS simulator, not a real device.</p>}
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
