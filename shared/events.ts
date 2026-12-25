/**
 * Rescue event catalog.
 *
 * Every state change in a donation's life is written to `activity_logs` and broadcast over
 * `GET /api/events` (Server-Sent Events) as a `RescueEvent`. The 2D tracking view, the activity
 * feed, and any future visualization (for example a 3D digital twin) consume ONLY this catalog
 * plus the snapshot from `GET /api/donations/:id`. See docs/VISUALIZATION_EVENTS.md.
 */
export const RESCUE_EVENT_TYPES = [
  'call.inbound_received',
  'donation.created',
  'donation.needs_review',
  'donation.review_approved',
  'matching.completed',
  'matching.expanded',
  'matching.unmatched',
  'call.outbound_initiated',
  'call.ringing',
  'call.answered',
  'call.no_answer',
  'call.declined',
  'call.accepted',
  'call.partial_accepted',
  'call.callback_requested',
  'call.failed',
  'call.summary_added',
  'reservation.created',
  'reservation.confirmed',
  'reservation.expired',
  'reservation.released',
  'pickup.status_changed',
  'pickup.eta_changed',
  'pickup.handover_completed',
  'pickup.cancelled',
  'donation.reopened',
  'donation.completed',
  'donation.partially_completed',
  'donation.expired',
  'donation.cancelled',
  'donation.edited',
  'contact.simulated',
  // Live tracking lifecycle only. Coordinates are never part of the public event stream.
  'tracking.link_issued',
  'tracking.started',
  'tracking.paused',
  'tracking.resumed',
  'tracking.stopped',
  'tracking.gps_unavailable',
  'tracking.delay_reported',
  'tracking.ended',
  'organization.verified',
  'account.registered',
  'account.verified',
  'clock.changed',
  'system.reset',
] as const;
export type RescueEventType = (typeof RESCUE_EVENT_TYPES)[number];

export interface RescueEvent {
  /** Monotonic id (activity_logs.id). Use as the SSE `id` and for de-duplication. */
  id: number;
  type: RescueEventType;
  donationId: number | null;
  /** Application (demo-clock) time, ISO-8601 UTC. */
  at: string;
  actor: string;
  /** Human-readable one-liner shown in the activity feed. */
  message: string;
  /** Event-specific payload. See docs/VISUALIZATION_EVENTS.md for each type. */
  data: Record<string, unknown>;
  simulated: boolean;
}

export const LIVE_FEED_STEPS: Record<string, string> = {
  'call.inbound_received': 'Restaurant call received',
  'donation.created': 'Donation information collected',
  'matching.completed': 'Nearby recipients identified',
  'call.outbound_initiated': 'Outbound call initiated',
  'call.accepted': 'Organization accepted',
  'call.partial_accepted': 'Organization partially accepted',
  'call.declined': 'Organization declined',
  'reservation.confirmed': 'Pickup assignment confirmed',
  'pickup.handover_completed': 'Handover completed',
};
