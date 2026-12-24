import { config } from '../../config';
import { runAutoSimulation } from '../SimulationDriver';
import { vlog } from '../log';

/**
 * Contacts organizations for a donation after it is registered.
 *
 * Simulated mode (the default): the seeded organizations answer according to their configured behavior, with a pause
 * between calls so a restaurant on the phone hears the updates one at a time. Real outbound calls arrive with the
 * live orchestrator; until then live mode contacts no one.
 */
const running = new Map<number, Promise<void>>();

export function kickOffMatching(donationId: number): Promise<void> {
  const existing = running.get(donationId);
  if (existing) return existing; // single-flight per donation
  const p = (async () => {
    if (config.voiceAgent.outboundMode !== 'simulated') { vlog('orchestrator.skipped', { donationId, mode: config.voiceAgent.outboundMode }); return; }
    await runAutoSimulation(donationId, { stepDelayMs: config.voiceAgent.simulationStepMs });
  })().catch((e) => { vlog('orchestrator.error', { donationId, message: (e as Error).message }); }).finally(() => { running.delete(donationId); });
  running.set(donationId, p);
  return p;
}

/** Waits for every running orchestration. Tests use this so nothing outlives the test database. */
export async function settleOrchestrations(): Promise<void> {
  await Promise.all([...running.values()]);
}
