import { useState, type ReactElement } from 'react';
import { Link } from 'react-router-dom';
import { Check, Settings, X } from 'lucide-react';
import { api, uuid } from '../lib/api';
import { useApi } from '../lib/hooks';
import type { DonationSummary, Org } from '../lib/types';
import { useNow, useSession } from '../context/Session';
import { DECLINE_REASONS, DECLINE_REASON_LABELS, type DeclineReason } from '../../shared/domain';
import { callLabel, callTone, fmtDateTime, fmtRemaining, fmtTime, pickupLabel } from '../lib/format';
import { Button, Card, CardHeader, EmptyState, ErrorNote, Field, Modal, Notice, PageHeader, Pill, ProgressBar, SimBadge, Spinner, Stat, useAction } from '../components/ui';
import PickupCard, { type PickupView } from '../components/PickupCard';

type Offer = DonationSummary & { callStatus: string; estimatedArrival: string; distanceMiles: number; explanation: string; score: number };
interface PK { pickupId: number; donationId: number; donationRef: string; restaurantName: string; quantity: number; collectedQuantity: number | null; status: PickupView['status']; confirmationCode: string;
  estimatedPickupAt: string; pickupContact: string; pickupDeadline: string; expiresAt: string | null; pickupAddress: string; pickupInstructions: string | null; simulated: boolean; cancelReason: string | null }
interface Dash { organization: Org; incoming: Offer[]; opportunities: Offer[]; accepted: PK[]; upcoming: PK[]; completed: PK[]; history: PK[] }

export default function OrganizationDashboard() {
  const { user } = useSession();
  const oid = user?.role === 'organization' ? user.organizationId : null;
  const { data, error, loading, reload } = useApi<Dash>(oid ? `/organizations/${oid}/dashboard` : null);
  const [accept, setAccept] = useState<Offer | null>(null);
  const [decline, setDecline] = useState<Offer | null>(null);
  const { busy, run } = useAction();
  if (user && user.role !== 'organization') return <Card><EmptyState title="This dashboard is for recipient organizations" body="Use the demo user switcher to pick an organization." /></Card>;
  if (loading && !data) return <Spinner />;
  if (!data) return <ErrorNote message={error} />;
  const o = data.organization;
  const toggle = (patch: object, msg: string) => run('set', async () => { await api(`/organizations/${o.id}`, { method: 'PATCH', body: patch }); reload(); }, msg);
  const view = (p: PK): PickupView => ({ ...p, organizationName: o.name, pickupId: p.pickupId, collectedQuantity: p.collectedQuantity, cancelReason: p.cancelReason, contactConsent: true });

  return (
    <div>
      <PageHeader title={o.name} subtitle="Offers from restaurants appear here, whether or not the voice agent has called you."
        actions={<Link to="/app/organization/settings"><Button variant="secondary" icon={<Settings className="h-4 w-4" />}>Availability & settings</Button></Link>} />
      <ErrorNote message={error} />
      <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Incoming offers" value={data.incoming.length + data.opportunities.length} tone={data.incoming.length ? 'ember' : undefined} />
        <Stat label="Awaiting restaurant confirmation" value={data.accepted.length} />
        <Stat label="Upcoming pickups" value={data.upcoming.length} />
        <Stat label="Completed pickups" value={data.completed.length} />
      </div>

      <Card className="mb-6">
        <div className="grid gap-4 p-5 md:grid-cols-[1fr_auto] md:items-center">
          <div>
            <div className="flex items-center justify-between text-sm"><b>Capacity in use</b><span>{o.committed} of {o.maxCapacity} units reserved</span></div>
            <div className="mt-2"><ProgressBar max={Math.max(1, o.maxCapacity)} value={o.committed} /></div>
            <p className="mt-2 text-xs text-forest-800/75">{o.availableCapacity} units available · Transport: {o.transport.replace('_', ' ')} · After-hours pickups: {o.afterHours ? 'yes' : 'no'} · Automated calls: {o.autoCallConsent ? 'consented' : 'not consented'}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Pill tone={o.currentlyAvailable ? 'green' : 'red'}>{o.currentlyAvailable ? 'Accepting offers' : 'Paused'}</Pill>
            <Button variant="secondary" small loading={busy === 'set'} onClick={() => toggle({ currentlyAvailable: !o.currentlyAvailable }, o.currentlyAvailable ? 'Paused. You will not be matched.' : 'You are accepting offers again.')}>{o.currentlyAvailable ? 'Pause offers' : 'Resume offers'}</Button>
          </div>
        </div>
      </Card>

      <OfferList title="Incoming donations" subtitle="The agent is contacting you, or you were asked to call back." offers={data.incoming} onAccept={setAccept} onDecline={setDecline} emptyText="No active calls or callbacks." />
      <div className="h-6" />
      <OfferList title="Available pickup opportunities" subtitle="Eligible donations you have not responded to yet." offers={data.opportunities} onAccept={setAccept} onDecline={setDecline} emptyText="No open opportunities right now." />

      <Section title="Accepted, awaiting confirmation" items={data.accepted} render={(p) => <PickupCard key={p.pickupId} p={view(p)} onChanged={reload} />} />
      <Section title="Upcoming pickups" items={data.upcoming} render={(p) => <PickupCard key={p.pickupId} p={view(p)} onChanged={reload} />} />
      <Section title="Completed pickups" items={data.completed.slice(0, 6)} render={(p) => <PickupCard key={p.pickupId} p={view(p)} onChanged={reload} compact />} />

      <Card className="mt-8">
        <CardHeader title="Donation history" />
        <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Scrollable table"><table className="w-full min-w-[560px]"><thead className="border-b border-sage-200"><tr><th className="th">Reference</th><th className="th">Restaurant</th><th className="th">Quantity</th><th className="th">Status</th><th className="th">Updated</th></tr></thead>
          <tbody className="divide-y divide-sage-100">{data.history.length === 0 && <tr><td className="td" colSpan={5}>No history yet.</td></tr>}
            {data.history.map((h) => <tr key={h.pickupId}><td className="td"><Link className="font-semibold underline" to={`/app/donations/${h.donationId}`}>{h.donationRef}</Link></td><td className="td">{h.restaurantName}</td>
              <td className="td">{h.collectedQuantity ?? h.quantity}</td><td className="td"><Pill tone={h.status === 'completed' ? 'green' : h.status === 'cancelled' ? 'red' : 'blue'}>{pickupLabel(h.status)}</Pill></td><td className="td">{fmtDateTime((h as unknown as { updatedAt: string }).updatedAt ?? h.estimatedPickupAt)}</td></tr>)}</tbody></table></div>
      </Card>

      {accept && <AcceptModal offer={accept} org={o} onClose={() => setAccept(null)} onDone={() => { setAccept(null); reload(); }} />}
      {decline && <DeclineModal offer={decline} org={o} onClose={() => setDecline(null)} onDone={() => { setDecline(null); reload(); }} />}
    </div>
  );
}

