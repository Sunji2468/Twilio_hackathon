/** Normalized geographic dataset, schema 1. Produced by scripts/fetch-osm-area.mjs. Coordinates are [lon, lat]. */
export type LonLat = [number, number];
export interface GeoBuilding {
  id: string; footprint: LonLat[]; building: string;
  levels: number | null; height: number | null; minHeight: number | null; roofShape: string | null;
  material: string | null; colour: string | null; roofColour: string | null;
  /** Derived from building type or the presence of shop/amenity tags. Names are never stored. */
  commercial: boolean;
}
export interface GeoRoad {
  id: string; highway: string; name: string | null; lanes: number | null; width: number | null; oneway: boolean;
  service: string | null; footway: string | null; surface: string | null; line: LonLat[];
}
export interface GeoArea { id: string; kind: string; ring: LonLat[] }
export interface GeoPoint { id: string; lon: number; lat: number }
export interface GeoDataset {
  schema: 1; id: string; name: string; bbox: [number, number, number, number]; center: { lat: number; lon: number };
  fetchedAt: string; osmBaseTimestamp: string | null; source: string; attribution: string; license: string; licenseUrl: string;
  buildings: GeoBuilding[]; roads: GeoRoad[]; areas: GeoArea[];
  trees: (GeoPoint & { leafType: string | null; species: string | null })[]; lamps: GeoPoint[];
}
/** Planar metres: x = east, y = north. */
export type XY = [number, number];
