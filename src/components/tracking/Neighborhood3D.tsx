import { Suspense, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { Clone, ContactShadows, Environment, Html, Lightformer, Line, OrbitControls, useGLTF } from '@react-three/drei';
import { Crosshair, Home, Pause, Play, Plus, Minus, Check, Truck, PhoneCall } from 'lucide-react';
import { Color, DoubleSide, Group, Mesh, MeshBasicMaterial, NeutralToneMapping, Shape, ShapeGeometry, Vector3, type OrthographicCamera } from 'three';
import type { Line2 } from 'three-stdlib';
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib';
import type { SceneNode, VisualizationProps } from './scene';
import { buildingAsset, canAnimatePickup, neighborhoodLayout, STATE_COLOR, type Position } from './neighborhood';
import { fmtTime } from '../../lib/format';
import { architecturalAsset, glowTexture } from './architecturalMaterials';
import { TrackingMetrics, TrackingPanels, RescueTimeline } from './TrackingOverlays';
import NeighborhoodEnvironment from './NeighborhoodEnvironment';

type LabelPortal = RefObject<HTMLDivElement>;
function Asset({ name }: { name: string }) {
  const gltf = useGLTF(`/models/rescue/${name}.glb`);
  const model = useMemo(() => architecturalAsset(gltf.scene), [gltf.scene]);
  return <Clone object={model} castShadow receiveShadow />;
}
function Cargo({ count }: { count: number }) {
  return <group position={[1.15, .23, 3.05]}>{Array.from({ length: Math.min(6, Math.ceil(count / 8)) }, (_, i) => <group key={i} position={[(i % 3) * .43, Math.floor(i / 3) * .37, 0]}>
    <mesh position={[0, .18, 0]} castShadow><boxGeometry args={[.38, .34, .38]} /><meshStandardMaterial color="#b69465" /></mesh>
    <mesh position={[0, .355, 0]}><boxGeometry args={[.065, .012, .38]} /><meshStandardMaterial color="#ebd5a7" /></mesh>
  </group>)}</group>;
}
function StatusMarker({ color, urgent, paused }: { color: string; urgent: boolean; paused: boolean }) {
  const ring = useRef<Mesh>(null!);
  const phase = useRef(0);
  useFrame((_, dt) => {
    if (!paused && urgent) phase.current += dt;
    const pulse = urgent ? (Math.sin(phase.current * 3) + 1) / 2 : 0;
    ring.current.scale.setScalar(1 + pulse * .35);
    (ring.current.material as MeshBasicMaterial).opacity = .4 + pulse * .35;
  });
  return <group position={[0, .24, 3.15]}>
    <mesh ref={ring} rotation={[-Math.PI / 2, 0, 0]}><ringGeometry args={[.4, .48, 40]} /><meshBasicMaterial color={color} transparent opacity={.7} depthWrite={false} /></mesh>
    <mesh position={[0, .06, 0]} rotation={[-Math.PI / 2, 0, 0]}><circleGeometry args={[.16, 24]} /><meshBasicMaterial color={color} /></mesh>
  </group>;
}
const ACTIVE_PICKUP = ['accepted', 'confirmed', 'en_route', 'arrived'];
function shortName(name: string) {
  return name.replace('Maple Street Kitchen', 'Maple Kitchen').replace('Community Kitchen', 'Kitchen').replace(/ (Collective|Network|Community Shelter|Food Pantry)$/, '');
}
function Building({ node, position, selected, onSelect, remaining, urgent, completed, paused, showLabel, portal, unit }: {
  node: SceneNode; position: Position; selected: boolean; onSelect: () => void; remaining: number;
  urgent: boolean; completed: boolean; paused: boolean; showLabel: boolean; portal: LabelPortal; unit: string;
}) {
  const source = node.kind === 'restaurant', asset = buildingAsset(node);
  const done = completed && source || node.state === 'completed';
  const color = done ? '#25724d' : STATE_COLOR[node.state];
  const quantity = node.quantity;
  const labelHeight = asset === 'shelter' ? 6 : asset === 'kitchen' ? 5.3 : asset === 'restaurant' ? 4.7 : 4.2;
  return <group position={position}>
    <group position={[0, .18, 0]} onClick={e => { e.stopPropagation(); onSelect(); }} onPointerOver={e => { e.stopPropagation(); document.body.style.cursor = 'pointer'; }} onPointerOut={() => { document.body.style.cursor = ''; }}>
      <Asset name={asset} />
    </group>
    {selected && <Line points={[[-3.72,.2,-4.22],[3.72,.2,-4.22],[3.72,.2,4.22],[-3.72,.2,4.22],[-3.72,.2,-4.22]]} color="#4c8464" lineWidth={1.5} />}
    <StatusMarker color={color} urgent={source && urgent} paused={paused} />
    {source && <Cargo count={remaining} />}
    {showLabel && <Html portal={portal} position={[0, labelHeight, 0]} center zIndexRange={[20,0]}>
      <button className={`twin-pin ${selected ? 'selected' : ''} ${source && urgent && !paused ? 'urgent' : ''} ${done ? 'complete' : ''} ${!source && !selected ? 'secondary' : ''}`} onClick={onSelect} aria-label={`Select ${node.name}: ${node.stateLabel}`}>
        {done ? <Check size={12} /> : node.state === 'contacting' ? <PhoneCall size={12} /> : <i style={{ background: color }} />}
        <strong>{shortName(node.name)}</strong>
        {quantity != null && quantity > 0 && <span>· {quantity} {source ? unit : done ? 'collected' : 'accepted'}</span>}
        {node.state === 'contacting' && <span>· calling</span>}
        {!source && ACTIVE_PICKUP.includes(node.state) && node.estimatedPickupAt && <span className="twin-pin-eta">ETA {fmtTime(node.estimatedPickupAt)}</span>}
      </button>
    </Html>}
  </group>;
}

/** Route samples are decorative street positions, never GPS or ETA calculations. */
function routeSample(points: Vector3[], t: number) {
  const lengths = points.slice(1).map((p, i) => p.distanceTo(points[i]));
  let d = t * lengths.reduce((sum, n) => sum + n, 0), leg = 0;
  while (leg < lengths.length - 1 && d > lengths[leg]) { d -= lengths[leg]; leg++; }
  return { point: points[leg].clone().lerp(points[leg + 1], lengths[leg] ? Math.min(1, d / lengths[leg]) : 1), direction: points[leg + 1].clone().sub(points[leg]).normalize() };
}
const glow = glowTexture();
// Flat notched chevron, pointing along local +z once laid on the street.
const chevron = (() => { const s = new Shape(); s.moveTo(0, .34); s.lineTo(.36, -.2); s.lineTo(0, -.04); s.lineTo(-.36, -.2); s.closePath(); return new ShapeGeometry(s).rotateX(Math.PI / 2); })();
const ROUTE_Y = .11;
// Layers share one depth, so each route draws casing → core → flow in explicit transparent order.
const ROUTE = { active: '#0c9a5f', completed: '#6c8378', call: '#2f8fe0', callEnd: '#56c3f0' };

/** Expanding rings: the outbound agent call reaching a recipient. */
function CallPing({ at, paused }: { at: Position; paused: boolean }) {
  const rings = useRef<Group>(null!), elapsed = useRef(0);
  useFrame((_, dt) => {
    if (!paused) elapsed.current += dt;
    rings.current.children.forEach((ring, i) => {
      const t = (elapsed.current * .55 + i / 2) % 1;
      ring.scale.setScalar(.8 + t * 2.6); ((ring as Mesh).material as MeshBasicMaterial).opacity = (1 - t) * .7;
    });
  });
  return <group ref={rings} position={[at[0], .26, at[2] + 3.15]}>{[0, 1].map(i => <mesh key={i} rotation={[-Math.PI / 2, 0, 0]} renderOrder={4}>
    <ringGeometry args={[.42, .5, 48]} /><meshBasicMaterial color={ROUTE.call} transparent depthWrite={false} toneMapped={false} />
  </mesh>)}</group>;
}
const PICKUP_STEPS = ['Confirmed', 'En route', 'Arrived', 'Handover'];
function Connection({ from, to, call, moving, parked, paused, completed, eta, portal, quantity, unit, name }: {
  from: Position; to: Position; call: boolean; moving: boolean; parked: boolean; paused: boolean; completed: boolean; eta?: string | null; portal: LabelPortal; quantity: number | null; unit: string; name: string;
}) {
  const van = useRef<Group>(null), callDots = useRef<Group>(null), halo = useRef<Mesh>(null); const elapsed = useRef(0);
  const flow = useRef<Line2>(null), callFlow = useRef<Line2>(null), arrowGroup = useRef<Group>(null);
  // Recipient → restaurant along the miniature streets, matching the van's direction of travel.
  const points = useMemo(() => [new Vector3(to[0], ROUTE_Y, to[2] + 5.5), new Vector3(to[0] + 5, ROUTE_Y, to[2] + 5.5), new Vector3(to[0] + 5, ROUTE_Y, from[2] + 5.5), new Vector3(from[0], ROUTE_Y, from[2] + 5.5)], [from, to]);
  const arc = useMemo(() => Array.from({ length: 41 }, (_, i): Position => {
    const t = i / 40; return [from[0] + (to[0] - from[0]) * t, 4.3 + Math.sin(t * Math.PI) * 2.6, from[2] + (to[2] - from[2]) * t];
  }), [from, to]);
  const arcColors = useMemo(() => arc.map((_, i) => new Color(ROUTE.call).lerp(new Color(ROUTE.callEnd), i / 40)), [arc]);
  const arrows = useMemo(() => [.08, .25, .42, .59, .76, .93], []);
  const end = useMemo(() => routeSample(points, 1), [points]);
  useFrame((_, dt) => {
    if (!paused) elapsed.current += dt;
    if (flow.current) flow.current.material.dashOffset = -elapsed.current * 1.4;
    if (callFlow.current) callFlow.current.material.dashOffset = -elapsed.current * 1.1;
    arrowGroup.current?.children.forEach((arrow, i) => {
      // Chevrons drift slowly toward the pickup point; their spacing is fixed, not a speed reading.
      const { point, direction } = routeSample(points, (arrows[i] + elapsed.current * .025) % 1);
      arrow.position.copy(point); arrow.rotation.y = Math.atan2(direction.x, direction.z);
    });
    if (van.current && moving) {
      const { point, direction } = routeSample(points, Math.min(1, elapsed.current / 24));
      van.current.position.copy(point); van.current.rotation.y = Math.atan2(-direction.x, -direction.z);
    }
    if (halo.current) { const pulse = (Math.sin(elapsed.current * 3) + 1) / 2; halo.current.scale.setScalar(3.6 + pulse * .6); (halo.current.material as MeshBasicMaterial).opacity = .45 + pulse * .25; }
    callDots.current?.children.forEach((dot, i) => {
      const t = (elapsed.current * .16 + i / 4) % 1;
      dot.position.set(from[0] + (to[0] - from[0]) * t, 4.3 + Math.sin(t * Math.PI) * 2.6, from[2] + (to[2] - from[2]) * t);
    });
  });
  const showVan = moving || parked;
  const stepIndex = parked ? 2 : 1;
  return <group>{call ? <>
    <Line points={arc} color="#dff1ff" lineWidth={10} transparent opacity={.55} renderOrder={1} />
    <Line points={arc} color="white" vertexColors={arcColors} lineWidth={4} transparent renderOrder={2} />
    <Line ref={callFlow} points={arc} color="#ffffff" lineWidth={2} dashed dashSize={.3} gapSize={.7} transparent opacity={.95} renderOrder={3} />
    <group ref={callDots}>{Array.from({ length: 4 }, (_, i) => <group key={i}>
      <sprite scale={1.1}><spriteMaterial map={glow} color={ROUTE.call} transparent depthWrite={false} toneMapped={false} /></sprite>
      <mesh><sphereGeometry args={[.12, 12, 10]} /><meshBasicMaterial color="#ffffff" toneMapped={false} /></mesh>
    </group>)}</group>
    <CallPing at={to} paused={paused} /><CallPing at={from} paused={paused} />
  </> : completed ? <>
    <Line points={points} color="#ffffff" lineWidth={7} transparent opacity={.85} renderOrder={1} />
    <Line points={points} color={ROUTE.completed} lineWidth={3.5} dashed dashSize={.4} gapSize={.28} transparent renderOrder={2} />
  </> : <>
    {/* Faint x-ray pass keeps the full active route legible where buildings hide it. */}
    <Line points={points} color={ROUTE.active} lineWidth={5} transparent opacity={.45} depthTest={false} renderOrder={5} />
    <Line points={points} color="#ffffff" lineWidth={14} transparent opacity={.92} renderOrder={1} />
    <Line points={points} color={ROUTE.active} lineWidth={9} transparent renderOrder={2} />
    <Line ref={flow} points={points} color="#eafff2" lineWidth={2.2} dashed dashSize={.45} gapSize={.85} transparent opacity={.9} renderOrder={3} />
    <group ref={arrowGroup}>{arrows.map((t, i) => { const { point, direction } = routeSample(points, t); return <group key={i} position={point} rotation={[0, Math.atan2(direction.x, direction.z), 0]}>
      <mesh geometry={chevron} position={[0, .06, 0]} scale={2.5} renderOrder={6}><meshBasicMaterial color={ROUTE.active} side={DoubleSide} toneMapped={false} /></mesh>
      <mesh geometry={chevron} position={[0, .08, 0]} scale={1.85} renderOrder={7}><meshBasicMaterial color="#ffffff" side={DoubleSide} toneMapped={false} /></mesh>
    </group>; })}</group>
    <mesh position={[end.point.x, .14, end.point.z]} rotation={[-Math.PI / 2, 0, 0]}><ringGeometry args={[.32, .5, 32]} /><meshBasicMaterial color={ROUTE.active} toneMapped={false} /></mesh>
  </>}
    {showVan && <group ref={van} position={moving ? points[0] : end.point} rotation={[0, moving ? Math.atan2(-(points[1].x - points[0].x), -(points[1].z - points[0].z)) : Math.atan2(-end.direction.x, -end.direction.z), 0]}>
      <mesh ref={halo} position={[0, .13, 0]} rotation={[-Math.PI / 2, 0, 0]} scale={3.6} renderOrder={3}><planeGeometry /><meshBasicMaterial map={glow} color={parked ? '#f0a82e' : '#2f8fe0'} transparent opacity={.6} depthWrite={false} toneMapped={false} /></mesh>
      <mesh position={[0, .14, 0]} rotation={[-Math.PI / 2, 0, 0]} renderOrder={4}><ringGeometry args={[1.55, 1.7, 48]} /><meshBasicMaterial color={parked ? '#f0a82e' : '#2f8fe0'} transparent opacity={.85} depthWrite={false} toneMapped={false} /></mesh>
      <group scale={1.6}><Asset name="van" /></group>
      <mesh position={[0, 2.18, -.25]}><boxGeometry args={[.42, .12, .26]} /><meshBasicMaterial color={parked ? '#f2b542' : '#3fa4ff'} toneMapped={false} /></mesh>
      <Html portal={portal} position={[0, 2.5, 0]} zIndexRange={[22, 21]}><div className={`twin-eta twin-eta-anchored ${parked ? 'arrived' : ''}`}>
        <b><Truck size={13} />{parked ? 'Van arrived · awaiting handover' : 'Pickup in progress'}</b>
        <span>{shortName(name)} · {quantity ?? '—'} {unit}</span>
        <div className="twin-pickup-steps" role="img" aria-label={`Pickup progress: ${PICKUP_STEPS.map((s, i) => `${s} ${i < stepIndex ? 'done' : i === stepIndex ? 'current' : 'pending'}`).join(', ')}`}>
          {PICKUP_STEPS.map((s, i) => <i key={s} className={i < stepIndex ? 'done' : i === stepIndex ? 'current' : ''} title={s} />)}
        </div>
        <strong>{eta ? `${parked ? 'Scheduled pickup' : 'Est. pickup'} ${fmtTime(eta)}` : 'Pickup ETA unavailable'}</strong><small>Simulated movement · status reported</small>
      </div></Html>
    </group>}
  </group>;
}

function CameraRig({ focus, reset, zoomStep, positions }: { focus: Position | null; reset: number; zoomStep: number; positions: Position[] }) {
  const controls = useRef<OrbitControlsImpl>(null); const { camera, size } = useThree();
  useEffect(() => {
    const xs = positions.map(p => p[0]), zs = positions.map(p => p[2]);
    const minX = Math.min(...xs) - 4, maxX = Math.max(...xs) + 4, minZ = Math.min(...zs) - 4.5, maxZ = Math.max(...zs) + 5;
    const target = new Vector3(...(focus ?? [(minX+maxX)/2,1.2,(minZ+maxZ)/2]));
    const cam = camera as OrthographicCamera;
    cam.position.copy(target).add(new Vector3(24,28,34)); cam.lookAt(target); cam.updateMatrixWorld();
    const corners = [minX,maxX].flatMap(x => [minZ,maxZ].flatMap(z => [0,5.5].map(y => new Vector3(x,y,z).applyMatrix4(cam.matrixWorldInverse))));
    const w = Math.max(...corners.map(p=>p.x))-Math.min(...corners.map(p=>p.x));
    const h = Math.max(...corners.map(p=>p.y))-Math.min(...corners.map(p=>p.y));
    cam.zoom = Math.min(size.width*.93/w, size.height*.88/h) * (focus ? 1.65 : 1); cam.updateProjectionMatrix();
    controls.current?.target.copy(target); controls.current?.update();
  }, [camera, focus, reset, size.width, size.height, positions]);
  const previousZoomStep = useRef(zoomStep);
  useEffect(() => {
    if (previousZoomStep.current !== zoomStep) {
      const cam = camera as OrthographicCamera;
      cam.zoom = Math.max(5, Math.min(100, cam.zoom * Math.pow(1.18, zoomStep - previousZoomStep.current))); cam.updateProjectionMatrix();
      previousZoomStep.current = zoomStep;
    }
  }, [camera, zoomStep]);
  return <OrbitControls ref={controls} makeDefault minZoom={5} maxZoom={100} maxPolarAngle={Math.PI*.45} minPolarAngle={.25} enableDamping />;
}
export default function Neighborhood3D({ scene, recentEvents, selectedOrganizationId, onSelectOrganization }: VisualizationProps) {
  const labelPortal = useRef<HTMLDivElement>(null!);
  const nodeIds = scene.organizations.map(n=>n.id).join('|');
  const layout = useMemo(() => neighborhoodLayout(scene), [nodeIds]);
  const positions = useMemo(() => [...layout.values()], [layout]);
  const landmarks = useMemo((): Position[] => [[0,.18,Math.min(...positions.map(p=>p[2]))-11]], [positions]);
  const [localSelection,setLocalSelection] = useState<string | null>(null), [focus,setFocus] = useState<Position | null>(null);
  const [reset,setReset] = useState(0), [zoomStep,setZoomStep] = useState(0);
  const [paused,setPaused] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches), [failed,setFailed] = useState(false);
  useEffect(() => () => { document.body.style.cursor = ''; }, []);
  const selected = scene.organizations.find(n=>n.organizationId===selectedOrganizationId) ?? (localSelection === 'restaurant' ? scene.restaurant : selectedOrganizationId === undefined ? scene.organizations.find(n=>n.id===localSelection) : undefined);
  const nodes = [scene.restaurant,...scene.organizations];
  const complete = scene.donationStatus === 'completed';
  const select = (node: SceneNode) => { setLocalSelection(node.id); onSelectOrganization?.(node.organizationId ?? null); };
  const recentOrganization = recentEvents.find(e=>e.donationId===scene.donationId && e.data.organizationId)?.data.organizationId;
  if (failed) throw new Error('WebGL context lost');
  const animate = !paused && (!!scene.urgent || scene.links.some(link=>link.kind==='call') || scene.organizations.some(node=>canAnimatePickup(scene,node)));
  return <figure className="m-0">
    <TrackingMetrics scene={scene}/>
    <div className="twin-stage">
      <div className="twin-viewport">
      <div className="twin-mode"><i />{scene.simulated ? 'SIMULATION MODE' : 'STATUS VIEW'}<span>Illustrative neighborhood · no live GPS</span></div>
      <Canvas frameloop={animate ? 'always' : 'demand'} shadows="soft" orthographic camera={{ position:[24,28,34],zoom:24,near:.1,far:220 }} dpr={[1,1.5]} gl={{antialias:true,toneMapping:NeutralToneMapping,toneMappingExposure:1.02}} onCreated={({gl})=>{gl.domElement.addEventListener('webglcontextlost',()=>setFailed(true),{once:true});}} fallback={<div className="twin-loading" role="status">WebGL unavailable. Choose the 2D map above.</div>}>
        <color attach="background" args={['#e6e6df']} /><fog attach="fog" args={['#e6e6df',70,125]} />
        {/* Warm low sun as the key, cool sky as the fill: shadows read blue-grey, lit faces read warm. */}
        <hemisphereLight args={['#bcd4f2','#7c7658',.55]} />
        <directionalLight position={[-20,25,11]} color="#ffd29a" intensity={3.7} castShadow shadow-mapSize={[2048,2048]} shadow-camera-left={-36} shadow-camera-right={36} shadow-camera-top={36} shadow-camera-bottom={-36} shadow-normalBias={.035} shadow-bias={-.0001} />
        <directionalLight position={[16,11,-20]} color="#9fc0ec" intensity={.9} />
        {/* Rendered once into a 64px cube map: gives glass and roofs real reflections at negligible cost. */}
        <Environment resolution={64} frames={1} environmentIntensity={.5}>
          <Lightformer form="rect" color="#cfe1f7" intensity={1.4} position={[0,18,0]} rotation-x={Math.PI/2} scale={[50,50,1]} />
          <Lightformer form="rect" color="#ffe2b8" intensity={3} position={[-16,10,8]} scale={[16,6,1]} onUpdate={self=>self.lookAt(0,0,0)} />
          <Lightformer form="rect" color="#8b8a6c" intensity={.5} position={[0,-4,0]} rotation-x={-Math.PI/2} scale={[50,50,1]} />
        </Environment>
        <Suspense fallback={null}>
          <NeighborhoodEnvironment positions={positions} landmarks={landmarks} />
          <group position={landmarks[0]}><Asset name="restaurant-green" /></group>
          {nodes.map(node=><Building key={node.id} node={node} portal={labelPortal} unit={scene.totals.unit} position={layout.get(node.id)!} selected={selected?.id===node.id} onSelect={()=>select(node)} remaining={scene.totals.offered-scene.totals.collected} urgent={!!scene.urgent} completed={complete} paused={paused}
            showLabel={node.kind==='restaurant' || selected?.id===node.id || (node.quantity ?? 0)>0 || node.state==='contacting' || recentOrganization===node.organizationId} />)}
          {scene.links.map(link=>{const node=nodes.find(n=>n.id===link.toId);return node && <Connection key={`${scene.donationId}-${link.id}-${node.state}`} from={layout.get(link.fromId)!} to={layout.get(link.toId)!} call={link.kind==='call'} moving={canAnimatePickup(scene,node)} parked={scene.simulated && node.movementReported && node.state==='arrived'} name={node.name} paused={paused} completed={!link.active} eta={node.estimatedPickupAt} portal={labelPortal} quantity={node.quantity} unit={scene.totals.unit} />;})}
          <ContactShadows position={[0,.183,0]} opacity={.6} scale={80} blur={2.2} far={6} resolution={1024} frames={1} color="#1f2b24" />
        </Suspense>
        <CameraRig focus={focus} reset={reset} zoomStep={zoomStep} positions={positions} />
      </Canvas>
      <div ref={labelPortal} className="twin-label-layer" />
      <div className="twin-tools" role="toolbar" aria-label="Camera controls">
        <button title="Reset view" aria-label="Reset view" onClick={()=>{setFocus(null);setReset(r=>r+1);}}><Home size={16} /></button>
        <button title={selected ? 'Focus selection' : 'Focus donation'} aria-label={selected ? 'Focus selection' : 'Focus donation'} onClick={()=>setFocus([...layout.get(selected?.id ?? 'restaurant')!] as Position)}><Crosshair size={16} /></button>
        <span /><button title="Zoom in" aria-label="Zoom in" onClick={()=>setZoomStep(z=>z+1)}><Plus size={16} /></button>
        <button title="Zoom out" aria-label="Zoom out" onClick={()=>setZoomStep(z=>z-1)}><Minus size={16} /></button>
        <span /><button title={paused ? 'Play motion' : 'Pause motion'} aria-label={paused ? 'Play motion' : 'Pause motion'} aria-pressed={paused} onClick={()=>setPaused(!paused)}>{paused ? <Play size={15} /> : <Pause size={15} />}</button>
      </div>
      <div className="twin-orientation"><span>N</span>↗<small>SCHEMATIC</small></div>
      </div>
      <TrackingPanels scene={scene} selected={selected} onSelect={select} onClear={()=>{setLocalSelection(null);onSelectOrganization?.(null);}}/>
      <RescueTimeline scene={scene}/>
    </div>
    <div className="twin-caption"><span>Drag to orbit · scroll to zoom · right-drag to pan</span><span>Vehicle movement is simulated, never GPS.</span></div>
    <div className="twin-footer"><div className="twin-legend"><span><i style={{background:'#297c52'}} />Assigned / completed</span><span><i style={{background:'#318fd4'}} />Agent call</span><span><i style={{background:'#cf8d32'}} />Urgent pickup</span></div>
      <label className="twin-select">Explore buildings<select value={selected?.id ?? ''} onChange={e=>{const node=nodes.find(n=>n.id===e.target.value);if(node)select(node);}}><option value="">Select a location…</option>{nodes.map(n=><option key={n.id} value={n.id}>{n.label} · {n.name} — {n.stateLabel}</option>)}</select></label>
    </div>
    {recentEvents[0] && <p className="twin-event" role="status" key={recentEvents[0].id}><i />{recentEvents[0].message}</p>}
    <figcaption className="twin-disclaimer">{scene.disclaimer} Miniature streets are illustrative, not navigation routes. ETA labels use the existing pickup estimate.</figcaption>
  </figure>;
}
