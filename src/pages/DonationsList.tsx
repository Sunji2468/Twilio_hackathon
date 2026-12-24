import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Plus } from 'lucide-react';
import { useApi } from '../lib/hooks';
import type { DonationSummary } from '../lib/types';
import { useSession } from '../context/Session';
import { Button, Card, EmptyState, ErrorNote, LoadFailed, PageHeader, Spinner } from '../components/ui';
import DonationCard from '../components/DonationCard';

const FILTERS = [['all', 'All'], ['active', 'Active'], ['completed', 'Completed'], ['closed', 'Expired / cancelled / unmatched']] as const;

export default function DonationsList() {
  const { user } = useSession();
  const { data, error, loading, reload } = useApi<{ donations: DonationSummary[] }>('/donations');
  const [f, setF] = useState<(typeof FILTERS)[number][0]>('all');
  const [q, setQ] = useState('');
  if (loading && !data) return <Spinner />;
  if (error && !data) return <LoadFailed message={error} onRetry={reload} />;
  const rows = (data?.donations ?? []).filter((d) => {
    if (f === 'active' && !['needs_review', 'awaiting_match', 'partially_matched', 'matched'].includes(d.status)) return false;
    if (f === 'completed' && !['completed', 'partially_completed'].includes(d.status)) return false;
    if (f === 'closed' && !['expired', 'cancelled', 'unmatched'].includes(d.status)) return false;
    const s = q.trim().toLowerCase();
    return !s || [d.ref, d.restaurantName, ...d.items.map((i) => i.name)].some((v) => v.toLowerCase().includes(s));
  });
  return (
    <div>
      <PageHeader title="Donations" subtitle="Every donation, whether it came from a simulated call or the form."
        actions={user?.role !== 'organization' ? <Link to="/app/donations/new"><Button icon={<Plus className="h-4 w-4" />}>New donation</Button></Link> : undefined} />
      <ErrorNote message={error} />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        {FILTERS.map(([k, l]) => <button key={k} onClick={() => setF(k)} className={`rounded-full px-3 py-1.5 text-sm font-medium ${f === k ? 'bg-forest-800 text-white' : 'bg-sage-100 hover:bg-sage-200'}`}>{l}</button>)}
        <input className="input ml-auto max-w-xs" placeholder="Search reference, restaurant, food" aria-label="Search donations" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      {rows.length === 0 ? <Card><EmptyState title="No donations match" /></Card> : <div className="grid gap-3 lg:grid-cols-2">{rows.map((d) => <DonationCard key={d.id} d={d} showRestaurant={user?.role !== 'restaurant'} />)}</div>}
    </div>
  );
}
