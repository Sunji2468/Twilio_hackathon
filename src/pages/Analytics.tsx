import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { ChevronDown, Info } from 'lucide-react';
import { useApi } from '../lib/hooks';
import { useSession } from '../context/Session';
import { Card, ErrorNote, PageHeader, Pill, Spinner } from '../components/ui';
import { fmtDate } from '../lib/format';

export interface AnalyticsData {
  totalDonations: number; completedRescues: number; statusCounts: Record<string, number>; recorded: { mealsCollected: number; otherUnitsCollected: number }; estimated: { meals: number; note: string };
  activeRestaurants: number; activeOrganizations: number; avgMatchingMinutes: number | null; avgPickupMinutes: number | null; successRate: number | null;
  categories: { category: string; label: string; count: number }[]; byHour: { hour: number; label: string; donations: number }[]; failures: { status: string; reason: string; count: number }[];
  dailyMeals: { day: string; meals: number }[];
  range?: { key: RangeKey; from: string | null; to: string | null; label: string };
  headline?: {
    mealsRescued: number; otherQuantities: { unit: string; quantity: number }[];
    donations: { relevant: number; completed: number; partial: number; inProgress: number; unsuccessful: number; cancelled: number };
    avgMatchingMinutes: number | null; matchedDonations: number;
  };
  rescuedByDay?: { day: string; meals: number }[];
  definitions: { rescued: string; completed?: string; successRate: string; matching?: string; period?: string; units?: string; dataNote: string };
}
type RangeKey = '7d' | '30d' | '90d' | 'all' | 'custom';
const RANGES: { key: RangeKey; label: string }[] = [{ key: '7d', label: '7 days' }, { key: '30d', label: '30 days' }, { key: '90d', label: '90 days' }, { key: 'all', label: 'All time' }, { key: 'custom', label: 'Custom' }];
const GREENS = ['#12382a', '#245f47', '#2f7658', '#6d8c66', '#8aa682', '#aac0a0', '#c9d8bf'];
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const day = (iso: string) => fmtDate(`${iso}T12:00:00Z`);
const quantity = (o: { unit: string; quantity: number }) => (o.unit === 'mixed' ? `${o.quantity} mixed units` : `${o.quantity} ${o.unit}`);
const minutes = (v: number | null) => (v == null ? '—' : `${v}`);

/** One period for the whole page; it lives in the address so a reload or a shared link keeps it. */
function usePeriod() {
  const [params, setParams] = useSearchParams();
  const raw = params.get('range') as RangeKey | null;
  const key: RangeKey = raw && RANGES.some((r) => r.key === raw) ? raw : '30d';
  const from = params.get('from') ?? '', to = params.get('to') ?? '';
  const set = (next: { key: RangeKey; from?: string; to?: string }) => setParams((p) => {
    const q = new URLSearchParams(p); q.set('range', next.key);
    if (next.key === 'custom') { q.set('from', next.from ?? ''); q.set('to', next.to ?? ''); } else { q.delete('from'); q.delete('to'); }
    return q;
  }, { replace: true });
  const customReady = DAY.test(from) && DAY.test(to) && from <= to;
  const path = key !== 'custom' ? `/analytics?range=${key}` : customReady ? `/analytics?range=custom&from=${from}&to=${to}` : null;
  return { key, from, to, set, path, customReady };
}

function PeriodPicker({ period, current }: { period: ReturnType<typeof usePeriod>; current?: AnalyticsData['range'] }) {
  const { key, from, to, set } = period;
  const bad = key === 'custom' && DAY.test(from) && DAY.test(to) && from > to;
  return (
    <div className="flex w-full flex-col items-start gap-2 sm:w-auto sm:items-end">
      <div role="group" aria-label="Time period" className="grid w-full grid-cols-5 rounded-xl border border-sage-300 bg-white p-0.5 sm:inline-flex sm:w-auto">
        {RANGES.map((r) => (
          <button key={r.key} type="button" aria-pressed={key === r.key} onClick={() => set(r.key === 'custom' ? { key: 'custom', from: current?.from ?? from, to: current?.to ?? to } : { key: r.key })}
            className={`whitespace-nowrap rounded-[0.6rem] px-1 py-2 text-sm font-medium sm:px-3 sm:py-1.5 transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-forest-600 ${key === r.key ? 'bg-forest-800 text-white' : 'text-forest-800 hover:bg-sage-100'}`}>{r.label}</button>
        ))}
      </div>
      {key === 'custom' && (
        <div className="flex flex-wrap items-end gap-2 text-sm">
          <label className="flex flex-col gap-1 text-xs font-medium text-forest-800/75">From<input type="date" className="input !w-auto" value={from} max={to || undefined} onChange={(e) => set({ key: 'custom', from: e.target.value, to })} /></label>
          <label className="flex flex-col gap-1 text-xs font-medium text-forest-800/75">To<input type="date" className="input !w-auto" value={to} min={from || undefined} onChange={(e) => set({ key: 'custom', from, to: e.target.value })} /></label>
        </div>
      )}
      {bad && <p role="alert" className="text-xs text-red-800">The start date must not be after the end date.</p>}
      {key !== 'custom' && current?.from && current?.to && <p className="text-xs text-forest-800/75">{day(current.from)} – {day(current.to)}</p>}
    </div>
  );
}

