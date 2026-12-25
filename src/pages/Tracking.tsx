import { Fragment, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { AlertTriangle, ChevronDown, ChevronUp, Flame, ListChecks, Pencil, PhoneCall, Search, ShieldCheck, XCircle } from 'lucide-react';
import { api } from '../lib/api';
import { useApi } from '../lib/hooks';
import type { DonationDetail } from '../lib/types';
import { callLabel, callTone, donationLabel, donationTone, EXCLUSION_LABELS, fmtDateTime, fmtRemaining, fmtTime, titleCase, toLocalInput } from '../lib/format';
import { CATEGORY_LABELS, STORAGE_LABELS, type FoodCategory, type StorageMethod } from '../../shared/domain';
import { useNow, useSession } from '../context/Session';
import { Button, Card, CardHeader, ErrorNote, Field, Modal, Notice, PageHeader, Pill, ProgressBar, SimBadge, Spinner, Stat, useAction } from '../components/ui';
import ActivityFeed from '../components/ActivityFeed';
import PickupCard from '../components/PickupCard';
import { buildScene, TrackingVisualization } from '../components/tracking';
import { LiveTrackingView } from '../components/LiveTrackingPanel';
import { useLiveTracks } from '../tracking/useLiveTracks';
import { toSceneVehicles } from '../tracking/vehicleAdapter';

export default function Tracking() {
  const id = Number(useParams().id);
  const { data: d, error, loading, reload } = useApi<DonationDetail>(`/donations/${id}`);
  const { user, lastEvents } = useSession();
  const now = useNow();
  const { busy, run } = useAction();
  const [sel, setSel] = useState<number | null>(null);
  const [expanded, setExpanded] = useState<number | null>(null);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [editOpen, setEditOpen] = useState(false);
  const [edit, setEdit] = useState({ contactName: '', contactPhone: '', deadline: '', windowStart: '', instructions: '', handling: '' });
  const openEdit = () => {
    if (!d) return;
    setEdit({ contactName: d.restaurant.contactName, contactPhone: '', deadline: toLocalInput(d.pickupDeadline), windowStart: toLocalInput(d.pickupWindowStart), instructions: d.pickupInstructions ?? '', handling: d.specialHandling ?? '' });
    setEditOpen(true);
  };
  const saveEdit = async () => {
    if (!d) return;
    const body: Record<string, unknown> = {};
    if (edit.contactName.trim() && edit.contactName.trim() !== d.restaurant.contactName) body.contactName = edit.contactName.trim();
    if (edit.contactPhone.trim()) body.contactPhone = edit.contactPhone.trim();
    if (edit.deadline && toLocalInput(d.pickupDeadline) !== edit.deadline) body.pickupDeadline = new Date(edit.deadline).toISOString();
    if (toLocalInput(d.pickupWindowStart) !== edit.windowStart) body.pickupWindowStart = edit.windowStart ? new Date(edit.windowStart).toISOString() : null;
    if ((d.pickupInstructions ?? '') !== edit.instructions.trim()) body.pickupInstructions = edit.instructions.trim() || null;
    if ((d.specialHandling ?? '') !== edit.handling.trim()) body.specialHandling = edit.handling.trim() || null;
    if (!Object.keys(body).length) { setEditOpen(false); return; }
    const r = await run('edit', async () => { await api(`/donations/${id}`, { method: 'PATCH', body }); reload(); }, 'Donation updated');
    if (r !== undefined) setEditOpen(false);
  };
  const [tab, setTab] = useState<'activity' | 'calls'>('activity');
  const scene = useMemo(() => (d ? buildScene(d) : null), [d]);
  const recent = useMemo(() => lastEvents.filter((e) => e.donationId === id), [lastEvents, id]);
  const live = useLiveTracks(Number.isFinite(id) ? id : null);
  const vehicles = useMemo(() => d ? toSceneVehicles(live.tracks, d.restaurant) : [], [live.tracks, d]);

  if (loading && !d) return <Spinner />;
  if (error || !d || !scene) return <div className="space-y-3"><ErrorNote message={error ?? 'Donation not found'} /><Link className="btn-secondary" to="/app/donations">Back to donations</Link></div>;

  const q = d.quantities; const rem = fmtRemaining(d.pickupDeadline, now);
  const unit = d.trackingUnit === 'meals' ? 'meals' : 'units';
  const active = ['needs_review', 'awaiting_match', 'partially_matched', 'matched', 'unmatched'].includes(d.status);
  const isAdmin = user?.role === 'admin'; const isRestaurant = user?.role === 'restaurant' || isAdmin;
  const act = (key: string, path: string, body: unknown, msg: string) => run(key, async () => { await api(path, { method: 'POST', body }); reload(); }, msg);
  const activity = [...d.activity].reverse();
  const matched = q.reserved + q.confirmed + q.collected;
  const nextContactable = d.matches.some((m) => m.eligible && m.callStatus === 'not_called');

  return (
    <div>
      <PageHeader crumbs="RescueRelay / Donations / Live tracking"
        title={<span className="flex flex-wrap items-center gap-3">{d.restaurantName}<span className="font-sans text-xl font-medium text-forest-800/75">· {d.ref}</span></span>}
        subtitle={<span className="flex flex-wrap items-center gap-2">{active && rem.urgent && !rem.passed && <Pill tone="ember"><Flame className="h-3 w-3" />Urgent pickup</Pill>}<Pill tone={donationTone(d.status)}>{donationLabel(d.status)}</Pill>{d.simulated && <SimBadge label="Simulated donation" />}<span>Created {fmtDateTime(d.createdAt)}</span></span>}
        actions={<>
          {isAdmin && active && nextContactable && ['awaiting_match', 'partially_matched', 'unmatched'].includes(d.status) && <Button variant="secondary" icon={<PhoneCall className="h-4 w-4" />} loading={busy === 'next'} onClick={() => act('next', `/donations/${id}/contact-next`, {}, 'Simulated outbound call requested')}>Call next organization</Button>}
          {isAdmin && ['awaiting_match', 'partially_matched', 'unmatched'].includes(d.status) && <Button variant="secondary" icon={<Search className="h-4 w-4" />} loading={busy === 'rematch'} onClick={() => act('rematch', `/donations/${id}/rematch`, { expand: true }, 'Matching re-run with the next search radius')}>Expand search</Button>}
          {isRestaurant && active && <Button variant="secondary" icon={<Pencil className="h-4 w-4" />} onClick={openEdit}>Edit details</Button>}
          {isRestaurant && active && <Button variant="danger" icon={<XCircle className="h-4 w-4" />} onClick={() => setCancelOpen(true)}>Cancel donation</Button>}
        </>} />

      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label={`${unit === 'meals' ? 'Meals' : 'Units'} available`} value={q.offered} hint={`${q.available} still unclaimed`} />
        <Stat tone={active && rem.urgent ? 'ember' : undefined} label="Pickup deadline" value={fmtTime(d.pickupDeadline)} hint={active ? <span className={rem.urgent ? 'font-semibold text-orange-800' : ''}>{rem.text} remaining{d.pickupWindowStart ? ` · opens ${fmtTime(d.pickupWindowStart)}` : ''}</span> : 'Closed'} />
        <div className="card col-span-2 p-4">
          <div className="text-xs font-semibold uppercase tracking-wide text-forest-800/75">{unit === 'meals' ? 'Meals' : 'Units'} matched</div>
          <div className="mt-1 font-display text-3xl font-semibold">{matched}<span className="text-forest-800/75">/{q.offered}</span></div>
          <div className="mt-2"><ProgressBar label={`${unit} matched`} max={q.offered} segments={[{ value: q.collected, className: 'bg-emerald-700', label: 'Collected' }, { value: q.confirmed, className: 'bg-emerald-400', label: 'Confirmed' }, { value: q.reserved, className: 'bg-amber-400', label: 'Reserved' }]} /></div>
          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-forest-800/75">
            <span><i className="mr-1 inline-block h-2 w-2 rounded-full bg-amber-400" />Reserved {q.reserved}</span><span><i className="mr-1 inline-block h-2 w-2 rounded-full bg-emerald-400" />Confirmed {q.confirmed}</span>
            <span><i className="mr-1 inline-block h-2 w-2 rounded-full bg-emerald-700" />Collected {q.collected}</span><span>Remaining {q.remaining}</span>
          </div>
        </div>
      </div>

      {d.status === 'matched' && <div className="mb-4"><Notice tone="green" title={`All ${q.offered} ${unit} matched`}>Awaiting pickup. Food has not yet been marked as rescued. It counts only after the restaurant confirms each handover.</Notice></div>}
      {d.status === 'completed' && <div className="mb-4"><Notice tone="green" title="Rescue complete">{q.collected} {unit} were handed over and confirmed.</Notice></div>}
      {d.status === 'partially_completed' && <div className="mb-4"><Notice tone="amber" title="Partially completed">{q.collected} of {q.offered} {unit} were collected before the deadline.</Notice></div>}
      {(d.status === 'unmatched' || d.status === 'expired') && d.unmatchedReason && <div className="mb-4"><Notice tone={d.status === 'expired' ? 'ember' : 'ember'} title={d.status === 'expired' ? 'Expired' : 'No match yet'}>{d.unmatchedReason}{d.status === 'unmatched' && isAdmin ? ' Use "Expand search" or contact organizations manually.' : ''}</Notice></div>}
      {d.status === 'cancelled' && <div className="mb-4"><Notice tone="amber" title="Cancelled">{d.cancelReason}</Notice></div>}
      {d.status === 'needs_review' && (
        <div className="mb-4"><Notice tone="amber" title="Manual review required. No organizations have been contacted.">
          <ul className="mt-1 list-disc pl-5">{d.reviewReasons.map((r) => <li key={r}>{r}</li>)}</ul>
          {isAdmin ? <Button className="mt-2" small icon={<ShieldCheck className="h-4 w-4" />} loading={busy === 'approve'} onClick={() => act('approve', `/donations/${id}/approve-review`, {}, 'Approved for matching (recorded in the audit history)')}>Approve for matching</Button>
            : <p className="mt-1">An operator will review this donation. You can cancel it and resubmit with the missing details.</p>}
          <p className="mt-1 text-xs">Approval does not certify the food as safe. RescueRelay does not make food safety decisions.</p>
        </Notice></div>
      )}

      <div className="mb-5"><Card><div className="p-4"><TrackingVisualization scene={scene} recentEvents={recent} selectedOrganizationId={sel} onSelectOrganization={setSel} vehicles={vehicles} tracks={live.tracks} /></div></Card></div>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        <div className="space-y-4">

          <Card>
            <CardHeader title="Organization responses" subtitle={`Search radius ${d.searchRadiusMiles} mi (straight-line, simulated). Select a row for the match explanation.`} />
            <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Scrollable table">
              <table className="w-full min-w-[640px]">
                <thead className="border-b border-sage-200"><tr><th className="th">Organization</th><th className="th">Distance</th><th className="th">Match</th><th className="th">Status</th><th className="th">Response</th><th className="th" /></tr></thead>
                <tbody className="divide-y divide-sage-100">
                  {d.matches.length === 0 && <tr><td colSpan={6} className="td text-forest-800/75">No organizations evaluated yet.</td></tr>}
                  {d.matches.map((m) => {
                    const res = d.reservations.filter((r) => r.organizationId === m.organizationId && ['reserved', 'confirmed', 'collected'].includes(r.status))[0];
                    const status = !m.eligible ? (m.exclusionCodes.includes('CLOSED') ? 'Closed' : 'Ineligible') : callLabel(m.callStatus);
                    const tone = !m.eligible ? 'neutral' : callTone(m.callStatus);
                    const open = expanded === m.organizationId;
                    return (
                      <Fragment key={m.organizationId}>
                        <tr className={`cursor-pointer ${sel === m.organizationId ? 'bg-sage-50' : 'hover:bg-sage-50/60'}`} onClick={() => { setSel(m.organizationId); setExpanded(open ? null : m.organizationId); }}>
                          <td className="td"><span className="mr-2 inline-flex h-6 w-6 items-center justify-center rounded-full bg-forest-800 text-xs font-bold text-white">{m.label}</span><b>{m.name}</b></td>
                          <td className="td tabular-nums">{m.distanceMiles} mi<span className="block text-[10px] text-forest-800/75">straight-line</span></td>
                          <td className="td">{m.eligible ? <span className="font-semibold">{m.score}<span className="text-xs text-forest-800/75">/100 · #{m.rank}</span></span> : <span className="text-xs text-forest-800/75">{m.exclusionCodes.map((c) => EXCLUSION_LABELS[c] ?? c).slice(0, 2).join(', ')}</span>}</td>
                          <td className="td"><Pill tone={tone}>{status}</Pill></td>
                          <td className="td text-sm">{res ? <b>{res.quantity} {unit}</b> : m.responseReason ?? '—'}{res && <span className="block text-xs text-forest-800/75">ETA {fmtTime(res.estimatedPickupAt)}</span>}</td>
                          <td className="td text-forest-800/75">{open ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}</td>
                        </tr>
                        {open && <tr><td colSpan={6} className="bg-sage-50 px-4 py-3 text-sm">
                          <p>{m.explanation}</p>
                          {m.scoreBreakdown && <div className="mt-2 grid max-w-xl grid-cols-5 gap-2 text-center text-xs">
                            {(['distance', 'deadline', 'capacity', 'availability', 'need'] as const).map((k) => <div key={k} className="rounded-lg bg-white p-2"><div className="text-forest-800/75">{titleCase(k)}</div><b>{Math.round(m.scoreBreakdown![k] * 100)}%</b></div>)}
                          </div>}
                          {m.scoreBreakdown && <p className="mt-1 text-xs text-forest-800/75">Illustrative weighting: distance 25%, deadline 30%, capacity 20%, availability 15%, need 10%. Applied only after mandatory eligibility checks.</p>}
                          {m.eligible && <p className="mt-1 text-xs text-forest-800/75">Estimated arrival {fmtTime(m.estimatedArrival)} (planning estimate based on straight-line distance, not a guaranteed travel time).</p>}
                        </td></tr>}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Card>

          {live.connection !== 'unavailable' && d.reservations.length > 0 && <LiveTrackingView tracks={live.tracks} connection={live.connection} destination={d.restaurant} />}

          <Card>
            <CardHeader title="Pickup coordination" subtitle="Assigned organizations, confirmation codes and pickup status." />
            <div className="space-y-3 p-4">
              {d.reservations.length === 0 && <p className="text-sm text-forest-800/75">No organization has accepted yet.</p>}
              {d.reservations.map((r) => (
                <PickupCard key={r.reservationId} onChanged={reload} p={{ pickupId: r.pickupId, organizationName: r.organizationName, quantity: r.quantity, status: r.pickupStatus, confirmationCode: r.confirmationCode,
                  estimatedPickupAt: r.estimatedPickupAt, pickupContact: r.pickupContact, expiresAt: r.expiresAt, collectedQuantity: r.collectedQuantity, contactConsent: r.contactConsent,
                  cancelReason: r.cancelReason ?? r.releaseReason, pickupInstructions: ['confirmed', 'preparing', 'en_route', 'arrived', 'food_collected'].includes(r.pickupStatus) ? d.pickupInstructions : null, simulated: d.simulated, pickupAddress: ['confirmed', 'preparing', 'en_route', 'arrived', 'food_collected'].includes(r.pickupStatus) ? d.restaurant.address : null }} />
              ))}
            </div>
          </Card>
        </div>

        <div className="space-y-4">
          <Card>
            <CardHeader title="Live agent activity" subtitle="Every step is timestamped and updates automatically." action={<div className="flex rounded-full bg-sage-100 p-0.5 text-xs font-semibold">
              {(['activity', 'calls'] as const).map((t) => <button key={t} onClick={() => setTab(t)} className={`rounded-full px-3 py-1 ${tab === t ? 'bg-forest-800 text-white' : 'text-forest-800'}`}>{t === 'activity' ? 'Timeline' : `Calls (${d.calls.length})`}</button>)}</div>} />
            {tab === 'activity' ? <div className="max-h-[34rem] overflow-y-auto" tabIndex={0} role="region" aria-label="Activity timeline"><ActivityFeed items={activity} numbered empty="Waiting for the first event." /></div> : (
              <div className="max-h-[34rem] divide-y divide-sage-100 overflow-y-auto" tabIndex={0} role="region" aria-label="Calls">
                {d.calls.length === 0 && <p className="p-5 text-sm text-forest-800/75">No calls recorded.</p>}
                {d.calls.map((c) => (
                  <div key={c.id} className="space-y-1 px-5 py-3 text-sm">
                    <div className="flex flex-wrap items-center justify-between gap-2"><b>{c.direction === 'inbound' ? 'Inbound' : 'Outbound'} · {c.partyName}</b><Pill tone={callTone(c.status)}>{callLabel(c.status)}</Pill></div>
                    <div className="text-xs text-forest-800/75">Call #{c.id} · {fmtTime(c.startedAt)}{c.endedAt ? ` – ${fmtTime(c.endedAt)}` : ''} {c.simulated && <SimBadge label="Simulated call" />}</div>
                    {c.summary && <p>{c.summary}</p>}{c.failureReason && <p className="text-red-800">Reason: {c.failureReason}</p>}
                    {c.acceptedQuantity != null && <p>Accepted {c.acceptedQuantity} · ETA {fmtTime(c.estimatedPickupAt)}</p>}
                  </div>
                ))}
              </div>
            )}
          </Card>

          <Card>
            <CardHeader title="Food items" subtitle="Unknown details are shown as unknown. Nothing is assumed." />
            <ul className="divide-y divide-sage-100">
              {d.items.map((i) => (
                <li key={i.id} className="space-y-1 px-5 py-3 text-sm">
                  <div className="flex justify-between gap-2"><b>{i.name}</b><span>{i.quantity} {i.unit}{i.servings ? ` · ${i.servings} servings` : ''}</span></div>
                  <div className="flex flex-wrap gap-1.5 text-xs">
                    <Pill>{CATEGORY_LABELS[i.category as FoodCategory] ?? i.category}</Pill>
                    <Pill tone={i.storageMethod === 'unknown' ? 'amber' : 'neutral'}>{STORAGE_LABELS[i.storageMethod as StorageMethod]}</Pill>
                    <Pill tone={i.allergenStatus === 'unknown' ? 'amber' : 'neutral'}>{i.allergenStatus === 'unknown' ? 'Allergens unknown' : i.allergenStatus === 'none' ? 'No allergens reported' : `Allergens: ${i.allergens.join(', ')}`}</Pill>
                    {!i.preparedAt && <Pill tone="amber">Prep time unknown</Pill>}
                  </div>
                  {i.handlingHistory && <div className="text-xs text-forest-800/75">Handling: {i.handlingHistory}</div>}
                </li>
              ))}
            </ul>
            {d.warnings.length > 0 && <div className="border-t border-sage-200 p-4"><div className="mb-1 flex items-center gap-1 text-sm font-semibold text-amber-900"><AlertTriangle className="h-4 w-4" />Unknown information</div><ul className="list-disc space-y-0.5 pl-5 text-xs text-forest-800/80">{d.warnings.map((w) => <li key={w}>{w}</li>)}</ul></div>}
            {(d.specialHandling || d.notes) && <div className="space-y-1 border-t border-sage-200 p-4 text-sm">{d.specialHandling && <p><b>Special handling:</b> {d.specialHandling}</p>}{d.notes && <p><b>Notes:</b> {d.notes}</p>}</div>}
          </Card>

          <Card>
            <CardHeader title="Restaurant" />
            <dl className="space-y-1 p-5 text-sm">
              <div><dt className="inline font-semibold">Contact: </dt><dd className="inline">{d.restaurant.contactName} · {d.restaurant.phone}</dd></div>
              <div><dt className="inline font-semibold">Pickup address: </dt><dd className="inline">{d.restaurant.address}</dd></div>
              {d.pickupInstructions && <div><dt className="inline font-semibold">Instructions: </dt><dd className="inline">{d.pickupInstructions}</dd></div>}

            </dl>
            <div className="px-5 pb-5"><p className="text-xs text-forest-800/75"><ListChecks className="mr-1 inline h-3 w-3" />Phone numbers and exact addresses are shared with an organization only after a pickup is confirmed.</p></div>
          </Card>
        </div>
      </div>

      <Modal open={editOpen} onClose={() => setEditOpen(false)} title="Edit donation details">
        <p className="mb-3 text-sm">Changes are recorded in the activity history. Organizations that already reserved food keep their reservation. A later or earlier deadline makes the system look at organizations again.</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Contact person"><input className="input" value={edit.contactName} onChange={(e) => setEdit({ ...edit, contactName: e.target.value })} /></Field>
          <Field label="Contact phone" hint="Leave blank to keep the current number."><input className="input" inputMode="tel" value={edit.contactPhone} onChange={(e) => setEdit({ ...edit, contactPhone: e.target.value })} /></Field>
          <Field label="Earliest pickup" hint="Optional."><input className="input" type="datetime-local" value={edit.windowStart} onChange={(e) => setEdit({ ...edit, windowStart: e.target.value })} /></Field>
          <Field label="Pickup deadline"><input className="input" type="datetime-local" value={edit.deadline} onChange={(e) => setEdit({ ...edit, deadline: e.target.value })} /></Field>
        </div>
        <Field label="Pickup instructions" className="mt-3"><textarea className="input" rows={2} maxLength={500} value={edit.instructions} onChange={(e) => setEdit({ ...edit, instructions: e.target.value })} /></Field>
        <Field label="Special handling" className="mt-3"><textarea className="input" rows={2} maxLength={500} value={edit.handling} onChange={(e) => setEdit({ ...edit, handling: e.target.value })} /></Field>
        <div className="mt-4 flex justify-end gap-2"><Button variant="ghost" onClick={() => setEditOpen(false)}>Close</Button><Button loading={busy === 'edit'} onClick={saveEdit}>Save changes</Button></div>
      </Modal>
      <Modal open={cancelOpen} onClose={() => setCancelOpen(false)} title="Cancel this donation">
        <p className="mb-3 text-sm">Active reservations will be released and organizations notified.</p>
        <Field label="Reason (required)"><textarea className="input" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <div className="mt-4 flex justify-end gap-2"><Button variant="ghost" onClick={() => setCancelOpen(false)}>Keep donation</Button>
          <Button variant="danger" disabled={!reason.trim()} loading={busy === 'cancelD'} onClick={async () => { const r = await act('cancelD', `/donations/${id}/cancel`, { reason }, 'Donation cancelled'); if (r !== undefined) setCancelOpen(false); }}>Cancel donation</Button></div>
      </Modal>
    </div>
  );
}
