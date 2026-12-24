import { ACCEPTED_MEALS, BOX_COUNT, BOX_VAN, ROUTES, TOTAL_MEALS, lerp3, routeSample, type V3 } from './heroLayout';
/**
 * The landing-page rescue story as a pure function of time. Nothing here touches the application: no donations,
 * reservations, calls, pickups or GPS. The scene and the SVG fallback both render whatever `storyState(t)` says.
 *
 * About 19 seconds, in five stages. "45 meals rescued" only becomes visible after both handovers are complete.
 */
export const STORY_DURATION = 19;
/** `clock` is the illustrative time shown in the scene's header. It is a storytelling aid, not a real time or an estimate. */
export interface Stage { id: 1 | 2 | 3 | 4 | 5; key: string; label: string; title: string; clock: string; start: number; end: number; inspectAt: number; caption: string }
export const STAGES: readonly Stage[] = [
  { id: 1, key: 'closing', label: 'Closing time', title: 'Closing time', clock: '11:42 PM', start: 0, end: 3.2, inspectAt: 2.8,
    caption: 'Closing time, 11:42 PM. Maple Street Kitchen has 45 meals left over, boxed and ready.' },
  { id: 2, key: 'call', label: 'The call', title: 'The kitchen calls RescueRelay', clock: '11:44 PM', start: 3.2, end: 7.0, inspectAt: 6.8,
    caption: 'The kitchen calls RescueRelay, which reaches out to nearby organizations.' },
  { id: 3, key: 'accept', label: 'Accepted', title: 'Two organizations accept', clock: '11:47 PM', start: 7.0, end: 10.2, inspectAt: 9.9,
    caption: 'Two organizations accept: 25 meals and 20 meals.' },
  { id: 4, key: 'pickup', label: 'Pickup', title: 'Vans head to the restaurant', clock: '11:52 PM', start: 10.2, end: 14.8, inspectAt: 13.0,
    caption: 'Pickup routes light up and a van leaves each organization for the restaurant.' },
  { id: 5, key: 'handover', label: 'Handover', title: 'Arrival and handover', clock: '12:04 AM', start: 14.8, end: STORY_DURATION, inspectAt: 18.9,
    caption: 'The vans arrive and the boxes are handed over.' },
];
export const RESCUED_CAPTION = 'Handover complete. 45 meals rescued.';
export const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
export const smooth = (x: number) => { const c = clamp01(x); return c * c * (3 - 2 * c); };
/** Fraction of [a, b] elapsed at time t, eased. */
const span = (t: number, a: number, b: number) => smooth((t - a) / (b - a));
const raw = (t: number, a: number, b: number) => clamp01((t - a) / (b - a));

/** Moments (seconds) at which each element starts and finishes. */
export const TIMES = {
  ring: { on: [3.4, 3.9] as const, off: [6.9, 7.7] as const },
  signal: [[3.9, 5.4], [4.4, 5.9]] as const,
  accept: [[7.4, 8.1], [8.6, 9.3]] as const,
  route: [[10.4, 11.7], [10.9, 12.2]] as const,
  van: [[11.2, 14.8], [11.8, 15.0]] as const,
  load: { start: 15.4, stagger: 0.14, duration: 0.75 },
  done: [[16.7, 17.0], [17.27, 17.55]] as const,
  rescued: [17.8, 18.4] as const,
};
export const stageAt = (t: number): Stage => STAGES.find((s) => t < s.end) ?? STAGES[STAGES.length - 1];
export const stageProgress = (t: number, s = stageAt(t)) => raw(t, s.start, s.end);

export interface StoryState {
  t: number; stage: Stage['id'];
  windows: { restaurant: number; recipients: [number, number] };
  ring: number; signal: [number, number]; accept: [number, number];
  route: [number, number]; van: [number, number]; vanVisible: [boolean, boolean];
  /** Per box: 0 = in the stack, 1 = loaded into its van. */
  box: number[]; done: [number, number]; rescued: number;
}
let last: StoryState | null = null;
/** Pure; the one-entry cache only saves repeated work when many labels ask in the same frame. */
export function storyState(t: number): StoryState {
  if (last && last.t === t) return last;
  const T = TIMES;
  const ring = span(t, ...T.ring.on) * (1 - span(t, ...T.ring.off));
  const accept: [number, number] = [span(t, ...T.accept[0]), span(t, ...T.accept[1])];
  const done: [number, number] = [span(t, ...T.done[0]), span(t, ...T.done[1])];
  const s: StoryState = {
    t, stage: stageAt(t).id,
    windows: { restaurant: 1, recipients: [0.35 + 0.5 * accept[0], 0.35 + 0.5 * accept[1]] },
    ring,
    signal: [raw(t, ...T.signal[0]), raw(t, ...T.signal[1])],
    accept,
    route: [span(t, ...T.route[0]), span(t, ...T.route[1])],
    van: [span(t, ...T.van[0]), span(t, ...T.van[1])],
    vanVisible: [t >= T.van[0][0] - 0.4, t >= T.van[1][0] - 0.4],
    box: Array.from({ length: BOX_COUNT }, (_, i) => span(t, T.load.start + i * T.load.stagger, T.load.start + i * T.load.stagger + T.load.duration)),
    done, rescued: Math.min(done[0], done[1]) * span(t, ...T.rescued),
  };
  last = s;
  return s;
}
/** Text for the live caption: it only claims the rescue once the scene shows it. */
export function captionAt(t: number): string {
  const s = storyState(t);
  if (s.rescued > 0.5) return RESCUED_CAPTION;
  return stageAt(t).caption;
}
export const mealsAccepted = (s: StoryState) => (s.accept[0] > 0.5 ? ACCEPTED_MEALS[0] : 0) + (s.accept[1] > 0.5 ? ACCEPTED_MEALS[1] : 0);
export const mealsRescued = (s: StoryState) => (s.rescued > 0.5 ? TOTAL_MEALS : 0);
/** Which van a box belongs to (re-exported so the scene and tests agree). */
export const boxVan = (i: number) => BOX_VAN[i];

