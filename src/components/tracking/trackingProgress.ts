import type { RescueScene } from './scene';

export type MilestoneState = 'done' | 'current' | 'partial' | 'pending';
export interface Milestone { label: string; detail: string; state: MilestoneState }
export function rescueMetrics(scene: RescueScene) {
  const { offered, matched, collected } = scene.totals;
  return {
    available: scene.totals.available ?? Math.max(0, offered - matched), matched, rescued: collected,
    activePickups: scene.totals.activePickups ?? scene.organizations.filter(n => ['accepted', 'confirmed', 'en_route', 'arrived', 'collected'].includes(n.state)).length,
  };
}
/** Status milestones, never a percentage inferred from simulated travel or elapsed wall time. */
export function rescueMilestones(scene: RescueScene): Milestone[] {
  const { offered, matched, collected } = scene.totals;
  const allocated = offered > 0 && matched >= offered;
  const rescued = scene.donationStatus === 'completed' && offered > 0 && collected >= offered;
  const terminal = ['completed', 'partially_completed', 'expired', 'cancelled'].includes(scene.donationStatus);
  const responding = scene.organizations.some(n => n.callStatus && !['not_called', 'skipped'].includes(n.callStatus));
  const moving = scene.organizations.filter(n => ['en_route', 'arrived', 'collected'].includes(n.state)).length;
  const active = rescueMetrics(scene).activePickups;
  const steps: Milestone[] = [
    { label: 'Registered', detail: `${offered} ${scene.totals.unit}`, state: 'done' },
    { label: 'Matching', detail: scene.donationStatus === 'needs_review' ? 'Needs review' : `${scene.organizations.length} candidates`, state: scene.organizations.length ? 'done' : 'current' },
    { label: 'Outreach', detail: scene.organizations.some(n => n.state === 'contacting') ? 'Calling now' : responding ? 'Responses received' : 'Awaiting calls', state: allocated ? 'done' : responding ? 'current' : 'pending' },
    { label: 'Allocated', detail: `${matched} / ${offered}`, state: allocated ? 'done' : matched > 0 ? 'partial' : 'pending' },
    { label: 'Pickup', detail: rescued ? 'Handover confirmed' : moving ? `${moving} in progress` : active ? `${active} assigned` : 'Awaiting assignment', state: rescued ? 'done' : active ? 'current' : 'pending' },
    { label: 'Rescued', detail: `${collected} / ${offered}`, state: rescued ? 'done' : collected > 0 ? 'partial' : 'pending' },
  ];
  return steps.map(step => terminal && step.state === 'current' ? { ...step, state: 'pending' } : step);
}
