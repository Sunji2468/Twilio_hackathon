import crypto from 'node:crypto';
import { getDb } from '../db/connection';
import { advanceClock, getClock } from '../services/clock';
import { quantities } from '../services/quantities';
import { SYSTEM, type Row } from '../services/types';
import { confirmPickupOp, recordOrganizationResponse, requestOutboundCall, updateCallStatus } from '../services/voiceOps';
import { confirmHandover, updatePickupStatus } from '../services/pickupService';

const eid = () => crypto.randomUUID();
const tick = async (minutes: number) => { if (getClock().mode === 'demo') await advanceClock(minutes); };

/**
 * Optional automatic simulation. Each organization responds according to its seeded
 * `sim_behavior` (demo configuration only), so the run is deterministic.
 * It uses the same operations a real voice agent would call.
 */
export async function runAutoSimulation(donationId: number, opts: { stepMinutes?: number; maxCalls?: number; stepDelayMs?: number } = {}) {
  const db = getDb();
  const step = opts.stepMinutes ?? 1;
  const steps: string[] = [];
  for (let n = 0; n < (opts.maxCalls ?? 25); n++) {
    const d = await db.prepare('SELECT status FROM rescuerelay_donations WHERE id = ?').get(donationId) as Row;
    if (!['awaiting_match', 'partially_matched', 'unmatched'].includes(d.status) || (await quantities(donationId)).available <= 0) break;
    const next = await db.prepare(`SELECT m.*, o.sim_behavior, o.sim_accept_quantity, o.name FROM rescuerelay_donation_matches m JOIN rescuerelay_organizations o ON o.id = m.organization_id
      WHERE m.donation_id = ? AND m.eligible = 1 AND m.call_status = 'not_called' ORDER BY m.rank LIMIT 1`).get(donationId) as Row | undefined;
    if (!next) break;
    if (n > 0 && opts.stepDelayMs) await new Promise((r) => setTimeout(r, opts.stepDelayMs));
    const oid = next.organization_id as number;
    const call = await requestOutboundCall({ eventId: eid(), donationId, organizationId: oid });
    const callId = call.result.callId;
    await tick(step);
    await updateCallStatus(callId, { eventId: eid(), status: 'ringing' });
    const behavior = next.sim_behavior as string;
    if (behavior === 'no_answer') {
      await updateCallStatus(callId, { eventId: eid(), status: 'no_answer', reason: 'No answer after simulated ring timeout' });
      steps.push(`${next.name}: no answer`);
    } else {
      await updateCallStatus(callId, { eventId: eid(), status: 'in_progress' });
      if (behavior === 'accept') {
        const avail = (await quantities(donationId)).available;
        const cap = (await db.prepare('SELECT max_capacity - COALESCE((SELECT SUM(quantity) FROM rescuerelay_reservations WHERE organization_id = ? AND status IN (\'reserved\',\'confirmed\')),0) c FROM rescuerelay_organizations WHERE id = ?').get(oid, oid) as Row).c as number;
        const qty = Math.min(next.sim_accept_quantity, avail, cap);
        if (qty <= 0) {
          await recordOrganizationResponse({ eventId: eid(), donationId, organizationId: oid, callId, outcome: 'declined', declineReason: 'no_capacity', channel: 'voice' });
          steps.push(`${next.name}: declined (no capacity)`);
        } else {
          const r = await recordOrganizationResponse({ eventId: eid(), donationId, organizationId: oid, callId, outcome: qty < avail ? 'partial' : 'accepted', quantity: qty,
            estimatedPickupAt: next.estimated_arrival, pickupContact: 'Dispatch desk', handlingConfirmed: true, channel: 'voice' });
          await tick(step);
          if (r.result.pickupId) await confirmPickupOp({ eventId: eid(), pickupId: r.result.pickupId }, SYSTEM);
          steps.push(`${next.name}: accepted ${qty}`);
        }
      } else if (behavior === 'callback') {
        await recordOrganizationResponse({ eventId: eid(), donationId, organizationId: oid, callId, outcome: 'callback_requested', note: 'Asked to call back later', channel: 'voice' });
        steps.push(`${next.name}: callback requested`);
      } else {
        const reason = behavior === 'decline_storage' ? 'insufficient_storage' : behavior === 'decline_capacity' ? 'no_capacity' : 'no_transportation';
        await recordOrganizationResponse({ eventId: eid(), donationId, organizationId: oid, callId, outcome: 'declined', declineReason: reason, channel: 'voice' });
        steps.push(`${next.name}: declined (${reason})`);
      }
    }
    await tick(step);
  }
  return { steps, quantities: await quantities(donationId) };
}

/** Drives every active pickup through en route -> arrived -> collected -> handover (simulated). */
export async function runPickupCompletion(donationId: number, stepMinutes = 5) {
  const pickups = await getDb().prepare(`SELECT p.id, p.status FROM rescuerelay_pickups p WHERE p.donation_id = ? AND p.status NOT IN ('cancelled','completed')`).all(donationId) as Row[];
  const done: number[] = [];
  for (const p of pickups) {
    if (p.status === 'awaiting_confirmation') await confirmPickupOp({ eventId: eid(), pickupId: p.id }, SYSTEM);
    const seq = ['en_route', 'arrived', 'food_collected'] as const;
    const cur = (await getDb().prepare('SELECT status FROM rescuerelay_pickups WHERE id = ?').get(p.id) as Row).status;
    const from = seq.findIndex((s) => s === cur);
    for (const s of seq.slice(from + 1)) { await tick(stepMinutes); await updatePickupStatus(p.id, s, SYSTEM); }
    await tick(stepMinutes);
    await confirmHandover(p.id, {}, SYSTEM);
    done.push(p.id);
  }
  return { completedPickups: done };
}
