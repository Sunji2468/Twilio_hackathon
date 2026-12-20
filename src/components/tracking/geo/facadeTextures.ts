import { CanvasTexture, MeshStandardMaterial, RepeatWrapping, SRGBColorSpace, type Texture } from 'three';
import type { Archetype } from '../../../geographic/facade';
import { surfaceGrain, surfaceMaterials } from '../architecturalMaterials';

/**
 * Small procedural wall textures (no downloads). Each is near-white so a per-building colour tints it,
 * and each tile spans TILE_METERS so walls keep real-world scale on any footprint (UVs are in metres).
 */
export const TILE_METERS = 2;
const SIZE = 256;
const cache = new Map<string, Texture>();

function seeded(seed: number) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }
function canvasTexture(key: string, draw: (ctx: CanvasRenderingContext2D, rnd: () => number) => void) {
  const hit = cache.get(key); if (hit) return hit;
  const c = document.createElement('canvas'); c.width = c.height = SIZE;
  const ctx = c.getContext('2d')!; draw(ctx, seeded(key.length * 7919 + key.charCodeAt(0)));
  const t = new CanvasTexture(c); t.wrapS = t.wrapT = RepeatWrapping; t.colorSpace = SRGBColorSpace; t.anisotropy = 4;
  cache.set(key, t); return t;
}
/** Running-bond brick: 29 courses per 2 m (≈ 69 mm), with per-brick tone variation and darker mortar. */
function brick(mortar: string, spread: number) {
  return canvasTexture(`brick-${mortar}-${spread}`, (ctx, rnd) => {
    ctx.fillStyle = mortar; ctx.fillRect(0, 0, SIZE, SIZE);
    const rows = 29, h = SIZE / rows, w = h * 3.1, cols = Math.ceil(SIZE / w) + 1;
    for (let r = 0; r < rows; r++) for (let c = -1; c < cols; c++) {
      const x = c * w + (r % 2 ? w / 2 : 0), v = 255 - Math.floor(rnd() * spread);
      ctx.fillStyle = `rgb(${v},${v - Math.floor(rnd() * 8)},${v - Math.floor(rnd() * 12)})`;
      ctx.fillRect(x + 1, r * h + 1, w - 2, h - 2);
    }
  });
}
function noiseFill(ctx: CanvasRenderingContext2D, rnd: () => number, base: number, spread: number, dots: number) {
  ctx.fillStyle = `rgb(${base},${base},${base})`; ctx.fillRect(0, 0, SIZE, SIZE);
  for (let i = 0; i < dots; i++) { const v = base - Math.floor(rnd() * spread); ctx.fillStyle = `rgba(${v},${v},${v},.5)`; ctx.fillRect(rnd() * SIZE, rnd() * SIZE, 2, 2); }
}
const TEXTURES: Record<Archetype, () => Texture> = {
  'brick-red': () => brick('#cfc6b6', 70),
  'brick-brown': () => brick('#b9b0a2', 60),
  'painted-brick': () => brick('#e9e6df', 22), // paint softens the joints and evens the tone
  stucco: () => canvasTexture('stucco', (ctx, rnd) => noiseFill(ctx, rnd, 244, 26, 9000)),
  concrete: () => canvasTexture('concrete', (ctx, rnd) => {
    noiseFill(ctx, rnd, 236, 30, 6000);
    for (let y = 0; y < SIZE; y += SIZE / 8) { ctx.fillStyle = 'rgba(120,120,120,.35)'; ctx.fillRect(0, y, SIZE, 1.5); } // board-formed seams
    for (let x = 0; x < SIZE; x += SIZE / 2) for (let y = SIZE / 16; y < SIZE; y += SIZE / 4) { ctx.fillStyle = 'rgba(90,90,90,.5)'; ctx.beginPath(); ctx.arc(x + SIZE / 4, y, 2, 0, 7); ctx.fill(); }
  }),
  'wood-siding': () => canvasTexture('siding', (ctx, rnd) => {
    ctx.fillStyle = '#fbfbf8'; ctx.fillRect(0, 0, SIZE, SIZE);
    const course = SIZE / 13; // ≈ 15 cm exposure
    for (let y = 0; y < SIZE; y += course) {
      const g = ctx.createLinearGradient(0, y, 0, y + course); g.addColorStop(0, 'rgba(0,0,0,.16)'); g.addColorStop(.18, 'rgba(0,0,0,0)'); g.addColorStop(1, 'rgba(255,255,255,.05)');
      ctx.fillStyle = g; ctx.fillRect(0, y, SIZE, course);
      for (let i = 0; i < 6; i++) { ctx.fillStyle = `rgba(0,0,0,${.02 + rnd() * .03})`; ctx.fillRect(rnd() * SIZE, y + 2 + rnd() * (course - 4), 30 + rnd() * 60, 1); }
    }
  }),
};
export const shingleTexture = () => canvasTexture('shingle', (ctx, rnd) => {
  ctx.fillStyle = '#d8d8d4'; ctx.fillRect(0, 0, SIZE, SIZE);
  const row = SIZE / 16, tab = SIZE / 9;
  for (let r = 0; r < 16; r++) for (let c = -1; c < 10; c++) {
    const v = 200 + Math.floor(rnd() * 55); ctx.fillStyle = `rgb(${v},${v},${v})`;
    ctx.fillRect(c * tab + (r % 2 ? tab / 2 : 0) + 1, r * row + 1, tab - 2, row - 2);
  }
});

