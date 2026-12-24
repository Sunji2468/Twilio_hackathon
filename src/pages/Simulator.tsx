import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Clock, FastForward, FlaskConical, Phone, PhoneIncoming, RotateCcw, Zap } from 'lucide-react';
import { api, uuid } from '../lib/api';
import { useApi } from '../lib/hooks';
import type { DonationDetail, DonationSummary, Match } from '../lib/types';
import { useSession } from '../context/Session';
import { CATEGORY_LABELS, DECLINE_REASONS, DECLINE_REASON_LABELS, FOOD_CATEGORIES, STORAGE_LABELS, STORAGE_METHODS } from '../../shared/domain';
import { callLabel, callTone, donationLabel, donationTone, fmtTime } from '../lib/format';
import { Button, Card, CardHeader, ErrorNote, Field, Notice, PageHeader, Pill, SimBadge, useAction } from '../components/ui';
import ActivityFeed from '../components/ActivityFeed';

interface Preset { label: string; name: string; category: string; qty: number; storage: string; deadline: number }
const PRESETS: Record<string, Preset> = {
  late: { label: 'Late-night: 45 hot meals', name: 'Roasted chicken with rice', category: 'prepared_meals', qty: 45, storage: 'hot_held', deadline: 58 },
  review: { label: 'Unknown storage (goes to manual review)', name: 'Mixed pastries', category: 'bakery', qty: 30, storage: 'unknown', deadline: 120 },
  produce: { label: 'Produce: 40 portions refrigerated', name: 'Prepped salad greens', category: 'produce', qty: 40, storage: 'refrigerated', deadline: 90 },
};

