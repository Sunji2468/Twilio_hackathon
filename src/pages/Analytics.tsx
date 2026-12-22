import { Bar, BarChart, CartesianGrid, Cell, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { useApi } from '../lib/hooks';
import { useSession } from '../context/Session';
import { Card, CardHeader, ErrorNote, Notice, PageHeader, Pill, Spinner, Stat } from '../components/ui';
import { fmtDate } from '../lib/format';

export interface AnalyticsData {
  totalDonations: number; completedRescues: number; statusCounts: Record<string, number>; recorded: { mealsCollected: number; otherUnitsCollected: number }; estimated: { meals: number; note: string };
  activeRestaurants: number; activeOrganizations: number; avgMatchingMinutes: number | null; avgPickupMinutes: number | null; successRate: number | null;
  categories: { category: string; label: string; count: number }[]; byHour: { hour: number; label: string; donations: number }[]; failures: { status: string; reason: string; count: number }[];
  dailyMeals: { day: string; meals: number }[]; definitions: { rescued: string; successRate: string; dataNote: string };
}
const GREENS = ['#12382a', '#245f47', '#2f7658', '#6d8c66', '#8aa682', '#aac0a0', '#c9d8bf'];
const min = (v: number | null) => (v == null ? '—' : `${v} min`);

export default function Analytics() {
  const { user } = useSession();
  const { data: a, error, loading } = useApi<AnalyticsData>('/analytics');
  if (loading && !a) return <Spinner />;
  if (!a) return <ErrorNote message={error} />;
  return (
    <div>
      <PageHeader title={user?.role === 'restaurant' ? 'Your rescue impact' : 'Platform analytics'} subtitle="Recorded quantities come from confirmed handovers. Estimates are labeled." />
      <Notice tone="blue">{a.definitions.dataNote} {a.definitions.rescued}</Notice>

      <h2 className="mb-3 mt-6 flex items-center gap-2 text-xl font-semibold">Recorded results <Pill tone="green">Actual</Pill></h2>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Total donations" value={a.totalDonations} />
        <Stat label="Completed food rescues" value={a.completedRescues} hint={`${a.statusCounts.completed} complete · ${a.statusCounts.partiallyCompleted} partial`} />
        <Stat label="Food quantity rescued" value={<>{a.recorded.mealsCollected}<span className="text-base font-sans text-forest-800/75"> meals</span></>} hint={a.recorded.otherUnitsCollected ? `+ ${a.recorded.otherUnitsCollected} units not counted as meals` : 'Recorded at handover'} />
        <Stat label="Donation success rate" value={a.successRate == null ? '—' : `${a.successRate}%`} hint="See definition below" />
        <Stat label="Active restaurants" value={a.activeRestaurants} />
        <Stat label="Active recipient organizations" value={a.activeOrganizations} hint="Verified and accepting" />
        <Stat label="Average matching time" value={min(a.avgMatchingMinutes)} hint="Donation to first reservation" />
        <Stat label="Average pickup time" value={min(a.avgPickupMinutes)} hint="Donation to confirmed handover" />
      </div>

      <h2 className="mb-3 mt-8 flex items-center gap-2 text-xl font-semibold">Estimated impact <Pill tone="amber">Estimate</Pill></h2>
      <div className="grid gap-3 sm:grid-cols-2"><Stat label="Estimated meals rescued" value={a.estimated.meals} hint={a.estimated.note} /></div>

      <div className="mt-8 grid gap-4 lg:grid-cols-2">
        <Card><CardHeader title="Most common donated food categories" subtitle="Number of food items listed" />
          <div className="h-72 p-4"><ResponsiveContainer><BarChart data={a.categories} layout="vertical" margin={{ left: 20 }}><CartesianGrid horizontal={false} stroke="#e3ebdc" /><XAxis type="number" allowDecimals={false} /><YAxis dataKey="label" type="category" width={110} tick={{ fontSize: 12 }} />
            <Tooltip /><Bar dataKey="count" radius={[0, 6, 6, 0]}>{a.categories.map((_, i) => <Cell key={i} fill={GREENS[i % GREENS.length]} />)}</Bar></BarChart></ResponsiveContainer></div></Card>
        <Card><CardHeader title="Donations by time of day" subtitle="When donations were created (app time zone)" />
          <div className="h-72 p-4"><ResponsiveContainer><BarChart data={a.byHour}><CartesianGrid vertical={false} stroke="#e3ebdc" /><XAxis dataKey="label" interval={2} tick={{ fontSize: 11 }} /><YAxis allowDecimals={false} width={28} />
            <Tooltip /><Bar dataKey="donations" fill="#ee7f2d" radius={[6, 6, 0, 0]} /></BarChart></ResponsiveContainer></div></Card>
        <Card className="lg:col-span-2"><CardHeader title="Meals rescued per day" subtitle="Recorded handovers only" />
          <div className="h-64 p-4">{a.dailyMeals.length === 0 ? <p className="text-sm text-forest-800/75">No completed handovers yet.</p> : (
            <ResponsiveContainer><LineChart data={a.dailyMeals.map((d) => ({ ...d, label: fmtDate(d.day + 'T12:00:00Z') }))}><CartesianGrid vertical={false} stroke="#e3ebdc" /><XAxis dataKey="label" tick={{ fontSize: 11 }} /><YAxis allowDecimals={false} width={32} /><Tooltip />
              <Line type="monotone" dataKey="meals" stroke="#12382a" strokeWidth={3} dot={{ r: 4, fill: '#12382a' }} /></LineChart></ResponsiveContainer>)}</div></Card>
      </div>

      <Card className="mt-4"><CardHeader title="Unsuccessful, unmatched and expired donations" subtitle="These are never counted as rescued food." />
        <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Scrollable table"><table className="w-full min-w-[520px]"><thead className="border-b border-sage-200"><tr><th className="th">Outcome</th><th className="th">Reason</th><th className="th">Count</th></tr></thead>
          <tbody className="divide-y divide-sage-100">{a.failures.length === 0 && <tr><td className="td" colSpan={3}>None recorded.</td></tr>}
            {a.failures.map((f, i) => <tr key={i}><td className="td"><Pill tone={f.status === 'expired' || f.status === 'cancelled' ? 'red' : 'ember'}>{f.status}</Pill></td><td className="td">{f.reason}</td><td className="td font-semibold">{f.count}</td></tr>)}</tbody></table></div></Card>
      <p className="mt-4 text-xs text-forest-800/75"><b>Success rate:</b> {a.definitions.successRate}</p>
    </div>
  );
}
