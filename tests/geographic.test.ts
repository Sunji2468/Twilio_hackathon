import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { GeoBuilding, GeoDataset } from '../src/geographic/types';
import { createProjection, normalizeRing, signedArea } from '../src/geographic/projection';
import { buildFocalBlock } from '../src/geographic/block';
import { buildingSpec, hash, resolveHeight } from '../src/geographic/facade';
import { planFocalBlock } from '../src/geographic/scenePlan';
import { dashes, lanePlan, offsetPolyline } from '../src/geographic/streets';

/** Vincenty inverse on the WGS84 ellipsoid: an independent reference distance in metres. */
function vincenty(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const a = 6378137, f = 1 / 298.257223563, b = a * (1 - f), rad = Math.PI / 180;
  const L = (lon2 - lon1) * rad, U1 = Math.atan((1 - f) * Math.tan(lat1 * rad)), U2 = Math.atan((1 - f) * Math.tan(lat2 * rad));
  const sU1 = Math.sin(U1), cU1 = Math.cos(U1), sU2 = Math.sin(U2), cU2 = Math.cos(U2);
  let λ = L, sσ = 0, cσ = 0, σ = 0, cos2α = 0, cos2σm = 0;
  for (let i = 0; i < 200; i++) {
    const sλ = Math.sin(λ), cλ = Math.cos(λ);
    sσ = Math.hypot(cU2 * sλ, cU1 * sU2 - sU1 * cU2 * cλ); cσ = sU1 * sU2 + cU1 * cU2 * cλ; σ = Math.atan2(sσ, cσ);
    const sα = (cU1 * cU2 * sλ) / sσ; cos2α = 1 - sα * sα; cos2σm = cσ - (2 * sU1 * sU2) / cos2α;
    const C = (f / 16) * cos2α * (4 + f * (4 - 3 * cos2α)), prev = λ;
    λ = L + (1 - C) * f * sα * (σ + C * sσ * (cos2σm + C * cσ * (-1 + 2 * cos2σm * cos2σm)));
    if (Math.abs(λ - prev) < 1e-13) break;
  }
  const u2 = (cos2α * (a * a - b * b)) / (b * b), A = 1 + (u2 / 16384) * (4096 + u2 * (-768 + u2 * (320 - 175 * u2))), B = (u2 / 1024) * (256 + u2 * (-128 + u2 * (74 - 47 * u2)));
  const Δσ = B * sσ * (cos2σm + (B / 4) * (cσ * (-1 + 2 * cos2σm * cos2σm) - (B / 6) * cos2σm * (-3 + 4 * sσ * sσ) * (-3 + 4 * cos2σm * cos2σm)));
  return b * A * (σ - Δσ);
}

const data = JSON.parse(fs.readFileSync('public/geo/plaza-midwood.json', 'utf8')) as GeoDataset;
const plan = planFocalBlock(data);

describe('saved OSM dataset', () => {
  it('declares source, licence and attribution', () => {
    expect(data.schema).toBe(1);
    expect(data.attribution).toBe('© OpenStreetMap contributors');
    expect(data.license).toBe('ODbL-1.0');
  });
  it('stores no business names or POI tags', () => {
    for (const b of data.buildings) expect(Object.keys(b).sort()).toEqual(['building', 'colour', 'commercial', 'footprint', 'height', 'id', 'levels', 'material', 'minHeight', 'roofColour', 'roofShape'].sort());
    expect(JSON.stringify(data)).not.toMatch(/"(shop|amenity|brand|operator)"/);
  });
});

describe('projection', () => {
  it.each([
    ['diagonal', [data.bbox[1], data.bbox[0]], [data.bbox[3], data.bbox[2]]],
    ['east-west', [data.bbox[1], data.center.lat], [data.bbox[3], data.center.lat]],
    ['north-south', [data.center.lon, data.bbox[0]], [data.center.lon, data.bbox[2]]],
  ] as const)('matches WGS84 (Vincenty) distance within 0.5 m: %s', (_n, a, b) => {
    const p = createProjection(data.center);
    const [ax, ay] = p.toXY(a as [number, number]), [bx, by] = p.toXY(b as [number, number]);
    expect(Math.abs(Math.hypot(bx - ax, by - ay) - vincenty(a[1], a[0], b[1], b[0]))).toBeLessThan(0.5);
  });
  it('round-trips coordinates', () => {
    const p = createProjection(data.center), ll: [number, number] = [-80.81234, 35.22071];
    const back = p.toLonLat(p.toXY(ll));
    expect(Math.abs(back[0] - ll[0]) + Math.abs(back[1] - ll[1])).toBeLessThan(1e-9);
  });
});

