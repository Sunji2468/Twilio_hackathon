import type { LiveTrack } from '../../tracking/useLiveTracks';

/**
 * Coordinate-based 2D view of reported positions (no basemap, no road network). It plots exactly what the collector's
 * device reported, with its accuracy radius, until the photorealistic map receives the same tracks.
 */
const COLOR: Record<string, string> = { live: '#059669', simulated: '#2563eb', stale: '#d97706', unavailable: '#6b7280', not_started: '#9ca3af', ended: '#9ca3af' };
export default function CoordinateTrackView({ destination, tracks, height = 260 }: { destination: { lat: number; lon: number }; tracks: LiveTrack[]; height?: number }) {
  const W = 520, H = height, pad = 34;
  const kx = 111_320 * Math.cos((destination.lat * Math.PI) / 180), ky = 110_950;
  const xy = (lat: number, lon: number) => [(lon - destination.lon) * kx, (lat - destination.lat) * ky] as const;
  const pts = tracks.flatMap((t) => [...t.trail.map(([la, lo]) => xy(la, lo)), ...(t.position ? [xy(t.position.lat, t.position.lon)] : [])]);
  const span = Math.max(300, ...pts.map(([x, y]) => Math.max(Math.abs(x), Math.abs(y))) ) * 1.25; // metres from the restaurant to the edge
  const scale = Math.min((W / 2 - pad) / span, (H / 2 - pad) / span);
  const P = (lat: number, lon: number) => { const [x, y] = xy(lat, lon); return [W / 2 + x * scale, H / 2 - y * scale] as const; };
  const bar = [100, 200, 500, 1000, 2000, 5000].find((m) => m * scale > 60) ?? 5000;
  return <figure className="m-0">
    <svg viewBox={`0 0 ${W} ${H}`} className="block h-auto w-full rounded-xl border border-sage-200 bg-[#f4f6ef]" role="img" aria-label="Reported vehicle positions relative to the restaurant">
      <defs><pattern id="ctv-grid" width="26" height="26" patternUnits="userSpaceOnUse"><path d="M26 0H0V26" fill="none" stroke="#e1e6d8" /></pattern></defs>
      <rect width={W} height={H} fill="url(#ctv-grid)" />
      {tracks.map((t) => {
        const c = COLOR[t.state] ?? '#6b7280';
        const trail = t.trail.map(([la, lo]) => P(la, lo).join(',')).join(' ');
        const pos = t.position ? P(t.position.lat, t.position.lon) : null;
        return <g key={t.pickupId}>
          {t.trail.length > 1 && <polyline points={trail} fill="none" stroke={c} strokeWidth="2" strokeDasharray={t.state === 'simulated' ? '5 4' : undefined} opacity=".55" />}
          {pos && <>
            <circle cx={pos[0]} cy={pos[1]} r={Math.max(4, t.position!.accuracyM * scale)} fill={c} opacity=".12" stroke={c} strokeOpacity=".35" />
            {t.position!.heading != null && <line x1={pos[0]} y1={pos[1]} x2={pos[0] + Math.sin((t.position!.heading * Math.PI) / 180) * 16} y2={pos[1] - Math.cos((t.position!.heading * Math.PI) / 180) * 16} stroke={c} strokeWidth="2.5" strokeLinecap="round" />}
            <circle cx={pos[0]} cy={pos[1]} r="7" fill={c} stroke="#fff" strokeWidth="2.5" opacity={t.state === 'stale' ? .6 : 1} />
            <text x={pos[0] + 11} y={pos[1] - 9} fontSize="11" fontWeight="700" fill="#12382a" stroke="#f4f6ef" strokeWidth="3" paintOrder="stroke">{t.organizationName.split(' ').slice(0, 2).join(' ')}{t.state === 'simulated' ? ' (sim)' : t.state === 'stale' ? ' (stale)' : ''}</text>
          </>}
        </g>;
      })}
      <g transform={`translate(${W / 2} ${H / 2})`}><circle r="9" fill="#ee7f2d" stroke="#fff" strokeWidth="3" /><text y="23" textAnchor="middle" fontSize="11" fontWeight="700" fill="#12382a" stroke="#f4f6ef" strokeWidth="3" paintOrder="stroke">Restaurant</text></g>
      <g transform={`translate(${pad - 10} ${H - 14})`}><line x1="0" x2={bar * scale} stroke="#12382a" strokeWidth="2" /><text x={bar * scale / 2} y="-5" textAnchor="middle" fontSize="10" fill="#12382a">{bar >= 1000 ? `${bar / 1000} km` : `${bar} m`}</text></g>
      <text x={W - 8} y="16" textAnchor="end" fontSize="10" fill="#4a5f43">N ↑</text>
    </svg>
    <figcaption className="mt-1 text-[11px] text-forest-800/70">Coordinate view: positions as reported by the device, with accuracy circles. No streets or route are shown; distances are straight-line.</figcaption>
  </figure>;
}
