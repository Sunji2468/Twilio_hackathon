import { getDb } from '../db/connection';
import { nowIso } from './clock';
import type { RescueEvent, RescueEventType } from '../../shared/events';

type Listener = (ev: RescueEvent) => unknown;
/**
 * In-process event bus. SSE clients and the tracking service subscribe to 'event'. Swap for a broker if scaled out.
 * `emitAsync` waits for every listener, so listeners that touch the database finish inside the caller's transaction
 * (as they did when everything was synchronous).
 */
class AsyncEventBus {
  private listeners = new Set<Listener>();
  on(_event: 'event', fn: Listener) { this.listeners.add(fn); return this; }
  off(_event: 'event', fn: Listener) { this.listeners.delete(fn); return this; }
  async emitAsync(ev: RescueEvent): Promise<void> {
    for (const l of [...this.listeners]) {
      try { await l(ev); } catch (e) { console.error('event listener failed', ev.type, e); }
    }
  }
}
export const eventBus = new AsyncEventBus();

export interface LogInput {
  donationId: number | null;
  type: RescueEventType;
  actor: string;
  message: string;
  data?: Record<string, unknown>;
  simulated?: boolean;
}

export async function logActivity(i: LogInput): Promise<RescueEvent> {
  const at = nowIso();
  const data = i.data ?? {};
  const id = await getDb().prepare(
    'INSERT INTO rescuerelay_activity_logs (donation_id, type, actor, message, data, is_simulated, created_at) VALUES (?,?,?,?,?,?,?)',
  ).insert(i.donationId, i.type, i.actor, i.message, JSON.stringify(data), i.simulated ? 1 : 0, at);
  const ev: RescueEvent = {
    id, type: i.type, donationId: i.donationId, at, actor: i.actor,
    message: i.message, data, simulated: !!i.simulated,
  };
  await eventBus.emitAsync(ev);
  return ev;
}

export function rowToEvent(r: Record<string, any>): RescueEvent {
  return { id: r.id, type: r.type, donationId: r.donation_id, at: r.created_at, actor: r.actor, message: r.message, data: JSON.parse(r.data), simulated: !!r.is_simulated };
}

export async function notify(target: { restaurantId?: number | null; organizationId?: number | null }, donationId: number | null, title: string, body: string) {
  await getDb().prepare('INSERT INTO rescuerelay_notifications (restaurant_id, organization_id, donation_id, title, body, read, created_at) VALUES (?,?,?,?,?,0,?)')
    .run(target.restaurantId ?? null, target.organizationId ?? null, donationId, title, body, nowIso());
}