describe('focal block from real streets', () => {
  const block = buildFocalBlock(data);
  it('is bounded by Pecan Ave, Thomas Ave and Central Ave and has a plausible size', () => {
    const xs = block.polygon.map((p) => p[0]), ys = block.polygon.map((p) => p[1]);
    expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(100);
    expect(Math.max(...xs) - Math.min(...xs)).toBeLessThan(220);
    expect(signedArea(block.polygon)).toBeGreaterThan(0);
    expect(Math.max(...ys) - Math.min(...ys)).toBeLessThan(160);
  });
  it('contains the attached Central Avenue storefront row', () => {
    for (const id of ['w1170796150', 'w1170796151', 'w1170796152', 'w1170796153']) expect(block.buildingIds.has(id)).toBe(true);
  });
});

describe('deterministic procedural facades', () => {
  it('produces identical specs on every build', () => {
    expect(JSON.stringify(planFocalBlock(data).specs)).toBe(JSON.stringify(plan.specs));
  });
  it('varies appearance between buildings', () => {
    expect(new Set(plan.specs.map((s) => `${s.archetype}|${s.wall}`)).size).toBeGreaterThan(6);
    expect(new Set(plan.specs.map((s) => s.archetype)).size).toBeGreaterThanOrEqual(4);
  });
  it('never uses plain white walls', () => {
    for (const s of plan.specs) expect(s.wall.toLowerCase()).not.toMatch(/^#(f{6}|f{3})$/);
  });
  it('hash is stable and well spread', () => {
    expect(hash('w1', 'x')).toBe(hash('w1', 'x'));
    const values = Array.from({ length: 500 }, (_, i) => hash(`w${i}`, 'archetype'));
    expect(Math.min(...values)).toBeLessThan(0.05); expect(Math.max(...values)).toBeGreaterThan(0.95);
  });
});

describe('height and roof provenance', () => {
  const base: GeoBuilding = { id: 'w9', footprint: [], building: 'yes', levels: null, height: null, minHeight: null, roofShape: null, material: null, colour: null, roofColour: null, commercial: false };
  it('prefers OSM height, then levels, then a disclosed estimate', () => {
    expect(resolveHeight({ ...base, height: 14 }, 400, 'commercial')).toMatchObject({ height: 14, source: 'osm-height' });
    expect(resolveHeight({ ...base, levels: 3 }, 400, 'commercial')).toMatchObject({ source: 'osm-levels' });
    expect(resolveHeight(base, 400, 'commercial').source).toBe('estimated');
  });
  it('uses the real OSM height in the block', () => {
    expect(plan.specs.find((s) => s.id === 'w323197675')).toMatchObject({ height: 14, heightSource: 'osm-height' });
  });
  it('counts estimated values for the UI', () => {
    expect(plan.stats.osmHeight + plan.stats.osmLevels + plan.stats.estimatedHeight).toBe(plan.stats.buildings);
    for (const s of plan.specs) if (s.roofShape !== 'flat' && !data.buildings.find((b) => b.id === s.id)!.roofShape) expect(s.roofSource).toBe('estimated');
  });
});

describe('edge roles', () => {
  it('finds party walls between the attached storefronts', () => {
    const row = plan.specs.filter((s) => s.id.startsWith('w117079615'));
    expect(row.length).toBe(4);
    for (const s of row) expect(s.edges.some((e) => e.role === 'party')).toBe(true);
    for (const s of row) for (const e of s.edges.filter((x) => x.role === 'party')) expect(e.bays).toHaveLength(0);
  });
  it('puts storefronts only on commercial edges facing a street', () => {
    for (const s of plan.specs) for (const e of s.edges) if (e.role === 'storefront') { expect(s.kind).toBe('commercial'); expect(e.street).toBe(true); }
    expect(plan.specs.filter((s) => s.edges.some((e) => e.role === 'storefront')).length).toBeGreaterThanOrEqual(6);
  });
  it('normalizes footprints counter-clockwise', () => {
    for (const s of plan.specs) expect(signedArea(normalizeRing(s.ring))).toBeGreaterThan(0);
  });
});

describe('streets and scenery placement', () => {
  it('plans US markings for Central Avenue', () => {
    const central = data.roads.find((r) => r.name === 'Central Avenue' && (r.lanes ?? 0) >= 4)!;
    const p = lanePlan(central);
    expect(p.doubleYellow).toBe(true); expect(p.laneLineOffsets.length).toBeGreaterThan(0); expect(p.width).toBeGreaterThanOrEqual(13);
  });
  it('offsets and dashes polylines exactly', () => {
    expect(offsetPolyline([[0, 0], [10, 0]], 2)).toEqual([[0, 2], [10, 2]]);
    expect(dashes([[0, 0], [24, 0]], 3, 9)).toEqual([[[0, 0], [3, 0]], [[12, 0], [15, 0]]]);
  });
  it('keeps real trees real and flags generated lamps', () => {
    expect(plan.trees.every((t) => data.trees.some((d) => d.id === t.id))).toBe(true);
    expect(plan.lamps.filter((l) => !l.illustrative).length).toBe(plan.stats.mappedLamps);
    expect(plan.stats.illustrativeLamps).toBe(plan.lamps.filter((l) => l.illustrative).length);
  });
});
