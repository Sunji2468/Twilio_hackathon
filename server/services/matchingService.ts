import { getDb, tx } from '../db/connection';
import { config } from '../config';
import { evaluateOrganizations, type MatchEvaluation, type OrgCandidate } from '../domain/matching';
import { logActivity } from './activity';
import { nowIso, now } from './clock';
import { quantities, recomputeStatus } from './quantities';
import type { Row } from './types';

export async function loadOrgCandidates(): Promise<OrgCandidate[]> {
  const db = getDb();
  const orgs = await db.prepare('SELECT * FROM rescuerelay_organizations').all() as Row[];
  const windows = await db.prepare('SELECT * FROM rescuerelay_organization_availability').all() as Row[];
  const prefs = await db.prepare('SELECT * FROM rescuerelay_organization_food_preferences').all() as Row[];
  const committed = await db.prepare(`SELECT organization_id id, SUM(quantity) q FROM rescuerelay_reservations WHERE status IN ('reserved','confirmed') GROUP BY organization_id`).all() as Row[];
  return orgs.map((o) => ({
    ...(o as OrgCandidate),
    windows: windows.filter((w) => w.organization_id === o.id) as OrgCandidate['windows'],
    categories: prefs.filter((p) => p.organization_id === o.id).map((p) => p.category),
    committed: committed.find((c) => c.id === o.id)?.q ?? 0,
  }));
}

async function evaluate(donationId: number, radius: number): Promise<MatchEvaluation[]> {
  const db = getDb();
  const d = await db.prepare('SELECT * FROM rescuerelay_donations WHERE id = ?').get(donationId) as Row;
  const items = await db.prepare('SELECT category, storage_method, allergen_status FROM rescuerelay_donation_items WHERE donation_id = ?').all(donationId) as Row[];
  return evaluateOrganizations(
    { lat: d.lat, lon: d.lon, deadline: new Date(d.pickup_deadline), availableQuantity: Math.max(1, (await quantities(donationId)).available), items: items as never },
    await loadOrgCandidates(),
    { now: now(), radiusMiles: radius, config, timeZone: config.timezone },
  );
}

async function upsert(donationId: number, evals: MatchEvaluation[], radius: number) {
  const db = getDb();
  const t = nowIso();
  const find = db.prepare('SELECT id, call_status FROM rescuerelay_donation_matches WHERE donation_id = ? AND organization_id = ?');
  const ins = db.prepare(`INSERT INTO rescuerelay_donation_matches (donation_id, organization_id, eligible, rank, score, score_breakdown, distance_miles,
    estimated_arrival, exclusion_codes, explanation, call_status, search_radius_miles, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,'not_called',?,?,?)`);
  const upd = db.prepare(`UPDATE rescuerelay_donation_matches SET eligible=?, rank=?, score=?, score_breakdown=?, distance_miles=?, estimated_arrival=?,
    exclusion_codes=?, explanation=?, updated_at=? WHERE id=?`);
  for (const e of evals) {
    const args = [e.eligible ? 1 : 0, e.rank, e.score, e.breakdown ? JSON.stringify(e.breakdown) : null, e.distanceMiles, e.estimatedArrival, JSON.stringify(e.exclusionCodes), e.explanation];
    const row = await find.get(donationId, e.organizationId) as Row | undefined;
    if (!row) await ins.run(donationId, e.organizationId, ...args.slice(0, 1), e.rank, e.score, args[3], e.distanceMiles, e.estimatedArrival, args[6], e.explanation, radius, t, t);
    else if (row.call_status === 'not_called') await upd.run(...args, t, row.id);
  }
}

const contactableCount = async (donationId: number) =>
  (await getDb().prepare(`SELECT COUNT(*) c FROM rescuerelay_donation_matches WHERE donation_id = ? AND eligible = 1 AND call_status = 'not_called'`).get(donationId) as Row).c as number;

async function unmatchedReason(donationId: number, radius: number, evals: MatchEvaluation[]): Promise<string> {
  const total = await getDb().prepare('SELECT COUNT(*) c FROM rescuerelay_donation_matches WHERE donation_id = ?').get(donationId) as Row;
  if (evals.length === 0 && total.c === 0) return `No registered organizations within ${radius} miles (straight-line, simulated).`;
  const counts = new Map<string, number>();
  evals.filter((e) => !e.eligible).forEach((e) => e.exclusionCodes.forEach((c) => counts.set(c, (counts.get(c) ?? 0) + 1)));
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([c, n]) => `${c.toLowerCase().replace(/_/g, ' ')} (${n})`);
  const contacted = (await getDb().prepare(`SELECT COUNT(*) c FROM rescuerelay_donation_matches WHERE donation_id = ? AND eligible=1 AND call_status != 'not_called'`).get(donationId) as Row).c;
  return contacted > 0
    ? `All ${contacted} eligible organization(s) were contacted and none could take the remaining food, and no further eligible organizations exist within ${radius} miles.`
    : `No eligible organizations within ${radius} miles. Main exclusion reasons: ${top.join(', ') || 'none recorded'}.`;
}

