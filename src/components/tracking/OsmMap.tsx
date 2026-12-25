import { useEffect, useRef } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import type { LiveTrack } from '../../tracking/liveTrack';
import { TRACK_COLOR } from '../../tracking/trackFormat';
import { STATE_COLOR } from './neighborhood';
import type { SceneNode } from './scene';

/** What the map is centred on: the restaurant, every located pickup, or one followed vehicle. */
export type TrackFocus = { kind: 'restaurant' } | { kind: 'all' } | { kind: 'vehicle'; pickupId: number };

interface Props {
  origin: { lat: number; lon: number; name?: string };
  /** Organizations offered this donation, drawn as lettered markers coloured by their state. */
  organizations?: SceneNode[];
  /** Reported vehicle positions, with their trail and remaining route. */
  tracks?: LiveTrack[];
  focus?: TrackFocus;
  height?: number;
  selectedOrganizationId?: number | null;
  onSelectOrganization?: (organizationId: number | null) => void;
  onSelectTrack?: (pickupId: number) => void;
}

/** A Leaflet tooltip body built from text nodes, so a registered name can never inject markup. */
function tip(title: string, ...lines: string[]): HTMLElement {
  const el = document.createElement('div');
  const b = document.createElement('b');
  b.textContent = title;
  el.appendChild(b);
  for (const l of lines) { const d = document.createElement('div'); d.textContent = l; el.appendChild(d); }
  return el;
}

function pin(text: string, color: string, selected = false, size = 30): L.DivIcon {
  const el = document.createElement('div');
  el.textContent = text;
  el.style.cssText = `width:${size}px;height:${size}px;border-radius:50%;background:${color};color:#fff;display:flex;align-items:center;justify-content:center;font:700 13px system-ui;border:${selected ? 3 : 2}px solid ${selected ? '#12382a' : '#fff'};box-shadow:0 1px 4px rgba(0,0,0,.4)`;
  return L.divIcon({ html: el, className: '', iconSize: [size, size], iconAnchor: [size / 2, size / 2] });
}

/**
 * Two-dimensional map on OpenStreetMap tiles (free, no key). It only draws what it is given: the restaurant, the
 * organizations offered the donation, and positions a collector's device reported. Nothing is extrapolated.
 */
export default function OsmMap({ origin, organizations = [], tracks = [], focus = { kind: 'restaurant' }, height = 340, selectedOrganizationId, onSelectOrganization, onSelectTrack }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const layer = useRef<L.LayerGroup | null>(null);
  const fitted = useRef('');

  useEffect(() => {
    if (!host.current) return;
    const m = L.map(host.current, { center: [origin.lat, origin.lon], zoom: 13, scrollWheelZoom: false });
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' }).addTo(m);
    layer.current = L.layerGroup().addTo(m);
    map.current = m;
    return () => { m.remove(); map.current = null; layer.current = null; fitted.current = ''; };
    // The map is created once; later props redraw the layers below.
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const m = map.current, g = layer.current;
    if (!m || !g) return;
    g.clearLayers();
    const points: L.LatLngExpression[] = [[origin.lat, origin.lon]];
    const here = L.latLng(origin.lat, origin.lon);

    for (const o of organizations) {
      if (o.lat == null || o.lon == null) continue;
      const pos = L.latLng(o.lat, o.lon);
      const live = !['excluded', 'declined', 'cancelled'].includes(o.state);
      if (live) points.push(pos);
      if (o.state !== 'excluded' && ['accepted', 'confirmed', 'en_route', 'arrived', 'collected', 'completed'].includes(o.state)) {
        L.polyline([here, pos], { color: STATE_COLOR[o.state], weight: 3, opacity: 0.7 }).addTo(g);
      }
      const sel = selectedOrganizationId === o.organizationId;
      const mk = L.marker(pos, { icon: pin(o.label, STATE_COLOR[o.state], sel, 28), opacity: o.state === 'excluded' ? 0.55 : 1, keyboard: true, title: `${o.name}, ${o.stateLabel}` }).addTo(g);
      mk.bindTooltip(tip(o.name, o.stateLabel, `${o.distanceMiles} mi straight-line`));
      if (onSelectOrganization) mk.on('click', () => onSelectOrganization(sel ? null : o.organizationId ?? null));
    }

    for (const t of tracks) {
      const c = TRACK_COLOR[t.state] ?? '#6b7280';
      if (t.route && t.route.geometry.length > 1) {
        L.polyline(t.route.geometry as L.LatLngExpression[], { color: t.route.offRoute ? '#b45309' : '#1d4ed8', weight: 4, opacity: t.state === 'stale' ? 0.45 : 0.85, dashArray: t.route.simulated ? '8 6' : undefined }).addTo(g);
      }
      if (t.trail.length > 1) L.polyline(t.trail.map(([la, lo]) => [la, lo] as L.LatLngTuple), { color: c, weight: 2, opacity: 0.6, dashArray: t.state === 'simulated' ? '5 4' : undefined }).addTo(g);
      if (!t.position) continue;
      const pos = L.latLng(t.position.lat, t.position.lon);
      points.push(pos);
      L.circle(pos, { radius: Math.max(5, t.position.accuracyM), color: c, weight: 1, fillOpacity: 0.1 }).addTo(g);
      const v = L.marker(pos, { icon: pin('🚐', c, focus.kind === 'vehicle' && focus.pickupId === t.pickupId, 30), keyboard: true, title: t.organizationName }).addTo(g);
      v.bindTooltip(tip(t.organizationName, t.state === 'simulated' ? 'Simulated GPS' : t.state === 'stale' ? 'Last known position' : 'Live GPS'));
      if (onSelectTrack) v.on('click', () => onSelectTrack(t.pickupId));
    }

    L.marker(here, { icon: pin('R', '#ee7f2d', false, 34), zIndexOffset: 1000, title: origin.name ?? 'Restaurant' }).addTo(g).bindTooltip(tip(origin.name ?? 'Restaurant', 'Pickup location'));

    // Reframe when the view or the set of things shown changes, not on every GPS update, so the user can pan freely.
    const key = `${focus.kind}:${focus.kind === 'vehicle' ? focus.pickupId : ''}:${points.length}`;
    const followed = focus.kind === 'vehicle' ? tracks.find((t) => t.pickupId === focus.pickupId && t.position) : undefined;
    if (followed?.position) m.setView([followed.position.lat, followed.position.lon], Math.max(m.getZoom(), 15));
    else if (fitted.current !== key) {
      fitted.current = key;
      const fit = focus.kind === 'restaurant' && !organizations.length ? [[origin.lat, origin.lon]] as L.LatLngExpression[] : points;
      if (fit.length > 1) m.fitBounds(L.latLngBounds(fit), { padding: [40, 40], maxZoom: 15 });
      else m.setView([origin.lat, origin.lon], 14);
    }
  }, [origin.lat, origin.lon, origin.name, organizations, tracks, focus, selectedOrganizationId, onSelectOrganization, onSelectTrack]);

  return <div ref={host} style={{ height }} className="z-0 w-full overflow-hidden rounded-xl border border-sage-200" role="region" aria-label="Map of the pickup, organizations and vehicles" />;
}

