import { useEffect, useLayoutEffect, useRef } from 'react';
import { BoxGeometry, Color, ConeGeometry, CylinderGeometry, IcosahedronGeometry, InstancedMesh, Object3D, PlaneGeometry } from 'three';
import { surfaceMaterials } from './architecturalMaterials';
import type { Position } from './neighborhood';

/**
 * Shared instanced scenery used by the miniature neighborhood and the geographic city.
 * Extracted unchanged from NeighborhoodEnvironment so both scenes share trees, benches and cars.
 */
export const geometry = {
  box: new BoxGeometry(1, 1, 1),
  crown: new IcosahedronGeometry(1, 2),
  cone: new ConeGeometry(1, 1, 9),
  cylinder: new CylinderGeometry(1, 1, 1, 10),
  ground: new PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
};

/** Stable pseudo-random value for a location: scenery never reshuffles when snapshots arrive. */
export function hash(x: number, z: number, salt = 0) {
  const v = Math.sin(x * 12.9898 + z * 78.233 + salt * 37.719) * 43758.5453;
  return v - Math.floor(v);
}
const scratch = new Color();
/** Subtle per-instance lightness/hue drift so repeated materials don't read as flat plastic. */
export function vary(hex: string, x: number, z: number, amount = .05, salt = 0) {
  return '#' + scratch.set(hex).offsetHSL((hash(x, z, salt + 3) - .5) * amount * .25, (hash(x, z, salt + 5) - .5) * amount * .6, (hash(x, z, salt) - .5) * amount).getHexString();
}

export interface Instance { p: Position; s: Position; r?: Position; color?: string }
/** Repeated scenery uses a handful of shared geometries and one draw call per batch. */
export function Batch({ items, color, shape = 'box', shadow = true, surface = 'neutral', order }: { items: Instance[]; color: string; shape?: keyof typeof geometry; shadow?: boolean; surface?: keyof typeof surfaceMaterials; order?: number }) {
  const ref = useRef<InstancedMesh>(null!);
  useLayoutEffect(() => {
    const object = new Object3D(), tint = new Color();
    items.forEach((item, i) => {
      object.position.set(...item.p); object.scale.set(...item.s); object.rotation.set(...(item.r ?? [0, 0, 0])); object.updateMatrix();
      ref.current.setMatrixAt(i, object.matrix); ref.current.setColorAt(i, tint.set(item.color ?? color));
    });
    ref.current.instanceMatrix.needsUpdate = true;
    if (ref.current.instanceColor) ref.current.instanceColor.needsUpdate = true;
    ref.current.computeBoundingSphere();
  }, [items, color]);
  useEffect(() => { const mesh = ref.current; return () => mesh?.dispose(); }, []);
  return <instancedMesh ref={ref} args={[geometry[shape], surfaceMaterials[surface], items.length]} castShadow={shadow} receiveShadow={surface !== 'ao'} renderOrder={order} dispose={null} />;
}

export const FOLIAGE = {
  round: ['#4f7a3f', '#6a8f45', '#83a052', '#5d7f3b'],
  cone: ['#2f5a40', '#3d6a47', '#2a4f3a'],
  column: ['#56803f', '#6f9849', '#4a7340'],
  accent: ['#a7a24a', '#b88c3f'],
};


export type BatchKey = 'paving' | 'curbs' | 'roads' | 'paint' | 'green' | 'walls' | 'roofs' | 'windows' | 'timber' | 'metal' | 'lights' | 'trunks' | 'foliage' | 'conifers' | 'cars' | 'tires' | 'ao';
export type Add = (key: BatchKey, p: Position, s: Position, color?: string, r?: Position) => void;
export function sceneryBatches() {
  return { paving: [] as Instance[], curbs: [] as Instance[], roads: [] as Instance[], paint: [] as Instance[], green: [] as Instance[], walls: [] as Instance[], roofs: [] as Instance[], windows: [] as Instance[], timber: [] as Instance[], metal: [] as Instance[], lights: [] as Instance[], trunks: [] as Instance[], foliage: [] as Instance[], conifers: [] as Instance[], cars: [] as Instance[], tires: [] as Instance[], ao: [] as Instance[] };
}

export function addTree(add: Add, x: number, z: number, scale = 1) {
  const seed = hash(x, z), species = seed < .2 ? 'cone' : seed < .38 ? 'column' : 'round';
  const size = scale * (.78 + hash(x, z, 1) * .5), lean: Position = [(hash(x, z, 2) - .5) * .08, 0, (hash(x, z, 4) - .5) * .08];
  const accent = hash(x, z, 9) > .9;
  const palette = accent ? FOLIAGE.accent : FOLIAGE[species];
  add('ao', [x, .265, z], [1.9 * size, 1, 1.9 * size], '#ffffff');
  if (species === 'cone') {
    add('trunks', [x, .45 * size, z], [.08 * scale, .9 * size, .08 * scale], undefined, lean);
    for (let k = 0; k < 3; k++) {
      const w = (.95 - k * .22) * size;
      add('conifers', [x, (1.25 + k * .62) * size, z], [w, 1.15 * size, w], vary(palette[k % palette.length], x, z + k, .08), [0, seed * 6 + k, 0]);
    }
    return;
  }
  const height = species === 'column' ? size * 1.25 : size;
  add('trunks', [x, .85 * height, z], [.085 * scale, 1.7 * height, .085 * scale], '#6f5a43', lean);
  const lobes = species === 'column' ? 4 : 5 + Math.floor(hash(x, z, 6) * 3);
  for (let k = 0; k < lobes; k++) {
    const a = k * 2.4 + seed * 6, radius = k === 0 ? 0 : (species === 'column' ? .2 : .38 + hash(x, z, k) * .12) * size;
    const width = (species === 'column' ? .46 : .6 + hash(x, z, k + 11) * .14) * size;
    add('foliage', [x + Math.sin(a) * radius, (species === 'column' ? 1.7 + k * .34 : 1.85 + (k % 3) * .26) * height, z + Math.cos(a) * radius],
      [width, (species === 'column' ? .78 : .6 + hash(x, z, k + 7) * .14) * height, width * (.82 + hash(x, z, k + 13) * .3)],
      vary(palette[k % palette.length], x + k, z, .1), [hash(x, z, k) * .4, a, (k - 2) * .12]);
  }
}
export function addBench(add: Add, x: number, z: number) {
  for (let i = 0; i < 4; i++) add('timber', [x, .53, z + i * .09], [1.3, .055, .065]);
  for (let i = 0; i < 3; i++) add('timber', [x, .7 + i * .1, z + .33], [1.3, .06, .05]);
  for (const dx of [-.47, .47]) add('metal', [x + dx, .3, z + .16], [.055, .5, .4]);
}
export function addCar(add: Add, x: number, z: number, color: string) {
  add('ao', [x, .2, z], [1.5, 1, 2.6], '#ffffff');
  add('cars', [x, .45, z], [.85, .4, 1.8], color);
  add('windows', [x, .77, z + .06], [.73, .31, .91], '#2f474d');
  add('cars', [x, .95, z + .06], [.77, .06, .95], color);
  for (const dx of [-.44, .44]) for (const dz of [-.53, .53]) add('tires', [x + dx, .26, z + dz], [.19, .12, .19], undefined, [0, 0, Math.PI / 2]);
}
