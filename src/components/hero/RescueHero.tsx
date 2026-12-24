import { Component, Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Pause, Play, RotateCcw } from 'lucide-react';
import StoryboardFallback from './StoryboardFallback';
import { HeroLabelLayer } from './heroLabels';
import { StoryClock, REDUCED_MOTION_START } from './storyClock';
import { STAGES, captionAt, stageAt, stageProgress } from './storyTimeline';

/** The 3D scene (three.js, the building models) is a separate chunk, fetched only once the hero is on screen. */
const Scene = lazy(() => import('./RescueHeroScene'));

export function webglAvailable(): boolean {
  try {
    const canvas = document.createElement('canvas');
    const gl = (canvas.getContext('webgl2') ?? canvas.getContext('webgl')) as WebGLRenderingContext | null;
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
    return !!gl;
  } catch { return false; }
}
function usePrefersReducedMotion() {
  const [reduced, setReduced] = useState(() => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
  useEffect(() => {
    const q = window.matchMedia?.('(prefers-reduced-motion: reduce)'); if (!q) return;
    const on = () => setReduced(q.matches); q.addEventListener('change', on); return () => q.removeEventListener('change', on);
  }, []);
  return reduced;
}
class SceneBoundary extends Component<{ onError: () => void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch() { this.props.onError(); }
  render() { return this.state.failed ? null : this.props.children; }
}
/** Dissolves the scene's outer edges into the hero background, so it reads as part of the page and not as a picture in a card. */
const FADE_MASK = 'linear-gradient(to right, transparent 0, #000 9%, #000 91%, transparent 100%), linear-gradient(to bottom, transparent 0, #000 8%, #000 90%, transparent 100%)';
const MASK_STYLE = { WebkitMaskImage: FADE_MASK, maskImage: FADE_MASK, WebkitMaskComposite: 'source-in', maskComposite: 'intersect' } as const;
const FOCUS = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-lime-300';

/**
 * Landing-page hero visualization: a compressed, illustrative rescue story in the miniature neighborhood.
 * It is decorative and self-contained. It reads nothing from the application and creates no donations,
 * reservations, calls, pickups or GPS records, and it never loads Google Maps.
 */
export default function RescueHero({ exploreSignal = 0 }: { exploreSignal?: number }) {
  const reduced = usePrefersReducedMotion();
  const clock = useMemo(() => new StoryClock(0), []);
  const root = useRef<HTMLDivElement>(null);
  const [t, setT] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [webgl, setWebgl] = useState<boolean | null>(null);
  const [inView, setInView] = useState(false);
  const [tabVisible, setTabVisible] = useState(true);
  const [want3d, setWant3d] = useState(false);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const [saveData] = useState(() => typeof navigator !== 'undefined' && !!(navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData);
  const [compact, setCompact] = useState(false);
  const [aspect, setAspect] = useState(1.15);
  const stageBox = useRef<HTMLDivElement>(null);
  const labelEls = useRef(new Map<string, HTMLElement>());
  const registerLabel = useCallback((id: string, el: HTMLElement | null) => { if (el) labelEls.current.set(id, el); else labelEls.current.delete(id); }, []);
  const started = useRef(false);
  const lastShown = useRef(0);

  const live3d = webgl === true && !failed;
  const fallbackOnly = webgl === false || failed;
  const active = ready || fallbackOnly; // something is on screen that can play

  useEffect(() => { setWebgl(webglAvailable()); }, []);
  useEffect(() => {
    const el = stageBox.current; if (!el) return;
    const ro = new ResizeObserver(([e]) => { const a = e.contentRect.width / Math.max(1, e.contentRect.height); setAspect(a); setCompact(e.contentRect.width < 520 || a < 1.15); });
    ro.observe(el); return () => ro.disconnect();
  }, []);
  // Reduced motion: no autoplay, start on a settled stage the visitor can step from.
  useEffect(() => { if (reduced) { clock.pause(); if (!started.current) clock.seek(REDUCED_MOTION_START); } }, [reduced, clock]);
  useEffect(() => {
    const el = root.current; if (!el) return;
    const io = new IntersectionObserver(([e]) => setInView(e.isIntersecting), { threshold: 0.15 });
    io.observe(el); return () => io.disconnect();
  }, []);
  useEffect(() => {
    const on = () => setTabVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', on); return () => document.removeEventListener('visibilitychange', on);
  }, []);
  // Fetch the 3D chunk and models only after the page is usable and the hero is near the viewport.
  useEffect(() => {
    if (want3d || !live3d || !inView || saveData) return;
    const run = () => setWant3d(true);
    if ('requestIdleCallback' in window) { const id = window.requestIdleCallback(run, { timeout: 1500 }); return () => window.cancelIdleCallback(id); }
    const id = setTimeout(run, 300); return () => clearTimeout(id);
  }, [want3d, live3d, inView, saveData]);
  // Mirror the clock into React at a modest rate (the 3D canvas listens to the clock directly).
  useEffect(() => {
    const sync = () => {
      setPlaying(clock.playing);
      const step = fallbackOnly ? 0.03 : 0.1;
      if (Math.abs(clock.t - lastShown.current) >= step || !clock.playing) { lastShown.current = clock.t; setT(clock.t); }
    };
    sync(); // pick up anything that happened before subscribing (for example the reduced-motion start)
    return clock.subscribe(sync);
  }, [clock, fallbackOnly]);
  // Autoplay once, when something is ready to show it (never with reduced motion).
  useEffect(() => {
    if (active && !started.current) { started.current = true; if (!reduced) clock.play(); }
  }, [active, reduced, clock]);
  // The only animation loop: runs while playing, on screen and in a visible tab.
  useEffect(() => {
    if (!playing || !inView || !tabVisible || !active) return;
    let raf = 0, last = performance.now();
    const step = (now: number) => { clock.tick((now - last) / 1000); last = now; raf = requestAnimationFrame(step); };
    raf = requestAnimationFrame(step); return () => cancelAnimationFrame(raf);
  }, [playing, inView, tabVisible, active, clock]);
  // "Explore the simulated rescue" in the page copy: restart the story and bring it into view.
  useEffect(() => {
    if (!exploreSignal) return;
    started.current = true;
    if (reduced) clock.inspect(0); else clock.replay();
    root.current?.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'center' });
    root.current?.focus({ preventScroll: true });
  }, [exploreSignal, reduced, clock]);

  const onReady = useCallback(() => setReady(true), []);
  const onError = useCallback(() => setFailed(true), []);
  const stage = stageAt(t), index = STAGES.findIndex((s) => s.id === stage.id), caption = captionAt(t);
  const toggle = () => (clock.playing ? clock.pause() : clock.play());
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('button, a, input')) return; // let controls handle their own keys
    const go = (i: number) => { e.preventDefault(); clock.inspect(i); };
    if (e.key === ' ' || e.key === 'k') { e.preventDefault(); toggle(); }
    else if (e.key === 'ArrowRight') go(Math.min(STAGES.length - 1, index + 1));
    else if (e.key === 'ArrowLeft') go(Math.max(0, index - 1));
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(STAGES.length - 1);
    else if (e.key === 'r' || e.key === 'R') { e.preventDefault(); clock.replay(); }
  };
  const mode = fallbackOnly ? 'fallback' : ready ? '3d' : 'poster';

  return (
    <div ref={root} tabIndex={0} onKeyDown={onKey} role="group" aria-roledescription="interactive illustration"
      aria-label="Illustrated rescue story. Space plays or pauses, left and right arrows change stage, R replays."
      data-hero-mode={mode} data-story-stage={stage.id} data-story-time={t.toFixed(1)} data-playing={playing}
      className={`relative w-full rounded-3xl ${FOCUS}`}>
      <div ref={stageBox} className="relative h-[24rem] w-full sm:h-[29rem] lg:h-[34rem] xl:h-[37rem]">
        <div className="absolute inset-0" style={MASK_STYLE}>
          <StoryboardFallback t={t} aspect={aspect} className={`absolute inset-0 h-full w-full transition-opacity duration-700 ${ready && !fallbackOnly ? 'opacity-0' : 'opacity-100'}`} />
          {want3d && !fallbackOnly && (
            <div className={`absolute inset-0 transition-opacity duration-700 ${ready ? 'opacity-100' : 'opacity-0'}`}>
              <SceneBoundary onError={onError}>
                <Suspense fallback={null}><Scene clock={clock} onReady={onReady} onContextLost={onError} labelEls={labelEls} /></Suspense>
              </SceneBoundary>
            </div>
          )}
        </div>
        <div className={`absolute inset-0 transition-opacity duration-700 ${ready && !fallbackOnly ? 'opacity-100' : 'opacity-0'}`}><HeroLabelLayer compact={compact} register={registerLabel} /></div>
        <p className="pointer-events-none absolute left-0 top-0 inline-flex items-center gap-2 rounded-full bg-forest-950/70 px-3 py-1 text-[11px] font-semibold uppercase tracking-widest text-lime-300 ring-1 ring-white/15 backdrop-blur-sm">
          <span className="h-1.5 w-1.5 rounded-full bg-lime-300" aria-hidden />Illustrative story · not live data
        </p>
        {saveData && live3d && !want3d && (
          <button onClick={() => setWant3d(true)} className={`btn absolute bottom-3 left-1/2 -translate-x-1/2 bg-cream-50 text-forest-900 hover:bg-white ${FOCUS}`}>Load the interactive 3D scene</button>
        )}
      </div>

      <div className="mt-3 space-y-3">
        <p className="min-h-[2.75rem] text-sm leading-snug text-cream-50 sm:min-h-[2.5rem] sm:text-base" aria-live="polite" role="status">
          <span className="mr-2 font-semibold text-lime-300">{stage.id}/{STAGES.length}</span>{caption}
        </p>
        <div className="flex items-stretch gap-2">
          <ol className="grid min-w-0 flex-1 grid-cols-5 gap-1.5" aria-label="Rescue stages">
            {STAGES.map((s, i) => {
              const on = i === index;
              return <li key={s.id} className="min-w-0">
                <button type="button" onClick={() => clock.inspect(i)} aria-current={on ? 'step' : undefined} aria-label={`Stage ${s.id}: ${s.title}`}
                  className={`relative flex h-full w-full flex-col items-center justify-center gap-0.5 overflow-hidden rounded-lg px-1 py-2 text-[11px] font-semibold leading-tight transition-colors ${FOCUS} ${on ? 'bg-lime-300 text-forest-950' : 'bg-white/10 text-cream-100 hover:bg-white/20'}`}>
                  <span className="text-xs">{s.id}</span>
                  <span className="hidden w-full truncate text-center sm:block">{s.label}</span>
                  {on && <i className="absolute bottom-0 left-0 h-0.5 bg-forest-900/60" style={{ width: `${stageProgress(t, s) * 100}%` }} aria-hidden />}
                </button>
              </li>;
            })}
          </ol>
          <div className="flex shrink-0 items-stretch gap-1.5">
            <button type="button" onClick={() => (clock.ended ? clock.replay() : toggle())} aria-label={playing ? 'Pause the story' : clock.ended ? 'Replay the story' : 'Play the story'}
              className={`inline-flex w-11 items-center justify-center rounded-lg bg-cream-50 text-forest-900 hover:bg-white ${FOCUS}`}>
              {playing ? <Pause className="h-4 w-4" aria-hidden /> : <Play className="h-4 w-4" aria-hidden />}
            </button>
            <button type="button" onClick={() => clock.replay()} aria-label="Replay from the start"
              className={`inline-flex w-11 items-center justify-center rounded-lg bg-white/10 text-cream-50 hover:bg-white/20 ${FOCUS}`}>
              <RotateCcw className="h-4 w-4" aria-hidden />
            </button>
          </div>
        </div>
        <p className="text-xs leading-snug text-cream-100/70">
          Fictional scenario, compressed to about 20 seconds. Nothing here is a real call, pickup or GPS reading.
          {reduced && ' Animation is paused because your device prefers reduced motion. Use the stage buttons to step through it.'}
          {fallbackOnly && ' 3D is unavailable on this device, so this is the flat version.'}
        </p>
      </div>
    </div>
  );
}
