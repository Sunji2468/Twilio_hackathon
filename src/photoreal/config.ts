/**
 * Google Maps configuration. The key is read only from VITE_GOOGLE_MAPS_API_KEY (e.g. in .env.local,
 * which is git-ignored). A Maps Demo Key is an ordinary API key with a small free quota and works the same way.
 * Maps JavaScript keys are public by design; restrict them by HTTP referrer and API in Google Cloud.
 */
export type KeyResult = { ok: true; key: string } | { ok: false; kind: 'missing-key' };

const PLACEHOLDERS = /^(your[_-]?(api[_-]?)?key([_-]?here)?|(google[_-]?maps[_-]?)?api[_-]?key([_-]?here)?|changeme|replace[_-]?me|x{3,}|<.*>)$/i;

export function resolveMapsKey(env: Record<string, unknown>): KeyResult {
  const raw = env.VITE_GOOGLE_MAPS_API_KEY;
  const key = typeof raw === 'string' ? raw.trim().replace(/^['"]|['"]$/g, '') : '';
  if (!key || PLACEHOLDERS.test(key)) return { ok: false, kind: 'missing-key' };
  return { ok: true, key };
}

export interface CameraView { center: { lat: number; lng: number; altitude: number }; range: number; tilt: number; heading: number }

/** Angled aerial view over Uptown Charlotte, NC. */
export const CHARLOTTE_HOME: CameraView = {
  center: { lat: 35.2271, lng: -80.8431, altitude: 0 },
  range: 1800,
  tilt: 60,
  heading: 30,
};
