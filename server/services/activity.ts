import { EventEmitter } from 'node:events';
import { getDb } from '../db/connection';
import { nowIso } from './clock';
import type { RescueEvent, RescueEventType } from '../../shared/events';

/** In-process event bus. SSE clients subscribe to 'event'. Swap for a broker if scaled out. */
export const eventBus = new EventEmitter();
eventBus.setMaxListeners(200);

export interface LogInput {
  donationId: number | null;
  type: RescueEventType;
  actor: string;
  message: string;
  data?: Record<string, unknown>;
  simulated?: boolean;
}

export function logActivity(i: LogInput): RescueEvent {
  const at = nowIso();
  const data = i.data ?? {};
  const res = getDb().prepare(
    'INSERT INTO activity_logs (donation_id, type, actor, message, data, is_simulated, created_at) VALUES (?,?,?,?,?,?,?)',
  ).run(i.donationId, i.type, i.actor, i.message, JSON.stringify(data), i.simulated ? 1 : 0, at);
  const ev: RescueEvent = {
    id: Number(res.lastInsertRowid), type: i.type, donationId: i.donationId, at, actor: i.actor,
    message: i.message, data, simulated: !!i.simulated,
  };
  eventBus.emit('event', ev);
  return ev;
}

export function rowToEvent(r: Record<string, any>): RescueEvent {
  return { id: r.id, type: r.type, donationId: r.donation_id, at: r.created_at, actor: r.actor, message: r.message, data: JSON.parse(r.data), simulated: !!r.is_simulated };
}

export function notify(target: { restaurantId?: number | null; organizationId?: number | null }, donationId: number | null, title: string, body: string) {
  getDb().prepare('INSERT INTO notifications (restaurant_id, organization_id, donation_id, title, body, read, created_at) VALUES (?,?,?,?,?,0,?)')
    .run(target.restaurantId ?? null, target.organizationId ?? null, donationId, title, body, nowIso());
}
