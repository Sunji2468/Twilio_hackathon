import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Save } from 'lucide-react';
import { api } from '../lib/api';
import { useApi } from '../lib/hooks';
import type { Org } from '../lib/types';
import { useSession } from '../context/Session';
import { CATEGORY_LABELS, FOOD_CATEGORIES, TRANSPORT_MODES } from '../../shared/domain';
import { DAY_NAMES } from '../lib/format';
import { Button, Card, CardHeader, ErrorNote, Field, Notice, PageHeader, Spinner, useAction } from '../components/ui';

interface DayRow { on: boolean; allDay: boolean; open: string; close: string }
const toTime = (m: number) => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const fromTime = (t: string) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };

export default function OrganizationSettings() {
  const { user } = useSession();
  const [params] = useSearchParams();
  const oid = user?.role === 'organization' ? user.organizationId : user?.role === 'admin' ? Number(params.get('org')) || null : null;
  const { data, error, loading, reload } = useApi<Org>(oid ? `/organizations/${oid}` : null, { live: false });
  const [f, setF] = useState<Org | null>(null);
  const [days, setDays] = useState<DayRow[]>([]);
  const { busy, run } = useAction();

  useEffect(() => {
    if (!data) return;
    setF(data);
    setDays(DAY_NAMES.map((_, d) => {
      const w = data.hours.find((h) => h.dayOfWeek === d);
      return w ? { on: true, allDay: w.openMinute === 0 && w.closeMinute === 1440, open: toTime(w.openMinute), close: toTime(w.closeMinute % 1440) } : { on: false, allDay: false, open: '09:00', close: '17:00' };
    }));
  }, [data]);

  if (!oid) return <Card><div className="p-6 text-sm">{user?.role === 'admin' ? 'Open an organization from the directory to edit its settings.' : 'Choose a recipient organization in the demo user switcher.'}</div></Card>;
  if (loading && !f) return <Spinner />;
  if (!f) return <ErrorNote message={error} />;
  const set = <K extends keyof Org>(k: K, v: Org[K]) => setF({ ...f, [k]: v });

  const save = () => run('save', async () => {
    await api(`/organizations/${f.id}`, { method: 'PATCH', body: {
      afterHours: f.afterHours, autoCallConsent: f.autoCallConsent, contactConsent: f.contactConsent, maxCapacity: f.maxCapacity, currentNeed: f.currentNeed, maxRadiusMiles: f.maxRadiusMiles,
      transport: f.transport, requiresAllergenInfo: f.requiresAllergenInfo, currentlyAvailable: f.currentlyAvailable, responseMinutes: f.responseMinutes, storage: f.storage, categories: f.categories,
      contactName: f.contactName ?? undefined, phone: f.phone.includes('•') ? undefined : f.phone,
      hours: days.flatMap((d, i) => d.on ? [{ dayOfWeek: i, openMinute: d.allDay ? 0 : fromTime(d.open), closeMinute: d.allDay ? 1440 : (fromTime(d.close) === 0 ? 1440 : fromTime(d.close)) }] : []),
    } });
    reload();
  }, 'Settings saved. Matching uses them immediately.');

  const chk = (label: string, k: 'afterHours' | 'autoCallConsent' | 'contactConsent' | 'requiresAllergenInfo' | 'currentlyAvailable', hint?: string) => (
    <label className="flex items-start gap-3 rounded-xl border border-sage-200 bg-white p-3 text-sm"><input type="checkbox" className="mt-1" checked={f[k]} onChange={(e) => set(k, e.target.checked)} /><span><b>{label}</b>{hint && <span className="block text-xs text-forest-800/70">{hint}</span>}</span></label>
  );

  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader title="Availability & settings" subtitle={`${f.name}. Changes apply to the next matching run.`} actions={<Button icon={<Save className="h-4 w-4" />} loading={busy === 'save'} onClick={save}>Save changes</Button>} />
      <div className="space-y-6">
        <Card><CardHeader title="Availability and consent" />
          <div className="grid gap-3 p-5 sm:grid-cols-2">
            {chk('Currently accepting donations', 'currentlyAvailable', 'Turn off to be skipped by matching.')}
            {chk('Available for after-hours pickups', 'afterHours', 'Eligible outside your listed hours.')}
            {chk('Consent to automated donation calls', 'autoCallConsent', 'Required before the voice agent may call you.')}
            {chk('Allow restaurants to contact us directly', 'contactConsent', 'Used only after a pickup is confirmed.')}
            {chk('Require allergen information', 'requiresAllergenInfo', 'Donations with unknown allergens will exclude you.')}
          </div>
        </Card>
        <Card><CardHeader title="Operating hours" subtitle="Closing before opening means the window continues past midnight (for example 8:00 PM to 6:00 AM)." />
          <div className="divide-y divide-sage-100">{days.map((d, i) => (
            <div key={i} className="flex flex-wrap items-center gap-3 px-5 py-3 text-sm">
              <label className="flex w-24 items-center gap-2 font-semibold"><input type="checkbox" checked={d.on} onChange={(e) => setDays(days.map((x, j) => (j === i ? { ...x, on: e.target.checked } : x)))} />{DAY_NAMES[i]}</label>
              {d.on ? (<>
                <label className="flex items-center gap-1.5 text-xs"><input type="checkbox" checked={d.allDay} onChange={(e) => setDays(days.map((x, j) => (j === i ? { ...x, allDay: e.target.checked } : x)))} />Open 24 hours</label>
                {!d.allDay && <><input aria-label={`${DAY_NAMES[i]} opens`} className="input w-32" type="time" value={d.open} onChange={(e) => setDays(days.map((x, j) => (j === i ? { ...x, open: e.target.value } : x)))} />
                  <span>to</span><input aria-label={`${DAY_NAMES[i]} closes`} className="input w-32" type="time" value={d.close} onChange={(e) => setDays(days.map((x, j) => (j === i ? { ...x, close: e.target.value } : x)))} /></>}
              </>) : <span className="text-forest-800/60">Closed</span>}
            </div>))}</div>
        </Card>
        <Card><CardHeader title="Capacity, storage and transportation" />
          <div className="grid gap-4 p-5 sm:grid-cols-2">
            <Field label="Maximum units at one time"><input className="input" type="number" min={0} value={f.maxCapacity} onChange={(e) => set('maxCapacity', Number(e.target.value))} /></Field>
            <Field label="Current need (0-100)" hint="Higher need ranks you slightly higher after eligibility."><input className="input" type="number" min={0} max={100} value={f.currentNeed} onChange={(e) => set('currentNeed', Number(e.target.value))} /></Field>
            <Field label="Maximum travel radius (miles)"><input className="input" type="number" min={0.5} step={0.5} value={f.maxRadiusMiles} onChange={(e) => set('maxRadiusMiles', Number(e.target.value))} /></Field>
            <Field label="Minutes to dispatch after accepting"><input className="input" type="number" min={0} value={f.responseMinutes} onChange={(e) => set('responseMinutes', Number(e.target.value))} /></Field>
            <Field label="Transportation"><select className="input" value={f.transport} onChange={(e) => set('transport', e.target.value)}>{TRANSPORT_MODES.map((t) => <option key={t} value={t}>{t.replace('_', ' ')}</option>)}</select></Field>
            <fieldset><legend className="label">Storage capabilities</legend><div className="grid grid-cols-2 gap-2 text-sm">
              {([['refrigerated', 'Refrigeration'], ['freezer', 'Freezer'], ['hotHolding', 'Hot holding'], ['dry', 'Dry storage']] as const).map(([k, l]) => (
                <label key={k} className="flex items-center gap-2"><input type="checkbox" checked={f.storage[k]} onChange={(e) => set('storage', { ...f.storage, [k]: e.target.checked })} />{l}</label>))}</div></fieldset>
          </div>
        </Card>
        <Card><CardHeader title="Accepted food categories" />
          <div className="flex flex-wrap gap-2 p-5">{FOOD_CATEGORIES.map((c) => (
            <label key={c} className={`cursor-pointer rounded-full border px-3 py-1.5 text-sm ${f.categories.includes(c) ? 'border-forest-700 bg-forest-800 text-white' : 'border-sage-300 bg-white'}`}>
              <input type="checkbox" className="sr-only" checked={f.categories.includes(c)} onChange={(e) => set('categories', e.target.checked ? [...f.categories, c] : f.categories.filter((x) => x !== c))} />{CATEGORY_LABELS[c]}</label>))}</div>
        </Card>
        <Notice tone="blue">Your handling requirements are enforced during matching. RescueRelay does not decide that any food is safe; you do.</Notice>
      </div>
    </div>
  );
}
