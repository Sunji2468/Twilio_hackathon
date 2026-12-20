import { useEffect, useMemo, useRef, useState } from 'react';
import { ExternalLink, Home, Layers, LayoutGrid, RotateCcw, Truck } from 'lucide-react';
import type { SceneNode, VisualizationProps } from '../scene';
import { CHARLOTTE_HOME, resolveMapsKey } from '../../../photoreal/config';
import { classifyGoogleCode, loadMaps3d, MapLoadError, onAuthFailure, watchGoogleErrors, type MapLoadErrorKind } from '../../../photoreal/loader';
import { TrackingMetrics, TrackingPanels } from '../TrackingOverlays';
import { TrackRow } from '../../LiveTrackingPanel';
import { fmtTime } from '../../../lib/format';
import { trackingIntervalMs } from '../../../tracking/useLiveTracks';
import { PhotorealLayers, type FocusMode } from './mapLayers';
import { isDrawn, mapPlaces, ROUTE_COLORS } from './photorealModel';
import './photoreal.css';
export type FallbackMode = '3d' | '2d';
type Status = { kind: 'loading' } | { kind: 'rendering' } | { kind: 'stalled' } | { kind: 'ready' } | { kind: 'error'; error: MapLoadErrorKind; detail: string };
/** Without a first steady render by then, offer the fallbacks (the map stays mounted and may still appear). */
const STALL_MS = 25_000;
const ERRORS: Record<MapLoadErrorKind, { title: string; body: string }> = {
  'missing-key': { title: 'Google Maps API key not configured',
    body: 'Photorealistic 3D uses Google Maps 3D imagery, which needs a key. Add VITE_GOOGLE_MAPS_API_KEY to .env.local (git-ignored) and restart the dev server. A free Maps Demo Key works for prototyping.' },
  quota: { title: 'Google Maps quota reached',
    body: 'This key has used its request quota. A Maps Demo Key allows about 100 requests per API per day; usage resets the next day, or you can add billing to the key in Google Cloud.' },
  auth: { title: 'Google rejected the API key',
    body: 'Check that the key is correct, that the Maps JavaScript API is enabled for it, and that its HTTP referrer restrictions allow this address (for example http://localhost:5173/*). Reload the page after fixing it.' },
  network: { title: 'Google Maps could not be loaded',
    body: 'The Maps JavaScript API script did not load. Check your internet connection or any content blocker, then reload the page.' },
  timeout: { title: 'Google Maps is not responding',
    body: 'The map did not finish loading in time. Check your connection and reload the page.' },
  init: { title: '3D map could not start',
    body: 'The photorealistic map failed to initialise. This can happen without WebGL support or when 3D maps are unavailable for this key.' },
};
/**
 * Google Photorealistic 3D view of the donation: restaurant and recipient markers, one 3D van per tracked pickup at its
 * reported GPS position, and each pickup's remaining driving route. Vehicles glide only between reported positions and
 * freeze when tracking is stale. The camera stays on the restaurant, frames all pickups, or follows one vehicle.
 */