// ---------------------------------------------------------------- camera
export const CAMERA_FOV = 26;
interface Key { t: number; target: V3; az: number; el: number; hw: number; hh: number }
/**
 * Camera keyframes. `hw`/`hh` are the half-width and half-height (world units) that must stay in view; the
 * distance is derived from the canvas aspect ratio, so every size keeps the same framing. Azimuth drifts by
 * only a few degrees across the whole story: the city never spins.
 */
const DESKTOP: Key[] = [
  { t: 0, target: [0.3, 2.4, 7.2], az: 17, el: 21, hw: 7.4, hh: 5.1 },
  { t: 3.2, target: [0.2, 2.4, 7.0], az: 18, el: 21, hw: 7.8, hh: 5.3 },
  { t: 5.8, target: [0, 2.2, 3.0], az: 20, el: 28, hw: 15.8, hh: 9.6 },
  { t: 7.0, target: [0, 2.4, 1.6], az: 20, el: 30, hw: 17.4, hh: 10.6 },
  { t: 10.2, target: [0, 2.4, 1.6], az: 21, el: 31, hw: 17.6, hh: 10.7 },
  { t: 11.6, target: [0, 1.4, 3.0], az: 24, el: 30, hw: 12.5, hh: 7.2 },
  { t: 14.2, target: [0, 1.4, 6.0], az: 22, el: 30, hw: 11, hh: 6.6 },
  { t: 15.8, target: [0, 2.4, 3.0], az: 16, el: 34, hw: 17.4, hh: 10.8 },
  { t: STORY_DURATION, target: [0, 2.4, 3.0], az: 15, el: 34, hw: 17.4, hh: 10.8 },
];
/** Taller canvases (phones): higher camera, tighter vertical framing, wide enough for both organizations. */
const MOBILE: Key[] = [
  { t: 0, target: [0.3, 2.6, 7.4], az: 16, el: 26, hw: 7.2, hh: 6.6 },
  { t: 3.2, target: [0.2, 2.6, 7.2], az: 17, el: 26, hw: 7.6, hh: 6.8 },
  { t: 5.8, target: [0, 2.0, 3.2], az: 20, el: 34, hw: 15.6, hh: 12.6 },
  { t: 7.0, target: [0, 1.9, 1.8], az: 20, el: 36, hw: 16.4, hh: 13.2 },
  { t: 10.2, target: [0, 1.9, 1.8], az: 21, el: 36, hw: 16.6, hh: 13.4 },
  { t: 11.6, target: [0, 1.6, 3.4], az: 24, el: 35, hw: 13.5, hh: 11.2 },
  { t: 14.2, target: [0, 1.6, 6.4], az: 22, el: 35, hw: 12.6, hh: 10.4 },
  { t: 15.8, target: [0, 1.9, 3.6], az: 16, el: 38, hw: 16.2, hh: 13.4 },
  { t: STORY_DURATION, target: [0, 1.9, 3.6], az: 15, el: 38, hw: 16.2, hh: 13.4 },
];
export const isCompact = (aspect: number) => aspect < 1.15;
function interpolate(keys: Key[], t: number): Omit<Key, 't'> {
  const c = Math.min(STORY_DURATION, Math.max(0, t));
  let i = 0;
  while (i < keys.length - 2 && c > keys[i + 1].t) i++;
  const a = keys[i], b = keys[i + 1], k = smooth((c - a.t) / (b.t - a.t));
  return { target: lerp3(a.target, b.target, k), az: a.az + (b.az - a.az) * k, el: a.el + (b.el - a.el) * k, hw: a.hw + (b.hw - a.hw) * k, hh: a.hh + (b.hh - a.hh) * k };
}
/** The first van to leave: the camera leans toward it while the routes light up, then lets go for the reveal. */
export function followWeight(t: number): number {
  return span(t, 10.8, 11.8) * (1 - span(t, 14.0, 15.2));
}
export function leadVanPoint(t: number): V3 {
  return routeSample(ROUTES[0], span(t, ...TIMES.van[0])).point;
}
export interface CameraPose { position: V3; target: V3; fov: number }
export function cameraPose(t: number, aspect: number): CameraPose {
  const k = interpolate(isCompact(aspect) ? MOBILE : DESKTOP, t);
  const w = followWeight(t) * 0.55;
  const target = w > 0 ? lerp3(k.target, [leadVanPoint(t)[0], 1.2, leadVanPoint(t)[2]], w) : k.target;
  const tan = Math.tan((CAMERA_FOV * Math.PI) / 360);
  const dist = Math.max(k.hh / tan, k.hw / (tan * Math.max(0.3, aspect)));
  const az = (k.az * Math.PI) / 180, el = (k.el * Math.PI) / 180;
  return {
    target,
    position: [target[0] + dist * Math.sin(az) * Math.cos(el), target[1] + dist * Math.sin(el), target[2] + dist * Math.cos(az) * Math.cos(el)],
    fov: CAMERA_FOV,
  };
}