export interface MatchSummary { radiusMiles: number; eligible: number; excluded: number; contactable: number; unmatched: boolean }

/**
 * Evaluates organizations, expanding the search radius (within config.matching.radiiMiles)
 * until at least one eligible, not-yet-contacted organization exists.
 * `expandFromCurrent` starts at the next radius (used when current candidates are exhausted).
 */
export function runMatching(donationId: number, opts: { expandFromCurrent?: boolean; actor?: string } = {}): Promise<MatchSummary> {
  return tx(async () => {
    const db = getDb();
    const d = await db.prepare('SELECT * FROM rescuerelay_donations WHERE id = ?').get(donationId) as Row;
    const radii = config.matching.radiiMiles;
    let idx = Math.max(0, radii.findIndex((r) => r >= d.search_radius_miles));
    if (opts.expandFromCurrent) idx += 1;
    let last: MatchSummary = { radiusMiles: d.search_radius_miles, eligible: 0, excluded: 0, contactable: await contactableCount(donationId), unmatched: false };
    let evals: MatchEvaluation[] = [];
    for (let i = idx; i < radii.length; i++) {
      const radius = radii[i];
      evals = await evaluate(donationId, radius);
      await upsert(donationId, evals, radius);
      await db.prepare('UPDATE rescuerelay_donations SET search_radius_miles = ?, updated_at = ? WHERE id = ?').run(radius, nowIso(), donationId);
      last = { radiusMiles: radius, eligible: evals.filter((e) => e.eligible).length, excluded: evals.filter((e) => !e.eligible).length, contactable: await contactableCount(donationId), unmatched: false };
      if (i > idx || opts.expandFromCurrent) {
        await logActivity({ donationId, type: 'matching.expanded', actor: opts.actor ?? 'RescueRelay matching', simulated: !!d.is_simulated,
          message: `Search radius expanded to ${radius} miles. ${last.eligible} eligible, ${last.excluded} excluded.`, data: { radiusMiles: radius } });
      }
      if (last.contactable > 0) break;
    }
    const q = await quantities(donationId);
    if (last.contactable > 0) {
      await logActivity({ donationId, type: 'matching.completed', actor: opts.actor ?? 'RescueRelay matching', simulated: !!d.is_simulated,
        message: `Matching completed: ${last.eligible} eligible organizations identified. ${last.excluded} excluded.`,
        data: { eligible: last.eligible, excluded: last.excluded, radiusMiles: last.radiusMiles } });
    } else if (q.reserved + q.confirmed + q.collected === 0 && !['expired', 'cancelled', 'completed', 'needs_review'].includes(d.status)) {
      const reason = await unmatchedReason(donationId, last.radiusMiles, evals);
      await db.prepare(`UPDATE rescuerelay_donations SET status='unmatched', unmatched_reason=?, updated_at=? WHERE id=?`).run(reason, nowIso(), donationId);
      await logActivity({ donationId, type: 'matching.unmatched', actor: opts.actor ?? 'RescueRelay matching', simulated: !!d.is_simulated,
        message: `No match found. ${reason} Operator intervention available.`, data: { reason } });
      last.unmatched = true;
    } else {
      await logActivity({ donationId, type: 'matching.completed', actor: opts.actor ?? 'RescueRelay matching', simulated: !!d.is_simulated,
        message: `No further eligible organizations to contact. ${q.available} unit(s) remain unmatched.`, data: { remaining: q.available } });
    }
    await recomputeStatus(donationId);
    return last;
  });
}

/** Called after a negative response or release: tries the remaining candidates, then wider radii. */
export async function advanceMatching(donationId: number): Promise<MatchSummary | null> {
  const d = await getDb().prepare('SELECT status, pickup_deadline FROM rescuerelay_donations WHERE id = ?').get(donationId) as Row;
  if (!['awaiting_match', 'partially_matched', 'unmatched'].includes(d.status)) return null;
  if (new Date(d.pickup_deadline) <= now()) return null;
  if ((await quantities(donationId)).available <= 0) return null;
  if (await contactableCount(donationId) > 0) return null;
  return runMatching(donationId, { expandFromCurrent: true });
}

export { contactableCount };
