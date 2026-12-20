import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { BoxGeometry, Color, ConeGeometry, CylinderGeometry, IcosahedronGeometry, InstancedMesh, Object3D, PlaneGeometry } from 'three';
import { surfaceMaterials } from './architecturalMaterials';
import type { Position } from './neighborhood';

const geometry = {
  box: new BoxGeometry(1, 1, 1),
  crown: new IcosahedronGeometry(1, 2),
  cone: new ConeGeometry(1, 1, 9),
  cylinder: new CylinderGeometry(1, 1, 1, 10),
  ground: new PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
};

/** Stable pseudo-random value for a location: scenery never reshuffles when snapshots arrive. */
function hash(x: number, z: number, salt = 0) {
  const v = Math.sin(x * 12.9898 + z * 78.233 + salt * 37.719) * 43758.5453;
  return v - Math.floor(v);
}
const scratch = new Color();
/** Subtle per-instance lightness/hue drift so repeated materials don't read as flat plastic. */
function vary(hex: string, x: number, z: number, amount = .05, salt = 0) {
  return '#' + scratch.set(hex).offsetHSL((hash(x, z, salt + 3) - .5) * amount * .25, (hash(x, z, salt + 5) - .5) * amount * .6, (hash(x, z, salt) - .5) * amount).getHexString();
}

