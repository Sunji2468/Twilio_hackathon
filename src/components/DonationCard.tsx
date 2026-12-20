import { Link } from 'react-router-dom';
import { ArrowRight, Flame, PhoneCall } from 'lucide-react';
import type { DonationSummary } from '../lib/types';
import { donationLabel, donationTone, fmtRemaining, fmtTime } from '../lib/format';
import { useNow } from '../context/Session';
import { Pill, ProgressBar, SimBadge } from './ui';

export default function DonationCard({ d, showRestaurant }: { d: DonationSummary; showRestaurant?: boolean }) {
  const now = useNow(5000);
  const q = d.quantities; const rem = fmtRemaining(d.pickupDeadline, now);
  const active = ['needs_review', 'awaiting_match', 'partially_matched', 'matched', 'unmatched'].includes(d.status);
  const unit = d.trackingUnit === 'meals' ? 'meals' : 'units';
  return (
    <Link to={`/app/donations/${d.id}`} className="card block p-4 transition hover:border-forest-600 hover:shadow-md">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2"><b className="font-display text-lg">{showRestaurant ? d.restaurantName : d.items[0]?.name ?? 'Donation'}</b><span className="text-sm text-forest-800/75">{d.ref}</span></div>
          <div className="text-xs text-forest-800/75">{showRestaurant && d.items[0]?.name ? d.items[0].name + (d.items.length > 1 ? ` +${d.items.length - 1} more` : '') + ' · ' : d.items.length > 1 ? `${d.items.length} items · ` : ''}{q.offered} {unit}</div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">{active && rem.urgent && !rem.passed && <Pill tone="ember"><Flame className="h-3 w-3" />Urgent</Pill>}{d.simulated && <SimBadge />}<Pill tone={donationTone(d.status)}>{donationLabel(d.status)}</Pill></div>
      </div>
      <div className="mt-3"><ProgressBar label={`${unit} matched`} max={q.offered} segments={[{ value: q.collected, className: 'bg-emerald-700', label: 'Collected' }, { value: q.confirmed, className: 'bg-emerald-400', label: 'Confirmed' }, { value: q.reserved, className: 'bg-amber-400', label: 'Reserved' }]} /></div>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-forest-800/75">
        <span>{q.reserved + q.confirmed + q.collected}/{q.offered} {unit} matched · {q.collected} collected</span>
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1"><span className="flex items-center gap-1"><PhoneCall className="h-3 w-3" />{d.organizationsContacted} contacted</span><span>{active ? `${rem.text} left (by ${fmtTime(d.pickupDeadline)})` : `Deadline ${fmtTime(d.pickupDeadline)}`}</span><ArrowRight className="h-3.5 w-3.5" /></span>
      </div>
    </Link>
  );
}
