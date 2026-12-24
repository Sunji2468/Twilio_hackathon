import { config } from '../../config';
import { getDb } from '../../db/connection';
import { quantities } from '../../services/quantities';
import { nowIso } from '../../services/clock';
import { requestOutboundCall, updateCallStatus } from '../../services/voiceOps';
import { advanceMatching } from '../../services/matchingService';
import { getVoiceService } from '../index';
import { runAutoSimulation } from '../SimulationDriver';
import { vlog } from '../log';

const OPEN = ['awaiting_match', 'partially_matched', 'unmatched'];
/** How often a live call is checked, and how many organizations are tried for one donation. Tests shorten the poll. */
export const liveSettings = { pollMs: 1000, maxCalls: 10 };

/**
 * Calls the matched organizations one after another, closest first, until the food is spoken for.
 * Matching already limits the list to organizations that asked to be called and are within their radius.
 */
async function runLiveCalls(donationId: number): Promise<void> {
  const db = getDb();
  for (let n = 0; n < liveSettings.maxCalls; n++) {
    const d = await db.prepare('SELECT status FROM rescuerelay_donations WHERE id = ?').get(donationId);
    if (!d || !OPEN.includes(d.status) || (await quantities(donationId)).available <= 0) return;
    const next = await db.prepare(`SELECT organization_id FROM rescuerelay_donation_matches WHERE donation_id = ? AND eligible = 1 AND call_status = 'not_called' ORDER BY rank LIMIT 1`).get(donationId);
    if (!next) return;
    const orgId = next.organization_id as number;
    let callId: number;
    try {
      callId = (await requestOutboundCall({ eventId: `live:${donationId}:${orgId}`, donationId, organizationId: orgId })).result.callId;
    } catch (e) {
      // Not allowlisted, no consent, no valid number: skip this organization and move on.
      vlog('orchestrator.skip', { donationId, organizationId: orgId, message: (e as Error).message });
      await db.prepare(`UPDATE rescuerelay_donation_matches SET call_status='no_answer', response_reason=?, updated_at=? WHERE donation_id=? AND organization_id=?`).run(`Not called: ${(e as Error).message}`.slice(0, 200), nowIso(), donationId, orgId);
      await advanceMatching(donationId);
      continue;
    }
    const deadline = Date.now() + (config.voiceAgent.maxCallSeconds + 45) * 1000;
    for (;;) {
      const m = await db.prepare('SELECT call_status FROM rescuerelay_donation_matches WHERE donation_id = ? AND organization_id = ?').get(donationId, orgId);
      if (!m || !['calling', 'answered'].includes(m.call_status)) break;
      if (Date.now() > deadline) {
        vlog('orchestrator.call_timeout', { donationId, organizationId: orgId, callId });
        await getVoiceService().cancelCall(callId).catch(() => undefined);
        await updateCallStatus(callId, { eventId: `live:${callId}:timeout`, status: 'failed', reason: 'The call took too long and was ended.' });
        break;
      }
      await new Promise((r) => setTimeout(r, liveSettings.pollMs));
    }
  }
}

/**
 * Contacts organizations for a donation after it is registered.
 *
 * Simulated mode (the default): the seeded organizations answer according to their configured behavior, with a pause
 * between calls so a restaurant on the phone hears the updates one at a time.
 * Live mode: real calls through Twilio, only to numbers on the allowlist.
 */
const running = new Map<number, Promise<void>>();

export function kickOffMatching(donationId: number): Promise<void> {
  const existing = running.get(donationId);
  if (existing) return existing; // single-flight per donation
  const p = (async () => {
    if (config.voiceAgent.outboundMode === 'live') await runLiveCalls(donationId);
    else await runAutoSimulation(donationId, { stepDelayMs: config.voiceAgent.simulationStepMs });
  })().catch((e) => { vlog('orchestrator.error', { donationId, message: (e as Error).message }); }).finally(() => { running.delete(donationId); });
  running.set(donationId, p);
  return p;
}

/** Waits for every running orchestration. Tests use this so nothing outlives the test database. */
export async function settleOrchestrations(): Promise<void> {
  await Promise.all([...running.values()]);
}

/** After a restart in live mode, picks up donations that were still waiting for organizations. */
export async function resumeOpenDonations(): Promise<void> {
  if (config.voiceAgent.outboundMode !== 'live') return;
  const rows = await getDb().prepare(`SELECT id FROM rescuerelay_donations WHERE status IN ('awaiting_match','partially_matched') AND is_simulated = 0`).all();
  for (const r of rows) void kickOffMatching(r.id);
}
