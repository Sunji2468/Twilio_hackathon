import { Component, lazy, Suspense, useState, type ReactNode } from 'react';
import SchematicMap2D from './SchematicMap2D';
import type { VisualizationProps } from './scene';
import './tracking3d.css';
const Neighborhood3D = lazy(() => import('./Neighborhood3D'));
const GeoCity3D = lazy(() => import('./geo/GeoCity3D'));
const Photoreal3D = lazy(() => import('./photoreal/Photoreal3D'));
class SceneBoundary extends Component<{ children: ReactNode; fallback: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? <><p role="status" className="twin-fallback">3D is unavailable on this device. The 2D map is ready below.</p>{this.props.fallback}</> : this.props.children; }
}
export default function TrackingVisualization(props: VisualizationProps) {
  const [mode, setMode] = useState<'photo' | 'geo' | '3d' | '2d'>('3d');
  const labels = { photo: 'Photorealistic 3D', geo: 'Geographic 3D', '3d': '3D neighborhood', '2d': '2D map' } as const;
  return <section className="rescue-twin" aria-label="Donation tracking visualization">
    <div className="twin-heading"><div><span className="twin-eyebrow">RESCUERELAY / NEIGHBORHOOD</span><h3>Every meal has a destination.</h3></div>
      <div className="twin-toggle" aria-label="Map view">{(['photo', 'geo', '3d', '2d'] as const).map(m => <button key={m} aria-pressed={mode === m} onClick={() => setMode(m)}>{labels[m]}{m === 'geo' && <sup className="twin-beta"> prototype</sup>}</button>)}</div>
    </div>
    {mode === '2d' ? <SchematicMap2D {...props} /> : mode === 'photo'
      ? <SceneBoundary key={`photo-${props.scene.donationId}`} fallback={<SchematicMap2D {...props} />}><Suspense fallback={<div className="twin-loading" role="status">Preparing the photorealistic map…</div>}><Photoreal3D {...props} onSwitchMode={setMode} /></Suspense></SceneBoundary>
      : mode === 'geo'
      ? <SceneBoundary key={`geo-${props.scene.donationId}`} fallback={<SchematicMap2D {...props} />}><Suspense fallback={<div className="twin-loading" role="status">Preparing the geographic city…</div>}><GeoCity3D {...props} /></Suspense></SceneBoundary>
      : <SceneBoundary key={props.scene.donationId} fallback={<SchematicMap2D {...props} />}><Suspense fallback={<div className="twin-loading" role="status">Preparing the neighborhood…</div>}><Neighborhood3D key={props.scene.donationId} {...props} /></Suspense></SceneBoundary>}
  </section>;
}
