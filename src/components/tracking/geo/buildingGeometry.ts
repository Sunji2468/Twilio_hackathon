import { BufferGeometry, Float32BufferAttribute, MeshStandardMaterial, ShapeUtils, Vector2 } from 'three';
import type { BuildingSpec } from '../../../geographic/facade';
import type { XY } from '../../../geographic/types';
import { roofMaterial, wallMaterial } from './facadeTextures';
import { surfaceMaterials } from '../architecturalMaterials';

/**
 * Walls, parapets, copings and roofs for every building, merged into one geometry per material.
 * Scene axes: x = east, y = up, z = -north. UVs are in metres so textures keep real scale.
 */
type V3 = [number, number, number];
interface Bucket { material: MeshStandardMaterial; pos: number[]; nor: number[]; uv: number[] }
export interface MeshBucket { key: string; material: MeshStandardMaterial; geometry: BufferGeometry }

const toScene = ([x, y]: XY, h: number): V3 => [x, h, -y];
const trimMaterials = new Map<string, MeshStandardMaterial>();
function trimMaterial(color: string) {
  let m = trimMaterials.get(color);
  if (!m) { m = surfaceMaterials.concrete.clone(); m.color.set(color); trimMaterials.set(color, m); }
  return m;
}

class Builder {
  buckets = new Map<string, Bucket>();
  bucket(key: string, material: MeshStandardMaterial) {
    let b = this.buckets.get(key); if (!b) { b = { material, pos: [], nor: [], uv: [] }; this.buckets.set(key, b); } return b;
  }
  /** Adds a triangle, flipping the winding if needed so the face points along `n`. */
  tri(b: Bucket, p: [V3, V3, V3], n: V3, uv: [[number, number], [number, number], [number, number]]) {
    const [a, c1, c2] = p;
    const ux = c1[0] - a[0], uy = c1[1] - a[1], uz = c1[2] - a[2], vx = c2[0] - a[0], vy = c2[1] - a[1], vz = c2[2] - a[2];
    const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
    const order = cx * n[0] + cy * n[1] + cz * n[2] >= 0 ? [0, 1, 2] : [0, 2, 1];
    for (const i of order) { b.pos.push(...p[i]); b.nor.push(...n); b.uv.push(...uv[i]); }
  }
  quad(b: Bucket, p: [V3, V3, V3, V3], n: V3, uv: [[number, number], [number, number], [number, number], [number, number]]) {
    this.tri(b, [p[0], p[1], p[2]], n, [uv[0], uv[1], uv[2]]); this.tri(b, [p[0], p[2], p[3]], n, [uv[0], uv[2], uv[3]]);
  }
  /** Flat horizontal polygon (ring in XY) at height h, facing up or down. */
  cap(b: Bucket, ring: XY[], h: number, up = true, uvScale = 1 / 3) {
    const tris = ShapeUtils.triangulateShape(ring.map(([x, y]) => new Vector2(x, y)), []);
    for (const [i, j, k] of tris) {
      const pts = [ring[i], ring[j], ring[k]];
      this.tri(b, pts.map((p) => toScene(p, h)) as [V3, V3, V3], [0, up ? 1 : -1, 0], pts.map(([x, y]) => [x * uvScale, y * uvScale]) as [[number, number], [number, number], [number, number]]);
    }
  }
  result(): MeshBucket[] {
    return [...this.buckets.entries()].map(([key, b]) => {
      const g = new BufferGeometry();
      g.setAttribute('position', new Float32BufferAttribute(b.pos, 3)); g.setAttribute('normal', new Float32BufferAttribute(b.nor, 3)); g.setAttribute('uv', new Float32BufferAttribute(b.uv, 2));
      g.computeBoundingSphere(); return { key, material: b.material, geometry: g };
    });
  }
}

/** Minimum-area bounding rectangle, tried along each footprint edge direction. */
export function orientedRect(ring: XY[]) {
  let best = { area: Infinity, angle: 0, cx: 0, cy: 0, long: 0, short: 0, alongLong: true };
  for (let i = 0; i < ring.length; i++) {
    const [ax, ay] = ring[i], [bx, by] = ring[(i + 1) % ring.length], angle = Math.atan2(by - ay, bx - ax);
    const c = Math.cos(angle), s = Math.sin(angle);
    const us = ring.map(([x, y]) => x * c + y * s), vs = ring.map(([x, y]) => -x * s + y * c);
    const w = Math.max(...us) - Math.min(...us), h = Math.max(...vs) - Math.min(...vs);
    if (w * h < best.area) {
      const mu = (Math.max(...us) + Math.min(...us)) / 2, mv = (Math.max(...vs) + Math.min(...vs)) / 2;
      best = { area: w * h, angle: w >= h ? angle : angle + Math.PI / 2, cx: mu * c - mv * s, cy: mu * s + mv * c, long: Math.max(w, h), short: Math.min(w, h), alongLong: true };
    }
  }
  return best;
}