export default function Simulator() {
  const { clock, refreshClock, lastEvents } = useSession();
  const { busy, run } = useAction();
  const list = useApi<{ donations: DonationSummary[] }>('/simulator/donations');
  const rests = useApi<{ restaurants: { id: number; name: string }[] }>('/restaurants', { live: false });
  const [donationId, setDonationId] = useState<number | null>(null);
  const detail = useApi<DonationDetail>(donationId ? `/simulator/donations/${donationId}` : null);
  const [restaurantId, setRestaurantId] = useState(0);
  const [callId, setCallId] = useState<number | null>(null);
  const [preset, setPreset] = useState<string>('late');
  const [form, setForm] = useState<Preset>({ ...PRESETS.late });
  const [auto, setAuto] = useState(false);

  useEffect(() => { setForm({ ...PRESETS[preset] }); }, [preset]);
  useEffect(() => { if (!restaurantId && rests.data) setRestaurantId(rests.data.restaurants.find((r) => r.name === 'Maple Street Kitchen')?.id ?? rests.data.restaurants[0]?.id ?? 0); }, [rests.data, restaurantId]);

  const structured = useMemo(() => ({
    eventId: '<generated per request>', callId, simulated: true,
    donation: { restaurantId, contactName: 'Caller', contactPhone: '(704) 555-0100', pickupAddress: 'Restaurant address', pickupDeadline: `now + ${form.deadline} min`,
      items: [{ name: form.name, category: form.category, quantity: form.qty, unit: 'meals', servings: form.qty, storageMethod: form.storage, allergenStatus: 'unknown', packaging: 'trays' }] },
  }), [form, callId, restaurantId]);

  const post = <T,>(key: string, path: string, body: unknown, msg?: string) => run(key, () => api<T>(path, { method: 'POST', body }), msg);
  const afterChange = () => { list.reload(); detail.reload(); refreshClock(); };

  const loadScenario = async () => {
    const r = await post<{ donationId: number }>('scn', '/simulator/late-night-scenario', {}, 'Late-night scenario loaded: call received and 45 meals registered');
    if (r) { setDonationId(r.donationId); if (auto) await post('auto', `/simulator/donations/${r.donationId}/auto-run`, {}, 'Automatic simulation finished'); afterChange(); }
  };
  const incoming = async () => { const r = await post<{ callId: number }>('in', '/voice/incoming-call', { eventId: uuid(), callerNumber: '(704) 555-0100', restaurantId, simulated: true }, 'Simulated incoming restaurant call'); if (r) setCallId(r.callId); afterChange(); };
  const conversation = async () => { if (callId) await post('conv', `/voice/calls/${callId}/conversation-completed`, { eventId: uuid(), summary: 'Restaurant described surplus food (simulated conversation).', structuredResponse: structured.donation }, 'Conversation marked completed'); afterChange(); };
  const createDonation = async () => {
    const t = clock ? new Date(clock.now) : new Date();
    const r = await post<{ donationId: number }>('don', '/voice/donations', { eventId: uuid(), callId: callId ?? undefined, simulated: true, donation: {
      restaurantId, contactName: 'Caller (simulated)', contactPhone: '(704) 555-0100', pickupAddress: 'Restaurant address (simulated)', pickupDeadline: new Date(t.getTime() + form.deadline * 60_000).toISOString(),
      items: [{ name: form.name, category: form.category, quantity: form.qty, unit: 'meals', servings: form.qty, packaging: 'trays', storageMethod: form.storage, allergenStatus: 'unknown', allergens: [] }] } }, 'Donation created from simulated call');
    if (r) { setDonationId(r.donationId); setCallId(null); if (auto) await post('auto', `/simulator/donations/${r.donationId}/auto-run`, {}, 'Automatic simulation finished'); afterChange(); }
  };
  const d = detail.data;

  return (
    <div>
      <PageHeader title="Voice simulator" crumbs="Developer demo" subtitle="Drive the same operations a Twilio voice agent will call. Every call and donation created here is labeled simulated. No real call or SMS is ever made." />
      <Notice tone="amber" title="Simulation only"><span className="flex items-center gap-2"><FlaskConical className="h-4 w-4" />These controls call the internal /api/voice routes with unique event IDs, the same contract documented in VOICE_INTEGRATION.md.</span></Notice>

      {(list.error || rests.error) && <div className="mt-4"><ErrorNote message={list.error ?? rests.error} /></div>}
      <div className="mt-6 grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-1">
          <CardHeader title="Demo clock" subtitle={clock ? `${clock.mode === 'demo' ? 'Demo time' : 'Real time'}: ${fmtTime(clock.now)}${clock.frozen ? ' (frozen)' : ''}` : ''} />
          <div className="space-y-2 p-4">
            <div className="flex flex-wrap gap-2">
              <Button small variant="secondary" icon={<Clock className="h-4 w-4" />} loading={busy === 'clk'} onClick={async () => { await post('clk', '/simulator/clock', { mode: 'real' }, 'Using real time'); refreshClock(); }}>Use real time</Button>
              {[5, 15, 30].map((m) => <Button key={m} small variant="secondary" icon={<FastForward className="h-4 w-4" />} onClick={async () => { await post('adv', '/simulator/clock/advance', { minutes: m }, `Advanced ${m} min`); afterChange(); }}>+{m} min</Button>)}
              <Button small variant="secondary" onClick={async () => { await post('frz', '/simulator/clock', { mode: 'demo', time: clock?.now, frozen: !clock?.frozen }, clock?.frozen ? 'Clock running' : 'Clock frozen'); refreshClock(); }}>{clock?.frozen ? 'Unfreeze' : 'Freeze'}</Button>
            </div>
            <p className="text-xs text-forest-800/75">Advance time to test reservation expiry (30 min) and pickup deadlines.</p>
          </div>
          <div className="space-y-2 border-t border-sage-200 p-4">
            <Button className="w-full" variant="ember" icon={<Zap className="h-4 w-4" />} loading={busy === 'scn'} onClick={loadScenario}>Load late-night scenario (11:02 PM, 45 meals)</Button>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} />Automatic mode: run all calls after creating a donation</label>
            <Button className="w-full" variant="danger" icon={<RotateCcw className="h-4 w-4" />} loading={busy === 'reset'} onClick={async () => { if (window.confirm('Reset all demo data and the clock?')) { await post('reset', '/simulator/reset', {}, 'Demo data reset'); setDonationId(null); afterChange(); } }}>Reset demo data</Button>
          </div>
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader title="Simulate a restaurant call" subtitle="Step through call events, or load a preset structured donation." />
          <div className="grid gap-4 p-4 sm:grid-cols-2">
            <Field label="Restaurant"><select className="input" value={restaurantId} onChange={(e) => setRestaurantId(Number(e.target.value))}>{rests.data?.restaurants.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select></Field>
            <Field label="Preset"><select className="input" value={preset} onChange={(e) => setPreset(e.target.value)}>{Object.entries(PRESETS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</select></Field>
            <Field label="Food"><input className="input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
            <Field label="Category"><select className="input" value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>{FOOD_CATEGORIES.map((c) => <option key={c} value={c}>{CATEGORY_LABELS[c]}</option>)}</select></Field>
            <Field label="Meals"><input className="input" type="number" min={1} value={form.qty} onChange={(e) => setForm({ ...form, qty: Number(e.target.value) })} /></Field>
            <Field label="Storage"><select className="input" value={form.storage} onChange={(e) => setForm({ ...form, storage: e.target.value })}>{STORAGE_METHODS.map((s) => <option key={s} value={s}>{STORAGE_LABELS[s]}</option>)}</select></Field>
            <Field label="Deadline (minutes from clock)"><input className="input" type="number" min={5} value={form.deadline} onChange={(e) => setForm({ ...form, deadline: Number(e.target.value) })} /></Field>
          </div>
          <div className="flex flex-wrap gap-2 px-4 pb-2">
            <Button small variant="secondary" icon={<PhoneIncoming className="h-4 w-4" />} loading={busy === 'in'} onClick={incoming}>1. Incoming restaurant call</Button>
            <Button small variant="secondary" disabled={!callId} loading={busy === 'conv'} onClick={conversation}>2. Conversation completed</Button>
            <Button small loading={busy === 'don'} onClick={createDonation}>3. Donation created (triggers matching)</Button>
          </div>
          <details className="px-4 pb-4 text-xs"><summary className="cursor-pointer font-semibold">Structured payload sent to POST /api/voice/donations</summary><pre className="mt-2 overflow-x-auto rounded-lg bg-forest-950 p-3 text-[11px] text-lime-200">{JSON.stringify(structured, null, 2)}</pre></details>
        </Card>
      </div>

      <Card className="mt-4">
        <CardHeader title="Control a donation" subtitle="Choose the response each organization gives. Results are predictable." action={
          <select className="input max-w-xs" aria-label="Donation" value={donationId ?? ''} onChange={(e) => setDonationId(Number(e.target.value) || null)}><option value="">Select donation…</option>
            {list.data?.donations.filter((x) => ['needs_review', 'awaiting_match', 'partially_matched', 'matched', 'unmatched'].includes(x.status)).map((x) => <option key={x.id} value={x.id}>{x.ref} · {x.restaurantName}</option>)}</select>} />
        {!d ? <p className="p-5 text-sm text-forest-800/75">Pick or create a donation to simulate organization calls.</p> : (
          <div className="space-y-4 p-4">
            <div className="flex flex-wrap items-center gap-3 text-sm"><b>{d.ref}</b><Pill tone={donationTone(d.status)}>{donationLabel(d.status)}</Pill>
              <span>{d.quantities.available} available · {d.quantities.reserved + d.quantities.confirmed} matched · {d.quantities.collected} collected</span>
              <Link className="underline" to={`/app/donations/${d.id}`}>Open tracking page</Link>
              <span className="ml-auto flex gap-2">
                <Button small variant="ember" icon={<Zap className="h-4 w-4" />} loading={busy === 'auto'} disabled={!['awaiting_match', 'partially_matched', 'unmatched'].includes(d.status)} onClick={async () => { await post('auto', `/simulator/donations/${d.id}/auto-run`, {}, 'Automatic simulation finished'); afterChange(); }}>Run automatic simulation</Button>
                <Button small variant="secondary" loading={busy === 'cp'} disabled={!d.reservations.some((r) => !['collected', 'released', 'expired'].includes(r.status))} onClick={async () => { await post('cp', `/simulator/donations/${d.id}/complete-pickups`, {}, 'Pickups completed (simulated)'); afterChange(); }}>Complete all pickups</Button></span></div>
            {d.status === 'needs_review' && <Notice tone="amber">This donation is in manual review. Approve it from the Administrator view (Operations, Review queue).</Notice>}
            <div className="space-y-2">{d.matches.filter((m) => m.eligible).map((m) => <OrgControl key={m.organizationId} m={m} d={d} post={post} busy={busy} onChange={afterChange} clockNow={clock?.now} />)}
              {d.matches.every((m) => !m.eligible) && <p className="text-sm text-forest-800/75">No eligible organizations. {d.unmatchedReason}</p>}</div>
            <GpsSimulator d={d} />
            {d.reservations.filter((r) => ['reserved', 'confirmed'].includes(r.status)).length > 0 && (
              <div><h3 className="mb-2 font-display text-lg font-semibold">Pickups</h3><div className="space-y-2">{d.reservations.filter((r) => ['reserved', 'confirmed'].includes(r.status)).map((r) => (
                <div key={r.reservationId} className="flex flex-wrap items-center gap-2 rounded-xl border border-sage-200 bg-white p-3 text-sm"><b>{r.organizationName}</b><span>{r.quantity} units</span><Pill tone="blue">{r.pickupStatus.replace(/_/g, ' ')}</Pill>
                  {r.pickupStatus === 'awaiting_confirmation' && <Button small loading={busy === `c${r.pickupId}`} onClick={async () => { await post(`c${r.pickupId}`, '/voice/pickups/confirm', { eventId: uuid(), pickupId: r.pickupId }, 'Restaurant confirmation received'); afterChange(); }}>Restaurant confirmation received</Button>}
                  {(['preparing', 'en_route', 'arrived', 'food_collected', 'handover'] as const).map((s) => <Button key={s} small variant="secondary" onClick={async () => { await post(`a${r.pickupId}${s}`, `/simulator/pickups/${r.pickupId}/advance`, { to: s }, `Pickup: ${s.replace('_', ' ')}`); afterChange(); }}>{s === 'handover' ? 'Handover' : s.replace('_', ' ')}</Button>)}
                  <Button small variant="danger" onClick={async () => { await post(`x${r.pickupId}`, '/voice/pickups/cancel', { eventId: uuid(), pickupId: r.pickupId, reason: 'Cancelled in simulator' }, 'Pickup cancelled; quantity reopened'); afterChange(); }}>Pickup cancelled</Button></div>))}</div></div>)}
          </div>)}
      </Card>

      <Card className="mt-4"><CardHeader title="Live event stream" subtitle="Server-sent events as the 2D tracking view and any future visualization receive them." />
        <div className="max-h-80 overflow-y-auto"><ActivityFeed items={lastEvents.slice(0, 25)} empty="Events will appear here as you simulate." /></div></Card>
    </div>
  );
}

function OrgControl({ m, d, post, busy, onChange, clockNow }: { m: Match; d: DonationDetail; post: <T>(k: string, p: string, b: unknown, msg?: string) => Promise<T | undefined>; busy: string | null; onChange: () => void; clockNow?: string }) {
  const [qty, setQty] = useState(Math.max(1, Math.min(d.quantities.available, 20)));
  const [mins, setMins] = useState(20);
  const [reason, setReason] = useState<string>('no_transportation');
  const key = (s: string) => `${s}${m.organizationId}`;
  const callId = m.lastCallId;
  const open = ['calling', 'answered'].includes(m.callStatus);
  const act = async (k: string, fn: () => Promise<unknown>) => { await fn(); onChange(); void k; };
  const respond = (outcome: string, extra: object, msg: string) => act('r', () => post(key('r'), '/voice/responses', { eventId: uuid(), donationId: d.id, organizationId: m.organizationId, callId: callId ?? undefined, outcome, channel: 'voice', ...extra }, msg));
  const eta = new Date((clockNow ? new Date(clockNow).getTime() : Date.now()) + mins * 60_000).toISOString();
  return (
    <div className="rounded-xl border border-sage-200 bg-white p-3">
      <div className="flex flex-wrap items-center justify-between gap-2"><div><b>{m.label} · {m.name}</b> <span className="text-xs text-forest-800/75">{m.distanceMiles} mi · rank #{m.rank}</span></div>
        <div className="flex gap-1.5"><SimBadge /><Pill tone={callTone(m.callStatus)}>{callLabel(m.callStatus)}</Pill>{m.responseReason && <span className="text-xs text-forest-800/75">{m.responseReason}</span>}</div></div>
      <div className="mt-2 flex flex-wrap items-end gap-2">
        {m.callStatus === 'not_called' && <Button small icon={<Phone className="h-4 w-4" />} loading={busy === key('o')} onClick={() => act('o', () => post(key('o'), '/voice/calls/outbound', { eventId: uuid(), donationId: d.id, organizationId: m.organizationId }, `Calling ${m.name} (simulated)`))}>Initiate call</Button>}
        {m.callStatus === 'calling' && callId && <>
          <Button small variant="secondary" onClick={() => act('s', () => post(key('s'), `/voice/calls/${callId}/status`, { eventId: uuid(), status: 'ringing' }, 'Ringing'))}>Ringing</Button>
          <Button small variant="secondary" onClick={() => act('s', () => post(key('s'), `/voice/calls/${callId}/status`, { eventId: uuid(), status: 'in_progress' }, 'Organization answered'))}>Answered</Button>
          <Button small variant="secondary" onClick={() => act('s', () => post(key('s'), `/voice/calls/${callId}/status`, { eventId: uuid(), status: 'no_answer', reason: 'No answer (simulated)' }, 'Did not answer'))}>Did not answer</Button></>}
        {(open || m.callStatus === 'callback_requested') && <>
          <label className="text-xs">Qty<input className="input ml-1 inline-block w-20 py-1" type="number" min={1} value={qty} onChange={(e) => setQty(Number(e.target.value))} /></label>
          <label className="text-xs">ETA +min<input className="input ml-1 inline-block w-20 py-1" type="number" min={1} value={mins} onChange={(e) => setMins(Number(e.target.value))} /></label>
          <Button small onClick={() => respond('accepted', { quantity: Math.min(qty, d.quantities.available), estimatedPickupAt: eta, pickupContact: 'Dispatch (simulated)', handlingConfirmed: true }, 'Organization accepted')}>{qty >= d.quantities.available ? 'Accepted' : 'Partial acceptance'}</Button>
          <select className="input w-52 py-1 text-xs" aria-label="Decline reason" value={reason} onChange={(e) => setReason(e.target.value)}>{DECLINE_REASONS.map((r) => <option key={r} value={r}>{DECLINE_REASON_LABELS[r]}</option>)}</select>
          <Button small variant="danger" onClick={() => respond('declined', { declineReason: reason }, 'Organization declined')}>Declined</Button>
          <Button small variant="secondary" onClick={() => respond('callback_requested', { note: 'Please call back in 15 minutes' }, 'Callback requested')}>Callback requested</Button></>}
      </div>
    </div>
  );
}

/**
 * GPS simulator (developer tool). Drives simulated sessions along a straight line from the organization to the
 * restaurant. Positions are stored and shown as "Simulated GPS": they are not a real device and not a road route.
 * "Copy pickup link" issues a real collector link, to test browser GPS (or browser location emulation) on /collect.
 */
function GpsSimulator({ d }: { d: DonationDetail }) {
  const { busy, run } = useAction();
  const [driving, setDriving] = useState<Record<number, { step: number }>>({});
  const loops = useRef(new Map<number, ReturnType<typeof setInterval>>());
  useEffect(() => () => { for (const t of loops.current.values()) clearInterval(t); }, []);
  const pickups = d.reservations.filter((r) => r.status === 'confirmed' && ['confirmed', 'preparing', 'en_route', 'arrived'].includes(r.pickupStatus));
  if (!pickups.length) return null;
  const STEPS = 24;
  const drive = (r: DonationDetail['reservations'][number]) => run(`drive${r.pickupId}`, async () => {
    const from = d.matches.find((m) => m.organizationId === r.organizationId)!, to = d.restaurant;
    const { sessionId } = await api<{ sessionId: number }>(`/simulator/pickups/${r.pickupId}/gps/start`, { body: {} });
    let step = 0;
    const tick = async () => {
      const t = Math.min(1, step / STEPS);
      const lat = from.lat + (to.lat - from.lat) * t, lon = from.lon + (to.lon - from.lon) * t;
      const heading = (Math.atan2((to.lon - from.lon) * Math.cos((lat * Math.PI) / 180), to.lat - from.lat) * 180 / Math.PI + 360) % 360;
      try { await api(`/simulator/tracking/${sessionId}/position`, { body: { lat, lon, accuracy: 8, heading, speed: t < 1 ? 9 : 0 } }); } catch { stop(r.pickupId); return; }
      setDriving((x) => ({ ...x, [r.pickupId]: { step } }));
      if (step++ >= STEPS) stop(r.pickupId);
    };
    await tick();
    loops.current.set(r.pickupId, setInterval(tick, 3000));
  }, 'Simulated GPS started');
  const stop = (pickupId: number) => { clearInterval(loops.current.get(pickupId)); loops.current.delete(pickupId); setDriving((x) => { const n = { ...x }; delete n[pickupId]; return n; }); };
  const copy = (pickupId: number) => run(`link${pickupId}`, async () => {
    const l = await api<{ path: string }>(`/pickups/${pickupId}/tracking-link`, { method: 'POST', body: {} });
    const url = `${window.location.origin}${l.path}`;
    await navigator.clipboard.writeText(url).catch(() => window.prompt('Copy the pickup link (shown once):', url));
  }, 'Pickup link copied. Open it in a mobile browser or another tab to test real browser GPS.');
  return <div className="rounded-xl border border-blue-200 bg-blue-50/50 p-3">
    <h3 className="font-display text-lg font-semibold">Live tracking</h3>
    <p className="mb-2 text-xs text-blue-950/80"><b>SIMULATED GPS</b> moves in a straight line from the organization to the restaurant. It is labeled “Simulated GPS” everywhere and is not a road route. Use “Copy pickup link” to test real browser GPS instead.</p>
    <div className="space-y-2">{pickups.map((r) => <div key={r.pickupId} className="flex flex-wrap items-center gap-2 rounded-lg bg-white p-2 text-sm">
      <b>{r.organizationName}</b><Pill tone="blue">{r.pickupStatus.replace(/_/g, ' ')}</Pill>
      <Button small variant="secondary" loading={busy === `link${r.pickupId}`} onClick={() => copy(r.pickupId)}>Copy pickup link</Button>
      {driving[r.pickupId] ? <><Button small variant="danger" onClick={() => stop(r.pickupId)}>Stop simulated GPS</Button><span className="text-xs text-blue-900">step {driving[r.pickupId].step}/{STEPS}</span></>
        : <Button small loading={busy === `drive${r.pickupId}`} onClick={() => drive(r)}>Drive with simulated GPS</Button>}
    </div>)}</div>
  </div>;
}
