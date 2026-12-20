import type { LiveTrack } from '../../tracking/liveTrack';
import { resolveHeading } from '../../tracking/motion';
import { TRACK_COLOR } from '../../tracking/trackFormat';
/**
 * Coordinate-based 2D view of reported positions (no basemap). It plots exactly what the collector's device reported,
 * with its accuracy radius, plus the remaining driving route when a routing provider returned one. Simulated routes
 * are dashed. Framing follows `focus`: the restaurant, all pickups, or one followed vehicle.
 */
export type TrackFocus = { kind: 'restaurant' } | { kind: 'all' } | { kind: 'vehicle'; pickupId: number };
/** Heading to draw for a track: the device heading, else the direction of the last real move in its trail. */
export function displayHeading(t: LiveTrack): number | null {
  if (!t.position) return null;
  const prev = t.trail.length >= 2 ? t.trail[t.trail.length - 2] : null;
  return resolveHeading(t.position.heading, prev ? { lat: prev[0], lon: prev[1] } : null, t.position, null);
}
export default function CoordinateTrackView({ destination, tracks, height = 280, focus = { kind: 'restaurant' }, onSelect }: {
  destination: { lat: number; lon: number }; tracks: LiveTrack[]; height?: number; focus?: TrackFocus; onSelect?: (pickupId: number) => void;
}) {
  const W = 520, H = height, pad = 34;
  const kx = 111_320 * Math.cos((destination.lat * Math.PI) / 180), ky = 110_950;
  const xy = (lat: number, lon: number) => [(lon - destination.lon) * kx, (lat - destination.lat) * ky] as const;
  const followed = focus.kind === 'vehicle' ? tracks.find((t) => t.pickupId === focus.pickupId && t.position) : undefined;
  const vehiclePts = tracks.filter((t) => t.position).map((t) => xy(t.position!.lat, t.position!.lon));
  const everything = [[0, 0] as const, ...tracks.flatMap((t) => [...t.trail.map(([la, lo]) => xy(la, lo)), ...(t.route?.geometry ?? []).map(([la, lo]) => xy(la, lo)), ...(t.position ? [xy(t.position.lat, t.position.lon)] : [])])];
  let cx = 0, cy = 0, span: number;
  if (followed) { [cx, cy] = xy(followed.position!.lat, followed.position!.lon); span = 450; }
  else if (focus.kind === 'all') {
    const pts = [[0, 0] as const, ...vehiclePts];
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    cx = (Math.min(...xs) + Math.max(...xs)) / 2; cy = (Math.min(...ys) + Math.max(...ys)) / 2;
    span = Math.max(300, ...pts.map(([x, y]) => Math.max(Math.abs(x - cx), Math.abs(y - cy)))) * 1.3;
  } else span = Math.max(300, ...everything.map(([x, y]) => Math.max(Math.abs(x), Math.abs(y)))) * 1.25;
  const scale = Math.min((W / 2 - pad) / span, (H / 2 - pad) / span);
  const P = (lat: number, lon: number) => { const [x, y] = xy(lat, lon); return [W / 2 + (x - cx) * scale, H / 2 - (y - cy) * scale] as const; };
  const bar = [50, 100, 200, 500, 1000, 2000, 5000].find((m) => m * scale > 60) ?? 5000;
  const home = P(destination.lat, destination.lon);
  const label = focus.kind === 'vehicle' && followed ? `Following ${followed.organizationName}` : focus.kind === 'all' ? 'All pickups' : 'Restaurant view';
  return <figure className="m-0">
    <svg viewBox={`0 0 ${W} ${H}`} className="block h-auto w-full rounded-xl border border-sage-200 bg-[#f4f6ef]" role="img" aria-label={`Reported vehicle positions relative to the restaurant. ${label}.`} data-focus={focus.kind}>
      <defs>
        <pattern id="ctv-grid" width="26" height="26" patternUnits="userSpaceOnUse"><path d="M26 0H0V26" fill="none" stroke="#e1e6d8" /></pattern>
        <clipPath id="ctv-clip"><rect width={W} height={H} rx="12" /></clipPath>
      </defs>
      <rect width={W} height={H} fill="url(#ctv-grid)" />
      <g clipPath="url(#ctv-clip)">
        {tracks.map((t) => t.route && t.route.geometry.length > 1 && <g key={`route-${t.pickupId}`} data-route={t.route.provider}>
          <polyline points={t.route.geometry.map(([la, lo]) => P(la, lo).join(',')).join(' ')} fill="none" stroke="#fff" strokeWidth="7" strokeLinejoin="round" strokeLinecap="round" opacity=".9" />
          <polyline points={t.route.geometry.map(([la, lo]) => P(la, lo).join(',')).join(' ')} fill="none" stroke={t.route.offRoute ? '#b45309' : '#1d4ed8'} strokeWidth="3.5" strokeLinejoin="round" strokeLinecap="round"
            strokeDasharray={t.route.simulated ? '7 5' : undefined} opacity={t.state === 'stale' || t.state === 'unavailable' ? .45 : .85} />
        </g>)}
        {tracks.map((t) => {
          const c = TRACK_COLOR[t.state] ?? '#6b7280';
          const trail = t.trail.map(([la, lo]) => P(la, lo).join(',')).join(' ');
          const pos = t.position ? P(t.position.lat, t.position.lon) : null;
          const heading = displayHeading(t), sel = followed?.pickupId === t.pickupId;
          return <g key={t.pickupId} data-vehicle={t.pickupId} data-state={t.state}>
            {t.trail.length > 1 && <polyline points={trail} fill="none" stroke={c} strokeWidth="2" strokeDasharray={t.state === 'simulated' ? '5 4' : undefined} opacity=".55" />}
            {pos && <g role={onSelect ? 'button' : undefined} tabIndex={onSelect ? 0 : undefined} aria-label={onSelect ? `Follow ${t.organizationName}` : undefined} style={{ cursor: onSelect ? 'pointer' : undefined }}
              onClick={() => onSelect?.(t.pickupId)} onKeyDown={(e) => { if (onSelect && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); onSelect(t.pickupId); } }}>
              <circle cx={pos[0]} cy={pos[1]} r={Math.max(4, t.position!.accuracyM * scale)} fill={c} opacity=".12" stroke={c} strokeOpacity=".35" />
              {heading != null && <line x1={pos[0]} y1={pos[1]} x2={pos[0] + Math.sin((heading * Math.PI) / 180) * 16} y2={pos[1] - Math.cos((heading * Math.PI) / 180) * 16} stroke={c} strokeWidth="2.5" strokeLinecap="round" />}
              {sel && <circle cx={pos[0]} cy={pos[1]} r="12" fill="none" stroke="#12382a" strokeWidth="2" />}
              <circle cx={pos[0]} cy={pos[1]} r="7" fill={c} stroke="#fff" strokeWidth="2.5" opacity={t.state === 'stale' ? .6 : 1} />
              <text x={pos[0] + 11} y={pos[1] - 9} fontSize="11" fontWeight="700" fill="#12382a" stroke="#f4f6ef" strokeWidth="3" paintOrder="stroke">{t.organizationName.split(' ').slice(0, 2).join(' ')}{t.state === 'simulated' ? ' (sim)' : t.state === 'stale' ? ' (last known)' : ''}</text>
            </g>}
          </g>;
        })}
        <g transform={`translate(${home[0]} ${home[1]})`}><circle r="9" fill="#ee7f2d" stroke="#fff" strokeWidth="3" /><text y="23" textAnchor="middle" fontSize="11" fontWeight="700" fill="#12382a" stroke="#f4f6ef" strokeWidth="3" paintOrder="stroke">Restaurant</text></g>
      </g>
      <g transform={`translate(${pad - 10} ${H - 14})`}><line x1="0" x2={bar * scale} stroke="#12382a" strokeWidth="2" /><text x={bar * scale / 2} y="-5" textAnchor="middle" fontSize="10" fill="#12382a">{bar >= 1000 ? `${bar / 1000} km` : `${bar} m`}</text></g>
      <text x={W - 8} y="16" textAnchor="end" fontSize="10" fill="#4a5f43">N ↑</text>
      <text x="10" y="16" fontSize="10" fontWeight="700" fill="#4a5f43">{label}</text>
    </svg>
    <figcaption className="mt-1 text-[11px] text-forest-800/70">Coordinate view: positions as reported by the device, with accuracy circles. No basemap. Blue lines are the remaining driving route{tracks.some((t) => t.route?.simulated) ? ' (dashed: simulated route, not real roads)' : ''}; other distances are straight-line.</figcaption>
  </figure>;
}
