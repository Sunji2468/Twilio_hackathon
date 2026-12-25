import { useState } from 'react';
import { ArrowRight, CheckCircle2, Clock, Copy, KeyRound, Link2, PhoneCall, XCircle } from 'lucide-react';
import { api } from '../lib/api';
import { fmtRemaining, fmtTime, pickupLabel, pickupTone, toLocalInput } from '../lib/format';
import { useNow, useSession } from '../context/Session';
import { Button, Field, Modal, Pill, SimBadge, useAction } from './ui';
import type { PickupStatus } from '../../shared/domain';

export interface PickupView {
  pickupId: number; organizationName: string; quantity: number; status: PickupStatus; confirmationCode: string | null; estimatedPickupAt: string | null;
  pickupContact: string | null; expiresAt: string | null; collectedQuantity: number | null; contactConsent?: boolean; cancelReason?: string | null;
  restaurantName?: string; donationRef?: string; pickupInstructions?: string | null; pickupAddress?: string | null; simulated?: boolean;
}

const ORG_NEXT: Partial<Record<PickupStatus, { to: 'preparing' | 'en_route' | 'arrived' | 'food_collected'; label: string }[]>> = {
  confirmed: [{ to: 'preparing', label: 'Preparing for pickup' }, { to: 'en_route', label: 'Mark en route' }],
  preparing: [{ to: 'en_route', label: 'Mark en route' }],
  en_route: [{ to: 'arrived', label: 'Mark arrived' }],
  arrived: [{ to: 'food_collected', label: 'Food collected' }],
};
const ORDER: PickupStatus[] = ['awaiting_confirmation', 'confirmed', 'preparing', 'en_route', 'arrived', 'food_collected', 'completed'];

