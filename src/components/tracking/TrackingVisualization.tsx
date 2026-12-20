import { Component, lazy, Suspense, useState, type ReactNode } from 'react';
import SchematicMap2D from './SchematicMap2D';
import type { VisualizationProps } from './scene';
import './tracking3d.css';
const Neighborhood3D = lazy(() => import('./Neighborhood3D'));
class SceneBoundary extends Component<{ children: ReactNode; fallback: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? <><p role="status" className="twin-fallback">3D is unavailable on this device. The 2D map is ready below.</p>{this.props.fallback}</> : this.props.children; }
}
export default function TrackingVisualization(props: VisualizationProps) {
  const [mode, setMode] = useState<'3d' | '2d'>('3d');
  return <section className="rescue-twin" aria-label="Donation tracking visualization">
    <div className="twin-heading"><div><span className="twin-eyebrow">RESCUERELAY / NEIGHBORHOOD</span><h3>Every meal has a destination.</h3></div>
      <div className="twin-toggle" aria-label="Map view">{(['3d', '2d'] as const).map(m => <button key={m} aria-pressed={mode === m} onClick={() => setMode(m)}>{m === '3d' ? '3D neighborhood' : '2D map'}</button>)}</div>
    </div>
    {mode === '2d' ? <SchematicMap2D {...props} /> : <SceneBoundary key={props.scene.donationId} fallback={<SchematicMap2D {...props} />}><Suspense fallback={<div className="twin-loading" role="status">Preparing the neighborhood…</div>}><Neighborhood3D key={props.scene.donationId} {...props} /></Suspense></SceneBoundary>}
  </section>;
}
