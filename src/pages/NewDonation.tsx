import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AlertTriangle, ArrowLeft, Plus, Send, Trash2 } from 'lucide-react';
import { api, errorMessage } from '../lib/api';
import { useApi } from '../lib/hooks';
import { useNow, useSession } from '../context/Session';
import { fmtDateTime } from '../lib/format';
import { ALLERGENS, CATEGORY_LABELS, FOOD_CATEGORIES, PACKAGING_TYPES, QUANTITY_UNITS, STORAGE_LABELS, STORAGE_METHODS, PORTION_UNITS } from '../../shared/domain';
import { Button, Card, CardHeader, ErrorNote, Field, Notice, PageHeader, Pill, useAction } from '../components/ui';

interface Item {
  name: string; description: string; category: string; quantity: string; unit: string; servings: string; servingsUnknown: boolean; packaging: string;
  prepared: string; preparedUnknown: boolean; storage: string; handling: string; handlingUnknown: boolean; allergenStatus: '' | 'listed' | 'none' | 'unknown'; allergens: string[];
}
const blank = (): Item => ({ name: '', description: '', category: 'prepared_meals', quantity: '', unit: 'meals', servings: '', servingsUnknown: false, packaging: 'unknown', prepared: '', preparedUnknown: true,
  storage: '', handling: '', handlingUnknown: true, allergenStatus: '', allergens: [] });
const DEADLINES = [[30, '30 minutes'], [60, '1 hour'], [120, '2 hours'], [180, '3 hours'], [240, '4 hours']] as const;
const label = (s: string) => s.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());

