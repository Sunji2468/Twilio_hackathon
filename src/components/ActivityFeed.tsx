import { Bot, CheckCircle2, Clock, PhoneCall, PhoneIncoming, PhoneOff, Search, Truck, Utensils, XCircle } from 'lucide-react';
import { fmtTime } from '../lib/format';
import type { ActivityRow } from '../lib/types';
import { SimBadge } from './ui';

const ICONS: Record<string, { icon: typeof Bot; cls: string }> = {
  'call.inbound_received': { icon: PhoneIncoming, cls: 'bg-ember-700 text-white' },
  'donation.created': { icon: Utensils, cls: 'bg-ember-700 text-white' },
  'matching.completed': { icon: Search, cls: 'bg-sky-700 text-white' },
  'matching.expanded': { icon: Search, cls: 'bg-sky-700 text-white' },
  'call.outbound_initiated': { icon: PhoneCall, cls: 'bg-sky-700 text-white' },
  'call.ringing': { icon: PhoneCall, cls: 'bg-sky-700 text-white' },
  'call.answered': { icon: PhoneCall, cls: 'bg-sky-700 text-white' },
  'call.declined': { icon: XCircle, cls: 'bg-red-700 text-white' },
  'call.no_answer': { icon: PhoneOff, cls: 'bg-amber-500 text-white' },
  'call.accepted': { icon: CheckCircle2, cls: 'bg-emerald-700 text-white' },
  'call.partial_accepted': { icon: CheckCircle2, cls: 'bg-emerald-700 text-white' },
  'reservation.confirmed': { icon: CheckCircle2, cls: 'bg-emerald-700 text-white' },
  'pickup.status_changed': { icon: Truck, cls: 'bg-sky-700 text-white' },
  'pickup.eta_changed': { icon: Truck, cls: 'bg-sky-700 text-white' },
  'donation.edited': { icon: CheckCircle2, cls: 'bg-sky-700 text-white' },
  'pickup.handover_completed': { icon: CheckCircle2, cls: 'bg-emerald-700 text-white' },
  'donation.completed': { icon: CheckCircle2, cls: 'bg-emerald-700 text-white' },
  'donation.expired': { icon: Clock, cls: 'bg-red-700 text-white' },
  'donation.cancelled': { icon: XCircle, cls: 'bg-red-700 text-white' },
  'reservation.expired': { icon: Clock, cls: 'bg-red-700 text-white' },
};

export default function ActivityFeed({ items, numbered = false, showRef = false, empty = 'No activity yet.' }: { items: ActivityRow[]; numbered?: boolean; showRef?: boolean; empty?: string }) {
  if (!items.length) return <p className="p-5 text-sm text-forest-800/75">{empty}</p>;
  return (
    <ol className="divide-y divide-sage-100">
      {items.map((e, i) => {
        const meta = ICONS[e.type] ?? { icon: Bot, cls: 'bg-forest-700 text-white' };
        return (
          <li key={e.id} className="flex gap-3 px-5 py-3 animate-fadeUp">
            <span className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full ${meta.cls}`}>{numbered ? <span className="text-xs font-bold">{i + 1}</span> : <meta.icon className="h-3.5 w-3.5" />}</span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center justify-between gap-x-3">
                <span className="text-sm font-semibold">{e.message}</span>
                <time className="shrink-0 text-xs font-medium tabular-nums text-forest-800/75" dateTime={e.at}>{fmtTime(e.at)}</time>
              </div>
              <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-forest-800/75">
                <span>{e.actor}</span>{showRef && e.donationRef && <span>· {e.donationRef}</span>}{e.simulated && <SimBadge />}
              </div>
            </div>
          </li>
        );
      })}
    </ol>
  );
}
