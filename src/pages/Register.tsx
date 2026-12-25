import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, CheckCircle2, Plus, Trash2 } from 'lucide-react';
import { api, errorMessage } from '../lib/api';
import { CATEGORY_LABELS, FOOD_CATEGORIES, ORG_TYPES, TRANSPORT_MODES } from '../../shared/domain';
import { Button, Card, CardHeader, ErrorNote, Field, Notice } from '../components/ui';

type Kind = 'restaurant' | 'organization';
const ORG_TYPE_LABELS: Record<string, string> = { shelter: 'Shelter', food_bank: 'Food bank', community_kitchen: 'Community kitchen', nonprofit: 'Nonprofit', volunteer_network: 'Volunteer network' };
const TRANSPORT_LABELS: Record<string, string> = { own_vehicle: 'Our own vehicle', volunteer_drivers: 'Volunteer drivers', none: 'We cannot transport food' };

/** Public registration for restaurants and recipient organizations. Accounts are reviewed by an administrator before use. */
export default function Register() {
  const [kind, setKind] = useState<Kind>('restaurant');
  const [done, setDone] = useState<{ type: Kind; geocoded: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState('');
  const [contactName, setContactName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [address, setAddress] = useState('');
  const [phones, setPhones] = useState(['']);
  const [orgType, setOrgType] = useState<string>('food_bank');
  const [capacity, setCapacity] = useState(50);
  const [transport, setTransport] = useState<string>('own_vehicle');
  const [storage, setStorage] = useState({ refrigerated: false, freezer: false, hotHolding: false, dry: true });
  const [categories, setCategories] = useState<string[]>(['prepared_meals']);
  const [allergen, setAllergen] = useState(false);
  const [afterHours, setAfterHours] = useState(false);
  const [callMe, setCallMe] = useState(true);
  const [radius, setRadius] = useState(10);

  const toggleCategory = (c: string) => setCategories((cur) => (cur.includes(c) ? cur.filter((x) => x !== c) : [...cur, c]));
  const submit = async () => {
    setError(null);
    setBusy(true);
    try {
      const common = { name, contactName, email, password, address, phones: phones.map((p) => p.trim()).filter(Boolean) };
      const body = kind === 'restaurant' ? common : { ...common, orgType, maxCapacity: capacity, transport, storage, categories, requiresAllergenInfo: allergen, afterHours, callMe, callRadiusMiles: radius };
      const r = await api<{ geocoded: boolean }>(`/register/${kind}`, { body });
      setDone({ type: kind, geocoded: r.geocoded });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  if (done) {
    return (
      <Shell>
        <Card className="p-8 text-center">
          <CheckCircle2 className="mx-auto h-10 w-10 text-forest-700" />
          <h1 className="mt-3 font-display text-2xl font-semibold">Registration received</h1>
          <p className="mx-auto mt-2 max-w-md text-sm text-forest-800/80">
            An administrator will review your {done.type} before your phone line is activated. After approval, calls from the numbers you listed are recognized automatically.
          </p>
          {!done.geocoded && <div className="mx-auto mt-4 max-w-md"><Notice tone="amber" title="We could not locate this address automatically">An administrator will confirm the location during review. You do not need to do anything.</Notice></div>}
          <Link to="/" className="btn-secondary mt-6">Back to home</Link>
        </Card>
      </Shell>
    );
  }

  return (
    <Shell>
      <h1 className="font-display text-3xl font-semibold">Register with RescueRelay</h1>
      <p className="mt-1 text-sm text-forest-800/80">One phone number for everyone. Tell us which numbers your staff call from, and we will recognize you when you call.</p>
      <div className="my-5 flex gap-2" role="tablist" aria-label="Account type">
        {(['restaurant', 'organization'] as Kind[]).map((k) => (
          <button key={k} role="tab" aria-selected={kind === k} onClick={() => setKind(k)} className={`rounded-full px-4 py-2 text-sm font-medium ${kind === k ? 'bg-forest-800 text-white' : 'bg-sage-100 hover:bg-sage-200'}`}>
            {k === 'restaurant' ? 'Restaurant' : 'Recipient organization'}
          </button>
        ))}
      </div>
      <ErrorNote message={error} />
      <div className="space-y-6">
        <Card>
          <CardHeader title={kind === 'restaurant' ? 'Your restaurant' : 'Your organization'} />
          <div className="grid gap-4 p-5 sm:grid-cols-2">
            <Field label={kind === 'restaurant' ? 'Restaurant name' : 'Organization name'}><input className="input" value={name} onChange={(e) => setName(e.target.value)} /></Field>
            {kind === 'organization' && (
              <Field label="Type"><select className="input" value={orgType} onChange={(e) => setOrgType(e.target.value)}>{ORG_TYPES.map((t) => <option key={t} value={t}>{ORG_TYPE_LABELS[t] ?? t}</option>)}</select></Field>
            )}
            <Field label="Contact person"><input className="input" value={contactName} onChange={(e) => setContactName(e.target.value)} /></Field>
            <Field label="Email"><input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
        <Field label="Password" hint="At least 8 characters. You use it to sign in to your dashboard once your account is approved."><input className="input" type="password" autoComplete="new-password" minLength={8} value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
            <Field label="Street address" hint="Used to find nearby partners. Organizations only see a rough distance until food is claimed." className="sm:col-span-2">
              <input className="input" value={address} onChange={(e) => setAddress(e.target.value)} placeholder="412 Maple St, Charlotte, NC 28202" />
            </Field>
          </div>
        </Card>
        <Card>
          <CardHeader title="Authorized phone numbers" subtitle="Calls from these numbers are recognized as your account. Each number can belong to one account." />
          <div className="space-y-2 p-5">
            {phones.map((p, i) => (
              <div key={i} className="flex gap-2">
                <input className="input" inputMode="tel" aria-label={`Phone number ${i + 1}`} placeholder="(704) 555-0123" value={p} onChange={(e) => setPhones(phones.map((x, j) => (j === i ? e.target.value : x)))} />
                {phones.length > 1 && <Button variant="ghost" small aria-label="Remove number" onClick={() => setPhones(phones.filter((_, j) => j !== i))} icon={<Trash2 className="h-4 w-4" />} />}
              </div>
            ))}
            {phones.length < 10 && <Button variant="secondary" small icon={<Plus className="h-4 w-4" />} onClick={() => setPhones([...phones, ''])}>Add another number</Button>}
            <p className="text-xs text-forest-800/70">We do not verify that you own a number yet. An administrator reviews every registration.</p>
          </div>
        </Card>
        {kind === 'organization' && (
          <>
            <Card>
              <CardHeader title="What you can take" />
              <div className="grid gap-4 p-5 sm:grid-cols-2">
                <Field label="Capacity (meals or units per pickup run)"><input className="input" type="number" min={1} value={capacity} onChange={(e) => setCapacity(Number(e.target.value))} /></Field>
                <Field label="Transport"><select className="input" value={transport} onChange={(e) => setTransport(e.target.value)}>{TRANSPORT_MODES.map((t) => <option key={t} value={t}>{TRANSPORT_LABELS[t] ?? t}</option>)}</select></Field>
                <fieldset className="sm:col-span-2"><legend className="mb-1 text-sm font-medium">Storage</legend>
                  <div className="flex flex-wrap gap-3 text-sm">
                    {([['refrigerated', 'Refrigerator'], ['freezer', 'Freezer'], ['hotHolding', 'Hot holding'], ['dry', 'Dry storage']] as const).map(([k, l]) => (
                      <label key={k} className="flex items-center gap-2"><input type="checkbox" checked={storage[k]} onChange={(e) => setStorage({ ...storage, [k]: e.target.checked })} />{l}</label>
                    ))}
                  </div>
                </fieldset>
                <fieldset className="sm:col-span-2"><legend className="mb-1 text-sm font-medium">Food categories you accept</legend>
                  <div className="flex flex-wrap gap-3 text-sm">
                    {FOOD_CATEGORIES.map((c) => <label key={c} className="flex items-center gap-2"><input type="checkbox" checked={categories.includes(c)} onChange={() => toggleCategory(c)} />{CATEGORY_LABELS[c]}</label>)}
                  </div>
                </fieldset>
                <label className="flex items-start gap-2 text-sm sm:col-span-2"><input className="mt-1" type="checkbox" checked={allergen} onChange={(e) => setAllergen(e.target.checked)} />We require allergen information before accepting food</label>
                <label className="flex items-start gap-2 text-sm sm:col-span-2"><input className="mt-1" type="checkbox" checked={afterHours} onChange={(e) => setAfterHours(e.target.checked)} />We can collect after our normal hours (8:00 to 20:00 by default)</label>
              </div>
            </Card>
            <Card>
              <CardHeader title="Phone calls" subtitle="You can always call the RescueRelay number to hear what is available near you." />
              <div className="space-y-4 p-5">
                <label className="flex items-start gap-2 text-sm"><input className="mt-1" type="checkbox" checked={callMe} onChange={(e) => setCallMe(e.target.checked)} /><span><b>Call me when food is available near me.</b> We call only when a restaurant within your radius has food you can take, and never otherwise.</span></label>
                <Field label={`Radius: ${radius} miles`}><input type="range" min={1} max={50} value={radius} onChange={(e) => setRadius(Number(e.target.value))} className="w-full" /></Field>
              </div>
            </Card>
          </>
        )}
        <div className="flex items-center justify-end gap-3"><Button loading={busy} onClick={submit}>Register</Button></div>
      </div>
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-sage-50">
      <div className="mx-auto max-w-3xl px-4 py-8">
        <Link to="/" className="mb-4 inline-flex items-center gap-1 text-sm text-forest-800 hover:underline"><ArrowLeft className="h-4 w-4" />RescueRelay</Link>
        {children}
      </div>
    </div>
  );
}
