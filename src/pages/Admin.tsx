import { useState } from 'react';
import { Link } from 'react-router-dom';
import { PhoneIncoming, PhoneOutgoing, Search, ShieldCheck } from 'lucide-react';
import { api } from '../lib/api';
import { useApi } from '../lib/hooks';
import type { ActivityRow, CallDto, DonationSummary, Org } from '../lib/types';
import { useSession } from '../context/Session';
import { callLabel, callTone, donationLabel, donationTone, fmtDateTime, fmtTime } from '../lib/format';
import { Button, Card, CardHeader, EmptyState, ErrorNote, LoadFailed, PageHeader, Pill, SimBadge, Spinner, Stat, useAction } from '../components/ui';
import ActivityFeed from '../components/ActivityFeed';
import AccountApprovals from '../components/AccountApprovals';
import type { AnalyticsData } from './Analytics';

const TABS = [['active', 'Active donations'], ['review', 'Review queue'], ['outcomes', 'Matches & expiries'], ['calls', 'Agent call log'], ['orgs', 'Verification'], ['accounts', 'Account approvals']] as const;

export default function Admin() {
  const { user } = useSession();
  const [tab, setTab] = useState<(typeof TABS)[number][0]>('active');
  const don = useApi<{ donations: DonationSummary[] }>('/donations');
  const calls = useApi<{ calls: CallDto[] }>('/calls');
  const orgs = useApi<{ organizations: Org[] }>('/organizations');
  const an = useApi<AnalyticsData>('/analytics');
  const act = useApi<{ activity: ActivityRow[] }>('/activity?limit=30');
  const { busy, run } = useAction();
  const [callQ, setCallQ] = useState('');
  if (user && user.role !== 'admin') return <Card><EmptyState title="Administrator view" body="Switch to the Administrator demo user to see operations." /></Card>;
  if (don.loading && !don.data) return <Spinner />;
  if (don.error && !don.data) return <LoadFailed message={don.error} onRetry={don.reload} />;
  const all = don.data?.donations ?? [];
  const active = all.filter((d) => ['awaiting_match', 'partially_matched', 'matched', 'unmatched'].includes(d.status));
  const review = all.filter((d) => d.status === 'needs_review');
  const failed = all.filter((d) => ['expired', 'unmatched', 'cancelled'].includes(d.status));
  const success = all.filter((d) => ['completed', 'partially_completed'].includes(d.status));
  const cq = callQ.trim().toLowerCase();
  const callRows = (calls.data?.calls ?? []).filter((c) => !cq || [c.partyName, c.donationRef ?? '', c.status, c.summary ?? ''].some((v) => v.toLowerCase().includes(cq)));
  const pending = (orgs.data?.organizations ?? []).filter((o) => o.verificationStatus !== 'verified');

  const verify = (id: number, status: string) => run(`v${id}`, async () => { await api(`/organizations/${id}/verification`, { body: { status } }); orgs.reload(); }, `Organization ${status}`);
  const approve = (id: number) => run(`a${id}`, async () => { await api(`/donations/${id}/approve-review`, { body: {} }); don.reload(); }, 'Approved for matching');

  return (
    <div>
      <PageHeader title="Operations" subtitle="Monitor donations, agent activity and verification across the network." />
      <ErrorNote message={don.error} />
      <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Stat label="Active donations" value={active.length} /><Stat label="Needs review" value={review.length} tone={review.length ? 'ember' : undefined} />
        <Stat label="Successful rescues" value={success.length} /><Stat label="Unsuccessful" value={failed.length} hint="Expired, unmatched, cancelled" />
        <Stat label="Orgs awaiting verification" value={pending.length} />
      </div>
      <div className="mb-4 flex flex-wrap gap-2">{TABS.map(([k, l]) => <button key={k} onClick={() => setTab(k)} className={`rounded-full px-3 py-1.5 text-sm font-medium ${tab === k ? 'bg-forest-800 text-white' : 'bg-sage-100 hover:bg-sage-200'}`}>{l}{k === 'review' && review.length ? ` (${review.length})` : ''}</button>)}</div>

      {tab === 'active' && (
        <div className="grid gap-6 xl:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
          <Card><CardHeader title="Active donations" /><div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Scrollable table"><table className="w-full min-w-[640px]"><thead className="border-b border-sage-200"><tr><th className="th">Ref</th><th className="th">Restaurant</th><th className="th">Matched</th><th className="th">Deadline</th><th className="th">Status</th></tr></thead>
            <tbody className="divide-y divide-sage-100">{active.length === 0 && <tr><td className="td" colSpan={5}>No active donations.</td></tr>}
              {active.map((d) => <tr key={d.id} className="hover:bg-sage-50"><td className="td"><Link className="font-semibold underline" to={`/app/donations/${d.id}`}>{d.ref}</Link> {d.simulated && <SimBadge />}</td><td className="td">{d.restaurantName}</td>
                <td className="td tabular-nums">{d.quantities.reserved + d.quantities.confirmed + d.quantities.collected}/{d.quantities.offered}</td><td className="td">{fmtTime(d.pickupDeadline)}</td><td className="td"><Pill tone={donationTone(d.status)}>{donationLabel(d.status)}</Pill></td></tr>)}</tbody></table></div></Card>
          <Card><CardHeader title="Live activity" /><div className="max-h-[32rem] overflow-y-auto" tabIndex={0} role="region" aria-label="Live activity"><ActivityFeed items={act.data?.activity ?? []} showRef /></div></Card>
        </div>
      )}

      {tab === 'review' && (
        <Card><CardHeader title="Manual review queue" subtitle="Incomplete or incompatible donations are held here. No organization is contacted until an operator approves. Approval does not certify food safety." />
          {review.length === 0 ? <EmptyState title="Nothing to review" /> : <ul className="divide-y divide-sage-100">{review.map((d) => (
            <li key={d.id} className="flex flex-wrap items-start justify-between gap-3 p-5"><div><Link to={`/app/donations/${d.id}`} className="font-semibold underline">{d.ref} · {d.restaurantName}</Link>
              <ul className="mt-1 list-disc pl-5 text-sm text-forest-800/80">{d.reviewReasons.map((r) => <li key={r}>{r}</li>)}</ul></div>
              <div className="flex gap-2"><Link className="btn-secondary btn-sm" to={`/app/donations/${d.id}`}>Open</Link><Button small icon={<ShieldCheck className="h-4 w-4" />} loading={busy === `a${d.id}`} onClick={() => approve(d.id)}>Approve for matching</Button></div></li>))}</ul>}</Card>
      )}

      {tab === 'outcomes' && (
        <div className="grid gap-6 lg:grid-cols-2">
          <Card><CardHeader title="Successful matches" subtitle="At least one confirmed handover." /><ul className="divide-y divide-sage-100">{success.length === 0 && <li className="p-5 text-sm">None yet.</li>}
            {success.slice(0, 12).map((d) => <li key={d.id} className="flex items-center justify-between gap-2 px-5 py-3 text-sm"><Link className="font-semibold underline" to={`/app/donations/${d.id}`}>{d.ref} · {d.restaurantName}</Link><span>{d.quantities.collected}/{d.quantities.offered} collected</span></li>)}</ul></Card>
          <Card><CardHeader title="Unsuccessful and expired" subtitle="Reasons are recorded, never hidden." /><ul className="divide-y divide-sage-100">{failed.length === 0 && <li className="p-5 text-sm">None.</li>}
            {failed.map((d) => <li key={d.id} className="px-5 py-3 text-sm"><div className="flex items-center justify-between gap-2"><Link className="font-semibold underline" to={`/app/donations/${d.id}`}>{d.ref} · {d.restaurantName}</Link><Pill tone={donationTone(d.status)}>{donationLabel(d.status)}</Pill></div>
              <p className="mt-0.5 text-xs text-forest-800/75">{d.status === 'cancelled' ? d.cancelReason : d.unmatchedReason ?? 'Deadline passed'}</p></li>)}</ul></Card>
          {an.data && <Card className="lg:col-span-2"><div className="grid grid-cols-2 gap-3 p-5 sm:grid-cols-4"><Stat label="Success rate" value={an.data.successRate == null ? '—' : `${an.data.successRate}%`} /><Stat label="Avg matching" value={an.data.avgMatchingMinutes == null ? '—' : `${an.data.avgMatchingMinutes}m`} />
            <Stat label="Avg pickup" value={an.data.avgPickupMinutes == null ? '—' : `${an.data.avgPickupMinutes}m`} /><Stat label="Meals rescued (recorded)" value={an.data.recorded.mealsCollected} /></div>
            <div className="border-t border-sage-200 p-4 text-sm"><Link className="font-semibold underline" to="/app/analytics">Open full analytics</Link></div></Card>}
        </div>
      )}

      {tab === 'calls' && (
        <Card><CardHeader title="Agent call log" subtitle="All calls shown are simulated in this build." action={<div className="relative"><Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-forest-800/75" /><input className="input w-64 pl-9" placeholder="Search calls" aria-label="Search calls" value={callQ} onChange={(e) => setCallQ(e.target.value)} /></div>} />
          <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Scrollable table"><table className="w-full min-w-[820px]"><thead className="border-b border-sage-200"><tr><th className="th">Started</th><th className="th">Dir.</th><th className="th">Party</th><th className="th">Donation</th><th className="th">Status</th><th className="th">Result</th><th className="th">Summary</th></tr></thead>
            <tbody className="divide-y divide-sage-100">{callRows.length === 0 && <tr><td className="td" colSpan={7}>No calls.</td></tr>}
              {callRows.map((c) => <tr key={c.id}><td className="td whitespace-nowrap">{fmtDateTime(c.startedAt)}<div className="text-xs text-forest-800/75">#{c.id}{c.endedAt ? ` · ended ${fmtTime(c.endedAt)}` : ''}</div></td>
                <td className="td">{c.direction === 'inbound' ? <PhoneIncoming className="h-4 w-4 text-sky-700" aria-label="Inbound" /> : <PhoneOutgoing className="h-4 w-4 text-forest-700" aria-label="Outbound" />}</td>
                <td className="td">{c.partyName}<div>{c.simulated && <SimBadge label="Simulated call" />}</div></td>
                <td className="td">{c.donationId ? <Link className="underline" to={`/app/donations/${c.donationId}`}>{c.donationRef}</Link> : '—'}</td><td className="td"><Pill tone={callTone(c.status)}>{callLabel(c.status)}</Pill></td>
                <td className="td text-xs">{c.acceptedQuantity != null ? `Accepted ${c.acceptedQuantity} · ETA ${fmtTime(c.estimatedPickupAt)}` : c.failureReason ?? '—'}</td><td className="td max-w-xs text-xs text-forest-800/80">{c.summary ?? '—'}</td></tr>)}</tbody></table></div></Card>
      )}

      {tab === 'accounts' && <AccountApprovals />}
      {tab === 'orgs' && (
        <Card><CardHeader title="Organization verification" subtitle="Only verified organizations are matched." />
          <ul className="divide-y divide-sage-100">{(orgs.data?.organizations ?? []).map((o) => (
            <li key={o.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3"><div><b>{o.name}</b><div className="text-xs text-forest-800/75">{o.address}</div></div>
              <div className="flex items-center gap-2"><Pill tone={o.verificationStatus === 'verified' ? 'green' : o.verificationStatus === 'pending' ? 'amber' : 'red'}>{o.verificationStatus}</Pill>
                {o.verificationStatus !== 'verified' && <Button small loading={busy === `v${o.id}`} onClick={() => verify(o.id, 'verified')}>Verify</Button>}
                {o.verificationStatus !== 'rejected' && <Button small variant="danger" onClick={() => verify(o.id, 'rejected')}>Reject</Button>}</div></li>))}</ul></Card>
      )}
    </div>
  );
}