const materials = new Map<string, MeshStandardMaterial>();
/** One material per (archetype, colour): bounded by the palette size, shared by every building that uses it. */
export function wallMaterial(archetype: Archetype, color: string): MeshStandardMaterial {
  const key = `${archetype}|${color}`; let m = materials.get(key);
  if (!m) {
    const map = TEXTURES[archetype]();
    m = new MeshStandardMaterial({ color, map, bumpMap: map, bumpScale: archetype.startsWith('brick') || archetype === 'painted-brick' ? .02 : .008,
      roughness: archetype === 'concrete' ? .84 : archetype === 'wood-siding' ? .72 : .9 });
    m.map!.repeat.set(1 / TILE_METERS, 1 / TILE_METERS);
    materials.set(key, m);
  }
  return m;
}
export function roofMaterial(color: string, pitched: boolean): MeshStandardMaterial {
  const key = `roof|${color}|${pitched}`; let m = materials.get(key);
  if (!m) {
    if (pitched) { const map = shingleTexture(); m = new MeshStandardMaterial({ color, map, bumpMap: map, bumpScale: .02, roughness: .86 }); map.repeat.set(1 / 3, 1 / 3); }
    else { m = surfaceMaterials.roof.clone(); m.color.set(color); m.roughness = .82; m.metalness = .05; m.roughnessMap = surfaceGrain; }
    materials.set(key, m);
  }
  return m;
}
/** Ground surfaces reuse the shared grain/aggregate materials, tinted for asphalt, concrete and grass. */
export function groundMaterial(kind: 'asphalt' | 'parking' | 'sidewalk' | 'curb' | 'hardscape' | 'grass' | 'paint-white' | 'paint-yellow'): MeshStandardMaterial {
  const key = `ground|${kind}`; let m = materials.get(key);
  if (!m) {
    const base = { asphalt: surfaceMaterials.asphalt, parking: surfaceMaterials.asphalt, sidewalk: surfaceMaterials.concrete, curb: surfaceMaterials.concrete,
      hardscape: surfaceMaterials.concrete, grass: surfaceMaterials.grass, 'paint-white': surfaceMaterials.neutral, 'paint-yellow': surfaceMaterials.neutral }[kind];
    m = base.clone();
    m.color.set({ asphalt: '#3d4142', parking: '#55595a', sidewalk: '#c9c6bd', curb: '#a9a69d', hardscape: '#bdb9ae', grass: '#7c9a5c', 'paint-white': '#ecebe4', 'paint-yellow': '#e0b43a' }[kind]);
    if (kind === 'paint-white' || kind === 'paint-yellow') m.roughness = .7;
    materials.set(key, m);
  }
  return m;
}
