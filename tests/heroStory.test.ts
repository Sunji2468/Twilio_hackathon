import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ACCEPTED_MEALS, BOX_COUNT, BOX_VAN, ROUTES, TOTAL_MEALS, parkingSpot, polyLength, routeSample } from '../src/components/hero/heroLayout';
import { CAMERA_FOV, RESCUED_CAPTION, STAGES, STORY_DURATION, TIMES, cameraPose, captionAt, mealsAccepted, mealsRescued, stageAt, storyState } from '../src/components/hero/storyTimeline';
import { StoryClock } from '../src/components/hero/storyClock';

const grid = (step = 0.05) => Array.from({ length: Math.round(STORY_DURATION / step) + 1 }, (_, i) => +(i * step).toFixed(3));

describe('story timeline', () => {
  it('runs about 19 seconds in five contiguous stages', () => {
    expect(STORY_DURATION).toBeGreaterThanOrEqual(15); expect(STORY_DURATION).toBeLessThanOrEqual(20);
    expect(STAGES).toHaveLength(5);
    STAGES.forEach((s, i) => {
      expect(s.start).toBe(i === 0 ? 0 : STAGES[i - 1].end);
      expect(s.inspectAt).toBeGreaterThan(s.start); expect(s.inspectAt).toBeLessThanOrEqual(s.end);
    });
    expect(STAGES.at(-1)!.end).toBe(STORY_DURATION);
    expect(stageAt(0).id).toBe(1); expect(stageAt(STORY_DURATION).id).toBe(5);
  });
  it('shows an illustrative scenario time per stage, starting at 11:42 PM and only moving forward', () => {
    expect(STAGES.map((s) => s.clock)).toEqual(['11:42 PM', '11:44 PM', '11:47 PM', '11:52 PM', '12:04 AM']);
    const minutes = STAGES.map((s) => { const [, h, m, ap] = /(\d+):(\d+) (AM|PM)/.exec(s.clock)!; return ((Number(h) % 12) + (ap === 'PM' ? 12 : 0)) * 60 + Number(m) + (ap === 'AM' ? 1440 : 0); });
    minutes.forEach((m, i) => i && expect(m).toBeGreaterThan(minutes[i - 1]));
  });
  it('each stage is fully shown at its inspection time', () => {
    const at = (i: number) => storyState(STAGES[i].inspectAt);
    expect(at(0).windows.restaurant).toBe(1); expect(at(0).ring).toBe(0); expect(at(0).accept).toEqual([0, 0]);
    expect(at(1).ring).toBeGreaterThan(0.9); expect(at(1).signal).toEqual([1, 1]); expect(at(1).accept).toEqual([0, 0]);
    expect(at(2).accept).toEqual([1, 1]); expect(at(2).route).toEqual([0, 0]);
    expect(at(3).route).toEqual([1, 1]); expect(at(3).van[0]).toBeGreaterThan(0.1); expect(at(3).van[0]).toBeLessThan(0.99);
    expect(at(4).rescued).toBe(1);
  });
  it('shows the two acceptances (25 then 20 meals) before any route or van', () => {
    expect(ACCEPTED_MEALS).toEqual([25, 20]); expect(TOTAL_MEALS).toBe(45);
    expect(TIMES.accept[0][1]).toBeLessThanOrEqual(TIMES.accept[1][0] + 0.7); // first answers before the second
    expect(TIMES.accept[0][0]).toBeLessThan(TIMES.accept[1][0]);
    expect(Math.max(TIMES.accept[0][1], TIMES.accept[1][1])).toBeLessThanOrEqual(TIMES.route[0][0]);
    expect(storyState(8.0).accept[1]).toBe(0); expect(mealsAccepted(storyState(8.5))).toBe(25); expect(mealsAccepted(storyState(9.9))).toBe(45);
  });
  it('orders the story: call, accept, routes, vans, arrival, loading, handover, then the result', () => {
    expect(TIMES.ring.on[0]).toBeGreaterThanOrEqual(STAGES[1].start - 0.01);
    expect(TIMES.signal[0][0]).toBeGreaterThan(TIMES.ring.on[0]);
    expect(TIMES.accept[0][0]).toBeGreaterThanOrEqual(STAGES[2].start);
    expect(TIMES.route[0][0]).toBeGreaterThanOrEqual(STAGES[3].start);
    expect(TIMES.van[0][0]).toBeGreaterThan(TIMES.route[0][0]);
    expect(Math.max(TIMES.van[0][1], TIMES.van[1][1])).toBeLessThanOrEqual(TIMES.load.start);
    expect(TIMES.done[0][0]).toBeGreaterThan(TIMES.load.start);
    expect(TIMES.rescued[0]).toBeGreaterThanOrEqual(TIMES.done[1][1]);
    expect(TIMES.rescued[1]).toBeLessThanOrEqual(STORY_DURATION);
  });
  it('never claims "45 meals rescued" before both handovers are complete', () => {
    for (const t of grid()) {
      const s = storyState(t);
      if (t < TIMES.done[1][1]) { expect(s.rescued, `t=${t}`).toBe(0); expect(mealsRescued(s)).toBe(0); expect(captionAt(t)).not.toBe(RESCUED_CAPTION); }
      if (s.rescued > 0) expect(Math.min(s.done[0], s.done[1])).toBeGreaterThan(0);
    }
    expect(mealsRescued(storyState(STORY_DURATION))).toBe(45); expect(captionAt(STORY_DURATION)).toBe(RESCUED_CAPTION);
  });
  it('only moves forward: nothing un-happens as time advances', () => {
    let prev = storyState(0);
    for (const t of grid().slice(1)) {
      const s = storyState(t);
      for (const k of ['route', 'van', 'accept', 'signal', 'done'] as const) for (let i = 0; i < 2; i++) expect(s[k][i], `${k}[${i}] at ${t}`).toBeGreaterThanOrEqual(prev[k][i] - 1e-9);
      s.box.forEach((b, i) => expect(b).toBeGreaterThanOrEqual(prev.box[i] - 1e-9));
      expect(s.rescued).toBeGreaterThanOrEqual(prev.rescued - 1e-9);
      prev = s;
    }
  });
  it('boxes stay in the stack until the vans have arrived, and split 5/4 (25 and 20 meals at five meals a box)', () => {
    expect(storyState(TIMES.load.start).box.every((b) => b === 0)).toBe(true);
    expect(storyState(STORY_DURATION).box.every((b) => b === 1)).toBe(true);
    expect(BOX_COUNT).toBe(9);
    const perVan = [0, 1].map((v) => BOX_VAN.filter((x) => x === v).length * 5);
    expect(perVan).toEqual([...ACCEPTED_MEALS]);
    expect(storyState(14.8).vanVisible).toEqual([true, true]);
  });
  it('vans leave their organization and end at a curb space on the restaurant street', () => {
    for (const i of [0, 1]) {
      expect(routeSample(ROUTES[i], 0).point).toEqual(ROUTES[i][0]);
      const end = parkingSpot(i).point;
      expect(end[2]).toBe(11); expect(Math.abs(end[0])).toBeGreaterThan(2.5); expect(Math.abs(end[0])).toBeLessThan(4);
      expect(polyLength(ROUTES[i])).toBeGreaterThan(15);
    }
    expect(Math.sign(ROUTES[0][0][0])).not.toBe(Math.sign(ROUTES[1][0][0]));
    // The two parked vans (about 3 units long once scaled) must not overlap each other.
    expect(Math.abs(parkingSpot(0).point[0] - parkingSpot(1).point[0])).toBeGreaterThan(4.5);
  });
});

