import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, Navigate, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { BarChart3, Bell, Building2, ClipboardList, FlaskConical, Home, Leaf, LayoutDashboard, Menu, PackageCheck, PlusCircle, Settings, ShieldCheck, Truck, Utensils, X } from 'lucide-react';
import { useSession } from '../context/Session';
import { api } from '../lib/api';
import { fmtDateTime, fmtTime } from '../lib/format';
import { Pill } from './ui';

export const Logo = ({ light = false }: { light?: boolean }) => (
  <Link to="/" className="flex items-center gap-2 font-display text-xl font-semibold" aria-label="RescueRelay home">
    <span className={`flex h-8 w-8 items-center justify-center rounded-lg ${light ? 'bg-lime-300 text-forest-900' : 'bg-forest-900 text-lime-300'}`}><Leaf className="h-4 w-4" /></span>
    <span className={light ? 'text-cream-50' : 'text-forest-900'}>RescueRelay</span>
  </Link>
);

export function useNavItems() {
  const { user, demoMode, signedIn } = useSession();
  return useMemo(() => {
    const dir = { to: '/app/directory', label: 'Organizations', icon: Building2 };
    // The simulator is a developer tool: only the administrator, or anyone in the local demo before a real sign-in.
    const dev = { to: '/app/simulator', label: 'Voice simulator', icon: FlaskConical };
    const showDev = user?.role === 'admin' || (demoMode && !signedIn);
    if (user?.role === 'restaurant') return [
      { to: '/app/restaurant', label: 'Dashboard', icon: LayoutDashboard }, { to: '/app/donations', label: 'Donations', icon: ClipboardList },
      { to: '/app/donations/new', label: 'New donation', icon: PlusCircle }, { to: '/app/pickups', label: 'Pickups', icon: PackageCheck },
      { to: '/app/analytics', label: 'Impact', icon: BarChart3 }, ...(signedIn ? [] : [dir]), ...(showDev ? [dev] : [])];
    if (user?.role === 'organization') return [
      { to: '/app/organization', label: 'Dashboard', icon: LayoutDashboard }, { to: '/app/pickups', label: 'Pickups', icon: Truck },
      { to: '/app/organization/settings', label: 'Availability & settings', icon: Settings }, ...(signedIn ? [] : [dir]), ...(showDev ? [dev] : [])];
    return [
      { to: '/app/admin', label: 'Operations', icon: ShieldCheck }, { to: '/app/donations', label: 'Donations', icon: ClipboardList }, { to: '/app/pickups', label: 'Pickups', icon: PackageCheck },
      { to: '/app/analytics', label: 'Analytics', icon: BarChart3 }, dir, ...(showDev ? [dev] : [])];
  }, [user?.role, demoMode, signedIn]);
}

