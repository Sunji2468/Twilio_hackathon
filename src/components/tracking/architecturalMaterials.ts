import { CanvasTexture, DataTexture, LinearFilter, Mesh, MeshBasicMaterial, MeshStandardMaterial, Object3D, RepeatWrapping, RGBAFormat } from 'three';

// Tiny deterministic textures shared across the neighborhood. No external maps or postprocessing.
function grainTexture(min = 220, spread = 36, repeat = 5, seedStart = 1297) {
  const size = 64, data = new Uint8Array(size * size * 4);
  let seed = seedStart;
  for (let i = 0; i < size * size; i++) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const value = min + (seed % spread);
    data.set([value, value, value, 255], i * 4);
  }
  const texture = new DataTexture(data, size, size, RGBAFormat);
  texture.wrapS = texture.wrapT = RepeatWrapping; texture.repeat.set(repeat, repeat);
  texture.magFilter = texture.minFilter = LinearFilter; texture.needsUpdate = true;
  return texture;
}
/**
 * Baked-style ambient occlusion: one 64px rounded-rectangle falloff, drawn on instanced ground
 * planes beneath buildings, trees and cars. Far cheaper than an SSAO pass on laptop GPUs.
 */
function occlusionTexture() {
  const size = 64, data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const u = Math.abs((x + .5) / size - .5), v = Math.abs((y + .5) / size - .5);
    const dx = Math.max(0, u - .3), dy = Math.max(0, v - .3), d = Math.hypot(dx, dy) / .2;
    const a = Math.max(0, 1 - d); data.set([255, 255, 255, Math.round(a * a * (3 - 2 * a) * 255)], (y * size + x) * 4);
  }
  const texture = new DataTexture(data, size, size, RGBAFormat);
  texture.magFilter = texture.minFilter = LinearFilter; texture.needsUpdate = true;
  return texture;
}
/** Soft radial gradient used for vehicle halos and call-ping glows. */
export function glowTexture() {
  const canvas = document.createElement('canvas'); canvas.width = canvas.height = 64;
  const ctx = canvas.getContext('2d')!, g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(.45, 'rgba(255,255,255,.45)'); g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g; ctx.fillRect(0, 0, 64, 64);
  return new CanvasTexture(canvas);
}
export const surfaceGrain = grainTexture();
const aggregate = grainTexture(196, 60, 9, 7919);
const occlusion = occlusionTexture();
export const surfaceMaterials = {
  neutral: new MeshStandardMaterial({ color: 'white', roughness: .86 }),
  concrete: new MeshStandardMaterial({ color: 'white', roughness: .9, map: surfaceGrain, bumpMap: surfaceGrain, bumpScale: .012 }),
  asphalt: new MeshStandardMaterial({ color: 'white', roughness: .96, map: aggregate, bumpMap: aggregate, bumpScale: .02 }),
  roof: new MeshStandardMaterial({ color: 'white', roughness: .58, metalness: .18, roughnessMap: surfaceGrain }),
  glass: new MeshStandardMaterial({ color: 'white', roughness: .12, metalness: .55, envMapIntensity: 1.6 }),
  grass: new MeshStandardMaterial({ color: 'white', roughness: 1, map: aggregate }),
  foliage: new MeshStandardMaterial({ color: 'white', roughness: .82, flatShading: true }),
  paint: new MeshStandardMaterial({ color: 'white', roughness: .38, metalness: .25 }),
  /** Awning fabric and painted sign boards (added for the geographic city; unused by the neighborhood). */
  canvas: new MeshStandardMaterial({ color: 'white', roughness: .92, map: surfaceGrain }),
  ao: new MeshBasicMaterial({ color: '#1f2a22', alphaMap: occlusion, transparent: true, opacity: .42, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 }),
};
const polished = new WeakMap<MeshStandardMaterial, MeshStandardMaterial>();
function polishMaterial(original: MeshStandardMaterial) {
  let material = polished.get(original);
  if (material) return material;
  material = original.clone();
  const name = original.name.toLowerCase();
  if (/glaz|glass/.test(name)) {
    material.color.set('#24464f'); material.roughness = .1; material.metalness = .6; material.envMapIntensity = 1.8;
  } else if (/zinc|roof/.test(name)) {
    material.color.multiplyScalar(.78); material.roughness = .5; material.metalness = .22; material.roughnessMap = surfaceGrain;
  } else if (/limestone|concrete|plaster|brick/.test(name)) {
    material.color.offsetHSL(0, .07, /brick/.test(name) ? -.02 : .01); material.map = surfaceGrain;
    material.bumpMap = surfaceGrain; material.bumpScale = .012; material.roughness = .88;
  } else if (/porcelain/.test(name)) {
    material.color.multiplyScalar(1.02); material.roughness = .62;
  } else if (/canvas|clay|enamel/.test(name)) {
    material.color.offsetHSL(0, .08, -.01); material.roughness = .74;
  } else if (/foliage|herb|garden/.test(name)) {
    material.color.offsetHSL(.01, .1, .02); material.flatShading = true;
  }
  polished.set(original, material); return material;
}
/** Copy transforms only: geometry and polished materials remain shared across GLB instances. */
export function architecturalAsset(source: Object3D) {
  const result = source.clone(true);
  result.traverse(object => {
    if (object instanceof Mesh) object.material = Array.isArray(object.material)
      ? object.material.map(m => m instanceof MeshStandardMaterial ? polishMaterial(m) : m)
      : object.material instanceof MeshStandardMaterial ? polishMaterial(object.material) : object.material;
  });
  return result;
}
