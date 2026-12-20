import { GoogleRoutingProvider } from './googleRoutingProvider';
import { MockRoutingProvider } from './mockRoutingProvider';
import type { RoutingProvider } from './types';

export { RoutingService } from './routingService';
export { GoogleRoutingProvider } from './googleRoutingProvider';
export { MockRoutingProvider } from './mockRoutingProvider';
export * from './types';

/** Placeholder values that must not be sent to Google as a key. */
const PLACEHOLDER = /^(your[_-]?(api[_-]?)?key([_-]?here)?|changeme|replace[_-]?me|x{3,}|<.*>)$/i;
export interface ProviderChoice { provider: RoutingProvider | null; warning: string | null }
/**
 * Picks the routing provider from configuration:
 * - `google` with a key: Google Routes API. `google` without a key falls back to the mock, with a warning.
 * - `mock`: offline simulated routes. `none`: no routes at all (straight-line distance and stated ETA only).
 * - unset: `google` if a key is present, otherwise `mock`.
 */
export function chooseRoutingProvider(c: { provider: string; googleApiKey: string; timeoutMs: number }): ProviderChoice {
  const key = c.googleApiKey && !PLACEHOLDER.test(c.googleApiKey) ? c.googleApiKey : '';
  const want = c.provider || (key ? 'google' : 'mock');
  if (want === 'none') return { provider: null, warning: null };
  if (want === 'google') {
    if (key) return { provider: new GoogleRoutingProvider({ apiKey: key, timeoutMs: c.timeoutMs }), warning: null };
    return { provider: new MockRoutingProvider(), warning: 'ROUTING_PROVIDER=google but GOOGLE_ROUTES_API_KEY is not set: using simulated mock routes.' };
  }
  if (want === 'mock') return { provider: new MockRoutingProvider(), warning: null };
  return { provider: new MockRoutingProvider(), warning: `Unknown ROUTING_PROVIDER "${c.provider}": using simulated mock routes.` };
}
