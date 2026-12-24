import { config } from '../../config';
import { speakLocalTime } from '../../domain/localTime';
import type { RescueEvent } from '../../../shared/events';
import { getDonationStatus } from '../../services/voiceOps';

const SIM_NOTE = " (In this demo the organization's answer is simulated, so say that plainly. Never say a real organization was called.)";
const simulated = () => (config.voiceAgent.outboundMode === 'simulated' ? SIM_NOTE : '');

/**
 * Turns a donation event into a short instruction for the model, or null when it is not worth interrupting for.
 * Declines and unanswered calls are not announced one by one; the final summary covers them.
 */
export function noteForEvent(ev: RescueEvent): string | null {
  const d = ev.data as Record<string, unknown>;
  switch (ev.type) {
    case 'call.accepted':
    case 'call.partial_accepted': {
      const eta = typeof d.estimatedPickupAt === 'string' ? ` Expected arrival around ${speakLocalTime(d.estimatedPickupAt, config.timezone)}.` : '';
      return `${ev.message}${eta}${simulated()}`;
    }
    case 'matching.unmatched': return `${ev.message}`;
    case 'donation.expired': return 'The pickup deadline passed before the food was placed.';
    default: return null;
  }
}

/** The closing note, once every organization has been tried. */
export async function finalNote(donationId: number): Promise<string> {
  const s = await getDonationStatus(donationId);
  const q = s.quantities;
  const placed = q.reserved + q.confirmed + q.collected;
  const contacted = s.organizations.filter((o) => o.callStatus !== 'not_called').length;
  if (s.status === 'needs_review') return 'The donation is waiting for an administrator to review it, so no organization has been contacted yet.';
  if (q.available <= 0) return `Matching is finished. All ${q.offered} units are now placed with organizations. Tell the caller everything is arranged, then ask if they need anything else.${simulated()}`;
  if (placed > 0) return `Matching is finished. ${placed} of ${q.offered} units are placed. The rest could not be placed after contacting ${contacted} organizations. Tell the caller this plainly, then ask if they need anything else.${simulated()}`;
  return `Matching is finished. None of the ${contacted} organizations contacted could take the food. Tell the caller this honestly and that an administrator can follow up, then ask if they need anything else.${simulated()}`;
}
