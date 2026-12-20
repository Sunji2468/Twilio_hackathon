import type { GeoDataset } from './types';

/**
 * The only way the renderer obtains geographic data. Implementations may read a saved file (today),
 * vector tiles, or a development-only live Overpass query; all return the same GeoDataset.
 */
export interface GeoDataProvider {
  readonly id: string;
  load(area: string, signal?: AbortSignal): Promise<GeoDataset>;
}

export class StaticFileGeoProvider implements GeoDataProvider {
  readonly id = 'static-file';
  constructor(private baseUrl = '/geo') {}
  async load(area: string, signal?: AbortSignal): Promise<GeoDataset> {
    if (!/^[a-z0-9-]+$/.test(area)) throw new Error(`Invalid area id "${area}"`);
    const res = await fetch(`${this.baseUrl}/${area}.json`, { signal });
    if (!res.ok) throw new Error(`Geographic dataset "${area}" unavailable (HTTP ${res.status})`);
    const data = (await res.json()) as GeoDataset;
    if (data.schema !== 1) throw new Error(`Unsupported geographic dataset schema ${String((data as { schema?: unknown }).schema)}`);
    return data;
  }
}

export const defaultGeoProvider: GeoDataProvider = new StaticFileGeoProvider();
