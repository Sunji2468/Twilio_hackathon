import { useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, Clock, HeartHandshake, MapPin, PhoneCall, ShieldCheck, Truck, Utensils } from 'lucide-react';
import { useApi } from '../lib/hooks';
import { useSession } from '../context/Session';
import { Logo, PublicNav } from '../components/Layout';

const U = (id: string, w = 900) => `https://images.unsplash.com/${id}?auto=format&fit=crop&w=${w}&q=70`;
const PHOTOS = { hero: U('photo-1593113598332-cd288d649433', 1400), veg: U('photo-1488459716781-31db52582fe9'), soup: U('photo-1547592180-85f173990554'), bread: U('photo-1509440159596-0249088772ff'), share: U('photo-1488521787991-ed7bbaae773c') };

/** Photo with a graceful offline fallback so the page works without internet access. */
function Photo({ src, alt, className = '' }: { src: string; alt: string; className?: string }) {
  const [failed, setFailed] = useState(false);
  return failed ? <div role="img" aria-label={alt} className={`bg-sage-200 ${className}`} /> : <img src={src} alt={alt} loading="lazy" onError={() => setFailed(true)} className={`object-cover ${className}`} />;
}

const STEPS = [
  { icon: PhoneCall, title: 'One call', body: 'At closing time, the restaurant calls the RescueRelay line and describes what is left: food, quantity, storage, allergens and the pickup deadline.' },
  { icon: MapPin, title: 'Nearby matches', body: 'We check which organizations are open or available after hours, accept the food category, have capacity and transport, and have agreed to automated calls.' },
  { icon: PhoneCall, title: 'Calls out', body: 'The voice agent contacts the best matches. Organizations accept all or part of the food, or decline with a reason.' },
  { icon: Truck, title: 'Pickup confirmed', body: 'Each accepted quantity is reserved, confirmed by the restaurant and given its own pickup code.' },
  { icon: HeartHandshake, title: 'Handover recorded', body: 'Food counts as rescued only after the restaurant confirms the handover.' },
];

function Reveal({ children }: { children: ReactNode }) { return <div className="animate-fadeUp">{children}</div>; }

