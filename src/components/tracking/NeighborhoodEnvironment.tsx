import { useMemo } from 'react';
import type { Position } from './neighborhood';
import { addBench, addCar, addTree, Batch, sceneryBatches, vary, type Add } from './sceneryKit';

const WALLS = ['#e2d3b8', '#cfd6c3', '#d8c1a2', '#c9c3b6', '#bd9076', '#e6ddca'];
const ROOFS = ['#56615f', '#6b625a', '#4c5856', '#7a6e60'];
export default function NeighborhoodEnvironment({ positions, landmarks = [] }: { positions: Position[]; landmarks?: Position[] }) {
  const batches = useMemo(() => {
    const b = sceneryBatches();
    const add: Add = (key, p, s, color, r) => b[key].push({ p, s, color, r });
    const minX = Math.min(...positions.map(p => p[0])) - 10, maxX = Math.max(...positions.map(p => p[0])) + 10;
    const minZ = Math.min(...positions.map(p => p[2])) - 11, maxZ = Math.max(...positions.map(p => p[2])) + 11;
    const occupied = new Set(positions.map(p => `${p[0]},${p[2]}`));
    // Soft occlusion pools under every architectural model (GLB footprints ≈ 5.2 × 4.2).
    for (const [x, , z] of [...positions, ...landmarks]) add('ao', [x, .19, z], [8.2, 1, 6.8], '#ffffff');
    const tree = (x: number, z: number, scale = 1) => addTree(add, x, z, scale);
    const bench = (x: number, z: number) => addBench(add, x, z);
    const car = (x: number, z: number, color: string) => addCar(add, x, z, color);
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
