import { useMemo } from 'react';
import type { NodeState, SceneNode, VisualizationProps } from './scene';

/**
 * Temporary 2D renderer. Presentation only: it receives a RescueScene and draws it.
 * It owns no data fetching and no business logic, so it can be replaced by a 3D renderer
 * that implements the same VisualizationProps (see components/tracking/index.ts).
 */
const W = 640; const H = 440; const CX = W / 2; const CY = H / 2; const R = 165;

const COLORS: Record<NodeState, { fill: string; stroke: string; text: string }> = {
  source: { fill: '#ee7f2d', stroke: '#b45414', text: '#fff' },
  excluded: { fill: '#e5e7e0', stroke: '#9aa396', text: '#5b6657' },
  eligible: { fill: '#e3ebdc', stroke: '#6d8c66', text: '#12382a' },
  contacting: { fill: '#bae0f7', stroke: '#0284c7', text: '#0c4a6e' },
  declined: { fill: '#fde2e2', stroke: '#dc2626', text: '#7f1d1d' },
  no_answer: { fill: '#fef3c7', stroke: '#d97706', text: '#78350f' },
  callback: { fill: '#fef3c7', stroke: '#d97706', text: '#78350f' },
  accepted: { fill: '#fde68a', stroke: '#d97706', text: '#78350f' },
  confirmed: { fill: '#a7f3d0', stroke: '#059669', text: '#064e3b' },
  en_route: { fill: '#bae0f7', stroke: '#0284c7', text: '#0c4a6e' },
  arrived: { fill: '#bae0f7', stroke: '#0369a1', text: '#0c4a6e' },
  collected: { fill: '#a7f3d0', stroke: '#059669', text: '#064e3b' },
  completed: { fill: '#34d399', stroke: '#047857', text: '#022c22' },
  cancelled: { fill: '#fecaca', stroke: '#b91c1c', text: '#7f1d1d' },
};