function DemoSwitcher() {
  const { users, user, switchUser, demoMode, signedIn, signOut } = useSession();
  const nav = useNavigate();
  const home = (role?: string) => role === 'restaurant' ? '/app/restaurant' : role === 'organization' ? '/app/organization' : '/app/admin';
  if (!demoMode || signedIn) return (
    <div className="flex items-center gap-2 text-xs"><Pill tone="neutral" className="max-w-[16rem] truncate">{user?.role === 'admin' ? 'Administrator' : user?.name ?? 'Signed in'}</Pill><button className="btn-secondary py-1.5" onClick={() => void signOut()}>Sign out</button></div>
  );
  return (
    <label className="flex min-w-0 items-center gap-2 text-xs">
      <Pill tone="amber" className="shrink-0 uppercase">Demo user</Pill>
      <select aria-label="Switch demo user" className="input max-w-[16rem] truncate py-1.5" value={user?.id ?? ''}
        onChange={(e) => { const u = users.find((x) => x.id === Number(e.target.value)); switchUser(u?.id ?? null); if (u) nav(home(u.role)); }}>
        <option value="" disabled>Choose a role…</option>
        {(['admin', 'restaurant', 'organization'] as const).map((r) => (
          <optgroup key={r} label={r === 'admin' ? 'Administrator' : r === 'restaurant' ? 'Restaurants' : 'Recipient organizations'}>
            {users.filter((u) => u.role === r).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
          </optgroup>
        ))}
      </select>
    </label>
  );
}

function Bell_() {
  const { version, user } = useSession();
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<{ id: number; title: string; body: string; created_at: string }[]>([]);
  useEffect(() => { if (user) api<{ notifications: typeof items }>('/notifications').then((r) => setItems(r.notifications)).catch(() => undefined); }, [version, user]);
  return (
    <div className="relative">
      <button aria-label="Notifications" onClick={() => setOpen(!open)} className="relative rounded-full p-2 hover:bg-sage-100"><Bell className="h-5 w-5" />
        {items.length > 0 && <span className="absolute right-1 top-1 h-2 w-2 rounded-full bg-ember-500" />}</button>
      {open && (
        <div className="absolute right-0 z-40 mt-2 max-h-96 w-80 overflow-y-auto rounded-xl border border-sage-200 bg-white p-2 shadow-lg">
          {items.length === 0 ? <p className="p-3 text-sm text-forest-800/75">No notifications yet.</p> : items.slice(0, 12).map((n) => (
            <div key={n.id} className="rounded-lg p-2 text-sm hover:bg-sage-50"><div className="font-semibold">{n.title}</div><div className="text-forest-800/80">{n.body}</div><div className="text-xs text-forest-800/75">{fmtDateTime(n.created_at)}</div></div>
          ))}
        </div>
      )}
    </div>
  );
}

export function AppShell() {
  const { user, clock, connected, ready, demoMode, signedIn } = useSession();
  const items = useNavItems();
  const [open, setOpen] = useState(false);
  const loc = useLocation();
  useEffect(() => setOpen(false), [loc.pathname]);
  if (ready && !user) return demoMode ? <RolePicker /> : <Navigate to="/sign-in" replace />;
  return (
    <div className="min-h-screen lg:grid lg:grid-cols-[15rem_1fr]">
      <aside className={`fixed inset-y-0 left-0 z-40 w-64 transform bg-forest-900 p-5 text-cream-100 transition-[transform,visibility] lg:visible lg:static lg:w-auto lg:translate-x-0 ${open ? 'visible translate-x-0' : 'invisible -translate-x-full'}`}>
        <div className="mb-8 flex items-center justify-between"><Logo light /><button className="lg:hidden" onClick={() => setOpen(false)} aria-label="Close menu"><X /></button></div>
        <nav className="space-y-1" aria-label="Main">
          {items.map((i) => (
            <NavLink key={i.to} to={i.to} end className={({ isActive }) => `flex items-center gap-3 rounded-xl px-3 py-2 text-sm font-medium transition ${isActive ? 'bg-lime-300 text-forest-900' : 'text-cream-100/85 hover:bg-forest-800'}`}>
              <i.icon className="h-4 w-4" />{i.label}
            </NavLink>
          ))}
        </nav>
        {!signedIn && <div className="mt-8 rounded-xl bg-forest-800 p-3 text-xs text-cream-100/80">
          <div className="font-semibold text-lime-300">Simulation mode</div>
          All calls, organizations and donations are fictional. No real calls or messages are sent.
        </div>}
        <Link to="/" className="mt-4 flex items-center gap-2 px-3 text-xs text-cream-100/70 hover:text-cream-50"><Home className="h-3.5 w-3.5" />Public site</Link>
      </aside>
      {open && <div className="fixed inset-0 z-30 bg-forest-950/40 lg:hidden" onClick={() => setOpen(false)} />}
      <div className="min-w-0">
        <header className="sticky top-0 z-20 flex flex-wrap items-center gap-3 border-b border-sage-200 bg-cream-100/95 px-4 py-2.5 backdrop-blur sm:px-6">
          <button className="rounded-lg p-2 hover:bg-sage-100 lg:hidden" onClick={() => setOpen(true)} aria-label="Open menu"><Menu className="h-5 w-5" /></button>
          <DemoSwitcher />
          <div className="ml-auto flex items-center gap-3 text-xs">
            {clock && <Pill tone={clock.mode === 'demo' ? 'amber' : 'neutral'}>{clock.mode === 'demo' ? `Demo clock ${fmtTime(clock.now)}${clock.frozen ? ' · frozen' : ''}` : `Clock ${fmtTime(clock.now)}`}</Pill>}
            <span className="hidden items-center gap-1 sm:flex"><span className={`h-2 w-2 rounded-full ${connected ? 'bg-emerald-500' : 'bg-amber-500'}`} />{connected ? 'Live' : 'Reconnecting'}</span>
            <Bell_ />
          </div>
        </header>
        <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6"><Outlet /></main>
      </div>
    </div>
  );
}

function RolePicker() {
  const { users, switchUser } = useSession();
  const nav = useNavigate();
  const pick = (role: 'restaurant' | 'organization' | 'admin', match?: string) => {
    const u = users.find((x) => x.role === role && (!match || x.name.includes(match))) ?? users.find((x) => x.role === role);
    if (u) { switchUser(u.id); nav(role === 'restaurant' ? '/app/restaurant' : role === 'organization' ? '/app/organization' : '/app/admin'); }
  };
  const card = 'card flex flex-col items-start gap-2 p-5 text-left transition hover:border-forest-600';
  return (
    <div className="mx-auto flex min-h-screen max-w-3xl flex-col justify-center px-6 py-10">
      <Logo />
      <h1 className="mt-8 text-3xl font-semibold">Choose a demo role</h1>
      <p className="mt-2 text-sm text-forest-800/80">This development build has no real login. Pick a role to explore; you can switch at any time from the header.</p>
      <div className="mt-6 grid gap-3 sm:grid-cols-3">
        <button className={card} onClick={() => pick('restaurant', 'Maple Street')}><Utensils className="h-5 w-5 text-forest-700" /><b>Restaurant</b><span className="text-sm text-forest-800/75">Maple Street Kitchen</span></button>
        <button className={card} onClick={() => pick('organization', 'Night Outreach')}><Truck className="h-5 w-5 text-forest-700" /><b>Recipient organization</b><span className="text-sm text-forest-800/75">Night Outreach Collective</span></button>
        <button className={card} onClick={() => pick('admin')}><ShieldCheck className="h-5 w-5 text-forest-700" /><b>Administrator</b><span className="text-sm text-forest-800/75">Operations view</span></button>
      </div>
    </div>
  );
}

export function PublicNav({ children }: { children?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const link = 'rounded-full px-3 py-1.5 text-sm font-medium text-cream-50/90 hover:bg-white/10';
  return (
    <header className="absolute inset-x-0 top-0 z-20">
      <div className="mx-auto flex max-w-7xl items-center justify-between px-5 py-5">
        <Logo light />
        <nav className="hidden items-center gap-1 md:flex" aria-label="Public">
          <a className={link} href="#how">How it works</a><a className={link} href="#benefits">Why urgency matters</a><a className={link} href="#impact">Impact</a><a className={link} href="#call">Call to donate</a>
          <Link className={link} to="/app/directory">Organizations</Link>
        </nav>
        <div className="hidden md:block">{children}</div>
        <button className="rounded-lg p-2 text-cream-50 md:hidden" onClick={() => setOpen(!open)} aria-label="Menu">{open ? <X /> : <Menu />}</button>
      </div>
      {open && <div className="mx-5 space-y-1 rounded-2xl bg-forest-900 p-3 md:hidden">
        {[['#how', 'How it works'], ['#benefits', 'Why urgency matters'], ['#impact', 'Impact'], ['#call', 'Call to donate']].map(([h, l]) => <a key={h} href={h} onClick={() => setOpen(false)} className={`block ${link}`}>{l}</a>)}
        <Link to="/app" className={`block ${link}`}>Open dashboard</Link>
      </div>}
    </header>
  );
}