/** The three figures a restaurant or recipient needs at a glance. */
function Headline({ a }: { a: AnalyticsData }) {
  const h = a.headline!, d = h.donations;
  const donationNotes = [d.partial && `${d.partial} partly rescued`, d.inProgress && `${d.inProgress} in progress`, d.unsuccessful && `${d.unsuccessful} ${d.unsuccessful === 1 ? 'was' : 'were'} not collected`].filter(Boolean).join(' · ');
  return (
    <div className="grid gap-3 lg:grid-cols-[1.35fr_1fr_1fr]">
      <section aria-labelledby="m-meals" className="rounded-2xl bg-forest-900 p-6 text-cream-50 sm:p-7">
        <h2 id="m-meals" className="font-sans text-xs font-semibold uppercase tracking-widest text-lime-300">Meals rescued</h2>
        <p className="mt-2 font-display text-7xl font-semibold leading-none sm:text-8xl" data-testid="meals-rescued">{h.mealsRescued}</p>
        <p className="mt-3 text-sm text-cream-100/80">
          {h.mealsRescued === 0 && !h.otherQuantities.length ? 'No confirmed handovers in this period yet.' : 'Confirmed handovers only.'}
          {h.otherQuantities.length > 0 && <span className="mt-1 block text-cream-100/75">Not counted as meals: {h.otherQuantities.map(quantity).join(', ')}.</span>}
        </p>
      </section>
      <section aria-labelledby="m-donations" className="card flex flex-col justify-between p-5">
        <h2 id="m-donations" className="font-sans text-xs font-semibold uppercase tracking-widest text-forest-800/75">Donations completed</h2>
        <div>
          {d.relevant === 0 ? <p className="mt-3 font-display text-5xl font-semibold leading-none text-forest-800/50" aria-label="none">—</p>
            : <p className="mt-3 font-display text-5xl font-semibold leading-none" data-testid="donations-completed">{d.completed}<span className="ml-1.5 text-2xl text-forest-800/75"> of {d.relevant}</span></p>}
          <p className="mt-3 text-sm text-forest-800/80">{d.relevant === 0 ? 'No donations in this period.' : donationNotes || 'All fully collected.'}</p>
        </div>
      </section>
      <section aria-labelledby="m-matching" className="card flex flex-col justify-between p-5">
        <h2 id="m-matching" className="font-sans text-xs font-semibold uppercase tracking-widest text-forest-800/75">Average matching time</h2>
        <div>
          <p className="mt-3 font-display text-5xl font-semibold leading-none" data-testid="avg-matching">{h.avgMatchingMinutes == null ? <span className="text-forest-800/50" aria-label="none">—</span> : <>{h.avgMatchingMinutes}<span className="ml-1.5 text-2xl text-forest-800/75">min</span></>}</p>
          <p className="mt-3 text-sm text-forest-800/80">{h.avgMatchingMinutes == null ? 'No matches in this period yet.' : 'From a donation to its first match.'}</p>
        </div>
      </section>
    </div>
  );
}

