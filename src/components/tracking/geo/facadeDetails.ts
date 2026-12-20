import { Euler, Quaternion, Vector3 } from 'three';
import { hash, type BuildingSpec, type EdgeSpec } from '../../../geographic/facade';
import type { Instance } from '../sceneryKit';
import type { surfaceMaterials } from '../architecturalMaterials';

/**
 * Illustrative facade details placed per bay. Generated procedurally from the deterministic spec;
 * they are not the buildings' verified real-world appearance.
 */
export type DetailKey = 'glass' | 'frame' | 'trim' | 'kick' | 'sign' | 'awning' | 'door' | 'hvac' | 'pilaster';
export const DETAIL_SURFACE: Record<DetailKey, keyof typeof surfaceMaterials> = {
  glass: 'glass', frame: 'paint', trim: 'concrete', kick: 'concrete', sign: 'paint', awning: 'canvas', door: 'paint', hvac: 'paint', pilaster: 'concrete',
};
export type DetailBatches = Record<DetailKey, Instance[]>;

// Mid-tone tints: the shared glass material is reflective, so very dark tints read as solid black.
const GLASS = ['#5d7f8a', '#6a8b94', '#557580', '#7896a0'];
const Y_AXIS = new Vector3(0, 1, 0), X_AXIS = new Vector3(1, 0, 0);
const qYaw = new Quaternion(), qPitch = new Quaternion(), euler = new Euler();
/** Euler (XYZ order, as used by Batch) for "yaw about world Y, then tilt about the wall's own axis". */
function yawPitch(yaw: number, pitch: number): [number, number, number] {
  qYaw.setFromAxisAngle(Y_AXIS, yaw); qPitch.setFromAxisAngle(X_AXIS, pitch);
  euler.setFromQuaternion(qYaw.multiply(qPitch), 'XYZ'); return [euler.x, euler.y, euler.z];
}

export function buildFacadeDetails(specs: BuildingSpec[]): DetailBatches {
  const out: DetailBatches = { glass: [], frame: [], trim: [], kick: [], sign: [], awning: [], door: [], hvac: [], pilaster: [] };
  for (const s of specs) {
    const brickish = s.archetype.startsWith('brick') || s.archetype === 'painted-brick';
    const signColor = hash(s.id, 'sign') < 0.5 ? s.frame : s.trim;
    s.edges.forEach((e, ei) => {
      if (!e.bays.length) return;
      const yaw = Math.atan2(e.b[1] - e.a[1], e.b[0] - e.a[0]);
      const dir = [(e.b[0] - e.a[0]) / e.length, (e.b[1] - e.a[1]) / e.length];
      /** Box centred at distance t along the edge, height y, pushed `out` metres off the wall. */
      const put = (key: DetailKey, t: number, y: number, off: number, w: number, h: number, d: number, color?: string, pitch = 0) => {
        const x = e.a[0] + dir[0] * t + e.normal[0] * off, z = e.a[1] + dir[1] * t + e.normal[1] * off;
        out[key].push({ p: [x, y, -z], s: [w, h, d], r: pitch ? yawPitch(yaw, pitch) : [0, yaw, 0], color });
      };
      const g = s.groundFloorHeight;
      // ---- Ground floor
      if (e.role === 'storefront') storefront(put, s, e, ei, g, signColor);
      else if (s.kind === 'residential') residentialFloor(put, s, e, 0, 2.9);
      // ---- Upper floors (and every residential floor above the ground)
      for (let f = 1; f < s.floors; f++) {
        const base = s.kind === 'residential' ? f * 2.9 : g + (f - 1) * s.upperFloorHeight;
        if (base + 2.2 > s.height - s.parapet) break;
        if (s.kind === 'residential') residentialFloor(put, s, e, base, 2.9, false);
        else for (const bay of e.bays) window_(put, s, bay.center, base + .95, Math.min(1.35, bay.width * .44), 1.65, brickish, hash(s.id, `g${ei}${f}`));
      }
      // Commercial walls that are not storefronts get a single service door on the longest rear edge.
      if (s.kind === 'commercial' && e.role === 'facade' && !e.street && ei === longestEdge(s)) {
        put('frame', e.length / 2, 1.1, .03, 1.2, 2.3, .08, s.frame); put('door', e.length / 2, 1.05, .07, 1.0, 2.1, .05, '#5b5f5c');
      }
    });
    for (const r of s.rooftop) {
      const deck = s.height - s.parapet;
      out.hvac.push({ p: [r.at[0], deck + r.h / 2, -r.at[1]], s: [r.w, r.h, r.d], color: '#c3c6bf' });
      out.hvac.push({ p: [r.at[0], deck + r.h + .04, -r.at[1]], s: [r.w * .55, .08, r.d * .55], color: '#5b605d' });
    }
  }
  return out;
}