function pitchedRoof(bd: Builder, s: BuildingSpec) {
  const r = orientedRect(s.ring), overhang = 0.45;
  const L = r.long / 2 + overhang, W = r.short / 2 + overhang, c = Math.cos(r.angle), sn = Math.sin(r.angle);
  const P = (u: number, v: number, h: number): V3 => toScene([r.cx + u * c - v * sn, r.cy + u * sn + v * c], h);
  const eave = s.height, ridge = s.height + s.roofRise;
  const roof = bd.bucket(`roof|${s.roof}|p`, roofMaterial(s.roof, true));
  const slope = (nu: number, nv: number, ny: number): V3 => {
    const x = nu * c - nv * sn, y = nu * sn + nv * c, l = Math.hypot(x, ny, y); return [x / l, ny / l, -y / l];
  };
  if (s.roofShape === 'hipped' && L > W) {
    const ridgeHalf = L - W;
    bd.quad(roof, [P(-L, -W, eave), P(L, -W, eave), P(ridgeHalf, 0, ridge), P(-ridgeHalf, 0, ridge)], slope(0, -s.roofRise, W), [[0, 0], [2 * L / 3, 0], [(L + ridgeHalf) / 3, W / 2.4], [(L - ridgeHalf) / 3, W / 2.4]]);
    bd.quad(roof, [P(L, W, eave), P(-L, W, eave), P(-ridgeHalf, 0, ridge), P(ridgeHalf, 0, ridge)], slope(0, s.roofRise, W), [[0, 0], [2 * L / 3, 0], [(L + ridgeHalf) / 3, W / 2.4], [(L - ridgeHalf) / 3, W / 2.4]]);
    bd.tri(roof, [P(L, -W, eave), P(L, W, eave), P(ridgeHalf, 0, ridge)], slope(s.roofRise, 0, W), [[0, 0], [2 * W / 3, 0], [W / 3, W / 2.4]]);
    bd.tri(roof, [P(-L, W, eave), P(-L, -W, eave), P(-ridgeHalf, 0, ridge)], slope(-s.roofRise, 0, W), [[0, 0], [2 * W / 3, 0], [W / 3, W / 2.4]]);
  } else {
    // Gable: two slopes along the long axis; gable-end triangles use the wall material.
    bd.quad(roof, [P(-L, -W, eave), P(L, -W, eave), P(L, 0, ridge), P(-L, 0, ridge)], slope(0, -s.roofRise, W), [[0, 0], [2 * L / 3, 0], [2 * L / 3, W / 2.4], [0, W / 2.4]]);
    bd.quad(roof, [P(L, W, eave), P(-L, W, eave), P(-L, 0, ridge), P(L, 0, ridge)], slope(0, s.roofRise, W), [[0, 0], [2 * L / 3, 0], [2 * L / 3, W / 2.4], [0, W / 2.4]]);
    const wall = bd.bucket(`wall|${s.archetype}|${s.wall}`, wallMaterial(s.archetype, s.wall));
    const gw = W - overhang;
    for (const sign of [1, -1]) {
      const u = sign * (L - overhang);
      bd.tri(wall, [P(u, -gw, eave), P(u, gw, eave), P(u, 0, ridge - s.roofRise * overhang / W)], slope(sign, 0, 0), [[0, eave], [2 * gw, eave], [gw, ridge]]);
    }
  }
  // Soffit closes the overhang from below.
  const soffit = bd.bucket(`trim|${s.trim}`, trimMaterial(s.trim));
  bd.quad(soffit, [P(-L, -W, eave - .02), P(L, -W, eave - .02), P(L, W, eave - .02), P(-L, W, eave - .02)], [0, -1, 0], [[0, 0], [1, 0], [1, 1], [0, 1]]);
}

export function buildBuildingMeshes(specs: BuildingSpec[]): MeshBucket[] {
  const bd = new Builder();
  for (const s of specs) {
    const wall = bd.bucket(`wall|${s.archetype}|${s.wall}`, wallMaterial(s.archetype, s.wall));
    let u = 0;
    for (const e of s.edges) {
      const n: V3 = [e.normal[0], 0, -e.normal[1]];
      bd.quad(wall, [toScene(e.a, 0), toScene(e.b, 0), toScene(e.b, s.height), toScene(e.a, s.height)], n, [[u, 0], [u + e.length, 0], [u + e.length, s.height], [u, s.height]]);
      if (s.parapet > 0) {
        // Inner parapet face, 0.25 m thick, seen from above.
        const t = 0.25, ia: XY = [e.a[0] - e.normal[0] * t, e.a[1] - e.normal[1] * t], ib: XY = [e.b[0] - e.normal[0] * t, e.b[1] - e.normal[1] * t];
        const deck = s.height - s.parapet;
        bd.quad(wall, [toScene(ib, deck), toScene(ia, deck), toScene(ia, s.height), toScene(ib, s.height)], [-n[0], 0, -n[2]], [[u + e.length, deck], [u, deck], [u, s.height], [u + e.length, s.height]]);
        const coping = bd.bucket(`trim|${s.trim}`, trimMaterial(s.archetype === 'concrete' ? '#3a3e3c' : s.trim));
        bd.quad(coping, [toScene([e.a[0] + e.normal[0] * .06, e.a[1] + e.normal[1] * .06], s.height + .08), toScene([e.b[0] + e.normal[0] * .06, e.b[1] + e.normal[1] * .06], s.height + .08), toScene(ib, s.height + .08), toScene(ia, s.height + .08)], [0, 1, 0], [[0, 0], [1, 0], [1, 1], [0, 1]]);
        bd.quad(coping, [toScene([e.a[0] + e.normal[0] * .06, e.a[1] + e.normal[1] * .06], s.height - .1), toScene([e.b[0] + e.normal[0] * .06, e.b[1] + e.normal[1] * .06], s.height - .1), toScene([e.b[0] + e.normal[0] * .06, e.b[1] + e.normal[1] * .06], s.height + .08), toScene([e.a[0] + e.normal[0] * .06, e.a[1] + e.normal[1] * .06], s.height + .08)], n, [[0, 0], [1, 0], [1, 1], [0, 1]]);
      }
      u += e.length;
    }
    if (s.roofShape === 'flat') bd.cap(bd.bucket(`roof|${s.roof}|f`, roofMaterial(s.roof, false)), s.ring, s.height - s.parapet + .01);
    else pitchedRoof(bd, s);
  }
  return bd.result();
}
