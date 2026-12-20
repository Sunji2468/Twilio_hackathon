import { Link } from 'react-router-dom';
import { Plus } from 'lucide-react';
import { useApi } from '../lib/hooks';
import type { ActivityRow, DonationSummary, PickupRow } from '../lib/types';
import { useSession } from '../context/Session';
import { Button, Card, CardHeader, EmptyState, ErrorNote, LoadFailed, PageHeader, Spinner, Stat } from '../components/ui';
import ActivityFeed from '../components/ActivityFeed';
import DonationCard from '../components/DonationCard';
import PickupCard from '../components/PickupCard';
import { DonationLiveSummary } from '../components/LiveTrackingPanel';

interface Analytics { totalDonations: number; completedRescues: number; recorded: { mealsCollected: number }; estimated: { meals: number } }

export default function RestaurantDashboard() {
  const { user } = useSession();
  const don = useApi<{ donations: DonationSummary[] }>('/donations');
  const act = useApi<{ activity: ActivityRow[] }>('/activity?limit=25');
  const pk = useApi<{ pickups: PickupRow[] }>('/pickups');
  const an = useApi<Analytics>('/analytics');
  if (user && user.role !== 'restaurant') return <Notice />;
  if (don.loading && !don.data) return <Spinner />;
  if (don.error && !don.data) return <LoadFailed message={don.error} onRetry={don.reload} />;
  const all = don.data?.donations ?? [];
  const active = all.filter((d) => ['needs_review', 'awaiting_match', 'partially_matched', 'matched', 'unmatched'].includes(d.status));
  const waiting = all.filter((d) => ['awaiting_match', 'unmatched', 'needs_review'].includes(d.status));
  const confirmed = (pk.data?.pickups ?? []).filter((p) => ['confirmed', 'preparing', 'en_route', 'arrived', 'food_collected'].includes(p.status));
  const awaitingConfirm = (pk.data?.pickups ?? []).filter((p) => p.status === 'awaiting_confirmation');
  const completed = all.filter((d) => ['completed', 'partially_completed'].includes(d.status));
  const past = all.filter((d) => !active.includes(d));
  return (
    <div>
      <PageHeader title={`Good evening${user ? ', ' + user.name.split(' · ')[1] : ''}`} subtitle="Track surplus food from your call to confirmed handover. Food counts as rescued only after you confirm the handover."
        actions={<Link to="/app/donations/new"><Button icon={<Plus className="h-4 w-4" />}>New donation</Button></Link>} />
      <ErrorNote message={don.error} />
      <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Stat label="Active donations" value={active.length} />
        <Stat label="Awaiting a match" value={waiting.length} tone={waiting.length ? 'ember' : undefined} />
        <Stat label="Confirmed pickups" value={confirmed.length} hint={awaitingConfirm.length ? `${awaitingConfirm.length} need your confirmation` : undefined} />
        <Stat label="Completed donations" value={completed.length} />
        <Stat label="Estimated meals rescued" value={an.data?.estimated.meals ?? '—'} hint="From recorded handovers only" />
      </div>

      {awaitingConfirm.length > 0 && (
        <Card><CardHeader title="Waiting for your confirmation" subtitle="Organizations accepted these donations. Confirm to lock in the pickup." />
          <div className="space-y-3 p-4">{awaitingConfirm.map((p) => <PickupFromRow key={p.id} p={p} onChanged={pk.reload} />)}</div></Card>
      )}

      {confirmed.length > 0 && (
        <Card className="mt-6"><CardHeader title="Pickups on the way" subtitle="Live location appears only when the collector shares it from their pickup link." />
          <div className="space-y-4 p-4">{[...new Map(confirmed.map((p) => [p.donationId, p])).values()].map((p) => <DonationLiveSummary key={p.donationId} donationId={p.donationId} label={p.donationRef} />)}
            <p className="text-xs text-forest-800/75">Open a donation for the coordinate view and full pickup details.</p></div></Card>
      )}

      <div className="mt-6 grid gap-6 xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        <div className="space-y-6">
          <section><h2 className="mb-3 text-xl font-semibold">Active donations</h2>
            {active.length === 0 ? <Card><EmptyState title="No active donations" body="When you have surplus food, call the RescueRelay line or submit it here." action={<Link to="/app/donations/new"><Button>Submit a donation</Button></Link>} /></Card>
              : <div className="space-y-3">{active.map((d) => <DonationCard key={d.id} d={d} />)}</div>}</section>
          <section><h2 className="mb-3 text-xl font-semibold">Previous donations</h2>
            {past.length === 0 ? <Card><EmptyState title="Nothing here yet" /></Card> : <div className="space-y-3">{past.slice(0, 8).map((d) => <DonationCard key={d.id} d={d} />)}</div>}
            {past.length > 8 && <Link to="/app/donations" className="mt-3 inline-block text-sm font-semibold text-forest-700 underline">View all donations</Link>}</section>
        </div>
        <Card className="h-fit"><CardHeader title="Live rescue activity" subtitle="Calls, matches and pickups for your restaurant." />
          <div className="max-h-[40rem] overflow-y-auto" tabIndex={0} role="region" aria-label="Live rescue activity"><ActivityFeed items={act.data?.activity ?? []} showRef empty="No activity yet. Submit a donation or use the voice simulator." /></div></Card>
      </div>
    </div>
  );
}

function Notice() { return <Card><EmptyState title="This dashboard is for restaurants" body="Use the demo user switcher in the header to pick a restaurant." /></Card>; }

export function PickupFromRow({ p, onChanged }: { p: PickupRow; onChanged: () => void }) {
  return <PickupCard onChanged={onChanged} p={{ pickupId: p.id, organizationName: p.organizationName, quantity: p.quantity, status: p.status, confirmationCode: p.confirmationCode, estimatedPickupAt: p.estimatedPickupAt,
    pickupContact: p.pickupContact, expiresAt: p.expiresAt, collectedQuantity: p.collectedQuantity, donationRef: p.donationRef, simulated: p.simulated, restaurantName: p.restaurantName,
    contactConsent: p.contactConsent, cancelReason: p.cancelReason, pickupInstructions: p.pickupInstructions, pickupAddress: p.pickupAddress }} />;
}