export default function Photoreal3D({ scene, tracks = [], selectedOrganizationId, onSelectOrganization, onSwitchMode }: VisualizationProps & { onSwitchMode?: (mode: FallbackMode) => void }) {
  const host = useRef<HTMLDivElement>(null);
  const rearm = useRef<() => void>(() => undefined);
  const map = useRef<google.maps.maps3d.Map3DElement | null>(null);
  const layers = useRef<PhotorealLayers | null>(null);
  const [status, setStatus] = useState<Status>({ kind: 'loading' });
  const [mode, setMode] = useState<'SATELLITE' | 'HYBRID'>('SATELLITE');
  const [mapReady, setMapReady] = useState(false);
  const [focus, setFocus] = useState<FocusMode>({ kind: 'restaurant' });
  const [localSelection, setLocalSelection] = useState<string | null>(null);
  const origin = scene.origin;
  const home = useMemo(() => origin ? { center: { lat: origin.lat, lng: origin.lon, altitude: 0 }, range: 1400, tilt: 60, heading: 20 } : CHARLOTTE_HOME, [origin?.lat, origin?.lon]);
  useEffect(() => {
    const key = resolveMapsKey(import.meta.env);
    if (!key.ok) { setStatus({ kind: 'error', error: 'missing-key', detail: '' }); return; }
    let cancelled = false;
    const fail = (e: MapLoadError) => { if (!cancelled) setStatus({ kind: 'error', error: e.kind, detail: e.message }); };
    const unsubscribe = onAuthFailure(fail);
    const restoreConsole = watchGoogleErrors((code) => fail(new MapLoadError(classifyGoogleCode(code), `Google error code: ${code}`)));
    let stall: ReturnType<typeof setTimeout> | undefined;
    const armWatchdog = () => { clearTimeout(stall); stall = setTimeout(() => { if (!cancelled) setStatus((s) => (s.kind === 'rendering' ? { kind: 'stalled' } : s)); }, STALL_MS); };
    rearm.current = () => { setStatus({ kind: 'rendering' }); armWatchdog(); };
    loadMaps3d(key.key).then((lib) => {
      if (cancelled || !host.current) return;
      const el = new lib.Map3DElement({
        center: home.center, range: home.range, tilt: home.tilt, heading: home.heading,
        mode: lib.MapMode.SATELLITE, description: `Photorealistic 3D map around ${scene.restaurant.name}`,
      });
      el.addEventListener('gmp-error', () => fail(new MapLoadError('init', 'Map3DElement reported an initialization error.')));
      el.addEventListener('gmp-steadychange', (e) => { if ((e as unknown as { isSteady: boolean }).isSteady && !cancelled) { clearTimeout(stall); setStatus((s) => (s.kind === 'error' ? s : { kind: 'ready' })); } });
      host.current.append(el); map.current = el;
      layers.current = new PhotorealLayers(lib, el, { onSelectVehicle: (pickupId) => setFocus({ kind: 'vehicle', pickupId }), fmtTime: (iso) => fmtTime(iso), intervalMs: trackingIntervalMs() });
      setMapReady(true);
      setStatus({ kind: 'rendering' }); armWatchdog();
    }, fail);
    return () => { cancelled = true; clearTimeout(stall); unsubscribe(); restoreConsole(); layers.current?.destroy(); layers.current = null; map.current?.remove(); map.current = null; setMapReady(false); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- the map is created once; camera changes go through layers
  const places = useMemo(() => mapPlaces(scene), [scene]);
  useEffect(() => { if (mapReady) layers.current?.setPlaces(places); }, [mapReady, places]);
  useEffect(() => { if (mapReady) layers.current?.setTracks(tracks); }, [mapReady, tracks]);
  const drawn = tracks.filter(isDrawn);
  const listed = tracks.filter((t) => t.state !== 'ended');
  // A followed vehicle that ends or loses its position returns the camera to the restaurant.
  const followed = focus.kind === 'vehicle' ? drawn.find((t) => t.pickupId === focus.pickupId) : undefined;
  useEffect(() => { if (focus.kind === 'vehicle' && !followed) setFocus({ kind: 'restaurant' }); }, [focus, followed]);
  useEffect(() => { if (mapReady) layers.current?.setFocus(focus); }, [mapReady, focus.kind, focus.kind === 'vehicle' ? focus.pickupId : 0]); // eslint-disable-line react-hooks/exhaustive-deps
  const toggleMode = () => { const next = mode === 'SATELLITE' ? 'HYBRID' : 'SATELLITE'; setMode(next); if (map.current) map.current.mode = next as google.maps.maps3d.MapMode; };
  const selected = scene.organizations.find((n) => n.organizationId === selectedOrganizationId) ?? (localSelection === 'restaurant' ? scene.restaurant : scene.organizations.find((n) => n.id === localSelection));
  const select = (node: SceneNode) => {
    setLocalSelection(node.id); onSelectOrganization?.(node.organizationId ?? null);
    if (node.lat != null && node.lon != null) map.current?.flyCameraTo({ endCamera: { center: { lat: node.lat, lng: node.lon, altitude: 0 }, range: 900, tilt: 58, heading: map.current.heading ?? 20 }, durationMillis: 1400 });
  };
  if (status.kind === 'error') {
    const e = ERRORS[status.error];
    return <div className="twin-stage photo-stage photo-error" role="alert">
      <div className="photo-error-card twin-glass">
        <span className="photo-eyebrow">PHOTOREALISTIC 3D · UNAVAILABLE</span>
        <h4>{e.title}</h4>
        <p>{e.body}</p>
        {status.error === 'missing-key' && <pre className="photo-code">VITE_GOOGLE_MAPS_API_KEY=your-key-here</pre>}
        {status.detail && status.error !== 'missing-key' && <p className="photo-detail">{status.detail}</p>}
        <div className="photo-actions">
          {onSwitchMode && <button className="photo-btn primary" onClick={() => onSwitchMode('3d')}>Use the 3D neighborhood</button>}
          {onSwitchMode && <button className="photo-btn" onClick={() => onSwitchMode('2d')}>Use the 2D map</button>}
          {status.error !== 'missing-key' && <button className="photo-btn" onClick={() => window.location.reload()}><RotateCcw size={13} /> Reload page</button>}
          {status.error === 'missing-key' && <a className="photo-btn" href="https://developers.google.com/maps/documentation/javascript/demo-key" target="_blank" rel="noreferrer">Get a Maps Demo Key <ExternalLink size={12} /></a>}
        </div>
        <p className="photo-detail">Live pickup positions and routes are still shown in the Live pickup tracking card on this page.</p>
      </div>
    </div>;
  }
  const anyRealGps = drawn.some((t) => t.state === 'live' || t.state === 'stale');
  const anySimRoute = listed.some((t) => t.route?.simulated);
  const anyGoogleRoute = listed.some((t) => t.route && !t.route.simulated);
  return <figure className="m-0">
    <TrackingMetrics scene={scene} />
    <div className="twin-stage photo-stage">
      <div className="twin-viewport">
        <div ref={host} className="photo-host" />
        {(status.kind === 'loading' || status.kind === 'rendering') && <div className="photo-loading" role="status">{status.kind === 'loading' ? 'Loading Google Maps 3D…' : 'Streaming photorealistic imagery…'}</div>}
        {status.kind === 'stalled' && <div className="photo-stalled twin-glass" role="status">
          <b>The map has not rendered after {STALL_MS / 1000} seconds.</b>
          <p>A slow connection can cause this. So can a key problem: open the browser console for Google&rsquo;s error code.</p>
          <div className="photo-actions">
            <button className="photo-btn primary" onClick={() => rearm.current()}>Keep waiting</button>
            {onSwitchMode && <button className="photo-btn" onClick={() => onSwitchMode('3d')}>Use the 3D neighborhood</button>}
            {onSwitchMode && <button className="photo-btn" onClick={() => onSwitchMode('2d')}>Use the 2D map</button>}
          </div>
        </div>}
        <div className="twin-mode photo-badge"><i />PHOTOREALISTIC 3D{scene.simulated ? ' · SIMULATION' : ''}<span>{drawn.length ? `${drawn.length} vehicle${drawn.length === 1 ? '' : 's'} at reported GPS positions${anyRealGps ? '' : ' (simulated GPS)'}` : 'No vehicle is sharing its location'}</span></div>
        <div className="twin-tools photo-tools" role="toolbar" aria-label="Map controls">
          <button title="Restaurant view" aria-label="Restaurant view" aria-pressed={focus.kind === 'restaurant'} onClick={() => setFocus({ kind: 'restaurant' })}><Home size={16} /></button>
          <button title="Show all pickups" aria-label="Show all pickups" aria-pressed={focus.kind === 'all'} disabled={!drawn.length} onClick={() => setFocus({ kind: 'all' })}><LayoutGrid size={16} /></button>
          <span />
          <button title={mode === 'SATELLITE' ? 'Show labels (hybrid)' : 'Hide labels (satellite)'} aria-label="Toggle map labels" aria-pressed={mode === 'HYBRID'} onClick={toggleMode}><Layers size={16} /></button>
        </div>
      </div>
      <TrackingPanels scene={scene} selected={selected} onSelect={select} onClear={() => { setLocalSelection(null); onSelectOrganization?.(null); }} />
      <aside className="photo-vehicles twin-glass" aria-label="Pickup vehicles">
        <div className="twin-panel-heading"><span><Truck size={12} /> Pickup vehicles</span><em>{listed.length}</em></div>
        {followed && <p className="photo-following" role="status">Following {followed.organizationName}. <button onClick={() => setFocus({ kind: 'restaurant' })}>Back to restaurant</button></p>}
        <div className="photo-vehicle-list">
          {!listed.length && <p className="twin-empty">No pickup link has been issued yet.</p>}
          {listed.map((t) => <TrackRow key={t.pickupId} t={t} compact selected={followed?.pickupId === t.pickupId}
            onFollow={() => setFocus(followed?.pickupId === t.pickupId ? { kind: 'restaurant' } : { kind: 'vehicle', pickupId: t.pickupId })} />)}
        </div>
        {(anyGoogleRoute || anySimRoute) && <p className="photo-legend">
          {anyGoogleRoute && <span><i style={{ background: ROUTE_COLORS.google }} />Google route</span>}
          {anySimRoute && <span><i style={{ background: ROUTE_COLORS.simulated }} />Simulated route (not real roads)</span>}
          <span><i style={{ background: ROUTE_COLORS.inactive }} />Stale</span>
        </p>}
      </aside>
    </div>
    <div className="twin-caption"><span>Drag to pan · right-drag or Ctrl-drag to rotate and tilt · scroll to zoom · vans are enlarged for visibility</span><span>Imagery and map data © Google and its providers (shown on the map).</span></div>
    <figcaption className="twin-disclaimer">Vehicles are drawn only at positions their devices reported and stop at the last known position when tracking goes stale. Straight-line distances are labeled as such; route ETAs come from the routing provider named on each pickup.</figcaption>
  </figure>;
}
