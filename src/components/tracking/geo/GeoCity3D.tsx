import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { Canvas, type ThreeEvent } from '@react-three/fiber';
import { Line, OrbitControls } from '@react-three/drei';
import { NeutralToneMapping, ShapeUtils, Vector2 } from 'three';
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib';
import { Home, Info, X } from 'lucide-react';
import type { VisualizationProps } from '../scene';
import type { GeoDataset, XY } from '../../../geographic/types';
import { defaultGeoProvider } from '../../../geographic/provider';
import { planFocalBlock } from '../../../geographic/scenePlan';
import { pointInPolygon } from '../../../geographic/projection';
import type { BuildingSpec } from '../../../geographic/facade';
import SceneLighting from '../SceneLighting';
import { Batch } from '../sceneryKit';
import { buildBuildingMeshes } from './buildingGeometry';
import { buildFacadeDetails, DETAIL_SURFACE, type DetailKey } from './facadeDetails';
import { buildStreets, type GroundLayer } from './streetGeometry';
import { groundMaterial } from './facadeTextures';
import GeoScenery from './GeoScenery';
import './geo.css';

const AREA = 'plaza-midwood';
const triangulate = (ring: XY[]) => ShapeUtils.triangulateShape(ring.map(([x, y]) => new Vector2(x, y)), []);
const ARCHETYPE_LABEL: Record<string, string> = { 'brick-red': 'Red brick', 'brick-brown': 'Brown brick', 'painted-brick': 'Painted brick', stucco: 'Stucco', concrete: 'Board-formed concrete', 'wood-siding': 'Lap siding' };
const HEIGHT_LABEL = { 'osm-height': 'from OSM height tag', 'osm-levels': 'from OSM building levels', estimated: 'estimated (not in OSM)' };

function useDataset() {
  const [state, setState] = useState<{ data?: GeoDataset; error?: Error }>({});
  useEffect(() => {
    const ctrl = new AbortController();
    defaultGeoProvider.load(AREA, ctrl.signal).then((data) => setState({ data }), (error) => { if (!ctrl.signal.aborted) setState({ error }); });
    return () => ctrl.abort();
  }, []);
  return state;
}

function City({ data, onSelect, selectedId }: { data: GeoDataset; onSelect: (s: BuildingSpec | null) => void; selectedId: string | null }) {
  const plan = useMemo(() => planFocalBlock(data), [data]);
  const buildings = useMemo(() => buildBuildingMeshes(plan.specs), [plan]);
  const details = useMemo(() => buildFacadeDetails(plan.specs), [plan]);
  const streets = useMemo(() => buildStreets(plan.roads, plan.areas, triangulate, plan.block.polygon), [plan]);
  useEffect(() => () => { buildings.forEach((b) => b.geometry.dispose()); Object.values(streets.ground).forEach((g) => g?.dispose()); }, [buildings, streets]);
  const pick = (e: ThreeEvent<PointerEvent>) => {
    e.stopPropagation();
    const p: XY = [e.point.x, -e.point.z];
    onSelect(plan.specs.find((s) => pointInPolygon(p, s.ring)) ?? null);
  };
  const selected = plan.specs.find((s) => s.id === selectedId);
  return <group>
    <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -.01, 0]} receiveShadow material={groundMaterial('grass')} onPointerDown={() => onSelect(null)}><planeGeometry args={[1400, 1400]} /></mesh>
    {(Object.entries(streets.ground) as [GroundLayer, NonNullable<(typeof streets.ground)[GroundLayer]>][]).map(([k, g]) =>
      <mesh key={k} geometry={g} material={groundMaterial(k)} receiveShadow />)}
    <Batch items={streets.marks} color="#ecebe4" shadow={false} surface="neutral" />
    <Batch items={streets.yellowMarks} color="#e0b43a" shadow={false} surface="neutral" />
    <group onPointerDown={pick} onPointerOver={() => { document.body.style.cursor = 'pointer'; }} onPointerOut={() => { document.body.style.cursor = ''; }}>
      {buildings.map((b) => <mesh key={b.key} geometry={b.geometry} material={b.material} castShadow receiveShadow />)}
      {(Object.keys(details) as DetailKey[]).filter((k) => details[k].length).map((k) =>
        <Batch key={k} items={details[k]} color="#ffffff" surface={DETAIL_SURFACE[k]} shadow={k !== 'glass'} />)}
    </group>
    {selected && <Line points={[...selected.ring, selected.ring[0]].map(([x, y]) => [x, selected.height + selected.roofRise + .35, -y] as [number, number, number])} color="#ffb703" lineWidth={3} />}
    <GeoScenery plan={plan} />
  </group>;
}

