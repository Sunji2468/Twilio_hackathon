import { importLibrary, setOptions } from '@googlemaps/js-api-loader';

export type MapLoadErrorKind = 'missing-key' | 'auth' | 'quota' | 'network' | 'timeout' | 'init';
export class MapLoadError extends Error {
  constructor(public kind: MapLoadErrorKind, message: string) { super(message); }
}

/** Classifies a loader failure. Exported for tests. */
export function classifyLoadError(err: unknown): MapLoadError {
  if (err instanceof MapLoadError) return err;
  const message = err instanceof Error ? err.message : String(err);
  if (/auth|api ?key|RefererNotAllowed|InvalidKey|ApiNotActivated|BillingNotEnabled/i.test(message)) return new MapLoadError('auth', message);
  return new MapLoadError('network', message || 'The Google Maps JavaScript API could not be loaded.');
}

/** Google calls this global when a key is rejected. Typed locally so the module also type-checks outside the DOM. */
const host = globalThis as typeof globalThis & { gm_authFailure?: () => void };

let pending: Promise<google.maps.Maps3DLibrary> | null = null;
let authListeners: ((e: MapLoadError) => void)[] = [];

/**
 * Loads the maps3d library once per page. Google reports key problems (invalid key, referrer not allowed,
 * API not enabled) through the global `gm_authFailure` callback, which can fire even after the library resolves,
 * so callers also subscribe through `onAuthFailure`.
 */
export function loadMaps3d(key: string, timeoutMs = 20_000): Promise<google.maps.Maps3DLibrary> {
  if (pending) return pending;
  host.gm_authFailure = () => {
    const e = new MapLoadError('auth', 'Google rejected the API key (invalid key, HTTP referrer not allowed, or Maps JavaScript API not enabled).');
    authListeners.forEach((fn) => fn(e));
  };
  setOptions({ key, v: 'weekly' });
  pending = new Promise<google.maps.Maps3DLibrary>((resolve, reject) => {
    const timer = setTimeout(() => reject(new MapLoadError('timeout', `Google Maps did not respond within ${timeoutMs / 1000} seconds.`)), timeoutMs);
    const unsubscribe = onAuthFailure((e) => { clearTimeout(timer); reject(e); });
    importLibrary('maps3d').then(
      (lib) => { clearTimeout(timer); unsubscribe(); resolve(lib); },
      (err) => { clearTimeout(timer); unsubscribe(); reject(classifyLoadError(err)); },
    );
  });
  return pending;
}

export function onAuthFailure(fn: (e: MapLoadError) => void): () => void {
  authListeners.push(fn);
  return () => { authListeners = authListeners.filter((f) => f !== fn); };
}

/**
 * Google's documented Maps JavaScript error codes (https://developers.google.com/maps/documentation/javascript/error-messages).
 * Map3DElement reports key problems only through these console messages: it does not call gm_authFailure
 * or fire gmp-error (verified with a rejected key), so the view listens for them while it is open.
 */
export function googleErrorCode(text: string): string | null {
  const m = /Google Maps JavaScript API error:\s*([A-Za-z]+MapError)/.exec(text);
  return m ? m[1] : null;
}
export function classifyGoogleCode(code: string): MapLoadErrorKind {
  if (/OverQuota|RequestDenied.*Quota/.test(code)) return 'quota';
  return 'auth';
}
/** Observes console.error while active and passes every message through unchanged. Returns a restore function. */
export function watchGoogleErrors(onCode: (code: string) => void): () => void {
  const original = console.error;
  const patched = (...args: unknown[]) => {
    try { const code = googleErrorCode(args.map(String).join(' ')); if (code) onCode(code); } catch { /* never break logging */ }
    original.apply(console, args as []);
  };
  console.error = patched;
  return () => { if (console.error === patched) console.error = original; };
}