export default function Landing() {
  const nav = useNavigate();
  const { users, switchUser } = useSession();
  const stats = useApi<{ totalDonations: number; completedRescues: number; mealsRecorded: number; activeRestaurants: number; activeOrganizations: number; successRate: number | null; phone: string }>('/public/stats', { live: false });
  const enter = (role: 'restaurant' | 'organization') => {
    const u = users.find((x) => x.role === role && x.name.includes(role === 'restaurant' ? 'Maple Street' : 'Night Outreach')) ?? users.find((x) => x.role === role);
    if (u) { switchUser(u.id); nav(role === 'restaurant' ? '/app/restaurant' : '/app/organization'); } else nav('/app');
  };
  const s = stats.data;
  return (
    <div className="bg-cream-100">
      <section className="relative isolate overflow-hidden bg-forest-900 pb-24 pt-32 text-cream-50">
        <Photo src={PHOTOS.hero} alt="Volunteers packing donated food into boxes" className="absolute inset-0 -z-20 h-full w-full opacity-30" />
        <div className="absolute inset-0 -z-10 bg-forest-900/70" />
        <PublicNav><button onClick={() => nav('/app')} className="btn bg-lime-300 text-forest-900 hover:bg-lime-200">Open dashboard</button></PublicNav>
        <div className="mx-auto grid max-w-7xl items-center gap-10 px-5 lg:grid-cols-[1.3fr_1fr]">
          <Reveal>
            <p className="mb-4 inline-flex items-center gap-2 rounded-full bg-white/10 px-3 py-1 text-xs font-semibold uppercase tracking-widest text-lime-300"><Clock className="h-3.5 w-3.5" />Urgent food rescue, voice first</p>
            <h1 className="max-w-3xl text-5xl font-semibold leading-[1.05] sm:text-6xl">One call. Less waste. <span className="text-lime-300">More meals.</span></h1>
            <p className="mt-6 max-w-xl text-lg text-cream-100/90">Most surplus food marketplaces wait for someone to claim it. RescueRelay finds the organizations that can collect unexpected leftovers tonight, when the kitchen is closing, and phones them for you.</p>
            <div className="mt-8 flex flex-wrap gap-3">
              <button onClick={() => enter('restaurant')} className="btn bg-ember-500 px-6 py-3 text-base text-white hover:bg-ember-600"><Utensils className="h-4 w-4" />I'm a restaurant</button>
              <button onClick={() => enter('organization')} className="btn bg-cream-50 px-6 py-3 text-base text-forest-900 hover:bg-white"><HeartHandshake className="h-4 w-4" />I'm a recipient organization</button>
              <Link to="/register" className="btn border border-cream-50/40 px-5 py-3 text-base text-cream-50 hover:bg-white/10">Register your account</Link>
              <Link to="/app/directory" className="btn px-4 py-3 text-base text-cream-50 hover:bg-white/10">Browse organizations<ArrowRight className="h-4 w-4" /></Link>
            </div>
            <p className="mt-6 text-xs text-cream-100/70">Development build: all organizations, calls and numbers are fictional. No real calls or messages are sent.</p>
          </Reveal>
          <div className="hidden lg:block"><div className="rotate-1 overflow-hidden rounded-3xl border-4 border-cream-50/20 shadow-2xl"><Photo src={PHOTOS.veg} alt="Fresh vegetables ready for donation" className="h-[26rem] w-full" /></div></div>
        </div>
      </section>

      <section id="how" className="mx-auto max-w-7xl px-5 py-20">
        <h2 className="text-4xl font-semibold">How a rescue works</h2>
        <p className="mt-2 max-w-2xl text-forest-800/80">From closing-time call to confirmed handover, with every step timestamped and visible to the restaurant.</p>
        <ol className="mt-10 grid gap-4 md:grid-cols-5">
          {STEPS.map((st, i) => (
            <li key={st.title} className="card p-5"><div className="mb-3 flex items-center gap-2"><span className="flex h-9 w-9 items-center justify-center rounded-full bg-forest-800 text-lime-300"><st.icon className="h-4 w-4" /></span><span className="text-xs font-bold text-forest-800/50">0{i + 1}</span></div>
              <h3 className="text-lg font-semibold">{st.title}</h3><p className="mt-1 text-sm text-forest-800/80">{st.body}</p></li>))}
        </ol>
      </section>

      <section id="benefits" className="bg-sage-100 py-20">
        <div className="mx-auto grid max-w-7xl items-center gap-10 px-5 lg:grid-cols-2">
          <div>
            <h2 className="text-4xl font-semibold">Why urgency matters</h2>
            <ul className="mt-6 space-y-5">
              {[['Leftovers do not wait.', 'Food ready at closing has a short window. Reaching the right organization in minutes, not hours, is the whole point.'],
                ['Calls reach people who are not on an app.', 'Overnight outreach teams and community kitchens answer phones, not marketplaces.'],
                ['Partial gifts still count.', 'A donation can be split across several organizations, so no single group needs room for everything.'],
                ['Rules stay with the recipient.', 'Each organization sets its own categories, storage and hours. A match never overrides them, and a match is not a food safety approval.']].map(([t, b]) => (
                <li key={t} className="flex gap-3"><ShieldCheck className="mt-1 h-5 w-5 shrink-0 text-forest-700" /><div><b>{t}</b><p className="text-sm text-forest-800/80">{b}</p></div></li>))}
            </ul>
          </div>
          <div className="grid grid-cols-2 gap-3"><Photo src={PHOTOS.soup} alt="Bowls of hot soup" className="h-56 w-full rounded-2xl" /><Photo src={PHOTOS.bread} alt="Fresh baked bread" className="mt-8 h-56 w-full rounded-2xl" />
            <Photo src={PHOTOS.veg} alt="Fresh vegetables at a market" className="h-56 w-full rounded-2xl" /><Photo src={PHOTOS.share} alt="People sharing a meal" className="mt-8 h-56 w-full rounded-2xl" /></div>
        </div>
      </section>

      <section id="impact" className="mx-auto max-w-7xl px-5 py-20">
        <div className="flex flex-wrap items-end justify-between gap-3"><h2 className="text-4xl font-semibold">Impact</h2>
          <span className="rounded-full bg-amber-100 px-3 py-1 text-xs font-semibold text-amber-900 ring-1 ring-amber-300">Demonstration data. Not real results.</span></div>
        <dl className="mt-8 grid grid-cols-2 gap-4 md:grid-cols-4">
          {[['Meals recorded as rescued', s?.mealsRecorded], ['Completed rescues', s?.completedRescues], ['Restaurants in demo', s?.activeRestaurants], ['Organizations (verified, fictional)', s?.activeOrganizations]].map(([l, v]) => (
            <div key={String(l)} className="card p-5"><dd className="font-display text-4xl font-semibold">{v ?? '—'}</dd><dt className="mt-1 text-sm text-forest-800/80">{l}</dt></div>))}
        </dl>
        <p className="mt-4 text-xs text-forest-800/70">Counted only from confirmed handovers in the seeded database and simulated activity. Matched but uncollected food is not included.</p>
      </section>

      <section id="call" className="bg-forest-900 py-20 text-cream-50">
        <div className="mx-auto grid max-w-7xl items-center gap-8 px-5 md:grid-cols-[1.2fr_1fr]">
          <div><h2 className="text-4xl font-semibold">Closing up with food left?</h2><p className="mt-3 max-w-xl text-cream-100/85">Call, say what you have and when it must be gone. Our agent handles the rest and tells you who is coming.</p></div>
          <div className="rounded-2xl bg-forest-800 p-6"><div className="text-xs font-semibold uppercase tracking-widest text-lime-300">Call to donate (placeholder number)</div>
            <div className="mt-2 font-display text-4xl font-semibold">{s?.phone ?? '(704) 555-0142'}</div>
            <p className="mt-2 text-xs text-cream-100/70">This number is not connected. Use the voice simulator to try the call flow.</p>
            <Link to="/app/simulator" onClick={() => enter('restaurant')} className="btn mt-4 bg-lime-300 text-forest-900 hover:bg-lime-200">Try the simulated call<ArrowRight className="h-4 w-4" /></Link></div>
        </div>
      </section>

      <footer className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-5 py-8 text-sm text-forest-800/70"><Logo /><span>Development baseline · fictional organizations · no real calls or messages.</span></footer>
    </div>
  );
}