export default function SchematicMap2D({ scene, recentEvents, selectedOrganizationId, onSelectOrganization, vehicles }: VisualizationProps) {
  const maxDist = Math.max(...scene.organizations.map((o) => o.distanceMiles), ...(vehicles ?? []).map((v) => Math.hypot(v.eastMiles, v.northMiles)), 1) * 1.1;
  const scale = R / maxDist;
  const pos = (n: SceneNode) => ({ x: CX + n.eastMiles * scale, y: CY - n.northMiles * scale });
  const rings = useMemo(() => {
    const step = maxDist > 12 ? 5 : maxDist > 6 ? 2 : maxDist > 2.5 ? 1 : 0.5;
    const out: number[] = []; for (let r = step; r <= maxDist + 0.01; r += step) out.push(r); return out;
  }, [maxDist]);
  const recentOrgIds = new Set(recentEvents.slice(0, 3).map((e) => e.data?.organizationId as number | undefined).filter(Boolean));
  const byId = new Map(scene.organizations.map((o) => [o.id, o]));

  return (
    <figure className="m-0">
      <div className="relative overflow-hidden rounded-2xl border border-sage-300 bg-[#eef1e6]">
        <svg viewBox={`0 0 ${W} ${H}`} className="block h-auto w-full" role="img" aria-label={`Schematic map for donation ${scene.ref}. ${scene.organizations.length} organizations shown. Simulated locations.`}>
          <defs>
            <pattern id="grid" width="32" height="32" patternUnits="userSpaceOnUse"><path d="M32 0H0V32" fill="none" stroke="#d9e0cd" strokeWidth="1" /></pattern>
          </defs>
          <rect width={W} height={H} fill="url(#grid)" />
          {/* decorative schematic streets */}
          <g stroke="#dfe5d3" strokeWidth="10" strokeLinecap="round" fill="none"><path d="M0 120 Q200 160 330 110 T640 90" /><path d="M120 0 Q150 200 260 260 T330 440" /><path d="M0 330 Q250 290 420 340 T640 300" /></g>
          {rings.map((r) => (
            <g key={r}><circle cx={CX} cy={CY} r={r * scale} fill="none" stroke="#9db394" strokeDasharray="3 5" strokeWidth="1" />
              <text x={CX + r * scale * 0.71 + 4} y={CY - r * scale * 0.71 - 3} fontSize="10" fill="#5b7050">{r} mi</text></g>
          ))}
          {scene.links.map((l) => {
            const to = byId.get(l.toId); if (!to) return null;
            const p = pos(to); const call = l.kind === 'call';
            return (
              <g key={l.id}>
                <line x1={CX} y1={CY} x2={p.x} y2={p.y} stroke={call ? '#0284c7' : '#059669'} strokeWidth={call ? 2 : 3} strokeDasharray={call ? '6 6' : undefined} opacity={l.active ? 0.9 : 0.5}>
                  {call && <animate attributeName="stroke-dashoffset" from="24" to="0" dur="1.2s" repeatCount="indefinite" />}
                </line>
                {l.quantity != null && <g><rect x={(CX + p.x) / 2 - 22} y={(CY + p.y) / 2 - 10} width="44" height="18" rx="9" fill="#fff" stroke="#059669" /><text x={(CX + p.x) / 2} y={(CY + p.y) / 2 + 3} textAnchor="middle" fontSize="10" fontWeight="700" fill="#064e3b">{l.quantity} {scene.totals.unit === 'meals' ? 'meals' : 'units'}</text></g>}
              </g>
            );
          })}
          {scene.organizations.map((o) => {
            const p = pos(o); const c = COLORS[o.state]; const sel = selectedOrganizationId === o.organizationId;
            const pulse = o.state === 'contacting' || (o.organizationId && recentOrgIds.has(o.organizationId));
            return (
              <g key={o.id} transform={`translate(${p.x} ${p.y})`} className="cursor-pointer" tabIndex={0} role="button" aria-label={`${o.label}: ${o.name}, ${o.stateLabel}, ${o.distanceMiles} miles straight-line (simulated)`}
                onClick={() => onSelectOrganization?.(sel ? null : o.organizationId ?? null)} onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && onSelectOrganization?.(sel ? null : o.organizationId ?? null)}>
                {pulse && <circle r="16" fill={c.stroke} opacity="0.3" className="animate-pulseRing" style={{ transformOrigin: 'center', transformBox: 'fill-box' }} />}
                <circle r="16" fill={c.fill} stroke={sel ? '#12382a' : c.stroke} strokeWidth={sel ? 3.5 : 2} strokeDasharray={o.state === 'excluded' ? '3 3' : undefined} />
                <text textAnchor="middle" y="4.5" fontSize="13" fontWeight="800" fill={c.text}>{o.label}</text>
                {o.movementReported && <circle cx="14" cy="-14" r="5" fill="#0284c7" stroke="#fff" strokeWidth="1.5"><title>Status reported: {o.stateLabel}. Not a live location.</title></circle>}
                <text y="31" textAnchor="middle" fontSize="10.5" fontWeight="600" fill="#12382a" stroke="#eef1e6" strokeWidth="3" paintOrder="stroke">{o.name.length > 22 ? o.name.slice(0, 21) + '…' : o.name}</text>
                <text y="43" textAnchor="middle" fontSize="9.5" fill="#4a5f43" stroke="#eef1e6" strokeWidth="3" paintOrder="stroke">{o.stateLabel.split(' (')[0]}</text>
              </g>
            );
          })}
          {(vehicles ?? []).map((v) => {
            const x = CX + v.eastMiles * scale, y = CY - v.northMiles * scale, c = v.simulated ? '#2563eb' : v.state === 'stale' ? '#d97706' : '#059669';
            return <g key={`veh-${v.pickupId}`} transform={`translate(${x} ${y})`} aria-label={`${v.label}: ${v.simulated ? 'simulated' : v.state === 'stale' ? 'stale' : 'live'} GPS position`}>
              <circle r={Math.max(5, (v.accuracyM / 1609.34) * scale)} fill={c} opacity=".12" />
              <rect x="-11" y="-8" width="22" height="16" rx="4" fill={c} stroke="#fff" strokeWidth="2" opacity={v.state === 'stale' ? .6 : 1} />
              <path d="M-6 -2h7l3 3v3h-10z" fill="#fff" />
              <text y="-13" textAnchor="middle" fontSize="9.5" fontWeight="700" fill="#12382a" stroke="#eef1e6" strokeWidth="3" paintOrder="stroke">{v.simulated ? 'SIMULATED GPS' : v.state === 'stale' ? 'GPS (stale)' : 'GPS'}</text>
            </g>;
          })}
          <g transform={`translate(${CX} ${CY})`}>
            <circle r="22" fill="#ee7f2d" stroke="#b45414" strokeWidth="3" />
            <path d="M-9 4h18M-7 4V-6l7-5 7 5V4M-3 4V-1h6V4" fill="none" stroke="#fff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
            <text y="40" textAnchor="middle" fontSize="11" fontWeight="700" fill="#12382a" stroke="#eef1e6" strokeWidth="3" paintOrder="stroke">{scene.restaurant.name}</text>
          </g>
        </svg>
        <div className="absolute left-3 top-3 rounded-full bg-forest-900/90 px-3 py-1 text-[11px] font-semibold uppercase tracking-wide text-cream-50">Illustrative map · Simulation mode</div>
      </div>
      <figcaption className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-forest-800/75">
        <span>{scene.disclaimer}{vehicles?.length ? ' Vehicle markers are reported GPS positions (straight-line scale).' : ''}</span>
        <span className="flex flex-wrap gap-x-3">{([['eligible', 'Eligible'], ['contacting', 'Calling'], ['accepted', 'Accepted'], ['confirmed', 'Confirmed'], ['declined', 'Declined'], ['excluded', 'Ineligible']] as [NodeState, string][]).map(([s, l]) => (
          <span key={s} className="inline-flex items-center gap-1"><i className="inline-block h-2.5 w-2.5 rounded-full border" style={{ background: COLORS[s].fill, borderColor: COLORS[s].stroke }} />{l}</span>))}</span>
      </figcaption>
    </figure>
  );
}
