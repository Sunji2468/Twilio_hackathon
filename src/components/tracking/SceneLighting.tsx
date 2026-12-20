import { Environment, Lightformer } from '@react-three/drei';

type Vec3 = [number, number, number];
/**
 * The shared warm-sun / cool-sky rig, extracted from the miniature neighborhood unchanged.
 * Warm low sun as the key, cool sky as the fill: shadows read blue-grey, lit faces read warm.
 * `scale` multiplies light positions and the shadow frustum, so a metre-scale city keeps the same look.
 */
export default function SceneLighting({ scale = 1, shadowExtent = 36, shadowMapSize = 2048, keyIntensity = 3.7, target = [0, 0, 0] }:
  { scale?: number; shadowExtent?: number; shadowMapSize?: number; keyIntensity?: number; target?: Vec3 }) {
  const at = (p: Vec3): Vec3 => [target[0] + p[0] * scale, target[1] + p[1] * scale, target[2] + p[2] * scale];
  // Only scaled scenes override the frustum depth and target; the neighborhood keeps the original defaults.
  const scaled = scale !== 1 || target.some(v => v !== 0)
    ? { 'shadow-camera-near': .5, 'shadow-camera-far': 120 * scale, 'target-position': target, 'shadow-normalBias': .035 * Math.max(1, scale / 2) }
    : { 'shadow-normalBias': .035 };
  return <>
    <hemisphereLight args={['#bcd4f2', '#7c7658', .55]} />
    <directionalLight position={at([-20, 25, 11])} color="#ffd29a" intensity={keyIntensity} castShadow shadow-mapSize={[shadowMapSize, shadowMapSize]}
      shadow-camera-left={-shadowExtent} shadow-camera-right={shadowExtent} shadow-camera-top={shadowExtent} shadow-camera-bottom={-shadowExtent}
      shadow-bias={-.0001} {...scaled} />
    <directionalLight position={at([16, 11, -20])} color="#9fc0ec" intensity={.9} />
    {/* Rendered once into a 64px cube map: gives glass and roofs real reflections at negligible cost. */}
    <Environment resolution={64} frames={1} environmentIntensity={.5}>
      <Lightformer form="rect" color="#cfe1f7" intensity={1.4} position={[0, 18, 0]} rotation-x={Math.PI / 2} scale={[50, 50, 1]} />
      <Lightformer form="rect" color="#ffe2b8" intensity={3} position={[-16, 10, 8]} scale={[16, 6, 1]} onUpdate={self => self.lookAt(0, 0, 0)} />
      <Lightformer form="rect" color="#8b8a6c" intensity={.5} position={[0, -4, 0]} rotation-x={-Math.PI / 2} scale={[50, 50, 1]} />
    </Environment>
  </>;
}