/** Assigned organization or admin: issue the collector's pickup link and copy it (shown once; not stored). */
function CopyPickupLink({ pickupId }: { pickupId: number }) {
  const { busy, run } = useAction();
  const [link, setLink] = useState<{ url: string; expiresAt: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const issue = () => run('link', async () => {
    const r = await api<{ path: string; expiresAt: string }>(`/pickups/${pickupId}/tracking-link`, { method: 'POST', body: {} });
    const url = `${window.location.origin}${r.path}`; setLink({ url, expiresAt: r.expiresAt });
    try { await navigator.clipboard.writeText(url); setCopied(true); } catch { setCopied(false); }
  });
  return <>
    <Button small variant="secondary" icon={<Link2 className="h-4 w-4" />} loading={busy === 'link'} onClick={issue}>Copy pickup link</Button>
    <Modal open={!!link} onClose={() => setLink(null)} title="Pickup link for the collector">
      {link && <div className="space-y-3 text-sm">
        <p>{copied ? 'Copied to your clipboard.' : 'Copy this link:'} Send it only to the person collecting this pickup. It opens their mobile pickup page, where they can choose to share their location.</p>
        <div className="flex gap-2"><input readOnly className="input font-mono text-xs" value={link.url} onFocus={(e) => e.target.select()} aria-label="Pickup link" />
          <Button small variant="secondary" icon={<Copy className="h-4 w-4" />} onClick={async () => { try { await navigator.clipboard.writeText(link.url); setCopied(true); } catch { /* select and copy manually */ } }}>Copy</Button></div>
        <p className="text-xs text-forest-800/75">Expires {new Date(link.expiresAt).toLocaleString()}. This link is shown once; issuing a new link turns this one off. SMS delivery is not set up yet.</p>
      </div>}
    </Modal>
  </>;
}

export default function PickupCard({ p, onChanged, compact }: { p: PickupView; onChanged: () => void; compact?: boolean }) {
  const { user } = useSession();
  const now = useNow();
  const { busy, run } = useAction();
  const [cancelOpen, setCancelOpen] = useState(false);
  const [etaOpen, setEtaOpen] = useState(false);
  const [eta, setEta] = useState('');
  const [handoverOpen, setHandoverOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [code, setCode] = useState('');
  const [qty, setQty] = useState(p.quantity);
  const role = user?.role;
  const asRestaurant = role === 'restaurant' || role === 'admin';
  const asOrg = role === 'organization' || role === 'admin';
  const closed = p.status === 'completed' || p.status === 'cancelled';
  const idx = ORDER.indexOf(p.status);
  const done = async (fn: () => Promise<unknown>, key: string, msg: string) => { const r = await run(key, fn, msg); if (r !== undefined) onChanged(); return r; };

  return (
    <div className="rounded-xl border border-sage-200 bg-white p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="font-semibold">{p.organizationName}{p.restaurantName ? ` · from ${p.restaurantName}` : ''}</div>
          <div className="text-xs text-forest-800/75">{p.donationRef && `${p.donationRef} · `}{p.quantity} units reserved · ETA {fmtTime(p.estimatedPickupAt)}{p.pickupContact ? ` · contact: ${p.pickupContact}` : ''}</div>
        </div>
        <div className="flex items-center gap-2">{p.simulated && <SimBadge />}<Pill tone={pickupTone(p.status)}>{pickupLabel(p.status)}</Pill></div>
      </div>

      {p.status !== 'cancelled' && (
        <ol className="mt-3 flex items-center gap-1" aria-label="Pickup progress">
          {ORDER.map((s, i) => <li key={s} title={pickupLabel(s)} className={`h-1.5 flex-1 rounded-full ${i <= idx ? 'bg-emerald-600' : 'bg-sage-200'}`} />)}
        </ol>
      )}

      {p.confirmationCode && !closed && (
        <div className="mt-3 flex flex-wrap items-center gap-3 rounded-lg bg-sage-50 p-3 text-sm">
          <KeyRound className="h-4 w-4 text-forest-700" /><span>Pickup confirmation code</span>
          <code className="rounded bg-white px-2 py-0.5 text-base font-bold tracking-[0.2em]">{p.confirmationCode}</code>
          <span className="text-xs text-forest-800/75">Shown to the recipient at handover</span>
        </div>
      )}
      {p.status === 'awaiting_confirmation' && p.expiresAt && (
        <p className="mt-2 text-xs text-amber-800">Reservation held for {fmtRemaining(p.expiresAt, now).text}. It is released automatically if the restaurant does not confirm.</p>
      )}
      {!compact && p.pickupInstructions && <p className="mt-2 text-sm"><b>Instructions:</b> {p.pickupInstructions}</p>}
      {!compact && p.pickupAddress && <p className="text-sm"><b>Pickup address:</b> {p.pickupAddress}</p>}
      {p.status === 'completed' && <p className="mt-2 flex items-center gap-1 text-sm text-emerald-800"><CheckCircle2 className="h-4 w-4" />Handover confirmed: {p.collectedQuantity ?? p.quantity} units recorded as rescued.</p>}
      {p.status === 'cancelled' && <p className="mt-2 text-sm text-red-800">Cancelled{p.cancelReason ? `: ${p.cancelReason}` : ''}. The quantity was reopened for matching.</p>}

      {!closed && (
        <div className="mt-3 flex flex-wrap gap-2">
          {asRestaurant && p.status === 'awaiting_confirmation' && <Button small icon={<CheckCircle2 className="h-4 w-4" />} loading={busy === 'confirm'} onClick={() => done(() => api(`/pickups/${p.pickupId}/confirm`, { method: 'POST', body: {} }), 'confirm', 'Pickup confirmed')}>Confirm pickup</Button>}
          {asOrg && ['awaiting_confirmation', 'confirmed', 'preparing', 'en_route', 'arrived', 'food_collected'].includes(p.status) && <CopyPickupLink pickupId={p.pickupId} />}
          {asOrg && (ORG_NEXT[p.status] ?? []).map((n) => (
            <Button key={n.to} small variant="secondary" icon={<ArrowRight className="h-4 w-4" />} loading={busy === n.to} onClick={() => done(() => api(`/pickups/${p.pickupId}/status`, { body: { status: n.to } }), n.to, `Status: ${n.label}`)}>{n.label}</Button>
          ))}
          {asRestaurant && ['arrived', 'food_collected'].includes(p.status) && <Button small variant="ember" icon={<CheckCircle2 className="h-4 w-4" />} onClick={() => setHandoverOpen(true)}>Confirm handover</Button>}
          {asRestaurant && ['confirmed', 'preparing', 'en_route', 'arrived', 'food_collected'].includes(p.status) && (
            <Button small variant="ghost" icon={<PhoneCall className="h-4 w-4" />} disabled={p.contactConsent === false} title={p.contactConsent === false ? 'Recipient has not consented to direct contact' : 'Simulated contact (no real call or SMS)'}
              loading={busy === 'contact'} onClick={() => done(async () => { const r = await api<{ message: string }>(`/pickups/${p.pickupId}/contact`, { method: 'POST', body: {} }); return r; }, 'contact', 'Simulated contact request logged')}>Contact recipient (simulated)</Button>
          )}
          {asOrg && ['awaiting_confirmation', 'confirmed', 'preparing', 'en_route'].includes(p.status) && <Button small variant="secondary" icon={<Clock className="h-4 w-4" />} onClick={() => { setEta(toLocalInput(p.estimatedPickupAt)); setEtaOpen(true); }}>Change arrival time</Button>}
          {p.status !== 'food_collected' && <Button small variant="danger" icon={<XCircle className="h-4 w-4" />} onClick={() => setCancelOpen(true)}>Cancel pickup</Button>}
        </div>
      )}

      <Modal open={etaOpen} onClose={() => setEtaOpen(false)} title="Change arrival time">
        <p className="mb-3 text-sm">Tell the restaurant when you now expect to arrive. It must be within the pickup window.</p>
        <Field label="New arrival time"><input className="input" type="datetime-local" value={eta} onChange={(e) => setEta(e.target.value)} /></Field>
        <div className="mt-4 flex justify-end gap-2"><Button variant="ghost" onClick={() => setEtaOpen(false)}>Close</Button>
          <Button loading={busy === 'eta'} disabled={!eta} onClick={async () => { const r = await done(() => api(`/pickups/${p.pickupId}`, { method: 'PATCH', body: { estimatedPickupAt: new Date(eta).toISOString() } }), 'eta', 'Arrival time updated'); if (r !== undefined) setEtaOpen(false); }}>Save</Button></div>
      </Modal>
      <Modal open={cancelOpen} onClose={() => setCancelOpen(false)} title="Cancel this pickup">
        <p className="mb-3 text-sm">The reserved quantity will reopen and the system will look for another organization.</p>
        <Field label="Reason (required)"><textarea className="input" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Van unavailable" /></Field>
        <div className="mt-4 flex justify-end gap-2"><Button variant="ghost" onClick={() => setCancelOpen(false)}>Keep pickup</Button>
          <Button variant="danger" disabled={!reason.trim()} loading={busy === 'cancel'} onClick={async () => { const r = await done(() => api(`/pickups/${p.pickupId}/cancel`, { body: { reason } }), 'cancel', 'Pickup cancelled'); if (r !== undefined) { setCancelOpen(false); setReason(''); } }}>Cancel pickup</Button></div>
      </Modal>
      <Modal open={handoverOpen} onClose={() => setHandoverOpen(false)} title="Confirm handover">
        <p className="mb-3 text-sm">Food counts as rescued only after you confirm the handover. Ask the recipient for their pickup code.</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Pickup confirmation code"><input className="input uppercase tracking-widest" value={code} onChange={(e) => setCode(e.target.value)} placeholder="6 characters" maxLength={10} /></Field>
          <Field label={`Quantity collected (max ${p.quantity})`}><input className="input" type="number" min={1} max={p.quantity} value={qty} onChange={(e) => setQty(Number(e.target.value))} /></Field>
        </div>
        <div className="mt-4 flex justify-end gap-2"><Button variant="ghost" onClick={() => setHandoverOpen(false)}>Not yet</Button>
          <Button loading={busy === 'handover'} disabled={role !== 'admin' && !code.trim()} onClick={async () => { const r = await done(() => api(`/pickups/${p.pickupId}/handover`, { body: { code, collectedQuantity: qty } }), 'handover', 'Handover recorded'); if (r !== undefined) setHandoverOpen(false); }}>Record handover</Button></div>
      </Modal>
    </div>
  );
}
