import { useState } from 'react';
import { Link } from 'react-router-dom';
import { BadgeCheck, Clock, MapPin, Search, Snowflake, Truck } from 'lucide-react';
import { api } from '../lib/api';
import { useApi } from '../lib/hooks';
import type { Org } from '../lib/types';
import { useSession } from '../context/Session';
import { CATEGORY_LABELS, ORG_TYPE_LABELS, type FoodCategory, type OrgType } from '../../shared/domain';
import { DAY_NAMES, fmtMinute } from '../lib/format';
import { Button, Card, EmptyState, ErrorNote, LoadFailed, Modal, Notice, PageHeader, Pill, Spinner, useAction } from '../components/ui';

function hoursSummary(o: Org) {
  if (!o.hours.length) return 'No listed hours';
  const first = o.hours[0];
  const same = o.hours.every((h) => h.openMinute === first.openMinute && h.closeMinute === first.closeMinute);
  if (same && first.openMinute === 0 && first.closeMinute === 1440) return o.hours.length === 7 ? 'Open 24 hours' : `${o.hours.map((h) => DAY_NAMES[h.dayOfWeek]).join(', ')} 24 hours`;
  if (same) return `${o.hours.length === 7 ? 'Daily' : o.hours.map((h) => DAY_NAMES[h.dayOfWeek]).join(', ')} ${fmtMinute(first.openMinute)} – ${fmtMinute(first.closeMinute % 1440)}`;
  return 'Varies by day';
}