function Section<T>({ title, items, render }: { title: string; items: T[]; render: (t: T) => ReactElement }) {
  if (!items.length) return null;
  return <section className="mt-8"><h2 className="mb-3 text-xl font-semibold">{title}</h2><div className="grid gap-3 lg:grid-cols-2">{items.map(render)}</div></section>;
}

function OfferList({ title, subtitle, offers, onAccept, onDecline, emptyText }: { title: string; subtitle: string; offers: Offer[]; onAccept: (o: Offer) => void; onDecline: (o: Offer) => void; emptyText: string }) {
  const now = useNow(5000);
  return (
    <section>
      <h2 className="text-xl font-semibold">{title}</h2><p className="mb-3 text-sm text-forest-800/75">{subtitle}</p>
      {offers.length === 0 ? <Card><p className="p-5 text-sm text-forest-800/75">{emptyText}</p></Card> : (
        <div className="grid gap-3 lg:grid-cols-2">{offers.map((d) => {
          const rem = fmtRemaining(d.pickupDeadline, now);
          return (
            <Card key={d.id} className={`p-4 ${rem.urgent ? 'border-ember-400' : ''}`}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div><b className="font-display text-lg">{d.restaurantName}</b> <span className="text-sm text-forest-800/75">{d.ref}</span>
                  <div className="text-sm">{d.quantities.available} {d.trackingUnit === 'meals' ? 'meals' : 'units'} available · {d.items.map((i) => i.name).join(', ')}</div></div>
                <div className="flex gap-1.5">{d.simulated && <SimBadge />}<Pill tone={callTone(d.callStatus)}>{callLabel(d.callStatus)}</Pill></div>
              </div>
              <p className="mt-2 text-xs text-forest-800/75">{d.distanceMiles} mi straight-line (simulated) · est. arrival {fmtTime(d.estimatedArrival)} · <span className={rem.urgent ? 'font-semibold text-orange-800' : ''}>{rem.text} left</span></p>
              <p className="mt-1 text-xs text-forest-800/75">{d.explanation}</p>
              {d.warnings.length > 0 && <p className="mt-1 text-xs text-amber-900">Unknown info: {d.warnings.length} item(s). Open the donation for details.</p>}
              <div className="mt-3 flex flex-wrap gap-2"><Button small icon={<Check className="h-4 w-4" />} onClick={() => onAccept(d)}>Accept</Button><Button small variant="danger" icon={<X className="h-4 w-4" />} onClick={() => onDecline(d)}>Decline</Button>
                <Link className="btn-ghost btn-sm" to={`/app/donations/${d.id}`}>View details</Link></div>
            </Card>
          );
        })}</div>
      )}
    </section>
  );
}