interface Instance { p: Position; s: Position; r?: Position; color?: string }
/** Repeated scenery uses a handful of shared geometries and one draw call per batch. */
function Batch({ items, color, shape = 'box', shadow = true, surface = 'neutral', order }: { items: Instance[]; color: string; shape?: keyof typeof geometry; shadow?: boolean; surface?: keyof typeof surfaceMaterials; order?: number }) {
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

const WALLS = ['#e2d3b8', '#cfd6c3', '#d8c1a2', '#c9c3b6', '#bd9076', '#e6ddca'];
const ROOFS = ['#56615f', '#6b625a', '#4c5856', '#7a6e60'];
const FOLIAGE = {
  round: ['#4f7a3f', '#6a8f45', '#83a052', '#5d7f3b'],
  cone: ['#2f5a40', '#3d6a47', '#2a4f3a'],
  column: ['#56803f', '#6f9849', '#4a7340'],
  accent: ['#a7a24a', '#b88c3f'],
};

export default function NeighborhoodEnvironment({ positions, landmarks = [] }: { positions: Position[]; landmarks?: Position[] }) {
  const batches = useMemo(() => {
    const b = { paving: [] as Instance[], curbs: [] as Instance[], roads: [] as Instance[], paint: [] as Instance[], green: [] as Instance[], walls: [] as Instance[], roofs: [] as Instance[], windows: [] as Instance[], timber: [] as Instance[], metal: [] as Instance[], lights: [] as Instance[], trunks: [] as Instance[], foliage: [] as Instance[], conifers: [] as Instance[], cars: [] as Instance[], tires: [] as Instance[], ao: [] as Instance[] };
    const add = (key: keyof typeof b, p: Position, s: Position, color?: string, r?: Position) => b[key].push({ p, s, color, r });
    const minX = Math.min(...positions.map(p => p[0])) - 10, maxX = Math.max(...positions.map(p => p[0])) + 10;
    const minZ = Math.min(...positions.map(p => p[2])) - 11, maxZ = Math.max(...positions.map(p => p[2])) + 11;
    const occupied = new Set(positions.map(p => `${p[0]},${p[2]}`));
    // Soft occlusion pools under every architectural model (GLB footprints ≈ 5.2 × 4.2).
    for (const [x, , z] of [...positions, ...landmarks]) add('ao', [x, .19, z], [8.2, 1, 6.8], '#ffffff');
    function tree(x: number, z: number, scale = 1) {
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
    function bench(x: number, z: number) {
      for (let i = 0; i < 4; i++) add('timber', [x, .53, z + i * .09], [1.3, .055, .065]);
      for (let i = 0; i < 3; i++) add('timber', [x, .7 + i * .1, z + .33], [1.3, .06, .05]);
      for (const dx of [-.47, .47]) add('metal', [x + dx, .3, z + .16], [.055, .5, .4]);
    }
    function car(x: number, z: number, color: string) {
      add('ao', [x, .2, z], [1.5, 1, 2.6], '#ffffff');
      add('cars', [x, .45, z], [.85, .4, 1.8], color);
      add('windows', [x, .77, z + .06], [.73, .31, .91], '#2f474d');
      add('cars', [x, .95, z + .06], [.77, .06, .95], color);
      for (const dx of [-.44, .44]) for (const dz of [-.53, .53]) add('tires', [x + dx, .26, z + dz], [.19, .12, .19], undefined, [0, 0, Math.PI / 2]);
    }
    for (let x = minX; x <= maxX; x += 10) for (let z = minZ; z <= maxZ; z += 11) {
      const active = occupied.has(`${x},${z}`), index = Math.round(x / 10 + (z - minZ) / 11);
      // Raised curb band, then warm light sidewalk: reads clearly against the darker asphalt.
      add('curbs', [x, .075, z], [7.6, .15, 8.6], '#b9b4a6');
      add('paving', [x, .16, z], [7.27, .035, 8.27], vary(active ? '#eee8da' : '#e8e3d5', x, z, .035));
      // Fine expansion joints in the sidewalks.
      for (let q = -3; q <= 3; q++) {
        add('paint', [x + q, .18, z + 3.78], [.012, .005, .65], '#cdc6b5');
        add('paint', [x + 3.35, .18, z + q], [.55, .005, .012], '#cdc6b5');
      }
      tree(x - 3.05, z + 2.85, .85 + (Math.abs(index) % 3) * .08);
      tree(x + 3.1, z - 2.8, .82);
      // Every block has a real street-facing lamp and a small parking bay.
      add('metal', [x - 3.55, 1.5, z - 3.55], [.065, 2.75, .065]);
      add('metal', [x - 3.25, 2.87, z - 3.55], [.66, .07, .1]);
      add('lights', [x - 2.96, 2.83, z - 3.55], [.27, .04, .16]);
      add('roads', [x + .65, .185, z - 3.35], [3, .012, 1.2], vary('#646d6a', x, z, .04));
      for (let i = 0; i < 4; i++) add('paint', [x - .75 + i * .9, .2, z - 3.35], [.03, .012, 1.05]);
      if (!active) {
        if (x === 0 && z === minZ) {
          // A single detailed green-awning cafe sits amongst the instanced background blocks.
          bench(x - 2, z + 3.4);
        } else if (index % 4 === 0) {
          add('green', [x, .2, z - .1], [5.6, .08, 5.5], vary('#8fb06a', x, z, .06));
          add('paving', [x, .25, z], [1.2, .04, 5.4], '#ddd2b9');
          for (const dx of [-1.6, 1.6]) { tree(x + dx, z - 1.1, 1.2); tree(x + dx, z + 1.6, .9); }
          tree(x + .1, z - 2.4, .7);
          bench(x + 1.8, z + .2); bench(x - 1.8, z + .2);
        } else {
          const height = 1.8 + (Math.abs(index) % 3) * .62;
          const width = index % 2 ? 4.1 : 4.8;
          const wall = vary(WALLS[Math.abs(index * 7 + Math.round(z)) % WALLS.length], x, z, .05);
          add('ao', [x, .19, z], [width + 2.4, 1, 5.9], '#ffffff');
          add('walls', [x, height / 2 + .2, z], [width, height, 3.5], wall);
          add('roofs', [x, height + .28, z], [width + .2, .15, 3.7], vary(ROOFS[Math.abs(index) % ROOFS.length], x, z, .05));
          add('roofs', [x + .8, height + .52, z + .7], [.75, .4, .75], '#c9ccc3');
          for (let w = -1; w <= 1; w++) for (let floor = 0; floor < Math.floor(height / 1.2); floor++) {
            add('windows', [x + w * 1.2, .95 + floor * 1.15, z + 1.76], [.72, .67, .035], vary('#36555e', x + w, z + floor, .08));
            add('paving', [x + w * 1.2, .57 + floor * 1.15, z + 1.8], [.8, .065, .1], '#efe9dc');
          }
          add('paving', [x - .8, 1.8, z + 2], [1.35, .1, .6], '#efe9dc');
          bench(x - 2, z + 2.8);
          car(x + .65, z - 3.35, ['#a8b6b3', '#cdbb9c', '#7f8f99', '#b36b55'][Math.abs(index) % 4]);
        }
      } else { bench(x - 2, z + 3.4); if (index % 2) car(x + .6, z - 3.35, '#e4dbc4'); }
    }
    // Connected street grid extends beyond the focal blocks, instead of ending at a plinth.
    const roadMinX = minX - 5, roadMaxX = maxX + 5, roadMinZ = minZ - 5.5, roadMaxZ = maxZ + 5.5;
    for (let x = roadMinX; x <= roadMaxX; x += 10) {
      add('roads', [x, .02, (roadMinZ + roadMaxZ) / 2], [2.4, .035, roadMaxZ - roadMinZ + 18], vary('#5d6563', x, 0, .03));
      for (let z = roadMinZ - 7; z <= roadMaxZ + 7; z += 1.4) {
        if (Math.abs(((z - roadMinZ + 110) % 11)) > 1.8 && Math.abs(((z - roadMinZ + 110) % 11)) < 9.2) add('paint', [x, .046, z], [.045, .01, .55]);
      }
    }
    for (let z = roadMinZ; z <= roadMaxZ; z += 11) {
      add('roads', [(roadMinX + roadMaxX) / 2, .021, z], [roadMaxX - roadMinX + 18, .035, 2.4], vary('#5d6563', 0, z, .03));
      for (let x = roadMinX - 7; x <= roadMaxX + 7; x += 1.4) if (((x - roadMinX + 100) % 10) > 1.7 && ((x - roadMinX + 100) % 10) < 8.3) add('paint', [x, .048, z], [.55, .01, .045]);
      for (let x = roadMinX; x <= roadMaxX; x += 10) for (let i = -3; i <= 3; i++) {
        for (const side of [-1, 1]) {
          add('paint', [x + i * .28, .052, z + side * 1.65], [.14, .01, .65]);
          add('paint', [x + side * 1.65, .052, z + i * .28], [.65, .01, .14]);
        }
      }
    }
    return b;
  }, [positions, landmarks]);
  return <group>
    <mesh rotation={[-Math.PI / 2, 0, 0]} receiveShadow><planeGeometry args={[180, 180]} /><meshStandardMaterial color="#9fb184" roughness={1} /></mesh>
    <Batch items={batches.curbs} surface="concrete" color="#b9b4a6" /><Batch items={batches.paving} surface="concrete" color="#ebe6d8" />
    <Batch items={batches.roads} color="#5d6563" shadow={false} surface="asphalt" />
    <Batch items={batches.paint} color="#f4f0e2" shadow={false} /><Batch items={batches.green} color="#8fb06a" surface="grass" />
    <Batch items={batches.ao} color="#ffffff" shape="ground" shadow={false} surface="ao" order={1} />
    <Batch items={batches.walls} surface="concrete" color="#d8cfbd" /><Batch items={batches.roofs} surface="roof" color="#56615f" />
    <Batch items={batches.windows} surface="glass" color="#36555e" /><Batch items={batches.timber} color="#8a6a44" />
    <Batch items={batches.metal} color="#3f4a45" /><Batch items={batches.lights} color="#fff2c6" />
    <Batch items={batches.trunks} color="#6f5a43" shape="cylinder" /><Batch items={batches.foliage} color="#6a8f45" shape="crown" surface="foliage" />
    <Batch items={batches.conifers} color="#3d6a47" shape="cone" surface="foliage" />
    <Batch items={batches.cars} color="#c5cdbb" surface="paint" /><Batch items={batches.tires} color="#2e3532" shape="cylinder" />
  </group>;
}
