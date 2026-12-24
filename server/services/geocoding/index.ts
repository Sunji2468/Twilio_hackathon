/**
 * Address geocoding for registration. Free providers only:
 *  1. US Census Geocoder (no key, US addresses). Primary.
 *  2. OpenStreetMap Nominatim. Fallback, at most one request per second, identified by User-Agent, never used in bulk.
 * A failure returns null and the account is saved with geocode_status = 'failed' for an administrator to fix.
 */
export interface GeocodeResult { lat: number; lon: number; matched: string; provider: string }
export interface GeocodingProvider {
  readonly name: string;
  geocode(address: string): Promise<GeocodeResult | null>;
}
type FetchFn = typeof fetch;

const USER_AGENT = 'RescueRelay/0.1 (Twilio hackathon project; https://github.com/Sunji2468/Twilio_hackathon)';

async function getJson(fetchFn: FetchFn, url: string, headers: Record<string, string> = {}, timeoutMs = 8000): Promise<unknown> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchFn(url, { headers: { Accept: 'application/json', ...headers }, signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

const inRange = (lat: number, lon: number) => Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && !(lat === 0 && lon === 0);

export class CensusGeocoder implements GeocodingProvider {
  readonly name = 'census';
  constructor(private fetchFn: FetchFn = fetch) {}
  async geocode(address: string): Promise<GeocodeResult | null> {
    const url = `https://geocoding.geo.census.gov/geocoder/locations/onelineaddress?address=${encodeURIComponent(address)}&benchmark=Public_AR_Current&format=json`;
    const body = await getJson(this.fetchFn, url) as { result?: { addressMatches?: { matchedAddress?: string; coordinates?: { x?: number; y?: number } }[] } };
    const m = body.result?.addressMatches?.[0];
    const lon = Number(m?.coordinates?.x), lat = Number(m?.coordinates?.y);
    return m && inRange(lat, lon) ? { lat, lon, matched: m.matchedAddress ?? address, provider: this.name } : null;
  }
}

export class NominatimGeocoder implements GeocodingProvider {
  readonly name = 'nominatim';
  private last = 0;
  constructor(private fetchFn: FetchFn = fetch, private minGapMs = 1100, private sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))) {}
  async geocode(address: string): Promise<GeocodeResult | null> {
    const wait = this.last + this.minGapMs - Date.now();
    if (wait > 0) await this.sleep(wait);
    this.last = Date.now();
    const url = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(address)}&format=jsonv2&limit=1&countrycodes=us`;
    const body = await getJson(this.fetchFn, url, { 'User-Agent': USER_AGENT }) as { lat?: string; lon?: string; display_name?: string }[];
    const m = Array.isArray(body) ? body[0] : undefined;
    const lat = Number(m?.lat), lon = Number(m?.lon);
    return m && inRange(lat, lon) ? { lat, lon, matched: m.display_name ?? address, provider: this.name } : null;
  }
}

/** Tries each provider in order. A provider that throws or finds nothing hands over to the next one. */
export class ChainGeocoder implements GeocodingProvider {
  readonly name = 'chain';
  constructor(private providers: GeocodingProvider[]) {}
  async geocode(address: string): Promise<GeocodeResult | null> {
    for (const p of this.providers) {
      try {
        const r = await p.geocode(address);
        if (r) return r;
      } catch (e) {
        console.warn(`geocoder ${p.name} failed: ${(e as Error).message}`);
      }
    }
    return null;
  }
}

let current: GeocodingProvider = new ChainGeocoder([new CensusGeocoder(), new NominatimGeocoder()]);
export const getGeocoder = (): GeocodingProvider => current;
/** Tests and offline development replace the geocoder here. */
export const setGeocoder = (g: GeocodingProvider): void => { current = g; };