function RescuedOverTime({ days }: { days: { day: string; meals: number }[] }) {
  const data = days.map((d) => ({ ...d, label: day(d.day) }));
  return (
    <Card className="mt-3">
      <div className="px-5 pt-4"><h2 className="text-lg font-semibold">Meals rescued over time</h2></div>
      {days.length < 2 ? (
        <div className="px-5 pb-6 pt-2 text-sm text-forest-800/80" role="status">
          {days.length === 0 ? 'The chart appears once meals have been handed over in this period.'
            : `So far, ${days[0].meals} meals were rescued on ${day(days[0].day)}. The chart appears once rescues are recorded on two or more days.`}
        </div>
      ) : (
        <div className="px-3 pb-4 pt-2">
          <div className="h-56 sm:h-64" role="img" aria-label={`Meals rescued per day: ${days.map((d) => `${day(d.day)} ${d.meals}`).join(', ')}`}>
            <ResponsiveContainer><BarChart data={data} margin={{ left: 0, right: 8 }}><CartesianGrid vertical={false} stroke="#e3ebdc" /><XAxis dataKey="label" tick={{ fontSize: 11 }} interval="preserveStartEnd" minTickGap={14} /><YAxis allowDecimals={false} width={34} tick={{ fontSize: 11 }} />
              <Tooltip formatter={(v) => [`${Number(v)} meals`, 'Rescued']} cursor={{ fill: '#e3ebdc66' }} /><Bar dataKey="meals" fill="#245f47" radius={[6, 6, 0, 0]} maxBarSize={44} isAnimationActive={false} /></BarChart></ResponsiveContainer>
          </div>
        </div>
      )}
    </Card>
  );
}

function Detail({ label, value, hint }: { label: string; value: ReactNode; hint?: ReactNode }) {
  return <div><dt className="text-xs font-semibold uppercase tracking-wide text-forest-800/75">{label}</dt><dd className="mt-1 font-display text-2xl font-semibold">{value}</dd>{hint && <dd className="mt-0.5 text-xs text-forest-800/75">{hint}</dd>}</div>;
}
/** Everything else: kept complete, but out of the way until asked for. Charts are only drawn once opened. */
function DetailedAnalytics({ a, admin }: { a: AnalyticsData; admin: boolean }) {
  const [open, setOpen] = useState(false);
  const d = a.headline!.donations, s = a.statusCounts;
  return (
    <details className="card mt-3 group" onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}>
      <summary className="flex cursor-pointer list-none items-center justify-between gap-3 rounded-2xl px-5 py-4 focus-visible:outline focus-visible:outline-2 focus-visible:outline-forest-600 [&::-webkit-details-marker]:hidden">
        <span><span className="text-lg font-semibold">Detailed analytics</span><span className="ml-2 hidden text-sm text-forest-800/75 sm:inline">Pickup time, success rate, food categories, timing and definitions</span></span>
        <ChevronDown className="h-5 w-5 shrink-0 text-forest-800 transition-transform group-open:rotate-180" aria-hidden />
      </summary>
      {open && (
        <div className="space-y-6 border-t border-sage-200 p-5">
          <dl className="grid grid-cols-2 gap-x-6 gap-y-5 lg:grid-cols-4">
            <Detail label="Average pickup time" value={a.avgPickupMinutes == null ? '—' : `${a.avgPickupMinutes} min`} hint="From a donation to its confirmed handover" />
            <Detail label="Donation success rate" value={a.successRate == null ? '—' : `${a.successRate}%`} hint="Collected at least in part, of donations that ended" />
            <Detail label="Donations created" value={a.totalDonations} hint={d.cancelled ? `${d.cancelled} cancelled, not counted as relevant` : undefined} />
            {admin && <Detail label="Active restaurants" value={a.activeRestaurants} hint="With donations in this period" />}
            {admin && <Detail label="Recipient organizations" value={a.activeOrganizations} hint="Verified and accepting now" />}
          </dl>
          <div>
            <h3 className="text-sm font-semibold">Donation outcomes</h3>
            <div className="mt-2 flex flex-wrap gap-2">
              <Pill tone="green">{s.completed} completed</Pill><Pill tone="amber">{s.partiallyCompleted} partly rescued</Pill><Pill tone="blue">{s.active} in progress</Pill>
              <Pill tone="ember">{s.expired} expired</Pill><Pill tone="ember">{s.unmatched} unmatched</Pill><Pill tone="red">{s.cancelled} cancelled</Pill>
            </div>
          </div>
          <div className="grid gap-6 lg:grid-cols-2">
            <div><h3 className="text-sm font-semibold">Most common donated food</h3><p className="text-xs text-forest-800/75">Food items listed</p>
              {a.categories.length === 0 ? <p className="mt-3 text-sm text-forest-800/75">No food items in this period.</p> : (
                <div className="mt-2 h-56"><ResponsiveContainer><BarChart data={a.categories} layout="vertical" margin={{ left: 12 }}><CartesianGrid horizontal={false} stroke="#e3ebdc" /><XAxis type="number" allowDecimals={false} tick={{ fontSize: 11 }} /><YAxis dataKey="label" type="category" width={110} tick={{ fontSize: 12 }} /><Tooltip />
                  <Bar dataKey="count" radius={[0, 6, 6, 0]} isAnimationActive={false}>{a.categories.map((_, i) => <Cell key={i} fill={GREENS[i % GREENS.length]} />)}</Bar></BarChart></ResponsiveContainer></div>)}</div>
            <div><h3 className="text-sm font-semibold">Donations by time of day</h3><p className="text-xs text-forest-800/75">When donations were created</p>
              <div className="mt-2 h-56"><ResponsiveContainer><BarChart data={a.byHour}><CartesianGrid vertical={false} stroke="#e3ebdc" /><XAxis dataKey="label" interval={2} tick={{ fontSize: 11 }} /><YAxis allowDecimals={false} width={28} tick={{ fontSize: 11 }} /><Tooltip /><Bar dataKey="donations" fill="#ee7f2d" radius={[6, 6, 0, 0]} isAnimationActive={false} /></BarChart></ResponsiveContainer></div></div>
          </div>
          <div>
            <h3 className="text-sm font-semibold">Donations that were not collected</h3><p className="text-xs text-forest-800/75">Never counted as rescued food</p>
            <div className="mt-2 overflow-x-auto" tabIndex={0} role="region" aria-label="Donations that were not collected">
              <table className="w-full min-w-[480px]"><thead className="border-b border-sage-200"><tr><th className="th">Outcome</th><th className="th">Reason</th><th className="th">Count</th></tr></thead>
                <tbody className="divide-y divide-sage-100">{a.failures.length === 0 && <tr><td className="td" colSpan={3}>None in this period.</td></tr>}
                  {a.failures.map((f, i) => <tr key={i}><td className="td"><Pill tone={f.status === 'expired' || f.status === 'cancelled' ? 'red' : 'ember'}>{f.status}</Pill></td><td className="td">{f.reason}</td><td className="td font-semibold">{f.count}</td></tr>)}</tbody></table>
            </div>
          </div>
          <div>
            <h3 className="text-sm font-semibold">How these numbers are counted</h3>
            <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-forest-800/85">
              {[a.definitions.rescued, a.definitions.units, a.definitions.completed, a.definitions.matching, a.definitions.successRate, a.definitions.period].filter(Boolean).map((t) => <li key={t}>{t}</li>)}
            </ul>
          </div>
        </div>
      )}
    </details>
  );
}

