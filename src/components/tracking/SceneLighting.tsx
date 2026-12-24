import { Environment, Lightformer } from '@react-three/drei';

type Vec3 = [number, number, number];
/**
 * The shared warm-sun / cool-sky rig, extracted from the miniature neighborhood unchanged.
 * Warm low sun as the key, cool sky as the fill: shadows read blue-grey, lit faces read warm.
 * `scale` multiplies light positions and the shadow frustum, so a metre-scale city keeps the same look.
 */
/** `evening` is a dusk variant used by the landing-page hero: lower, redder sun and a deeper blue sky. `day` is the original rig. */
const MOODS = {
  day: { sky: '#bcd4f2', ground: '#7c7658', hemi: .55, sun: '#ffd29a', sunAt: [-20, 25, 11] as Vec3, fill: '#9fc0ec', fillI: .9, top: '#cfe1f7', topI: 1.4, warm: '#ffe2b8', warmI: 3, envI: .5 },
  evening: { sky: '#5f78ad', ground: '#2d3040', hemi: .5, sun: '#ff9650', sunAt: [-24, 13, 14] as Vec3, fill: '#7f9fe0', fillI: .85, top: '#8aa3d8', topI: 1.0, warm: '#ff9f62', warmI: 2.6, envI: .45 },
};
export default function SceneLighting({ scale = 1, shadowExtent = 36, shadowMapSize = 2048, keyIntensity = 3.7, target = [0, 0, 0], mood = 'day' }:
  { scale?: number; shadowExtent?: number; shadowMapSize?: number; keyIntensity?: number; target?: Vec3; mood?: keyof typeof MOODS }) {
  const m = MOODS[mood];
  const at = (p: Vec3): Vec3 => [target[0] + p[0] * scale, target[1] + p[1] * scale, target[2] + p[2] * scale];
  // Only scaled scenes override the frustum depth and target; the neighborhood keeps the original defaults.
  const scaled = scale !== 1 || target.some(v => v !== 0)
    ? { 'shadow-camera-near': .5, 'shadow-camera-far': 120 * scale, 'target-position': target, 'shadow-normalBias': .035 * Math.max(1, scale / 2) }
    : { 'shadow-normalBias': .035 };
  return <>
    <hemisphereLight args={[m.sky, m.ground, m.hemi]} />
    <directionalLight position={at(m.sunAt)} color={m.sun} intensity={keyIntensity} castShadow shadow-mapSize={[shadowMapSize, shadowMapSize]}
      shadow-camera-left={-shadowExtent} shadow-camera-right={shadowExtent} shadow-camera-top={shadowExtent} shadow-camera-bottom={-shadowExtent}
      shadow-bias={-.0001} {...scaled} />
    <directionalLight position={at([16, 11, -20])} color={m.fill} intensity={m.fillI} />
    {/* Rendered once into a 64px cube map: gives glass and roofs real reflections at negligible cost. */}
    <Environment resolution={64} frames={1} environmentIntensity={m.envI}>
      <Lightformer form="rect" color={m.top} intensity={m.topI} position={[0, 18, 0]} rotation-x={Math.PI / 2} scale={[50, 50, 1]} />
      <Lightformer form="rect" color={m.warm} intensity={m.warmI} position={[-16, 10, 8]} scale={[16, 6, 1]} onUpdate={self => self.lookAt(0, 0, 0)} />
      <Lightformer form="rect" color="#8b8a6c" intensity={.5} position={[0, -4, 0]} rotation-x={-Math.PI / 2} scale={[50, 50, 1]} />
    </Environment>
  </>;
}
