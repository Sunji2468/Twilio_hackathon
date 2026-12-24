import { Suspense, createContext, useContext, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { Line, PerformanceMonitor, useGLTF } from '@react-three/drei';
import { AdditiveBlending, Color, InstancedMesh, Material, Mesh, MeshStandardMaterial, NeutralToneMapping, Object3D, PerspectiveCamera, Vector3, type CanvasTexture, type PointLight } from 'three';
import type { Line2 } from 'three-stdlib';
import { architecturalAsset, glowTexture } from '../tracking/architecturalMaterials';
import NeighborhoodEnvironment from '../tracking/NeighborhoodEnvironment';
import SceneLighting from '../tracking/SceneLighting';
import { BLOCKS, BOX_SLOTS, BOX_VAN, BUILDINGS, KITCHEN, NO_LANDMARKS, RESTAURANT, ROUTES, SHELTER, lampPositions, lerp3, parkingSpot, polyLength, routeSample, type V3 } from './heroLayout';
import { LABELS } from './heroLabels';
import { CAMERA_FOV, cameraPose, isCompact, smooth, storyState, type StoryState } from './storyTimeline';
import type { StoryClock } from './storyClock';

// The buildings and the van are the existing miniature-neighborhood models. Fetch them in parallel as soon as this chunk loads.
for (const name of ['restaurant', 'shelter', 'kitchen', 'van']) useGLTF.preload(`/models/rescue/${name}.glb`);

const Ctx = createContext<{ clock: StoryClock; compact: boolean; topInset: number }>(null!);
const useStory = () => { const { clock } = useContext(Ctx); return () => storyState(clock.t); };
let glow: CanvasTexture | null = null;
const getGlow = () => (glow ??= glowTexture());
/** Route colors match the live tracking dashboard (green for pickups, blue for the agent's calls). */
const COLOR = { route: '#16c47f', casing: '#eafff2', call: '#2f8fe0', callEnd: '#56c3f0', window: '#ffae52', lamp: '#ffd28a' };

/**
 * The shared building models with their own copies of the glass and lamp materials, so window light can be animated
 * without touching the polished materials the tracking dashboard shares.
 */
function litAsset(source: Object3D) {
  const root = architecturalAsset(source);
  const glass: MeshStandardMaterial[] = [], lamps: MeshStandardMaterial[] = [], own = new Map<Material, MeshStandardMaterial>();
  const swap = (m: Material) => {
    if (!(m instanceof MeshStandardMaterial)) return m;
    const name = m.name.toLowerCase(), isLamp = /lamp/.test(name);
    if (!isLamp && !/glaz|glass/.test(name)) return m;
    let c = own.get(m);
    if (!c) { c = m.clone(); c.emissive = new Color(isLamp ? COLOR.lamp : COLOR.window); c.emissiveIntensity = 0; own.set(m, c); (isLamp ? lamps : glass).push(c); }
    return c;
  };
  root.traverse((o) => {
    if (!(o instanceof Mesh)) return;
    o.castShadow = o.receiveShadow = true;
    o.material = Array.isArray(o.material) ? o.material.map(swap) : swap(o.material);
  });
  return { root, glass, lamps, dispose: () => own.forEach((m) => m.dispose()) };
}
function LitModel({ url, level, lampLevel }: { url: string; level?: (s: StoryState) => number; lampLevel?: (s: StoryState) => number }) {
  const gltf = useGLTF(url);
  const lit = useMemo(() => litAsset(gltf.scene), [gltf.scene]);
  useEffect(() => () => lit.dispose(), [lit]);
  const story = useStory();
  useFrame(() => {
    const s = story();
    const w = level ? level(s) : 0, l = lampLevel ? lampLevel(s) : w;
    for (const m of lit.glass) m.emissiveIntensity = w * 1.7;
    for (const m of lit.lamps) m.emissiveIntensity = l * 2.2;
  });
  return <primitive object={lit.root} />;
}
const WINDOWS = [(s: StoryState) => s.windows.restaurant, (s: StoryState) => s.windows.recipients[0], (s: StoryState) => s.windows.recipients[1]];
function Buildings() {
  return <>{BUILDINGS.map((b, i) => <group key={b.id} position={[b.at[0], 0.18, b.at[2]]}><LitModel url={`/models/rescue/${b.asset}.glb`} level={WINDOWS[i]} /></group>)}</>;
}
function Van({ index }: { index: 0 | 1 }) {
  const group = useRef<Object3D>(null!), halo = useRef<Mesh>(null!);
  const story = useStory();
  const route = ROUTES[index];
  useFrame(() => {
    const s = story(), g = group.current;
    g.visible = s.vanVisible[index];
    if (!g.visible) return;
    const { point, dir } = routeSample(route, s.van[index]);
    g.position.set(point[0], 0.02, point[2]);
    const heading = s.van[index] <= 0.001 ? routeSample(route, 0.02).dir : dir;
    g.rotation.y = Math.atan2(-heading[0], -heading[1]);
    (halo.current.material as { opacity: number }).opacity = 0.5;
  });
  return <group ref={group} visible={false}>
    <mesh ref={halo} position={[0, 0.06, 0]} rotation={[-Math.PI / 2, 0, 0]} scale={3.6} renderOrder={3}>
      <planeGeometry /><meshBasicMaterial map={getGlow()} color={COLOR.route} transparent opacity={0.5} depthWrite={false} toneMapped={false} />
    </mesh>
    <group scale={1.25}><LitModel url="/models/rescue/van.glb" level={() => 0} lampLevel={(s) => (s.vanVisible[index] ? 1 : 0)} /></group>
  </group>;
}
/** Draws a polyline progressively by growing the dash length, so a route "lights up" along its length. */
function RevealLine({ points, progress, opacity = () => 1, ...rest }: { points: V3[]; progress: () => number; opacity?: () => number; color: string; lineWidth: number; renderOrder?: number; depthTest?: boolean }) {
  const ref = useRef<Line2>(null!);
  const total = useMemo(() => polyLength(points), [points]);
  useFrame(() => {
    const line = ref.current; if (!line) return;
    const p = progress(), o = opacity();
    line.visible = p > 0.002 && o > 0.01;
    const m = line.material as unknown as { dashSize: number; gapSize: number; opacity: number };
    m.dashSize = Math.max(0.0001, total * p); m.gapSize = total * 3; m.opacity = o;
  });
  return <Line ref={ref} points={points} dashed dashSize={0.0001} gapSize={total * 3} transparent {...rest} />;
}
function Routes() {
  const story = useStory();
  const flows = useRef<(Line2 | null)[]>([]), heads = useRef<(Object3D | null)[]>([]), ends = useRef<(Object3D | null)[]>([]);
  useFrame(() => {
    const s = story();
    ROUTES.forEach((r, i) => {
      const p = s.route[i], f = flows.current[i], h = heads.current[i], e = ends.current[i];
      if (f) { f.visible = p > 0.999 && s.van[i] < 0.999; (f.material as unknown as { dashOffset: number }).dashOffset = -s.t * 1.5; }
      if (h) { h.visible = p > 0.01 && p < 0.995; const q = routeSample(r, p).point; h.position.set(q[0], 0.4, q[2]); }
      if (e) e.visible = p > 0.999;
    });
  });
  return <>{ROUTES.map((r, i) => <group key={i}>
    <RevealLine points={r} progress={() => story().route[i]} color={COLOR.casing} lineWidth={11} renderOrder={1} />
    <RevealLine points={r} progress={() => story().route[i]} color={COLOR.route} lineWidth={6} renderOrder={2} />
    <Line ref={(l) => { flows.current[i] = l as Line2 | null; }} points={r} color="#eafff2" lineWidth={2.2} dashed dashSize={0.45} gapSize={0.9} transparent opacity={0.9} renderOrder={3} visible={false} />
    <sprite ref={(o) => { heads.current[i] = o; }} scale={1.6} visible={false}><spriteMaterial map={getGlow()} color="#bff7d9" transparent depthWrite={false} toneMapped={false} /></sprite>
    <mesh ref={(o) => { ends.current[i] = o; }} position={[parkingSpot(i).point[0], 0.16, parkingSpot(i).point[2]]} rotation={[-Math.PI / 2, 0, 0]} visible={false}>
      <ringGeometry args={[0.55, 0.75, 40]} /><meshBasicMaterial color={COLOR.route} toneMapped={false} />
    </mesh>
  </group>)}</>;
}
const ARC_FROM: V3 = [RESTAURANT[0], 5.2, RESTAURANT[2]];
const arc = (to: V3): V3[] => Array.from({ length: 33 }, (_, i) => { const u = i / 32; const p = lerp3(ARC_FROM, to, u); return [p[0], p[1] + Math.sin(u * Math.PI) * 3.4, p[2]]; });
const ARCS = [arc([SHELTER[0], 5.2, SHELTER[2]]), arc([KITCHEN[0], 5.2, KITCHEN[2]])];
const fadeSignals = (s: StoryState) => 1 - smooth((s.t - 9.4) / 1.0);
/** The agent's calls: signal arcs from the restaurant toward each organization, with a few travelling points. */
function Signals() {
  const story = useStory();
  const dots = useRef<(Object3D | null)[]>([]);
  useFrame(() => {
    const s = story(), f = fadeSignals(s);
    dots.current.forEach((d, k) => {
      if (!d) return;
      const i = k % 2, j = Math.floor(k / 2), p = s.signal[i];
      d.visible = p > 0.02 && f > 0.02;
      if (!d.visible) return;
      const u = (((s.t * 0.45 + j / 3) % 1) * p), pts = ARCS[i], idx = Math.min(pts.length - 1, Math.floor(u * 32));
      const a = pts[idx], b = pts[Math.min(pts.length - 1, idx + 1)], q = lerp3(a, b, u * 32 - idx);
      d.position.set(q[0], q[1], q[2]);
    });
  });
  return <>{ARCS.map((pts, i) => <group key={i}>
    <RevealLine points={pts} progress={() => story().signal[i]} opacity={() => fadeSignals(story()) * 0.5} color="#dff1ff" lineWidth={9} renderOrder={1} />
    <RevealLine points={pts} progress={() => story().signal[i]} opacity={() => fadeSignals(story())} color={i ? COLOR.callEnd : COLOR.call} lineWidth={3.5} renderOrder={2} />
  </group>)}
    {Array.from({ length: 6 }, (_, k) => <sprite key={k} ref={(o) => { dots.current[k] = o; }} scale={1.1} visible={false}><spriteMaterial map={getGlow()} color={COLOR.callEnd} transparent depthWrite={false} toneMapped={false} /></sprite>)}
  </>;
}
/** The restaurant's call: a few soft rings expanding above the roof. */
function CallRings() {
  const story = useStory();
  const rings = useRef<Object3D>(null!);
  useFrame(() => {
    const s = story(), g = rings.current;
    g.visible = s.ring > 0.01;
    g.children.forEach((child, i) => {
      const u = (s.t * 0.55 + i / 3) % 1, m = (child as Mesh).material as { opacity: number };
      child.scale.setScalar(0.7 + u * 3.4); m.opacity = (1 - u) * 0.75 * s.ring;
    });
  });
  return <group ref={rings} position={[RESTAURANT[0], 5.0, RESTAURANT[2] + 0.4]} visible={false}>
    {[0, 1, 2].map((i) => <mesh key={i} rotation={[-Math.PI / 2, 0, 0]} renderOrder={4}><ringGeometry args={[0.42, 0.52, 48]} /><meshBasicMaterial color={COLOR.callEnd} transparent depthWrite={false} toneMapped={false} /></mesh>)}
  </group>;
}
/** Nine kitchen boxes (five meals each): they wait by the door, then fly into the vans at handover. */
function Boxes() {
  const base = useRef<InstancedMesh>(null!), lid = useRef<InstancedMesh>(null!);
  const story = useStory();
  const dummy = useMemo(() => new Object3D(), []);
  useEffect(() => {
    const tint = new Color();
    BOX_SLOTS.forEach((_, i) => { base.current.setColorAt(i, tint.set('#b69465').offsetHSL(0, 0, ((i * 37) % 7 - 3) * 0.008)); lid.current.setColorAt(i, tint.set('#ebd5a7')); });
    if (base.current.instanceColor) base.current.instanceColor.needsUpdate = true;
    if (lid.current.instanceColor) lid.current.instanceColor.needsUpdate = true;
  }, []);
  useFrame(() => {
    const s = story();
    BOX_SLOTS.forEach((slot, i) => {
      const p = s.box[i], van = parkingSpot(BOX_VAN[i]).point, e = smooth(p);
      const to: V3 = [van[0], 1.0, van[2]];
      const pos = lerp3(slot, to, e), scale = 1 - smooth((p - 0.8) / 0.2);
      pos[1] += Math.sin(Math.PI * e) * 1.3;
      dummy.position.set(pos[0], pos[1], pos[2]); dummy.rotation.set(0, (i % 3) * 0.05 + e * 0.6, 0); dummy.scale.setScalar(Math.max(0.0001, scale));
      dummy.updateMatrix(); base.current.setMatrixAt(i, dummy.matrix);
      dummy.position.y += 0.18 * scale; dummy.scale.set(scale, Math.max(0.0001, scale * 0.07), scale); dummy.updateMatrix(); lid.current.setMatrixAt(i, dummy.matrix);
    });
    base.current.instanceMatrix.needsUpdate = true; lid.current.instanceMatrix.needsUpdate = true;
  });
  return <>
    <instancedMesh ref={base} args={[undefined, undefined, BOX_SLOTS.length]} castShadow receiveShadow frustumCulled={false}><boxGeometry args={[0.4, 0.34, 0.4]} /><meshStandardMaterial color="white" roughness={0.85} /></instancedMesh>
    <instancedMesh ref={lid} args={[undefined, undefined, BOX_SLOTS.length]} frustumCulled={false}><boxGeometry args={[0.42, 1, 0.42]} /><meshStandardMaterial color="white" roughness={0.8} /></instancedMesh>
  </>;
}
/** Warm glow around the street lamps and a soft pool of light in front of the restaurant door. */
function EveningGlow() {
  const light = useRef<PointLight>(null!);
  const positions = useMemo(() => new Float32Array(lampPositions(BLOCKS).flat()), []);
  useFrame(() => { if (light.current) light.current.intensity = 26; });
  return <>
    <points frustumCulled={false}>
      <bufferGeometry><bufferAttribute attach="attributes-position" args={[positions, 3]} /></bufferGeometry>
      <pointsMaterial size={3.2} sizeAttenuation map={getGlow()} color="#ffb867" transparent opacity={0.85} depthWrite={false} blending={AdditiveBlending} toneMapped={false} />
    </points>
    <pointLight ref={light} position={[RESTAURANT[0], 2.4, 9.8]} color="#ffa95a" intensity={26} distance={12} decay={1.6} />
  </>;
}

// ---------------------------------------------------------------- labels
/** Moves each DOM label to the screen position of its 3D anchor, and hides it when the anchor is out of frame. */
function LabelProjector({ els }: { els: RefObject<Map<string, HTMLElement>> }) {
  const { camera, size } = useThree();
  const { clock, topInset } = useContext(Ctx);
  const v = useMemo(() => new Vector3(), []);
  useFrame(() => {
    const map = els.current; if (!map) return;
    const s = storyState(clock.t), W = size.width, H = size.height;
    camera.updateMatrixWorld();
    // Pass 1: where each visible label wants to be. Labels are placed in list order, so a stacked label
    // (a chip above a name tag) sits relative to where its base really ended up.
    type Put = { def: (typeof LABELS)[number]; el: HTMLElement; x: number; y: number; w: number; h: number; vis: number; hidden: boolean };
    const puts: Put[] = [], placed = new Map<string, Put>();
    for (const def of LABELS) {
      const el = map.get(def.id); if (!el) continue;
      const vis = def.visible(s);
      if (vis < 0.02) { el.style.opacity = '0'; el.style.visibility = 'hidden'; continue; }
      const a = def.anchor(s);
      v.set(a[0], a[1], a[2]).project(camera);
      const ax = (v.x * 0.5 + 0.5) * W, ay = (-v.y * 0.5 + 0.5) * H;
      // An anchor well outside the frame (for example the far organizations in the close-up) simply isn't labeled.
      if (v.z > 1 || ax < -24 || ax > W + 24 || ay < -24 || ay > H + 24) { el.style.opacity = '0'; el.style.visibility = 'hidden'; continue; }
      const w = el.offsetWidth, h = el.offsetHeight, base = def.stack ? placed.get(def.stack) : undefined;
      const MIN_Y = topInset; // keep clear of the scene header (illustrative badge and story readout)
      const x = Math.min(W - w / 2 - 6, Math.max(w / 2 + 6, base ? base.x : ax));
      let y: number;
      if (base && !base.hidden) { y = base.y - h - 4; if (y < MIN_Y) y = base.y + base.h + 4; } // no room above: sit just below instead
      else y = Math.min(H - h - 6, Math.max(MIN_Y, ay - def.lift - h));
      const put: Put = { def, el, x, y, w, h, vis, hidden: false };
      puts.push(put); if (vis > 0.3) placed.set(def.id, put);
    }
    // Pass 2: if two labels still overlap, the less important one steps aside.
    for (let i = 0; i < puts.length; i++) for (let j = i + 1; j < puts.length; j++) {
      const p = puts[i], q = puts[j];
      if (p.hidden || q.hidden || p.vis < 0.3 || q.vis < 0.3) continue;
      if (Math.abs(p.x - q.x) < (p.w + q.w) / 2 - 1 && p.y < q.y + q.h - 1 && q.y < p.y + p.h - 1) (p.def.rank <= q.def.rank ? p : q).hidden = true;
    }
    for (const p of puts) {
      if (p.hidden) { p.el.style.opacity = '0'; p.el.style.visibility = 'hidden'; continue; }
      p.el.style.visibility = 'visible'; p.el.style.opacity = String(p.vis);
      p.el.style.transform = `translate(${(p.x - p.w / 2).toFixed(1)}px, ${(p.y + (1 - p.vis) * 8).toFixed(1)}px)`;
    }
  });
  return null;
}

// ---------------------------------------------------------------- camera and render control
function CameraDirector() {
  const { camera, size } = useThree();
  const { clock } = useContext(Ctx);
  useFrame(() => {
    const pose = cameraPose(clock.t, size.width / Math.max(1, size.height));
    const cam = camera as PerspectiveCamera;
    cam.position.set(...pose.position); cam.lookAt(...pose.target);
    if (cam.fov !== pose.fov) { cam.fov = pose.fov; cam.updateProjectionMatrix(); }
  });
  return null;
}
/** The canvas renders on demand: the clock asks for a frame only when the story actually moves. */
function Invalidator() {
  const invalidate = useThree((s) => s.invalidate);
  const { clock } = useContext(Ctx);
  useEffect(() => clock.subscribe(invalidate), [clock, invalidate]);
  return null;
}
function Ready({ onReady }: { onReady: () => void }) {
  const invalidate = useThree((s) => s.invalidate);
  useEffect(() => { invalidate(); const id = requestAnimationFrame(() => { invalidate(); onReady(); }); return () => cancelAnimationFrame(id); }, [invalidate, onReady]);
  return null;
}
function Stage({ clock, onReady, onContextLost, labelEls, topInset }: { clock: StoryClock; onReady: () => void; onContextLost: () => void; labelEls: RefObject<Map<string, HTMLElement>>; topInset: number }) {
  const size = useThree((s) => s.size);
  const compact = isCompact(size.width / Math.max(1, size.height)) || size.width < 520;
  const value = useMemo(() => ({ clock, compact, topInset }), [clock, compact, topInset]);
  const gl = useThree((s) => s.gl);
  useEffect(() => { const el = gl.domElement, lost = (e: Event) => { e.preventDefault(); onContextLost(); }; el.addEventListener('webglcontextlost', lost); return () => el.removeEventListener('webglcontextlost', lost); }, [gl, onContextLost]);
  return <Ctx.Provider value={value}>
    <fog attach="fog" args={['#0f2f23', 70, 150]} />
    <SceneLighting mood="evening" shadowExtent={34} shadowMapSize={compact ? 1024 : 2048} keyIntensity={3.1} />
    <Suspense fallback={null}>
      <NeighborhoodEnvironment positions={BLOCKS} landmarks={NO_LANDMARKS} />
      <Buildings />
      <EveningGlow />
      <Boxes />
      <CallRings />
      <Signals />
      <Routes />
      <Van index={0} /><Van index={1} />
      <Ready onReady={onReady} />
    </Suspense>
    <CameraDirector /><LabelProjector els={labelEls} /><Invalidator />
  </Ctx.Provider>;
}
export default function RescueHeroScene({ clock, onReady, onContextLost, labelEls, topInset }: { clock: StoryClock; onReady: () => void; onContextLost: () => void; labelEls: RefObject<Map<string, HTMLElement>>; topInset: number }) {
  // On a slow GPU the resolution steps down to 1x (shadows and lighting stay); fast GPUs keep up to 1.5x.
  const [dpr, setDpr] = useState<[number, number]>([1, 1.5]);
  return <Canvas shadows="percentage" dpr={dpr} frameloop="demand" camera={{ fov: CAMERA_FOV, near: 1, far: 400, position: [30, 25, 40] }}
    gl={{ antialias: true, alpha: true, powerPreference: 'high-performance', toneMapping: NeutralToneMapping, toneMappingExposure: 0.95 }}
    style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}>
    <PerformanceMonitor ms={250} iterations={4} onDecline={() => setDpr([1, 1])} />
    <Stage clock={clock} onReady={onReady} onContextLost={onContextLost} labelEls={labelEls} topInset={topInset} />
  </Canvas>;
}