export default function Analytics() {
  const { user } = useSession();
  const period = usePeriod();
  const { data: fetched, error, loading } = useApi<AnalyticsData>(period.path);
  // Keep showing the previous figures (dimmed) while a new period loads, instead of flashing a spinner.
  const [shown, setShown] = useState<AnalyticsData | null>(null);
  useEffect(() => { if (fetched?.headline) setShown(fetched); }, [fetched]);
  const a = useMemo(() => (fetched?.headline ? fetched : shown), [fetched, shown]);
  const admin = user?.role !== 'restaurant';
  const stale = loading && !!a;
  return (
    <div>
      <PageHeader title={admin ? 'Platform impact' : 'Your impact'} actions={<PeriodPicker period={period} current={a?.range} />} />
      <p className="mb-4 flex items-start gap-2 rounded-xl bg-sky-50 px-3 py-2 text-sm text-sky-900 ring-1 ring-inset ring-sky-200"><Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />Demonstration data. Only handovers confirmed by the restaurant count as rescued.</p>
      <ErrorNote message={error} />
      {period.key === 'custom' && !period.customReady && <p className="text-sm text-forest-800/80" role="status">Choose a start and an end date to see that period.</p>}
      {!a && loading && <Spinner />}
      {a && (
        <div className={stale ? 'opacity-60 transition-opacity' : 'transition-opacity'} aria-busy={stale}>
          <Headline a={a} />
          <RescuedOverTime days={a.rescuedByDay ?? []} />
          <DetailedAnalytics a={a} admin={admin} />
        </div>
      )}
    </div>
  );
}