describe('camera', () => {
  it('is smooth, finite and framed for both desktop and phone aspect ratios', () => {
    for (const aspect of [1.7, 1.2, 0.95, 0.7]) {
      let prev = cameraPose(0, aspect), maxStep = 0;
      for (const t of grid(0.05).slice(1)) {
        const c = cameraPose(t, aspect);
        [...c.position, ...c.target].forEach((n) => expect(Number.isFinite(n)).toBe(true));
        maxStep = Math.max(maxStep, Math.hypot(c.position[0] - prev.position[0], c.position[1] - prev.position[1], c.position[2] - prev.position[2]));
        prev = c;
      }
      expect(maxStep, `aspect ${aspect}`).toBeLessThan(2.4); // no jump cuts between 50 ms steps
    }
    expect(cameraPose(3, 1.5).fov).toBe(CAMERA_FOV);
  });
  it('does not spin the city: the viewing azimuth changes by only a few degrees', () => {
    for (const aspect of [1.6, 0.9]) {
      const az = grid(0.1).map((t) => { const c = cameraPose(t, aspect); return (Math.atan2(c.position[0] - c.target[0], c.position[2] - c.target[2]) * 180) / Math.PI; });
      expect(Math.max(...az) - Math.min(...az)).toBeLessThan(12);
    }
  });
  it('starts close on the restaurant, widens as organizations answer, and ends on the whole scene', () => {
    const d = (t: number, a = 1.6) => { const c = cameraPose(t, a); return Math.hypot(c.position[0] - c.target[0], c.position[1] - c.target[1], c.position[2] - c.target[2]); };
    expect(d(0)).toBeLessThan(d(7.0) * 0.6);
    expect(d(STORY_DURATION)).toBeGreaterThan(d(0) * 1.8);
    expect(cameraPose(0, 1.6).target[2]).toBeGreaterThan(5);  // on the restaurant (z = 5.5)
  });
  it('keeps both organizations in frame on a phone-shaped canvas during the wide shots', () => {
    const aspect = 0.95, tan = Math.tan((CAMERA_FOV * Math.PI) / 360);
    for (const t of [7.0, 9.9, STORY_DURATION]) {
      const c = cameraPose(t, aspect), dist = Math.hypot(c.position[0] - c.target[0], c.position[1] - c.target[1], c.position[2] - c.target[2]);
      expect(dist * tan * aspect, `half-width visible at ${t}`).toBeGreaterThanOrEqual(13.5); // organizations sit at x = ±10, about ±3.5 wide
    }
  });
});

