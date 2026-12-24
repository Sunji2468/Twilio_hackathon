import { useState } from 'react';
import { Check, MapPin, Plus, Trash2, X } from 'lucide-react';
import { api } from '../lib/api';
import { useApi } from '../lib/hooks';
import { fmtDateTime } from '../lib/format';
import { Button, Card, CardHeader, EmptyState, ErrorNote, Pill, Spinner, useAction } from './ui';

interface PendingAccount {
  type: 'restaurant' | 'organization'; id: number; name: string; address: string; contactName: string; email: string | null;
  verificationStatus: string; geocodeStatus: string; createdAt: string; phones: { id: number; phone: string; label: string }[];
}

/** Administrator queue: approve or reject registrations, fix addresses that could not be located, manage authorized phone numbers. */
export default function AccountApprovals() {
  const q = useApi<{ accounts: PendingAccount[] }>('/admin/accounts/pending');
  const { busy, run } = useAction();
  const [coords, setCoords] = useState<Record<string, { lat: string; lon: string }>>({});
  const [newPhone, setNewPhone] = useState<Record<string, string>>({});
  if (q.loading && !q.data) return <Spinner />;
  const accounts = q.data?.accounts ?? [];
  const key = (a: PendingAccount) => `${a.type}-${a.id}`;
  const decide = (a: PendingAccount, status: 'verified' | 'rejected') =>
    run(`d${key(a)}`, async () => { await api(`/admin/accounts/${a.type}/${a.id}/verification`, { body: { status } }); q.reload(); }, status === 'verified' ? `${a.name} approved` : `${a.name} rejected`);
  const saveCoords = (a: PendingAccount) => run(`c${key(a)}`, async () => {
    const c = coords[key(a)];
    await api(`/admin/accounts/${a.type}/${a.id}/coordinates`, { body: { lat: Number(c?.lat), lon: Number(c?.lon) } });
    q.reload();
  }, 'Coordinates saved');
  const addPhone = (a: PendingAccount) => run(`p${key(a)}`, async () => {
    await api(`/admin/accounts/${a.type}/${a.id}/phones`, { body: { phone: newPhone[key(a)] ?? '' } });
    setNewPhone({ ...newPhone, [key(a)]: '' });
    q.reload();
  }, 'Phone number added');
  const removePhone = (id: number) => run(`r${id}`, async () => { await api(`/admin/accounts/phones/${id}`, { method: 'DELETE' }); q.reload(); }, 'Phone number removed');
  return (
    <Card>
      <CardHeader title="Account approvals" subtitle="New registrations stay inactive until approved. Callers from a pending account are told it is awaiting approval." />
      <ErrorNote message={q.error} />
      {accounts.length === 0 ? <EmptyState title="Nothing waiting" body="All registered restaurants and organizations are approved." /> : (
        <ul className="divide-y divide-sage-100">
          {accounts.map((a) => (
            <li key={key(a)} className="space-y-3 p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="font-semibold">{a.name} <Pill tone="neutral">{a.type}</Pill> <Pill tone={a.verificationStatus === 'rejected' ? 'red' : 'amber'}>{a.verificationStatus}</Pill></div>
                  <div className="text-sm text-forest-800/80">{a.address}</div>
                  <div className="text-xs text-forest-800/70">{a.contactName}{a.email ? ` · ${a.email}` : ''} · registered {fmtDateTime(a.createdAt)}</div>
                </div>
                <div className="flex gap-2">
                  <Button small icon={<Check className="h-4 w-4" />} loading={busy === `d${key(a)}`} disabled={a.geocodeStatus === 'failed'} onClick={() => decide(a, 'verified')}>Approve</Button>
                  <Button small variant="danger" icon={<X className="h-4 w-4" />} onClick={() => decide(a, 'rejected')}>Reject</Button>
                </div>
              </div>
              {a.geocodeStatus === 'failed' && (
                <div className="flex flex-wrap items-end gap-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm">
                  <span className="flex items-center gap-1 font-medium"><MapPin className="h-4 w-4" />Address not located. Enter coordinates before approving.</span>
                  <input className="input w-32" placeholder="Latitude" aria-label="Latitude" value={coords[key(a)]?.lat ?? ''} onChange={(e) => setCoords({ ...coords, [key(a)]: { lat: e.target.value, lon: coords[key(a)]?.lon ?? '' } })} />
                  <input className="input w-32" placeholder="Longitude" aria-label="Longitude" value={coords[key(a)]?.lon ?? ''} onChange={(e) => setCoords({ ...coords, [key(a)]: { lat: coords[key(a)]?.lat ?? '', lon: e.target.value } })} />
                  <Button small variant="secondary" loading={busy === `c${key(a)}`} onClick={() => saveCoords(a)}>Save</Button>
                </div>
              )}
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span className="text-xs font-semibold uppercase tracking-wide text-forest-800/70">Authorized numbers</span>
                {a.phones.map((p) => (
                  <span key={p.id} className="inline-flex items-center gap-1 rounded-full bg-sage-100 px-2.5 py-1">{p.phone}
                    {a.phones.length > 1 && <button className="text-forest-800/60 hover:text-red-700" aria-label={`Remove ${p.phone}`} onClick={() => removePhone(p.id)}><Trash2 className="h-3.5 w-3.5" /></button>}
                  </span>
                ))}
                <input className="input w-40" placeholder="Add number" aria-label="Add phone number" value={newPhone[key(a)] ?? ''} onChange={(e) => setNewPhone({ ...newPhone, [key(a)]: e.target.value })} />
                <Button small variant="secondary" icon={<Plus className="h-4 w-4" />} onClick={() => addPhone(a)} disabled={!(newPhone[key(a)] ?? '').trim()}>Add</Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