export default function GeoCity3D(_props: VisualizationProps) {
  const { data, error } = useDataset();
  const [selected, setSelected] = useState<BuildingSpec | null>(null);
  const [panel, setPanel] = useState(true);
  const controls = useRef<OrbitControlsImpl>(null);
  const plan = useMemo(() => (data ? planFocalBlock(data) : null), [data]);
  useEffect(() => () => { document.body.style.cursor = ''; }, []);
  if (error) throw error; // SceneBoundary falls back to the 2D map
  if (!data || !plan) return <div className="twin-loading" role="status">Loading saved OpenStreetMap data…</div>;
  // Home view frames the Central Avenue storefronts from across the street, slightly raised.
  const fronts = plan.specs.flatMap((sp) => sp.edges.filter((e) => e.role === 'storefront').map((e) => [(e.a[0] + e.b[0]) / 2, (e.a[1] + e.b[1]) / 2]));
  const [cx, cy] = fronts.length ? [fronts.reduce((t, p) => t + p[0], 0) / fronts.length, fronts.reduce((t, p) => t + p[1], 0) / fronts.length] : plan.block.center;
  const target: [number, number, number] = [cx, 4, -cy];
  const home: [number, number, number] = [cx - 38, 34, -cy + 78];
  const reset = () => { const c = controls.current; if (!c) return; c.object.position.set(...home); c.target.set(...target); c.update(); };
  const s = plan.stats;
  const date = new Date(data.osmBaseTimestamp ?? data.fetchedAt).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
  return <figure className="m-0 geo-city">
    <div className="twin-stage geo-stage">
      <div className="twin-viewport">
        <div className="twin-mode"><i />GEOGRAPHIC 3D · PROTOTYPE<span>Real streets &amp; footprints · {plan.block.definition.label}, Plaza Midwood, Charlotte</span></div>
        <Canvas shadows="soft" dpr={[1, 1.6]} camera={{ position: home, fov: 34, near: 2, far: 2600 }} gl={{ antialias: true, toneMapping: NeutralToneMapping, toneMappingExposure: 1.05 }}
          fallback={<div className="twin-loading" role="status">WebGL unavailable. Choose the 2D map above.</div>}>
          <color attach="background" args={['#e6e6df']} /><fog attach="fog" args={['#e6e6df', 260, 620]} />
          <SceneLighting scale={4.6} target={target} shadowExtent={115} shadowMapSize={4096} keyIntensity={3.9} />
          <Suspense fallback={null}><City data={data} onSelect={setSelected} selectedId={selected?.id ?? null} /></Suspense>
          <OrbitControls ref={controls} makeDefault target={target} enableDamping minDistance={22} maxDistance={480} maxPolarAngle={1.32} />
        </Canvas>
        <div className="twin-tools" role="toolbar" aria-label="Camera controls">
          <button title="Reset view" aria-label="Reset view" onClick={reset}><Home size={16} /></button>
          <button title="Data and provenance" aria-label="Data and provenance" aria-pressed={panel} onClick={() => setPanel(!panel)}><Info size={16} /></button>
        </div>
        {selected && <aside className="geo-inspector twin-glass" aria-label="Selected building">
          <button className="twin-close" aria-label="Close" onClick={() => setSelected(null)}><X size={14} /></button>
          <span className="geo-eyebrow">Building · OSM {selected.id.replace(/^w/, 'way ')}</span>
          <dl>
            <div><dt>Footprint</dt><dd>{selected.area.toFixed(0)} m² · real OSM geometry</dd></div>
            <div><dt>Height</dt><dd>{(selected.height + selected.roofRise).toFixed(1)} m · {HEIGHT_LABEL[selected.heightSource]}</dd></div>
            <div><dt>Roof</dt><dd>{selected.roofShape} · {selected.roofSource === 'osm' ? 'from OSM' : 'estimated'}</dd></div>
            <div><dt>Use</dt><dd>{selected.kind === 'commercial' ? 'Commercial (inside OSM retail landuse)' : selected.kind === 'residential' ? 'Residential (estimated from size and location)' : selected.kind}</dd></div>
            <div><dt>Appearance</dt><dd>{ARCHETYPE_LABEL[selected.archetype]} · <em>illustrative, generated</em></dd></div>
          </dl>
          <p>Facade, colours and storefront details are generated, not this building&rsquo;s verified appearance. No business information is shown.</p>
        </aside>}
        {panel && <aside className="geo-provenance twin-glass" aria-label="Data and provenance">
          <span className="geo-eyebrow">What you are seeing</span>
          <ul>
            <li><b>Real (OpenStreetMap):</b> street centerlines, {s.buildings} building footprints, parking lots, {s.mappedTrees} tree positions, mapped crosswalks and sidewalks.</li>
            <li><b>Heights:</b> {s.osmHeight + s.osmLevels} from OSM · {s.estimatedHeight} estimated. Roofs: {s.estimatedRoof} pitched roofs estimated.</li>
            <li><b>Illustrative:</b> facade materials, colours, windows, storefronts, awnings, rooftop units, tree species, {s.illustrativeLamps} street lamps, benches and parked cars.</li>
            <li>No demo organizations are shown in this prototype. Fictional organizations will be labeled fictional and approximate.</li>
          </ul>
          <small>Saved OSM extract · {date}</small>
        </aside>}
        <div className="geo-attribution">© <a href={data.licenseUrl} target="_blank" rel="noreferrer">OpenStreetMap contributors</a> · ODbL</div>
      </div>
    </div>
    <div className="twin-caption"><span>Drag to orbit · scroll to zoom · right-drag to pan · click a building for details</span><span>Prototype: one block. Tracking overlays come after visual approval.</span></div>
  </figure>;
}
