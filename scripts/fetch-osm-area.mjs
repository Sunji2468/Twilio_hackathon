#!/usr/bin/env node
/**
 * Fetches one small area from OpenStreetMap (Overpass API) and writes a normalized, committed
 * dataset to public/geo/<id>.json. The app never calls Overpass at runtime.
 *
 *   node scripts/fetch-osm-area.mjs plaza-midwood
 *
 * Data © OpenStreetMap contributors, ODbL 1.0. See docs/geographic/requirements.md (attribution).
 * Business names and POIs are intentionally NOT stored: the demo must not imply real businesses participate.
 */
import fs from 'node:fs';
import path from 'node:path';

const AREAS = {
  'plaza-midwood': {
    name: 'Plaza Midwood, Charlotte, NC (Central Ave & Pecan Ave)',
    // south, west, north, east
    bbox: [35.2188, -80.8140, 35.2228, -80.8080],
  },
};
const MIRRORS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];
const UA = 'RescueRelay-prototype/0.1 (local development dataset build)';

const id = process.argv[2];
const area = AREAS[id];
if (!area) { console.error(`Unknown area "${id}". Known: ${Object.keys(AREAS).join(', ')}`); process.exit(1); }
const [s, w, n, e] = area.bbox;
const query = `[out:json][timeout:60];
( way["building"](${s},${w},${n},${e});
  way["highway"](${s},${w},${n},${e});
  way["amenity"="parking"](${s},${w},${n},${e});
  way["landuse"](${s},${w},${n},${e});
  way["leisure"~"park|garden|pitch|playground"](${s},${w},${n},${e});
  node["natural"="tree"](${s},${w},${n},${e});
  node["highway"="street_lamp"](${s},${w},${n},${e});
); out body geom;`;

async function fetchWithRetry() {
  let lastError;
  for (let attempt = 0; attempt < 6; attempt++) {
    const url = MIRRORS[attempt % MIRRORS.length];
    try {
      const r = await fetch(url, { method: 'POST', body: 'data=' + encodeURIComponent(query), headers: { 'User-Agent': UA, 'Content-Type': 'application/x-www-form-urlencoded' } });
      const text = await r.text();
      if (!r.ok || !text.trimStart().startsWith('{')) throw new Error(`${url} -> HTTP ${r.status}: ${text.slice(0, 80).replace(/\s+/g, ' ')}`);
      console.log(`fetched from ${url}`);
      return JSON.parse(text);
    } catch (err) {
      lastError = err; const wait = 4000 * (attempt + 1);
      console.warn(`attempt ${attempt + 1} failed (${err.message}); retrying in ${wait / 1000}s`);
      await new Promise((res) => setTimeout(res, wait));
    }
  }
  throw lastError;
}

const num = (v) => { if (v == null) return null; const m = String(v).match(/-?\d+(\.\d+)?/); return m ? Number(m[0]) : null; };
const ring = (geom) => geom.map((p) => [round(p.lon), round(p.lat)]);
const round = (v) => Math.round(v * 1e7) / 1e7;

const raw = await fetchWithRetry();
const out = {
  schema: 1, id, name: area.name, bbox: area.bbox,
  center: { lat: (s + n) / 2, lon: (w + e) / 2 },
  fetchedAt: new Date().toISOString(), osmBaseTimestamp: raw.osm3s?.timestamp_osm_base ?? null,
  source: 'OpenStreetMap via Overpass API', attribution: '© OpenStreetMap contributors', license: 'ODbL-1.0', licenseUrl: 'https://www.openstreetmap.org/copyright',
  buildings: [], roads: [], areas: [], trees: [], lamps: [], skipped: { relations: 0, untaggedWays: 0 },
};
for (const el of raw.elements) {
  const t = el.tags ?? {};
  if (el.type === 'relation') { out.skipped.relations++; continue; }
  if (el.type === 'node') {
    if (t.natural === 'tree') out.trees.push({ id: `n${el.id}`, lon: round(el.lon), lat: round(el.lat), leafType: t.leaf_type ?? null, species: t.species ?? t.genus ?? null });
    else if (t.highway === 'street_lamp') out.lamps.push({ id: `n${el.id}`, lon: round(el.lon), lat: round(el.lat) });
    continue;
  }
  if (!el.geometry) { out.skipped.untaggedWays++; continue; }
  if (t.building) {
    // Store only physical attributes. Names, shop and amenity tags are dropped on purpose.
    out.buildings.push({ id: `w${el.id}`, footprint: ring(el.geometry), building: t.building,
      levels: num(t['building:levels']), height: num(t.height), minHeight: num(t.min_height), roofShape: t['roof:shape'] ?? null,
      material: t['building:material'] ?? null, colour: t['building:colour'] ?? null, roofColour: t['roof:colour'] ?? null,
      commercial: ['retail', 'commercial'].includes(t.building) || !!(t.shop || t.amenity) });
  } else if (t.highway) {
    out.roads.push({ id: `w${el.id}`, highway: t.highway, name: t.name ?? null, lanes: num(t.lanes), width: num(t.width), oneway: t.oneway === 'yes',
      service: t.service ?? null, footway: t.footway ?? null, surface: t.surface ?? null, line: ring(el.geometry) });
  } else if (t.amenity === 'parking' || t.landuse || t.leisure) {
    const first = el.geometry[0], last = el.geometry[el.geometry.length - 1];
    if (first.lat !== last.lat || first.lon !== last.lon) continue; // open ways are not areas
    out.areas.push({ id: `w${el.id}`, kind: t.amenity === 'parking' ? 'parking' : t.leisure ?? t.landuse, ring: ring(el.geometry) });
  }
}
const file = path.resolve('public/geo', `${id}.json`);
fs.mkdirSync(path.dirname(file), { recursive: true });
fs.writeFileSync(file, JSON.stringify(out));
console.log(`wrote ${file} (${(fs.statSync(file).size / 1024).toFixed(0)} KB):`, {
  buildings: out.buildings.length, roads: out.roads.length, areas: out.areas.length, trees: out.trees.length, lamps: out.lamps.length, skipped: out.skipped,
  withHeight: out.buildings.filter((b) => b.height).length, withLevels: out.buildings.filter((b) => b.levels).length,
});