export default function NewDonation() {
  const { user } = useSession();
  const nav = useNavigate();
  const now = useNow(10_000);
  const { busy, run } = useAction();
  const rests = useApi<{ restaurants: { id: number; name: string; address: string; contactName: string; phone: string }[] }>('/restaurants', { live: false });
  const full = useApi<{ phone: string; address: string; contactName: string }>(user?.restaurantId ? `/restaurants/${user.restaurantId}` : null, { live: false });
  const [restaurantId, setRestaurantId] = useState<number | null>(user?.restaurantId ?? null);
  const [contactName, setContactName] = useState(''); const [contactPhone, setContactPhone] = useState(''); const [address, setAddress] = useState('');
  const [deadlineMin, setDeadlineMin] = useState<number | 'custom'>(60); const [custom, setCustom] = useState('');
  const [startMin, setStartMin] = useState(0); // minutes from now until organizations may collect; 0 = any time
  const [items, setItems] = useState<Item[]>([blank()]);
  const [handling, setHandling] = useState(''); const [instructions, setInstructions] = useState(''); const [notes, setNotes] = useState('');
  const [step, setStep] = useState<'form' | 'preview'>('form');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);

  useEffect(() => { if (full.data) { setContactName((v) => v || full.data!.contactName); setContactPhone((v) => v || full.data!.phone); setAddress((v) => v || full.data!.address); } }, [full.data]);
  useEffect(() => { if (user?.restaurantId) setRestaurantId(user.restaurantId); }, [user?.restaurantId]);
  const adminRest = rests.data?.restaurants.find((r) => r.id === restaurantId);
  useEffect(() => { if (user?.role === 'admin' && adminRest) { setContactName(adminRest.contactName); setAddress(adminRest.address); setContactPhone(''); } }, [adminRest?.id]); // eslint-disable-line

  const windowStartIso = useMemo(() => (startMin > 0 ? new Date(now.getTime() + startMin * 60_000).toISOString() : ''), [startMin, now]);
  const deadlineIso = useMemo(() => deadlineMin === 'custom' ? (custom ? new Date(custom).toISOString() : '') : new Date(now.getTime() + deadlineMin * 60_000).toISOString(), [deadlineMin, custom, now]);
  const upd = (i: number, patch: Partial<Item>) => setItems((xs) => xs.map((x, j) => (j === i ? { ...x, ...patch } : x)));

  const findings = (it: Item) => {
    const out: string[] = [];
    if (it.storage === 'unknown') out.push('Storage method unknown: an operator must review this donation before any organization is called.');
    if (it.servingsUnknown && !PORTION_UNITS.includes(it.unit as never)) out.push('Servings unknown: capacity cannot be checked, so manual review is required.');
    if (it.allergenStatus === 'unknown') out.push('Allergens unknown: organizations that require allergen information will be excluded.');
    if (it.preparedUnknown) out.push('Preparation time unknown.');
    if (it.handlingUnknown) out.push('Storage and handling history unknown.');
    return out;
  };

  const validate = () => {
    const e: Record<string, string> = {};
    if (!restaurantId) e.restaurant = 'Choose a restaurant';
    if (!contactName.trim()) e.contactName = 'Required'; if (contactPhone.trim().length < 7) e.contactPhone = 'Enter a phone number'; if (address.trim().length < 3) e.address = 'Required';
    if (!deadlineIso || new Date(deadlineIso) <= now) e.deadline = 'Choose a deadline in the future';
    if (windowStartIso && deadlineIso && new Date(windowStartIso) >= new Date(deadlineIso)) e.windowStart = 'The earliest pickup must be before the deadline';
    items.forEach((it, i) => {
      if (!it.name.trim()) e[`n${i}`] = 'Required';
      if (!(Number(it.quantity) > 0)) e[`q${i}`] = 'Enter a quantity above 0';
      if (!it.servingsUnknown && it.servings !== '' && !(Number(it.servings) > 0)) e[`s${i}`] = 'Must be above 0';
      if (!it.storage) e[`st${i}`] = 'Choose a method, or Unknown';
      if (!it.allergenStatus) e[`a${i}`] = 'Choose one, or Unknown';
      if (it.allergenStatus === 'listed' && it.allergens.length === 0) e[`a${i}`] = 'Select at least one allergen';
      if (!it.preparedUnknown && !it.prepared) e[`p${i}`] = 'Enter a time or mark Unknown';
    });
    setErrors(e); return Object.keys(e).length === 0;
  };

  const payload = () => ({
    restaurantId, contactName: contactName.trim(), contactPhone: contactPhone.trim(), pickupAddress: address.trim(), pickupWindowStart: windowStartIso || undefined, pickupDeadline: deadlineIso,
    specialHandling: handling.trim() || null, pickupInstructions: instructions.trim() || null, notes: notes.trim() || null,
    items: items.map((it) => ({
      name: it.name.trim(), description: it.description.trim() || null, category: it.category, quantity: Number(it.quantity), unit: it.unit,
      servings: it.servingsUnknown || it.servings === '' ? null : Math.round(Number(it.servings)), packaging: it.packaging,
      preparedAt: it.preparedUnknown || !it.prepared ? null : new Date(it.prepared).toISOString(), storageMethod: it.storage,
      handlingHistory: it.handlingUnknown ? null : it.handling.trim() || null, allergenStatus: it.allergenStatus, allergens: it.allergenStatus === 'listed' ? it.allergens : [],
    })),
  });

  const submit = async () => {
    setSubmitError(null);
    try {
      const r = await run('submit', () => api<{ id: number }>('/donations', { body: payload() }), 'Donation submitted');
      if (r) nav(`/app/donations/${r.id}`);
    } catch (e) { setSubmitError(errorMessage(e)); }
  };

  if (user && user.role === 'organization') return <Card><div className="p-6">Recipient organizations cannot submit donations.</div></Card>;
  const total = items.reduce((s, it) => s + (it.servingsUnknown || it.servings === '' ? Number(it.quantity) || 0 : Number(it.servings) || 0), 0);

  if (step === 'preview') {
    const all = items.flatMap((it) => findings(it));
    return (
      <div className="mx-auto max-w-3xl">
        <PageHeader title="Review and confirm" subtitle="Check every detail. Anything marked unknown stays unknown." />
        <Card>
          <div className="space-y-4 p-5 text-sm">
            <div className="grid gap-2 sm:grid-cols-2">
              <div><b>Restaurant:</b> {adminRest?.name ?? user?.name.split(' · ')[1]}</div><div><b>Contact:</b> {contactName} · {contactPhone}</div>
              <div><b>Pickup address:</b> {address}</div>{windowStartIso && <div><b>Earliest pickup:</b> {fmtDateTime(windowStartIso)}</div>}<div><b>Pickup deadline:</b> {fmtDateTime(deadlineIso)}</div>
            </div>
            {items.map((it, i) => (
              <div key={i} className="rounded-xl border border-sage-200 bg-white p-3">
                <div className="flex justify-between"><b>{it.name}</b><span>{it.quantity} {it.unit}{it.servings && !it.servingsUnknown ? ` · ${it.servings} servings` : ''}</span></div>
                <div className="mt-1 flex flex-wrap gap-1.5 text-xs"><Pill>{CATEGORY_LABELS[it.category as keyof typeof CATEGORY_LABELS]}</Pill><Pill>{label(it.packaging)} packaging</Pill>
                  <Pill tone={it.storage === 'unknown' ? 'amber' : 'neutral'}>{STORAGE_LABELS[it.storage as keyof typeof STORAGE_LABELS]}</Pill>
                  <Pill tone={it.allergenStatus === 'unknown' ? 'amber' : 'neutral'}>{it.allergenStatus === 'listed' ? `Allergens: ${it.allergens.map(label).join(', ')}` : it.allergenStatus === 'none' ? 'No known allergens' : 'Allergens unknown'}</Pill>
                  <Pill tone={it.preparedUnknown ? 'amber' : 'neutral'}>{it.preparedUnknown ? 'Prep time unknown' : `Prepared ${fmtDateTime(new Date(it.prepared).toISOString())}`}</Pill></div>
                {!it.handlingUnknown && it.handling && <p className="mt-1 text-xs">Handling: {it.handling}</p>}
              </div>
            ))}
            {(handling || instructions || notes) && <div className="space-y-1">{handling && <p><b>Special handling:</b> {handling}</p>}{instructions && <p><b>Pickup instructions:</b> {instructions}</p>}{notes && <p><b>Notes:</b> {notes}</p>}</div>}
            <p><b>Total offered:</b> {total} (servings where known)</p>
            {all.length > 0 && <Notice tone="amber" title="Unknown information"><ul className="mt-1 list-disc pl-5">{[...new Set(all)].map((f) => <li key={f}>{f}</li>)}</ul></Notice>}
            <Notice tone="blue">Matching an organization does not mean the food is safe. RescueRelay does not make food safety decisions. Organizations apply their own handling requirements.</Notice>
            <ErrorNote message={submitError} />
            <div className="flex justify-between"><Button variant="ghost" icon={<ArrowLeft className="h-4 w-4" />} onClick={() => setStep('form')}>Edit</Button>
              <Button variant="ember" icon={<Send className="h-4 w-4" />} loading={busy === 'submit'} onClick={submit}>Confirm and find recipients</Button></div>
          </div>
        </Card>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader title="New donation" subtitle="Tell us what is available and by when. Choose Unknown for anything you cannot confirm. We never fill in missing food information." />
      <form className="space-y-6" onSubmit={(e) => { e.preventDefault(); if (validate()) { setStep('preview'); window.scrollTo({ top: 0 }); } }} noValidate>
        <Card><CardHeader title="Pickup details" />
          <div className="grid gap-4 p-5 sm:grid-cols-2">
            {user?.role === 'admin' ? (
              <Field label="Restaurant" error={errors.restaurant}><select className="input" value={restaurantId ?? ''} onChange={(e) => setRestaurantId(Number(e.target.value) || null)}><option value="">Select…</option>{rests.data?.restaurants.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select></Field>
            ) : <Field label="Restaurant"><input className="input bg-sage-50" readOnly value={user?.name.split(' · ')[1] ?? ''} /></Field>}
            <Field label="Contact person" error={errors.contactName}><input className="input" value={contactName} onChange={(e) => setContactName(e.target.value)} /></Field>
            <Field label="Contact number" error={errors.contactPhone} hint="Shared with the recipient only after pickup is confirmed."><input className="input" inputMode="tel" value={contactPhone} onChange={(e) => setContactPhone(e.target.value)} /></Field>
            <Field label="Pickup address" error={errors.address}><input className="input" value={address} onChange={(e) => setAddress(e.target.value)} /></Field>
            <Field label="Pickup deadline" error={errors.deadline} hint={deadlineIso ? `Ends ${fmtDateTime(deadlineIso)} (app clock)` : undefined}>
              <select className="input" value={deadlineMin} onChange={(e) => setDeadlineMin(e.target.value === 'custom' ? 'custom' : Number(e.target.value))}>
                {DEADLINES.map(([m, l]) => <option key={m} value={m}>Within {l}</option>)}<option value="custom">Custom time…</option></select>
              {deadlineMin === 'custom' && <input className="input mt-2" type="datetime-local" value={custom} onChange={(e) => setCustom(e.target.value)} aria-label="Custom deadline" />}</Field>
          <Field label="Earliest pickup" error={errors.windowStart} hint="When organizations may start collecting. Leave as Any time if the food is ready now.">
            <select className="input" value={startMin} onChange={(e) => setStartMin(Number(e.target.value))}>
              <option value={0}>Any time</option><option value={15}>In 15 minutes</option><option value={30}>In 30 minutes</option><option value={60}>In 1 hour</option><option value={120}>In 2 hours</option>
            </select>
          </Field>
          </div>
        </Card>

        {items.map((it, i) => (
          <Card key={i}>
            <CardHeader title={`Food item ${i + 1}`} action={items.length > 1 ? <Button small type="button" variant="ghost" icon={<Trash2 className="h-4 w-4" />} onClick={() => setItems((xs) => xs.filter((_, j) => j !== i))}>Remove</Button> : undefined} />
            <div className="grid gap-4 p-5 sm:grid-cols-2 lg:grid-cols-3">
              <Field label="Food name" error={errors[`n${i}`]} className="lg:col-span-2"><input className="input" value={it.name} onChange={(e) => upd(i, { name: e.target.value })} placeholder="e.g. Roasted chicken with rice" /></Field>
              <Field label="Category"><select className="input" value={it.category} onChange={(e) => upd(i, { category: e.target.value })}>{FOOD_CATEGORIES.map((c) => <option key={c} value={c}>{CATEGORY_LABELS[c]}</option>)}</select></Field>
              <Field label="Description" className="sm:col-span-2 lg:col-span-3"><input className="input" value={it.description} onChange={(e) => upd(i, { description: e.target.value })} /></Field>
              <Field label="Quantity" error={errors[`q${i}`]}><input className="input" type="number" min="0" step="any" value={it.quantity} onChange={(e) => upd(i, { quantity: e.target.value })} /></Field>
              <Field label="Quantity unit"><select className="input" value={it.unit} onChange={(e) => upd(i, { unit: e.target.value })}>{QUANTITY_UNITS.map((u) => <option key={u}>{u}</option>)}</select></Field>
              <Field label="Estimated servings" error={errors[`s${i}`]}>
                <input className="input" type="number" min="1" disabled={it.servingsUnknown} value={it.servingsUnknown ? '' : it.servings} onChange={(e) => upd(i, { servings: e.target.value })} placeholder={PORTION_UNITS.includes(it.unit as never) ? 'Same as quantity if blank' : ''} />
                <label className="mt-1 flex items-center gap-2 text-xs"><input type="checkbox" checked={it.servingsUnknown} onChange={(e) => upd(i, { servingsUnknown: e.target.checked })} />Unknown</label></Field>
              <Field label="Packaging"><select className="input" value={it.packaging} onChange={(e) => upd(i, { packaging: e.target.value })}>{PACKAGING_TYPES.map((p) => <option key={p} value={p}>{label(p)}</option>)}</select></Field>
              <Field label="Storage method" error={errors[`st${i}`]}><select className="input" value={it.storage} onChange={(e) => upd(i, { storage: e.target.value })}><option value="">Select…</option>{STORAGE_METHODS.map((s) => <option key={s} value={s}>{STORAGE_LABELS[s]}</option>)}</select></Field>
              <Field label="Preparation time" error={errors[`p${i}`]}>
                <input className="input" type="datetime-local" disabled={it.preparedUnknown} value={it.prepared} onChange={(e) => upd(i, { prepared: e.target.value })} />
                <label className="mt-1 flex items-center gap-2 text-xs"><input type="checkbox" checked={it.preparedUnknown} onChange={(e) => upd(i, { preparedUnknown: e.target.checked })} />Unknown</label></Field>
              <Field label="Storage and handling history" className="sm:col-span-2 lg:col-span-2">
                <textarea className="input" rows={2} disabled={it.handlingUnknown} value={it.handling} onChange={(e) => upd(i, { handling: e.target.value })} placeholder="Only what you know" />
                <label className="mt-1 flex items-center gap-2 text-xs"><input type="checkbox" checked={it.handlingUnknown} onChange={(e) => upd(i, { handlingUnknown: e.target.checked })} />Unknown</label></Field>
              <fieldset className="sm:col-span-2 lg:col-span-3"><legend className="label">Known allergens</legend>
                <div className="flex flex-wrap gap-3 text-sm">{([['listed', 'Contains (select below)'], ['none', 'None known'], ['unknown', 'Unknown']] as const).map(([v, l]) => (
                  <label key={v} className="flex items-center gap-1.5"><input type="radio" name={`al${i}`} checked={it.allergenStatus === v} onChange={() => upd(i, { allergenStatus: v })} />{l}</label>))}</div>
                {it.allergenStatus === 'listed' && <div className="mt-2 flex flex-wrap gap-2">{ALLERGENS.map((a) => (
                  <label key={a} className={`cursor-pointer rounded-full border px-3 py-1 text-xs ${it.allergens.includes(a) ? 'border-forest-700 bg-forest-800 text-white' : 'border-sage-300 bg-white'}`}>
                    <input type="checkbox" className="sr-only" checked={it.allergens.includes(a)} onChange={(e) => upd(i, { allergens: e.target.checked ? [...it.allergens, a] : it.allergens.filter((x) => x !== a) })} />{label(a)}</label>))}</div>}
                {errors[`a${i}`] && <p className="mt-1 text-xs font-medium text-red-700" role="alert">{errors[`a${i}`]}</p>}
              </fieldset>
              {findings(it).length > 0 && <div className="sm:col-span-2 lg:col-span-3"><Notice tone="amber"><AlertTriangle className="mr-1 inline h-4 w-4" />{findings(it)[0]}{findings(it).length > 1 ? ` (+${findings(it).length - 1} more)` : ''}</Notice></div>}
            </div>
          </Card>
        ))}
        <Button type="button" variant="secondary" icon={<Plus className="h-4 w-4" />} onClick={() => setItems((x) => [...x, blank()])}>Add another food item</Button>

        <Card><CardHeader title="Handling and pickup notes" />
          <div className="grid gap-4 p-5 sm:grid-cols-2">
            <Field label="Special handling requirements"><textarea className="input" rows={2} value={handling} onChange={(e) => setHandling(e.target.value)} /></Field>
            <Field label="Pickup instructions"><textarea className="input" rows={2} value={instructions} onChange={(e) => setInstructions(e.target.value)} placeholder="Door, contact, parking" /></Field>
            <Field label="Additional notes" className="sm:col-span-2"><textarea className="input" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
          </div>
        </Card>
        {Object.keys(errors).length > 0 && <ErrorNote message="Please fix the highlighted fields." />}
        <div className="flex justify-end"><Button type="submit">Preview donation</Button></div>
      </form>
    </div>
  );
}
