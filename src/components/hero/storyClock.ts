import { STAGES, STORY_DURATION, stageAt } from './storyTimeline';
/**
 * Playback position of the landing-page story. It advances only when something calls `tick`, so when the hero
 * is off-screen, the tab is hidden or the user paused, nothing runs and nothing renders.
 */
export class StoryClock {
  t: number;
  playing = false;
  private listeners = new Set<() => void>();
  constructor(start = 0) { this.t = start; }
  subscribe(fn: () => void) { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; }
  private emit() { this.listeners.forEach((fn) => fn()); }
  get ended() { return this.t >= STORY_DURATION; }
  /** Advance by dt seconds (large gaps, for example after a background tab, are clamped). */
  tick(dt: number) {
    if (!this.playing) return;
    this.t = Math.min(STORY_DURATION, this.t + Math.min(0.25, Math.max(0, dt)));
    if (this.ended) this.playing = false;
    this.emit();
  }
  seek(t: number) { this.t = Math.min(STORY_DURATION, Math.max(0, t)); this.emit(); }
  /** Jump to the point where a stage is fully visible, and stop there so it can be inspected. */
  inspect(stageIndex: number) {
    const i = Math.min(STAGES.length - 1, Math.max(0, stageIndex));
    this.playing = false; this.seek(STAGES[i].inspectAt);
  }
  play() { if (this.ended) this.t = 0; this.playing = true; this.emit(); }
  pause() { this.playing = false; this.emit(); }
  replay() { this.t = 0; this.playing = true; this.emit(); }
  get stageIndex() { return STAGES.findIndex((s) => s.id === stageAt(this.t).id); }
}
export const REDUCED_MOTION_START = STAGES[0].inspectAt;
