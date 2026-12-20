import { useState } from 'react';
import { useApi } from '../lib/hooks';
import type { PickupRow } from '../lib/types';
import { Card, EmptyState, ErrorNote, LoadFailed, PageHeader, Spinner } from '../components/ui';
import { PickupFromRow } from './RestaurantDashboard';

const TABS = [['open', 'In progress'], ['done', 'Completed'], ['cancelled', 'Cancelled']] as const;

export default function Pickups() {
  const { data, error, loading, reload } = useApi<{ pickups: PickupRow[] }>('/pickups');
  const [tab, setTab] = useState<(typeof TABS)[number][0]>('open');
  if (loading && !data) return <Spinner />;
  if (error && !data) return <LoadFailed message={error} onRetry={reload} />;
  const rows = (data?.pickups ?? []).filter((p) => (tab === 'open' ? !['completed', 'cancelled'].includes(p.status) : tab === 'done' ? p.status === 'completed' : p.status === 'cancelled'));
  return (
    <div>
      <PageHeader title="Pickup coordination" subtitle="Confirm, track and complete pickups. Each pickup has its own confirmation code." />
      <ErrorNote message={error} />
      <div className="mb-4 flex gap-2">{TABS.map(([k, l]) => <button key={k} onClick={() => setTab(k)} className={`rounded-full px-3 py-1.5 text-sm font-medium ${tab === k ? 'bg-forest-800 text-white' : 'bg-sage-100 hover:bg-sage-200'}`}>{l}</button>)}</div>
      {rows.length === 0 ? <Card><EmptyState title="No pickups here" body="Pickups appear after an organization accepts a donation." /></Card>
        : <div className="grid gap-3 lg:grid-cols-2">{rows.map((p) => <PickupFromRow key={p.id} p={p} onChanged={reload} />)}</div>}
    </div>
  );
}
