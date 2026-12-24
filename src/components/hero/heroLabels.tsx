import type { ReactNode } from 'react';
import { Check, PhoneCall } from 'lucide-react';
import { ACCEPTED_MEALS, KITCHEN, RESTAURANT, ROUTES, SHELTER, STORY_NAMES, TOTAL_MEALS, routeSample, type V3 } from './heroLayout';
import { smooth, type StoryState } from './storyTimeline';

/**
 * On-scene labels. They are ordinary DOM elements in one overlay layer; the 3D scene projects each anchor to the
 * screen every frame and moves the element (see LabelProjector). Nothing here is clickable and every label repeats
 * what the live caption already says, so the layer is hidden from assistive technology.
 */
export interface LabelDef {
  id: string;
  /** World position the label points at (usually just above a roof or a van). */
  anchor: (s: StoryState) => V3;
  /** Extra pixels to lift the label above its anchor. */
  lift: number;
  /** If two labels would overlap, the lower rank steps aside: name tags (0), then chips and van tags (1), then the final result (2). */
  rank: number;
  /** Id of a label this one sits on top of: it is lifted by that label's measured height, so they never overlap. */
  stack?: string;
  visible: (s: StoryState) => number;
  box: string;
  content: (compact: boolean) => ReactNode;
}
const between = (t: number, a: number, b: number, c: number, d: number) => smooth((t - a) / (b - a)) * (1 - smooth((t - c) / (d - c)));
const PILL = 'rounded-lg border border-cream-50/20 bg-forest-950/85 px-2.5 py-1.5 text-cream-50 shadow-lg shadow-black/30 backdrop-blur-sm';
const CHIP = 'rounded-lg px-3 py-1.5 font-semibold shadow-lg';
const top = (p: readonly number[], y: number): V3 => [p[0], y, p[2]];
const vanPoint = (i: 0 | 1) => (s: StoryState): V3 => { const p = routeSample(ROUTES[i], s.van[i]).point; return [p[0], 2.1, p[2]]; };
/** Name tags step back while vans are on the road (they would collide with the van tags) and return for the finish. */
const namesDuringPickup = (floor: number) => (s: StoryState) => 1 - (1 - floor) * smooth((s.t - 10.4) / 0.8) * (1 - smooth((s.t - 16.4) / 0.8));
/** Accept chips step aside once the vans leave: each van then carries its own quantity. */
const acceptShown = (i: 0 | 1) => (s: StoryState) => s.accept[i] * (1 - smooth((s.t - 10.6) / 0.8));
export const LABELS: LabelDef[] = [
  { id: 'name-restaurant', rank: 0, anchor: () => top(RESTAURANT, 4.7), lift: 6, visible: namesDuringPickup(0), box: PILL, content: () => <strong className="font-semibold">{STORY_NAMES.restaurant}</strong> },
  { id: 'name-shelter', rank: 0, anchor: () => top(SHELTER, 5.5), lift: 6, visible: namesDuringPickup(0), box: PILL, content: (c) => <><strong className="font-semibold">{c ? 'Night Outreach' : STORY_NAMES.shelter}</strong><div className="text-cream-100/70">Shelter</div></> },
  { id: 'name-kitchen', rank: 0, anchor: () => top(KITCHEN, 5.0), lift: 6, visible: namesDuringPickup(0), box: PILL, content: (c) => <><strong className="font-semibold">{c ? 'Westside Kitchen' : STORY_NAMES.kitchen}</strong><div className="text-cream-100/70">Community kitchen</div></> },
  { id: 'stage1', rank: 1, anchor: () => top(RESTAURANT, 4.7), lift: 6, stack: 'name-restaurant', visible: (s) => between(s.t, -1, 0.01, 3.3, 4), box: `${CHIP} bg-ember-400 text-forest-950`, content: () => <>11:42 PM · Closing · {TOTAL_MEALS} meals boxed</> },
  { id: 'stage2', rank: 1, anchor: () => top(RESTAURANT, 4.7), lift: 6, stack: 'name-restaurant', visible: (s) => between(s.t, 3.4, 4.0, 6.9, 7.7), box: `${CHIP} flex items-center gap-1.5 bg-cream-50 text-forest-900`, content: () => <><PhoneCall className="h-3.5 w-3.5 text-sky-600" aria-hidden />Calling RescueRelay</> },
  { id: 'accept-shelter', rank: 1, anchor: () => top(SHELTER, 5.5), lift: 6, stack: 'name-shelter', visible: acceptShown(0), box: `${CHIP} bg-lime-300 text-forest-950`, content: () => <>Accepts {ACCEPTED_MEALS[0]} meals</> },
  { id: 'accept-kitchen', rank: 1, anchor: () => top(KITCHEN, 5.0), lift: 6, stack: 'name-kitchen', visible: acceptShown(1), box: `${CHIP} bg-lime-300 text-forest-950`, content: () => <>Accepts {ACCEPTED_MEALS[1]} meals</> },
  { id: 'van-shelter', rank: 1, anchor: vanPoint(0), lift: 4, visible: (s) => (s.vanVisible[0] ? smooth((s.van[0] - 0.02) / 0.1) * (1 - s.done[0]) : 0), box: 'rounded-md bg-forest-950/85 px-2 py-1 font-semibold text-lime-300 shadow', content: () => <>{ACCEPTED_MEALS[0]} meals</> },
  { id: 'van-kitchen', rank: 1, anchor: vanPoint(1), lift: 4, visible: (s) => (s.vanVisible[1] ? smooth((s.van[1] - 0.02) / 0.1) * (1 - s.done[1]) : 0), box: 'rounded-md bg-forest-950/85 px-2 py-1 font-semibold text-lime-300 shadow', content: () => <>{ACCEPTED_MEALS[1]} meals</> },
  { id: 'rescued', rank: 2, anchor: () => top(RESTAURANT, 4.7), lift: 6, stack: 'name-restaurant', visible: (s) => s.rescued, box: 'flex items-center gap-1.5 rounded-xl bg-lime-300 px-3.5 py-2 font-semibold text-forest-950 shadow-xl', content: () => <><Check className="h-4 w-4" aria-hidden />{TOTAL_MEALS} meals rescued</> },
];
export const labelById = new Map(LABELS.map((l) => [l.id, l]));

export function HeroLabelLayer({ compact, register }: { compact: boolean; register: (id: string, el: HTMLElement | null) => void }) {
  return <div aria-hidden className={`pointer-events-none absolute inset-0 overflow-hidden font-sans ${compact ? 'text-[10px]' : 'text-[11px]'} leading-tight`}>
    {LABELS.map((l) => (
      <div key={l.id} ref={(el) => register(l.id, el)} style={{ opacity: 0, visibility: 'hidden' }} className={`absolute left-0 top-0 whitespace-nowrap will-change-transform ${l.box} ${l.id === 'rescued' ? (compact ? 'text-xs' : 'text-sm') : ''}`}>{l.content(compact)}</div>
    ))}
  </div>;
}
