import { ACCEPTED_MEALS, KITCHEN, RESTAURANT, ROUTES, SHELTER, STORY_NAMES, TOTAL_MEALS, parkingSpot, routeSample, type V3 } from './heroLayout';
import { smooth, storyState } from './storyTimeline';
import { labelById } from './heroLabels';

/**
 * Flat SVG version of the rescue story: the poster while the 3D chunk loads, the whole experience when WebGL is
 * unavailable, and a calm base for reduced motion. It uses the same layout and the same `storyState(t)` as the 3D scene.
 */
const AZ = (20 * Math.PI) / 180, EL = (30 * Math.PI) / 180, K = 13, CX = 330, CY = 215;
const project = (x: number, y: number, z: number): [number, number] => {
  const sx = x * Math.cos(AZ) - z * Math.sin(AZ), depth = x * Math.sin(AZ) + z * Math.cos(AZ);
  return [CX + sx * K, CY + (depth * Math.sin(EL) - y * Math.cos(EL)) * K];
};
const pts = (list: [number, number][]) => list.map((p) => p.map((n) => n.toFixed(1)).join(',')).join(' ');
const quad = (x0: number, z0: number, x1: number, z1: number, y = 0) => pts([project(x0, y, z0), project(x1, y, z0), project(x1, y, z1), project(x0, y, z1)]);
type Wall = { w: number; d: number; h: number; wall: string; side: string; roof: string; accent: string };
const WALLS: Record<'restaurant' | 'shelter' | 'kitchen', Wall> = {
  restaurant: { w: 5.8, d: 4.6, h: 3.6, wall: '#e8dfc9', side: '#c9bea4', roof: '#7a6e60', accent: '#ee7f2d' },
  shelter: { w: 4.4, d: 4.8, h: 5.0, wall: '#c9a089', side: '#a98269', roof: '#56615f', accent: '#245f47' },
  kitchen: { w: 5.6, d: 5.0, h: 4.0, wall: '#d5dcc8', side: '#b6c0a8', roof: '#56615f', accent: '#245f47' },
};
function Building({ at, kind, glow, tint = 1 }: { at: readonly number[]; kind: keyof typeof WALLS; glow: number; tint?: number }) {
  const b = WALLS[kind], x0 = at[0] - b.w / 2, x1 = at[0] + b.w / 2, z0 = at[2] - b.d / 2, z1 = at[2] + b.d / 2;
  const front = [project(x0, 0, z1), project(x1, 0, z1), project(x1, b.h, z1), project(x0, b.h, z1)];
  const right = [project(x1, 0, z1), project(x1, 0, z0), project(x1, b.h, z0), project(x1, b.h, z1)];
  const top = [project(x0, b.h, z1), project(x1, b.h, z1), project(x1, b.h, z0), project(x0, b.h, z0)];
  // Bilinear point on the front wall: u along the wall, v up it (front = bottom-left, bottom-right, top-right, top-left).
  const onFront = (u: number, v: number): [number, number] => [front[0][0] + (front[1][0] - front[0][0]) * u + (front[3][0] - front[0][0]) * v, front[0][1] + (front[1][1] - front[0][1]) * u + (front[3][1] - front[0][1]) * v];
  const cols = kind === 'shelter' ? 3 : 4, rows = kind === 'shelter' ? 3 : kind === 'kitchen' ? 2 : 1;
  const windows = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const u0 = 0.1 + (c / cols) * 0.8, u1 = u0 + 0.8 / cols - 0.05, v0 = 0.3 + (r / Math.max(1, rows)) * 0.55, v1 = v0 + 0.5 / Math.max(1, rows) - 0.03;
    windows.push([onFront(u0, v0), onFront(u1, v0), onFront(u1, v1), onFront(u0, v1)] as [number, number][]);
  }
  return <g>
    <polygon points={pts(right)} fill={b.side} /><polygon points={pts(front)} fill={b.wall} /><polygon points={pts(top)} fill={b.roof} />
    {windows.map((w, i) => <g key={i}><polygon points={pts(w)} fill="#24464f" /><polygon points={pts(w)} fill="#ffb15c" opacity={Math.min(1, glow * tint)} /></g>)}
    {kind === 'restaurant' && <polygon points={pts([onFront(0.05, 0.28), onFront(0.95, 0.28), onFront(1.0, 0.2), onFront(0, 0.2)])} fill={b.accent} />}
  </g>;
}
const TREES: V3[] = [[-13, 0, 0.5], [-7, 0, -9], [-3, 0, -2], [4, 0, -8], [13, 0, -9], [14, 0, 2], [-14, 0, 8], [-6, 0, 13], [7, 0, 13.5], [15, 0, 12]];
function Tree({ at }: { at: V3 }) {
  const [x, y] = project(at[0], 0, at[2]);
  return <g><rect x={x - 1} y={y - 7} width={2} height={7} fill="#6f5a43" /><ellipse cx={x} cy={y - 12} rx={7} ry={8} fill="#4f7a3f" /><ellipse cx={x - 2} cy={y - 14} rx={4} ry={4.5} fill="#6a8f45" /></g>;
}
function Tag({ at, text, opacity, tone = 'dark', sub }: { at: V3; text: string; opacity: number; tone?: 'dark' | 'lime' | 'ember' | 'cream'; sub?: string }) {
  if (opacity < 0.02) return null;
  const [x, y] = project(at[0], at[1], at[2]);
  const chars = Math.max(text.length, sub?.length ?? 0), w = chars * 6.4 + 22, h = sub ? 34 : 22;
  const fill = { dark: '#0c2a1c', lime: '#bef264', ember: '#f59a52', cream: '#fdfbf5' }[tone], ink = tone === 'dark' ? '#fdfbf5' : tone === 'cream' ? '#12382a' : '#0c2a1c';
  return <g opacity={opacity} transform={`translate(0 ${(1 - opacity) * 6})`}>
    <rect x={x - w / 2} y={y - h / 2} width={w} height={h} rx={8} fill={fill} fillOpacity={tone === 'dark' ? 0.88 : 1} stroke="#fdfbf5" strokeOpacity={tone === 'dark' ? 0.22 : 0} />
    <text x={x} y={sub ? y - 3 : y + 4} textAnchor="middle" fontSize={11.5} fontWeight={600} fill={ink} fontFamily="Inter, system-ui, sans-serif">{text}</text>
    {sub && <text x={x} y={y + 11} textAnchor="middle" fontSize={10} fill={ink} fillOpacity={0.7} fontFamily="Inter, system-ui, sans-serif">{sub}</text>}
  </g>;
}
function Van({ at, dir, show }: { at: V3; dir: [number, number]; show: boolean }) {
  if (!show) return null;
  const along = Math.abs(dir[0]) > Math.abs(dir[1]), l = along ? 2.5 : 1.4, wd = along ? 1.4 : 2.5;
  const x0 = at[0] - l / 2, x1 = at[0] + l / 2, z0 = at[2] - wd / 2, z1 = at[2] + wd / 2, h = 1.3;
  return <g>
    <polygon points={pts([project(x1, 0, z1), project(x1, 0, z0), project(x1, h, z0), project(x1, h, z1)])} fill="#b6c0a8" />
    <polygon points={pts([project(x0, 0, z1), project(x1, 0, z1), project(x1, h, z1), project(x0, h, z1)])} fill="#efe8d4" />
    <polygon points={pts([project(x0, h, z1), project(x1, h, z1), project(x1, h, z0), project(x0, h, z0)])} fill="#fdfbf5" />
    <ellipse cx={project(at[0], 0, at[2])[0]} cy={project(at[0], 0, at[2])[1] + 1} rx={20} ry={7} fill="#16c47f" opacity={0.25} />
  </g>;
}
/** The viewBox is cropped to the content and widened to the container's shape, so the drawing fills it. */
function viewBoxFor(aspect: number) {
  const w = Math.max(580, 340 * aspect), h = w / aspect;
  return `${(CX - w / 2).toFixed(0)} ${(CY - h / 2 - 8).toFixed(0)} ${w.toFixed(0)} ${h.toFixed(0)}`;
}
export default function StoryboardFallback({ t, className = '', aspect = 1.55 }: { t: number; className?: string; aspect?: number }) {
  const s = storyState(t);
  /** Same visibility rules as the 3D labels, so the two versions tell the story identically. */
  const v = (id: string) => labelById.get(id)!.visible(s);
  const streets: [number, number, number, number][] = [[-22, -1.2, 22, 1.2], [-22, 9.8, 22, 12.2], [-6.2, -22, -3.8, 22], [3.8, -22, 6.2, 22], [-16.2, -22, -13.8, 22], [13.8, -22, 16.2, 22]];
  const ringAt = project(RESTAURANT[0], 5.0, RESTAURANT[2] + 0.4);
  const route = (i: number) => ROUTES[i].map((p) => project(p[0], p[1], p[2]));
  const routeLen = (i: number) => { const r = route(i); let l = 0; for (let k = 1; k < r.length; k++) l += Math.hypot(r[k][0] - r[k - 1][0], r[k][1] - r[k - 1][1]); return l; };
  const arc = (to: readonly number[]) => { const a = project(RESTAURANT[0], 5.2, RESTAURANT[2]), b = project(to[0], 5.2, to[2]); const mx = (a[0] + b[0]) / 2, my = Math.min(a[1], b[1]) - 46; return `M${a[0]},${a[1]} Q${mx},${my} ${b[0]},${b[1]}`; };
  const fade = 1 - smooth((t - 9.4) / 1.0);
  const vanPose = (i: 0 | 1) => routeSample(ROUTES[i], s.van[i]);
  return <svg viewBox={viewBoxFor(aspect)} className={className} role="img" aria-label="Illustration of the rescue story: a restaurant, a shelter and a community kitchen on a small street grid">
    <defs>
      <radialGradient id="hero-ground" cx="50%" cy="52%" r="55%"><stop offset="0" stopColor="#35604a" /><stop offset="0.65" stopColor="#24503c" stopOpacity="0.8" /><stop offset="1" stopColor="#12382a" stopOpacity="0" /></radialGradient>
      <radialGradient id="hero-warm" cx="38%" cy="62%" r="50%"><stop offset="0" stopColor="#ee7f2d" stopOpacity="0.22" /><stop offset="1" stopColor="#ee7f2d" stopOpacity="0" /></radialGradient>
    </defs>
    <ellipse cx={CX} cy={CY + 10} rx={310} ry={185} fill="url(#hero-ground)" />
    <ellipse cx={CX - 60} cy={CY + 40} rx={220} ry={120} fill="url(#hero-warm)" />
    {streets.map((q, i) => <polygon key={i} points={quad(q[0], q[1], q[2], q[3])} fill="#3b4744" opacity={0.95} />)}
    {[SHELTER, KITCHEN, RESTAURANT].map((b, i) => <polygon key={i} points={quad(b[0] - 3.8, b[2] - 4.3, b[0] + 3.8, b[2] + 4.3, 0.1)} fill="#c9c3b0" opacity={0.9} />)}
    {TREES.map((tr, i) => <Tree key={i} at={tr} />)}
    <Building at={SHELTER} kind="shelter" glow={s.windows.recipients[0]} tint={0.9} />
    <Building at={KITCHEN} kind="kitchen" glow={s.windows.recipients[1]} tint={0.9} />
    {/* routes */}
    {[0, 1].map((i) => s.route[i] > 0.002 && <g key={i} fill="none" strokeLinejoin="round" strokeLinecap="round">
      <polyline points={pts(route(i))} stroke="#eafff2" strokeWidth={8} opacity={0.8} strokeDasharray={routeLen(i)} strokeDashoffset={routeLen(i) * (1 - s.route[i])} />
      <polyline points={pts(route(i))} stroke="#16c47f" strokeWidth={4.5} strokeDasharray={routeLen(i)} strokeDashoffset={routeLen(i) * (1 - s.route[i])} />
    </g>)}
    {/* boxes by the door */}
    <g>{[0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => { const p = s.box[i]; if (p > 0.9) return null; const slot: V3 = [((i % 3) - 1) * 0.5, 0.2, 9.15 + Math.floor((i % 6) / 3) * 0.46]; const lay = i < 6 ? 0 : 0.35; const [x, y] = project(slot[0], slot[1] + lay + 0.17, slot[2] + (i >= 6 ? 0.23 : 0)); return <rect key={i} x={x - 5} y={y - 6} width={10} height={9} rx={1.5} fill="#b69465" stroke="#ebd5a7" strokeWidth={1} opacity={1 - p} />; })}</g>
    <Building at={RESTAURANT} kind="restaurant" glow={s.windows.restaurant} />
    {/* vans */}
    {([0, 1] as const).map((i) => <Van key={i} at={s.van[i] >= 0.999 ? parkingSpot(i).point : vanPose(i).point} dir={s.van[i] >= 0.999 ? parkingSpot(i).dir : vanPose(i).dir} show={s.vanVisible[i]} />)}
    {/* call */}
    {s.ring > 0.01 && [0, 1, 2].map((i) => { const u = (s.t * 0.55 + i / 3) % 1; return <ellipse key={i} cx={ringAt[0]} cy={ringAt[1]} rx={10 + u * 38} ry={4 + u * 15} fill="none" stroke="#56c3f0" strokeWidth={2} opacity={(1 - u) * 0.8 * s.ring} />; })}
    {[0, 1].map((i) => s.signal[i] > 0.01 && fade > 0.02 && <path key={i} d={arc(i ? KITCHEN : SHELTER)} fill="none" stroke={i ? '#56c3f0' : '#2f8fe0'} strokeWidth={3} strokeLinecap="round" pathLength={1} strokeDasharray={1} strokeDashoffset={1 - s.signal[i]} opacity={fade} />)}
    {/* labels */}
    <Tag at={[RESTAURANT[0], 5.3, RESTAURANT[2]]} text={STORY_NAMES.restaurant} opacity={v('name-restaurant')} />
    <Tag at={[SHELTER[0], 6.4, SHELTER[2]]} text="Night Outreach Shelter" opacity={v('name-shelter')} />
    <Tag at={[KITCHEN[0], 5.6, KITCHEN[2]]} text="Westside Community Kitchen" opacity={v('name-kitchen')} />
    <Tag at={[RESTAURANT[0], 7.6, RESTAURANT[2]]} text={`11:42 PM · Closing · ${TOTAL_MEALS} meals boxed`} tone="ember" opacity={v('stage1')} />
    <Tag at={[RESTAURANT[0], 7.6, RESTAURANT[2]]} text="Calling RescueRelay" tone="cream" opacity={v('stage2')} />
    <Tag at={[SHELTER[0], 8.4, SHELTER[2]]} text={`Accepts ${ACCEPTED_MEALS[0]} meals`} tone="lime" opacity={v('accept-shelter')} />
    <Tag at={[KITCHEN[0], 7.6, KITCHEN[2]]} text={`Accepts ${ACCEPTED_MEALS[1]} meals`} tone="lime" opacity={v('accept-kitchen')} />
    {([0, 1] as const).map((i) => { const p = vanPose(i).point; return <Tag key={i} at={[p[0], 2.9, p[2]]} text={`${ACCEPTED_MEALS[i]} meals`} opacity={v(i ? 'van-kitchen' : 'van-shelter')} />; })}
    <Tag at={[RESTAURANT[0], 8.1, RESTAURANT[2]]} text={`✓ ${TOTAL_MEALS} meals rescued`} tone="lime" opacity={v('rescued')} />
  </svg>;
}