describe('story clock', () => {
  it('only advances while playing, clamps long gaps, and stops at the end', () => {
    const c = new StoryClock(); c.tick(1); expect(c.t).toBe(0);
    c.play(); c.tick(0.016); expect(c.t).toBeCloseTo(0.016, 5);
    c.tick(30); expect(c.t).toBeLessThanOrEqual(0.3); // a background-tab gap does not skip the story
    c.seek(STORY_DURATION - 0.05); c.tick(0.1); expect(c.ended).toBe(true); expect(c.playing).toBe(false);
  });
  it('inspects a stage by jumping to it and pausing, and replays from the start', () => {
    const c = new StoryClock(); c.play();
    c.inspect(3); expect(c.playing).toBe(false); expect(c.t).toBe(STAGES[3].inspectAt); expect(c.stageIndex).toBe(3);
    c.play(); expect(c.playing).toBe(true); c.replay(); expect(c.t).toBe(0); expect(c.playing).toBe(true);
    c.seek(STORY_DURATION); c.pause(); c.play(); expect(c.t).toBe(0); // playing a finished story restarts it
  });
  it('notifies subscribers and lets them unsubscribe', () => {
    const c = new StoryClock(); let n = 0; const off = c.subscribe(() => n++);
    c.seek(2); c.play(); c.tick(0.05); expect(n).toBe(3); off(); c.tick(0.05); expect(n).toBe(3);
  });
});

describe('isolation from the live application', () => {
  const dir = path.resolve('src/components/hero');
  const files = fs.readdirSync(dir).filter((f) => /\.tsx?$/.test(f));
  it('has no network, API, session, geolocation or Google Maps code', () => {
    expect(files.length).toBeGreaterThanOrEqual(6);
    for (const f of files) {
      const code = fs.readFileSync(path.join(dir, f), 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
      for (const bad of [/\bfetch\s*\(/, /\bEventSource\b/, /lib\/api/, /context\/Session/, /useApi\b/, /navigator\.geolocation/, /@googlemaps|google\.maps|maps\.googleapis|loadMaps3d|photoreal\//, /\/api\//, /XMLHttpRequest|WebSocket/])
        expect(code, `${f} must not match ${bad}`).not.toMatch(bad);
    }
  });
});