export default function Directory() {
  const [q, setQ] = useState('');
  const { data, error, loading, reload } = useApi<{ organizations: Org[] }>(`/organizations?q=${encodeURIComponent(q)}`);
  const [sel, setSel] = useState<Org | null>(null);
  const { user } = useSession();
  const { busy, run } = useAction();
  const current = sel ? data?.organizations.find((o) => o.id === sel.id) ?? sel : null;
  return (
    <div>
      <PageHeader title="Organization directory" subtitle="Registered recipient organizations. Contact details are visible only to administrators and the organization itself." />
      <Notice tone="blue"><b>All organizations here are fictional demonstration records</b>, inspired by a Charlotte-area network. They are not real food banks or shelters, and none are actual participating partners.</Notice>
      <div className="relative my-4 max-w-md"><Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-forest-800/75" />
        <input className="input pl-9" placeholder="Search by name, address or type" aria-label="Search organizations" value={q} onChange={(e) => setQ(e.target.value)} /></div>
      {error && !data ? <LoadFailed message={error} onRetry={reload} /> : <ErrorNote message={error} />}
      {error && !data ? null : loading && !data ? <Spinner /> : !data?.organizations.length ? <Card><EmptyState title="No organizations match your search" /></Card> : (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">{data.organizations.map((o) => (
          <button key={o.id} onClick={() => setSel(o)} className="card p-4 text-left transition hover:border-forest-600 hover:shadow-md">
            <div className="flex items-start justify-between gap-2"><b className="font-display text-lg leading-tight">{o.name}</b>
              <Pill tone={o.verificationStatus === 'verified' ? 'green' : o.verificationStatus === 'pending' ? 'amber' : 'red'}>{o.verificationStatus === 'verified' && <BadgeCheck className="h-3 w-3" />}{o.verificationStatus}</Pill></div>
            <div className="mt-1 text-xs text-forest-800/75">{ORG_TYPE_LABELS[o.orgType as OrgType]}</div>
            <ul className="mt-3 space-y-1 text-xs text-forest-800/85">
              <li className="flex gap-1.5"><MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0" />{o.address}</li>
              <li className="flex gap-1.5"><Clock className="mt-0.5 h-3.5 w-3.5 shrink-0" />{hoursSummary(o)}{o.afterHours ? ' · after-hours pickups' : ''}</li>
              <li className="flex gap-1.5"><Truck className="mt-0.5 h-3.5 w-3.5 shrink-0" />{o.transport.replace('_', ' ')} · radius {o.maxRadiusMiles} mi</li>
              <li className="flex gap-1.5"><Snowflake className="mt-0.5 h-3.5 w-3.5 shrink-0" />Capacity {o.maxCapacity} · {o.availableCapacity} free</li>
            </ul>
            <div className="mt-3 flex flex-wrap gap-1.5"><Pill tone={o.currentlyAvailable ? 'green' : 'red'}>{o.currentlyAvailable ? 'Available' : 'Paused'}</Pill><Pill tone={o.autoCallConsent ? 'green' : 'neutral'}>{o.autoCallConsent ? 'Call consent' : 'No call consent'}</Pill></div>
          </button>))}</div>
      )}
      <Modal open={!!current} onClose={() => setSel(null)} title={current?.name ?? ''} wide>
        {current && (
          <div className="space-y-4 text-sm">
            <div className="flex flex-wrap gap-1.5"><Pill>{ORG_TYPE_LABELS[current.orgType as OrgType]}</Pill><Pill tone={current.verificationStatus === 'verified' ? 'green' : 'amber'}>{current.verificationStatus}</Pill><Pill>Fictional record</Pill></div>
            <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-2">
              <div><dt className="label">Address (simulated)</dt><dd>{current.address}<br /><span className="text-xs text-forest-800/75">{current.lat.toFixed(4)}, {current.lon.toFixed(4)}</span></dd></div>
              <div><dt className="label">Contact</dt><dd>{current.contactName ?? 'Hidden'}<br />{current.phone}{current.email ? <><br />{current.email}</> : null}{!current.contactName && <span className="block text-xs text-forest-800/75">Full contact details are private.</span>}</dd></div>
              <div><dt className="label">Operating hours</dt><dd>{current.hours.length ? current.hours.map((h) => <div key={h.dayOfWeek}>{DAY_NAMES[h.dayOfWeek]} {h.openMinute === 0 && h.closeMinute === 1440 ? '24 hours' : `${fmtMinute(h.openMinute)} – ${fmtMinute(h.closeMinute % 1440)}${h.closeMinute <= h.openMinute ? ' (next day)' : ''}`}</div>) : 'None listed'}</dd></div>
              <div><dt className="label">Capabilities</dt><dd>After-hours: {current.afterHours ? 'yes' : 'no'}<br />Automated calls: {current.autoCallConsent ? 'consented' : 'not consented'}<br />Transport: {current.transport.replace('_', ' ')}<br />Max travel radius: {current.maxRadiusMiles} mi<br />Max donation: {current.maxCapacity} units ({current.availableCapacity} free)<br />
                Storage: {[current.storage.refrigerated && 'refrigerated', current.storage.freezer && 'freezer', current.storage.hotHolding && 'hot holding', current.storage.dry && 'dry'].filter(Boolean).join(', ') || 'none listed'}<br />Availability: {current.currentlyAvailable ? 'accepting' : 'paused'}</dd></div>
            </dl>
            <div><div className="label">Accepted food categories</div><div className="flex flex-wrap gap-1.5">{current.categories.map((c) => <Pill key={c}>{CATEGORY_LABELS[c as FoodCategory]}</Pill>)}</div></div>
            {user?.role === 'admin' && (
              <div className="flex flex-wrap gap-2 border-t border-sage-200 pt-4">
                <Button small loading={busy === 'v'} disabled={current.verificationStatus === 'verified'} onClick={() => run('v', async () => { await api(`/organizations/${current.id}/verification`, { body: { status: 'verified' } }); reload(); }, 'Organization verified')}>Verify</Button>
                <Button small variant="danger" loading={busy === 'r'} disabled={current.verificationStatus === 'rejected'} onClick={() => run('r', async () => { await api(`/organizations/${current.id}/verification`, { body: { status: 'rejected' } }); reload(); }, 'Organization rejected')}>Reject</Button>
                <Link className="btn-secondary btn-sm" to={`/app/organization/settings?org=${current.id}`}>Edit settings</Link>
              </div>)}
          </div>
        )}
      </Modal>
    </div>
  );
}
