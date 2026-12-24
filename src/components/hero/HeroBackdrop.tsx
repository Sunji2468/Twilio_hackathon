/**
 * Static finishing for the landing hero's forest-green background: a barely visible street plan, restrained green
 * light behind the headline, warm amber light behind the city, a soft vignette and a fine grain. Pure CSS: no
 * animation, no particles, nothing to render per frame. Decorative only.
 */
const STREET_PLAN = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="320" fill="none" stroke="#f8f4e8" stroke-linecap="square">
<path d="M0 80H320M0 240H320M100 0V320M260 0V320" stroke-width="1.6"/>
<path d="M0 160H320M180 0V320" stroke-width=".8"/>
<g stroke-width=".8"><rect x="116" y="96" width="48" height="48"/><rect x="196" y="176" width="48" height="48"/><rect x="20" y="176" width="60" height="40"/><rect x="276" y="20" width="30" height="44"/><rect x="22" y="20" width="56" height="40"/></g>
</svg>`;
const GRAIN = `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160"><filter id="n"><feTurbulence type="fractalNoise" baseFrequency=".85" numOctaves="2" stitchTiles="stitch"/><feColorMatrix type="saturate" values="0"/></filter><rect width="100%" height="100%" filter="url(#n)"/></svg>`;
const uri = (svg: string) => `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
const FADE = 'radial-gradient(ellipse 85% 75% at 58% 48%, #000 15%, transparent 80%)';

export default function HeroBackdrop() {
  return <div aria-hidden className="pointer-events-none absolute inset-0 -z-10 overflow-hidden">
    {/* street plan, at a whisper, fading out toward the edges */}
    <div className="absolute inset-0 opacity-[0.055]" style={{ backgroundImage: uri(STREET_PLAN), backgroundSize: '320px 320px', backgroundPosition: '-40px -20px', WebkitMaskImage: FADE, maskImage: FADE }} />
    {/* green light behind the headline */}
    <div className="absolute inset-0 bg-[radial-gradient(26rem_20rem_at_30%_14%,rgba(47,118,88,0.38),transparent_70%)] lg:bg-[radial-gradient(34rem_27rem_at_17%_46%,rgba(47,118,88,0.42),transparent_70%)]" />
    {/* warm amber light behind the neighborhood */}
    <div className="absolute inset-0 bg-[radial-gradient(30rem_24rem_at_50%_82%,rgba(245,154,82,0.20),transparent_70%)] lg:bg-[radial-gradient(42rem_32rem_at_73%_50%,rgba(245,154,82,0.22),rgba(238,127,45,0.07)_46%,transparent_72%)]" />
    {/* a little depth at the corners */}
    <div className="absolute inset-0 bg-[radial-gradient(120%_95%_at_50%_45%,transparent_58%,rgba(8,28,20,0.5))]" />
    {/* grain */}
    <div className="absolute inset-0 opacity-[0.06] mix-blend-overlay" style={{ backgroundImage: uri(GRAIN), backgroundSize: '160px 160px' }} />
  </div>;
}
