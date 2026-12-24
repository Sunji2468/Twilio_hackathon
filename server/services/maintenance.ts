import { getDb, tx } from '../db/connection';
import { logActivity } from './activity';
import { now, nowIso } from './clock';
import { quantities } from './quantities';
import { releaseReservation } from './reservationService';
import { sweepTracking } from './trackingService';
import type { Row } from './types';

/** Expires stale reservations and donations past their deadline. Safe to call repeatedly. */
export function sweep(): Promise<{ expiredReservations: number; expiredDonations: number }> {
  return tx(async () => {
    const db = getDb();
    const t = nowIso();
    let expiredReservations = 0;
    const stale = await db.prepare(`SELECT id FROM rescuerelay_reservations WHERE status='reserved' AND expires_at IS NOT NULL AND expires_at <= ?`).all(t) as Row[];
    for (const r of stale) {
      await releaseReservation(r.id, { reason: 'Reservation expired before restaurant confirmation', status: 'expired', actorLabel: 'RescueRelay system' });
      expiredReservations++;
    }

    let expiredDonations = 0;
    const late = await db.prepare(`SELECT * FROM rescuerelay_donations WHERE pickup_deadline <= ? AND status IN ('needs_review','awaiting_match','partially_matched','matched','unmatched')`).all(t) as Row[];
    for (const d of late) {
      // Release pickups that have not reached the restaurant. Recipients already on site may finish.
      const open = await db.prepare(`SELECT r.id rid, p.status pstatus FROM rescuerelay_reservations r JOIN rescuerelay_pickups p ON p.reservation_id = r.id WHERE r.donation_id = ? AND r.status IN ('reserved','confirmed')`).all(d.id) as Row[];
      for (const o of open) {
        if (['arrived', 'food_collected'].includes(o.pstatus)) continue;
        await releaseReservation(o.rid, { reason: 'Pickup deadline passed', status: 'expired', actorLabel: 'RescueRelay system' });
      }
      const stillActive = (await db.prepare(`SELECT COUNT(*) c FROM rescuerelay_reservations WHERE donation_id = ? AND status IN ('reserved','confirmed')`).get(d.id) as Row).c;
      if (stillActive > 0) continue;
      const fresh = await db.prepare('SELECT status FROM rescuerelay_donations WHERE id = ?').get(d.id) as Row;
      if (!['needs_review', 'awaiting_match', 'partially_matched', 'matched', 'unmatched'].includes(fresh.status)) continue;
      const q = await quantities(d.id);
      const partial = q.collected > 0;
      const reason = d.status === 'needs_review' ? 'Not reviewed before the pickup deadline'
        : d.unmatched_reason ?? (q.reserved + q.confirmed + q.collected === 0 ? 'Pickup deadline passed without a confirmed match' : 'Pickup deadline passed before all food was collected');
      await db.prepare(`UPDATE rescuerelay_donations SET status=?, unmatched_reason=COALESCE(unmatched_reason, ?), updated_at=?, completed_at=CASE WHEN ?=1 THEN ? ELSE completed_at END WHERE id=?`)
        .run(partial ? 'partially_completed' : 'expired', reason, t, partial ? 1 : 0, t, d.id);
      await logActivity({ donationId: d.id, type: partial ? 'donation.partially_completed' : 'donation.expired', actor: 'RescueRelay system', simulated: !!d.is_simulated,
        message: partial ? `Deadline passed. ${q.collected} of ${q.offered} units were collected.` : `Donation expired. ${reason}.`, data: { collected: q.collected, reason } });
      expiredDonations++;
    }
    await sweepTracking();
    return { expiredReservations, expiredDonations };
  });
}

void now;