type Put = (key: DetailKey, t: number, y: number, off: number, w: number, h: number, d: number, color?: string, pitch?: number) => void;
const longestEdgeCache = new WeakMap<BuildingSpec, number>();
function longestEdge(s: BuildingSpec) {
  let i = longestEdgeCache.get(s);
  if (i === undefined) {
    i = -1; let best = 0;
    s.edges.forEach((e, k) => { if (e.role === 'facade' && !e.street && e.length > best) { best = e.length; i = k; } });
    longestEdgeCache.set(s, i!);
  }
  return i!;
}

function window_(put: Put, s: BuildingSpec, t: number, sill: number, w: number, h: number, brickish: boolean, seed: number) {
  const cy = sill + h / 2;
  put('frame', t, cy, .02, w + .16, h + .16, .08, s.frame);
  put('glass', t, cy, .05, w, h, .04, GLASS[Math.floor(seed * GLASS.length)]);
  if (w > 1.05) put('frame', t, cy, .075, .06, h, .03, s.frame); // centre mullion on wider windows
  put('trim', t, sill - .05, .09, w + .34, .09, .2, s.trim);       // sill
  if (brickish) put('trim', t, sill + h + .2, .03, w + .34, .24, .08, s.trim); // stone lintel
}

function storefront(put: Put, s: BuildingSpec, e: EdgeSpec, ei: number, g: number, signColor: string) {
  const first = e.bays[0], last = e.bays[e.bays.length - 1];
  const span = last.center - first.center + last.width;
  const mid = (first.center + last.center) / 2;
  put('sign', mid, g - .55, .08, span - .1, .62, .14, signColor);                  // sign band (blank: no business names)
  put('trim', mid, g - .2, .12, span + .1, .1, .26, s.trim);                         // cornice over the sign band
  for (const bay of e.bays) {
    const w = bay.width;
    put('pilaster', bay.center - w / 2 + .14, (g - .9) / 2, .05, .28, g - .9, .14, s.wall);
    if (bay.door) {
      put('frame', bay.center, 1.4, .02, w - .3, 2.8, .1, s.frame);
      put('glass', bay.center + w * .22, 1.6, .05, w * .4 - .2, 2.3, .05, GLASS[0]);    // sidelight
      put('door', bay.center - w * .18, 1.2, .07, 1.05, 2.35, .06, s.frame);
      put('glass', bay.center - w * .18, 1.35, .1, .72, 1.75, .03, GLASS[1]);           // door glass
      put('glass', bay.center, 2.75, .05, w - .5, .55, .05, GLASS[2]);                 // transom
    } else {
      put('kick', bay.center, .3, .06, w - .36, .6, .16, s.archetype === 'concrete' ? '#3d403f' : s.trim);
      put('frame', bay.center, 1.85, .02, w - .3, 2.62, .1, s.frame);
      put('glass', bay.center, 1.82, .06, w - .48, 2.42, .05, GLASS[Math.floor(hash(s.id, `sf${ei}${bay.center}`) * GLASS.length)]);
      put('frame', bay.center, 2.55, .1, w - .48, .07, .04, s.frame);                    // transom bar
    }
    if (s.awnings) put('awning', bay.center, g - 1.25, .72, w - .2, .07, 1.45, s.awning, .38);
  }
}

function residentialFloor(put: Put, s: BuildingSpec, e: EdgeSpec, base: number, floorH: number, ground = true) {
  for (const bay of e.bays) {
    if (ground && bay.door && e.street) {
      put('frame', bay.center, base + 1.15, .03, 1.15, 2.3, .08, s.trim);
      put('door', bay.center, base + 1.1, .07, .95, 2.15, .05, s.frame === s.trim ? '#5a3b2e' : s.frame);
      put('trim', bay.center, base + .08, .4, 1.8, .16, .9, '#b9b4a8');                 // step
      continue;
    }
    window_(put, s, bay.center, base + .9, Math.min(1.05, bay.width * .38), 1.35, false, hash(s.id, `r${base}${bay.center}`));
  }
  void floorH;
}