function AcceptModal({ offer, org, onClose, onDone }: { offer: Offer; org: Org; onClose: () => void; onDone: () => void }) {
  const now = useNow(60_000);
  const max = Math.max(0, Math.min(offer.quantities.available, org.availableCapacity));
  const [qty, setQty] = useState(max);
  const defMin = Math.max(5, Math.round((new Date(offer.estimatedArrival).getTime() - now.getTime()) / 60000));
  const [mins, setMins] = useState(defMin);
  const [contact, setContact] = useState(org.contactName ?? '');
  const [ok, setOk] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [eventId] = useState(uuid());
  const { busy, run } = useAction();
  const eta = new Date(now.getTime() + mins * 60_000);
  const late = eta > new Date(offer.pickupDeadline);
  const valid = qty > 0 && qty <= max && ok && contact.trim() && !late;
  return (
    <Modal open onClose={onClose} title={`Accept from ${offer.restaurantName}`} wide>
      <p className="mb-3 text-sm">{offer.quantities.available} available. Your remaining capacity is {org.availableCapacity}. Accepting less than the full amount is fine; the rest is offered to others.</p>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={`Quantity you can accept (max ${max})`}><input className="input" type="number" min={1} max={max} value={qty} onChange={(e) => setQty(Number(e.target.value))} /></Field>
        <Field label="Estimated arrival (minutes from now)" hint={`About ${fmtTime(eta.toISOString())}. Deadline ${fmtTime(offer.pickupDeadline)}.`} error={late ? 'Arrival is after the pickup deadline' : undefined}><input className="input" type="number" min={1} max={600} value={mins} onChange={(e) => setMins(Number(e.target.value))} /></Field>
        <Field label="Pickup contact" className="sm:col-span-2"><input className="input" value={contact} onChange={(e) => setContact(e.target.value)} /></Field>
      </div>
      <label className="mt-4 flex items-start gap-2 text-sm"><input className="mt-1" type="checkbox" checked={ok} onChange={(e) => setOk(e.target.checked)} />
        <span>I confirm we can handle this food according to our configured requirements (categories, storage, allergen handling).</span></label>
      <div className="mt-3"><ErrorNote message={err} /></div>
      <div className="mt-4 flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>Cancel</Button>
        <Button disabled={!valid} loading={busy === 'acc'} onClick={async () => {
          setErr(null);
          const r = await run('acc', () => api(`/donations/${offer.id}/respond`, { body: { eventId, organizationId: org.id, outcome: 'accepted', quantity: qty, estimatedPickupAt: eta.toISOString(), pickupContact: contact, handlingConfirmed: ok } }), `Accepted ${qty} units`);
          if (r !== undefined) onDone();
        }}>Accept {qty || ''} units</Button></div>
    </Modal>
  );
}

function DeclineModal({ offer, org, onClose, onDone }: { offer: Offer; org: Org; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState<DeclineReason | ''>('');
  const [note, setNote] = useState('');
  const [eventId] = useState(uuid());
  const { busy, run } = useAction();
  return (
    <Modal open onClose={onClose} title={`Decline ${offer.restaurantName}`}>
      <Field label="Reason (optional)"><select className="input" value={reason} onChange={(e) => setReason(e.target.value as DeclineReason)}><option value="">No reason given</option>{DECLINE_REASONS.map((r) => <option key={r} value={r}>{DECLINE_REASON_LABELS[r]}</option>)}</select></Field>
      <Field label="Note (optional)" className="mt-3"><input className="input" value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} /></Field>
      <div className="mt-4 flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>Back</Button>
        <Button variant="danger" loading={busy === 'dec'} onClick={async () => { const r = await run('dec', () => api(`/donations/${offer.id}/respond`, { body: { eventId, organizationId: org.id, outcome: 'declined', declineReason: reason || undefined, note: note || undefined } }), 'Declined. Other organizations will be contacted.'); if (r !== undefined) onDone(); }}>Decline donation</Button></div>
    </Modal>
  );
}
void Notice;
