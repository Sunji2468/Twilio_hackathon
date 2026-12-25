import type { DonationDetail } from '../../lib/types';
import type { RescueEvent } from '../../../shared/events';
import type { DonationStatus, MatchCallStatus } from '../../../shared/domain';

/**
 * Renderer-agnostic scene model.
 *
 * `buildScene` is a pure function of the donation snapshot (GET /api/donations/:id). Any renderer
 * (the 2D schematic today, a Three.js digital twin later) consumes a `RescueScene` plus the live
 * `RescueEvent` stream. Renderers must not fetch data, hold business state, or call the API.
 */
export type NodeState =
  | 'source' | 'excluded' | 'eligible' | 'contacting' | 'declined' | 'no_answer' | 'callback'
  | 'accepted' | 'confirmed' | 'en_route' | 'arrived' | 'collected' | 'completed' | 'cancelled';

export interface SceneNode {
  id: string; kind: 'restaurant' | 'organization'; organizationId?: number; label: string; name: string;
  /** Local planar offset from the restaurant in miles (east, north). Simulated coordinates. */
  eastMiles: number; northMiles: number; distanceMiles: number; state: NodeState; stateLabel: string;
  /** Geographic position, used by the photorealistic map. Optional so non-geographic layouts and tests can omit it. */
  lat?: number; lon?: number;
  quantity: number | null; detail: string | null;
  /** True only when an actual status event (simulated or real) reports movement. There is no live GPS in this build. */
  movementReported: boolean;
  /** Existing reservation estimate; no location-derived ETA is invented. */
  estimatedPickupAt?: string | null;
  callStatus?: MatchCallStatus;
}
export interface SceneLink { id: string; fromId: string; toId: string; kind: 'call' | 'assignment'; quantity: number | null; active: boolean }
export interface RescueScene {
  donationId: number; ref: string; donationStatus: DonationStatus; simulated: boolean; radiusMiles: number;
  restaurant: SceneNode; organizations: SceneNode[]; links: SceneLink[];
  totals: { offered: number; matched: number; collected: number; unit: string; available?: number; activePickups?: number };
  disclaimer: string;
  /** Restaurant coordinates, used to place reported vehicle positions. */
  origin?: { lat: number; lon: number };
  /** Snapshot application clock only; never the browser clock. */
  urgent?: boolean;
  pickupDeadline?: string;
  foodSummary?: string;
}
export interface VisualizationProps {
  /** Reported vehicle positions from live pickup tracking (see src/tracking/vehicleAdapter.ts). Never extrapolated. */
  vehicles?: import('../../tracking/vehicleAdapter').SceneVehicle[];
  /** Full live tracks (state, route, trail) for map modes that place vehicles geographically. */
  tracks?: import('../../tracking/liveTrack').LiveTrack[];
  scene: RescueScene;
  /** Most recent events for this donation, newest first. For animation/highlighting only. */
  recentEvents: RescueEvent[];
  selectedOrganizationId?: number | null;
  onSelectOrganization?: (organizationId: number | null) => void;
}

const MILES_PER_DEG_LAT = 69.0;
const PICKUP_TO_NODE: Record<string, NodeState> = {
  awaiting_confirmation: 'accepted', confirmed: 'confirmed', preparing: 'confirmed', en_route: 'en_route', arrived: 'arrived', food_collected: 'collected', completed: 'completed', cancelled: 'cancelled',
};
const STATE_LABEL: Record<NodeState, string> = {
  source: 'Pickup location', excluded: 'Ineligible', eligible: 'Eligible', contacting: 'Calling', declined: 'Declined', no_answer: 'No answer', callback: 'Callback requested',
  accepted: 'Accepted, awaiting confirmation', confirmed: 'Confirmed', en_route: 'En route (status reported)', arrived: 'Arrived', collected: 'Food collected', completed: 'Handover complete', cancelled: 'Cancelled',
};

export function buildScene(d: DonationDetail): RescueScene {
  const lat0 = d.restaurant.lat; const lon0 = d.restaurant.lon;
  const cos = Math.cos((lat0 * Math.PI) / 180);
  const orgs: SceneNode[] = d.matches.map((m) => {
    const res = [...d.reservations].filter((r) => r.organizationId === m.organizationId).sort((a, b) => b.reservationId - a.reservationId)[0];
    let state: NodeState;
    if (res) state = PICKUP_TO_NODE[res.pickupStatus] ?? 'accepted';
    else if (!m.eligible) state = 'excluded';
    else if (m.callStatus === 'calling' || m.callStatus === 'answered') state = 'contacting';
    else if (m.callStatus === 'declined') state = 'declined';
    else if (m.callStatus === 'no_answer') state = 'no_answer';
    else if (m.callStatus === 'callback_requested') state = 'callback';
    else state = 'eligible';
    const detail = state === 'excluded' ? m.exclusionCodes.join(', ') : m.responseReason;
    return {
      id: `org-${m.organizationId}`, kind: 'organization', organizationId: m.organizationId, label: m.label, name: m.name,
      eastMiles: (m.lon - lon0) * cos * 69.17, northMiles: (m.lat - lat0) * MILES_PER_DEG_LAT, distanceMiles: m.distanceMiles, lat: m.lat, lon: m.lon,
      state, stateLabel: STATE_LABEL[state], quantity: res && res.status !== 'released' && res.status !== 'expired' ? res.quantity : m.acceptedQuantity, detail,
      movementReported: ['en_route', 'arrived'].includes(state), estimatedPickupAt: res?.estimatedPickupAt ?? null, callStatus: m.callStatus,
    };
  });
  const links: SceneLink[] = orgs.flatMap((o): SceneLink[] => {
    if (['contacting'].includes(o.state)) return [{ id: `call-${o.id}`, fromId: 'restaurant', toId: o.id, kind: 'call', quantity: null, active: true }];
    if (['accepted', 'confirmed', 'en_route', 'arrived', 'collected', 'completed'].includes(o.state)) return [{ id: `assign-${o.id}`, fromId: 'restaurant', toId: o.id, kind: 'assignment', quantity: o.quantity, active: o.state !== 'completed' }];
    return [];
  });
  const q = d.quantities;
  return {
    origin: { lat: d.restaurant.lat, lon: d.restaurant.lon },
    pickupDeadline: d.pickupDeadline, foodSummary: d.items.map(item => item.name).join(' · '),
    urgent: ['needs_review', 'awaiting_match', 'partially_matched', 'matched', 'unmatched'].includes(d.status) && new Date(d.pickupDeadline).getTime() - new Date(d.now).getTime() > 0 && new Date(d.pickupDeadline).getTime() - new Date(d.now).getTime() <= 60 * 60_000,
    donationId: d.id, ref: d.ref, donationStatus: d.status, simulated: d.simulated, radiusMiles: d.searchRadiusMiles,
    restaurant: { id: 'restaurant', kind: 'restaurant', label: 'R', name: d.restaurant.name, eastMiles: 0, northMiles: 0, distanceMiles: 0, lat: lat0, lon: lon0, state: 'source', stateLabel: STATE_LABEL.source, quantity: q.offered, detail: null, movementReported: false },
    organizations: orgs, links,
    totals: { offered: q.offered, matched: q.reserved + q.confirmed + q.collected, collected: q.collected, unit: d.trackingUnit, available: q.available,
      activePickups: d.reservations.filter(r => ['reserved', 'confirmed'].includes(r.status) && !['cancelled', 'completed'].includes(r.pickupStatus)).length },
    disclaimer: 'Map data © OpenStreetMap contributors. Distances are straight-line estimates. Vehicle markers are positions reported by a collector\'s device.',
  };
}
