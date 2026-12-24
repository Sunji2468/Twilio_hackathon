import { getDb } from '../db/connection';
import { nowIso } from './clock';
import { logActivity } from './activity';
import type { Row } from './types';

export interface Quantities {
  offered: number; reserved: number; confirmed: number; collected: number; available: number; remaining: number;
}

/**
 * offered   = total listed by the restaurant
 * reserved  = held for an organization, awaiting restaurant confirmation (expires)
 * confirmed = reserved and confirmed, pickup not yet complete
 * collected = actually handed over (recorded at handover confirmation)
 * available = offered - reserved - confirmed - collected (can still be claimed)
 * remaining = offered - collected
 */
export async function quantities(donationId: number): Promise<Quantities> {
  const db = getDb();
  const total = (await db.prepare('SELECT total_quantity t FROM rescuerelay_donations WHERE id = ?').get(donationId) as Row | undefined)?.t ?? 0;
  const r = await db.prepare(`SELECT
    COALESCE(SUM(CASE WHEN status='reserved' THEN quantity END),0) reserved,
    COALESCE(SUM(CASE WHEN status='confirmed' THEN quantity END),0) confirmed,
    COALESCE(SUM(CASE WHEN status='collected' THEN collected_quantity END),0) collected
    FROM rescuerelay_reservations WHERE donation_id = ?`).get(donationId) as Row;
  return {
    offered: total, reserved: r.reserved, confirmed: r.confirmed, collected: r.collected,
    available: total - r.reserved - r.confirmed - r.collected, remaining: total - r.collected,
  };
}

const TERMINAL = ['completed', 'partially_completed', 'expired', 'cancelled'];

/** Derives donation status from reservations. Never marks success without a recorded handover. */
export async function recomputeStatus(donationId: number): Promise<string> {
  const db = getDb();
  const d = await db.prepare('SELECT * FROM rescuerelay_donations WHERE id = ?').get(donationId) as Row;
  if (TERMINAL.includes(d.status) || d.status === 'needs_review') return d.status;
  const q = await quantities(donationId);
  const claimed = q.reserved + q.confirmed + q.collected;
  let next = d.status;
  if (q.collected >= q.offered) next = 'completed';
  else if (q.available <= 0) next = 'matched';
  else if (claimed > 0) next = 'partially_matched';
  else if (d.status !== 'unmatched') next = 'awaiting_match';
  if (next !== d.status) {
    const t = nowIso();
    await db.prepare('UPDATE rescuerelay_donations SET status = ?, updated_at = ?, completed_at = CASE WHEN ? = \'completed\' THEN ? ELSE completed_at END, unmatched_reason = CASE WHEN ? = \'unmatched\' THEN unmatched_reason ELSE NULL END WHERE id = ?')
      .run(next, t, next, t, next, donationId);
    if (next === 'completed') {
      await logActivity({ donationId, type: 'donation.completed', actor: 'RescueRelay system', simulated: !!d.is_simulated,
        message: `All ${q.collected} units collected. Donation completed.`, data: { collected: q.collected } });
    }
  }
  return next;
}
