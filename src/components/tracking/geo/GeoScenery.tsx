import { useMemo } from 'react';
import type { ScenePlan } from '../../../geographic/scenePlan';
import { hash } from '../../../geographic/facade';
import { parkingStalls } from './streetGeometry';
import { LEVEL } from './streetGeometry';
import { addBench, addCar, addTree, Batch, sceneryBatches, type Add } from '../sceneryKit';
import type { Position } from '../neighborhood';

/** Neighborhood scenery is authored in miniature units; these factors convert it to metres. */
const TREE_SCALE = 3.6, CAR_SCALE = 2.5, BENCH_SCALE = 1.25;
const CAR_COLORS = ['#a8b6b3', '#cdbb9c', '#7f8f99', '#b36b55', '#3e4a52', '#d8d6cf', '#6b2f2f', '#2f3d4a'];

/** Wraps `add` so a builder authored at the origin is scaled, rotated about Y, and placed. */
function placed(add: Add, x: number, y: number, z: number, k: number, yaw: number): Add {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  return (key, p, size, color, r) => {
    const lx = p[0] * k, lz = p[2] * k;
    add(key, [x + lx * c + lz * s, y + p[1] * k, z - lx * s + lz * c], [size[0] * k, size[1] * k, size[2] * k], color, [r?.[0] ?? 0, (r?.[1] ?? 0) + yaw, r?.[2] ?? 0]);
  };
}

export default function GeoScenery({ plan }: { plan: ScenePlan }) {
  const b = useMemo(() => {
    const b = sceneryBatches();
    const add: Add = (key, p, s, color, r) => b[key].push({ p, s, color, r });
    // Trees stand at real OSM positions; species and size are illustrative (hash of position).
    for (const t of plan.trees) addTree((key, p, s, color, r) => add(key, [p[0], p[1] + LEVEL.sidewalk, p[2]], s, color, r), t.at[0], -t.at[1], TREE_SCALE * (.85 + hash(t.id, 'size') * .35));
    for (const l of plan.lamps) {
      const [x, y] = l.at, z = -y;
      add('metal', [x, LEVEL.sidewalk + 3.6, z], [.16, 7.2, .16]);
      const ax = x + Math.cos(l.facing) * .9, az = z - Math.sin(l.facing) * .9;
      add('metal', [ax, LEVEL.sidewalk + 7.15, az], [1.8, .1, .12], undefined, [0, l.facing, 0]);
      add('lights', [x + Math.cos(l.facing) * 1.7, LEVEL.sidewalk + 7.08, z - Math.sin(l.facing) * 1.7], [.6, .12, .32], undefined, [0, l.facing, 0]);
    }
    for (const bench of plan.benches) addBench(placed(add, bench.at[0], LEVEL.sidewalk - .06, -bench.at[1], BENCH_SCALE, bench.yaw + Math.PI), 0, 0);
    // Illustrative parked cars in a deterministic subset of stalls.
    for (const { area, ring } of plan.areas) {
      if (area.kind !== 'parking') continue;
      parkingStalls(area.id, ring).forEach((stall, i) => {
        const yaw = Math.atan2(Math.cos(stall.yaw), -Math.sin(stall.yaw));
        addCar(placed(add, stall.at[0], LEVEL.parking - .1, -stall.at[1], CAR_SCALE, yaw), 0, 0, CAR_COLORS[Math.floor(hash(area.id, `colour${i}`) * CAR_COLORS.length)]);
      });
    }
    return b;
  }, [plan]);
  return <group>
    {/* The shared AO decal is omitted here: at metre scale its square edge shows; real sun shadows ground the trees. */}
    <Batch items={b.timber} color="#8a6a44" /><Batch items={b.metal} color="#3f4a45" /><Batch items={b.lights} color="#fff2c6" />
    <Batch items={b.trunks} color="#6f5a43" shape="cylinder" /><Batch items={b.foliage} color="#6a8f45" shape="crown" surface="foliage" />
    <Batch items={b.conifers} color="#3d6a47" shape="cone" surface="foliage" />
    <Batch items={b.cars} color="#c5cdbb" surface="paint" /><Batch items={b.windows} surface="glass" color="#36555e" /><Batch items={b.tires} color="#2e3532" shape="cylinder" />
  </group>;
}
export type { Position };
