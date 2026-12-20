import { useEffect, useRef, useState } from 'react';
import { ExternalLink, Home, Layers, RotateCcw } from 'lucide-react';
import type { VisualizationProps } from '../scene';
import { CHARLOTTE_HOME, resolveMapsKey } from '../../../photoreal/config';
import { classifyGoogleCode, loadMaps3d, MapLoadError, onAuthFailure, watchGoogleErrors, type MapLoadErrorKind } from '../../../photoreal/loader';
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
 * `vehicles` carries reported GPS positions (same model as the other modes). Stage 2 will place them as markers;
 * until a key is configured and tested, the 2D views show them and nothing here claims photorealistic tracking.
 */
export default function Photoreal3D({ onSwitchMode }: VisualizationProps & { onSwitchMode?: (mode: FallbackMode) => void }) {
  const host = useRef<HTMLDivElement>(null);
  const rearm = useRef<() => void>(() => undefined);
  const map = useRef<google.maps.maps3d.Map3DElement | null>(null);
  const [status, setStatus] = useState<Status>({ kind: 'loading' });
  const [mode, setMode] = useState<'SATELLITE' | 'HYBRID'>('SATELLITE');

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
        center: CHARLOTTE_HOME.center, range: CHARLOTTE_HOME.range, tilt: CHARLOTTE_HOME.tilt, heading: CHARLOTTE_HOME.heading,
        mode: lib.MapMode.SATELLITE, description: 'Photorealistic 3D map of Charlotte, North Carolina',
      });
      el.addEventListener('gmp-error', () => fail(new MapLoadError('init', 'Map3DElement reported an initialization error.')));
      el.addEventListener('gmp-steadychange', (e) => { if ((e as unknown as { isSteady: boolean }).isSteady && !cancelled) { clearTimeout(stall); setStatus((s) => (s.kind === 'error' ? s : { kind: 'ready' })); } });
      host.current.append(el); map.current = el;
      setStatus({ kind: 'rendering' }); armWatchdog();
    }, fail);
    return () => { cancelled = true; clearTimeout(stall); unsubscribe(); restoreConsole(); map.current?.remove(); map.current = null; };
  }, []);

  const reset = () => map.current?.flyCameraTo({ endCamera: { center: CHARLOTTE_HOME.center, range: CHARLOTTE_HOME.range, tilt: CHARLOTTE_HOME.tilt, heading: CHARLOTTE_HOME.heading }, durationMillis: 1500 });
  const toggleMode = () => { const next = mode === 'SATELLITE' ? 'HYBRID' : 'SATELLITE'; setMode(next); if (map.current) map.current.mode = next as google.maps.maps3d.MapMode; };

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
      </div>
    </div>;
  }

  return <figure className="m-0">
    <div className="twin-stage photo-stage">
      <div ref={host} className="photo-host" />
      {(status.kind === 'loading' || status.kind === 'rendering') && <div className="photo-loading" role="status">{status.kind === 'loading' ? 'Loading Google Maps 3D…' : 'Streaming photorealistic imagery of Charlotte…'}</div>}
      {status.kind === 'stalled' && <div className="photo-stalled twin-glass" role="status">
        <b>The map has not rendered after {STALL_MS / 1000} seconds.</b>
        <p>A slow connection can cause this. So can a key problem: open the browser console for Google&rsquo;s error code.</p>
        <div className="photo-actions">
          <button className="photo-btn primary" onClick={() => rearm.current()}>Keep waiting</button>
          {onSwitchMode && <button className="photo-btn" onClick={() => onSwitchMode('3d')}>Use the 3D neighborhood</button>}
          {onSwitchMode && <button className="photo-btn" onClick={() => onSwitchMode('2d')}>Use the 2D map</button>}
        </div>
      </div>}
      <div className="twin-mode photo-badge"><i />PHOTOREALISTIC 3D · STAGE 1<span>Google 3D imagery · Charlotte, NC · tracking overlays come in later stages</span></div>
      <div className="twin-tools photo-tools" role="toolbar" aria-label="Map controls">
        <button title="Reset view" aria-label="Reset view" onClick={reset}><Home size={16} /></button>
        <button title={mode === 'SATELLITE' ? 'Show labels (hybrid)' : 'Hide labels (satellite)'} aria-label="Toggle map labels" aria-pressed={mode === 'HYBRID'} onClick={toggleMode}><Layers size={16} /></button>
      </div>
    </div>
    <div className="twin-caption"><span>Drag to pan · right-drag or Ctrl-drag to rotate and tilt · scroll to zoom</span><span>Imagery and map data © Google and its providers (shown on the map).</span></div>
  </figure>;
}
