import crypto from 'node:crypto';
import twilio from 'twilio';

/** Verifies the X-Twilio-Signature header. `url` must be the exact public URL Twilio requested, query string included. */
export function isValidTwilioRequest(authToken: string, signature: string | undefined, url: string, params: Record<string, unknown>): boolean {
  if (!authToken || !signature) return false;
  try {
    return twilio.validateRequest(authToken, signature, url, params as Record<string, string>);
  } catch {
    return false;
  }
}

/** Test helper: the signature Twilio would send for this request. */
export const expectedTwilioSignature = (authToken: string, url: string, params: Record<string, unknown>): string =>
  twilio.getExpectedTwilioSignature(authToken, url, params as Record<string, string>);

// ---------------------------------------------------------------- relay WebSocket tokens

export type FlowName = 'restaurant_intake' | 'org_claim' | 'org_outbound' | 'demo_router';

/** What the validated voice webhook decided about this call. Carried to the WebSocket in a signed token. */
export interface RelayClaims {
  /** Twilio CallSid the token is valid for. */
  cs: string;
  flow: FlowName;
  /** RescueRelay voice_calls.id. */
  callId: number;
  /** Identified account, or null for sandbox/unknown callers handled by demo_router. */
  accountType: 'restaurant' | 'organization' | null;
  accountId: number | null;
  /** For calls the system placed to an organization: the donation the call is about. */
  donationId?: number | null;
  /** Expiry, epoch milliseconds. */
  exp: number;
}

const b64 = (b: Buffer | string) => Buffer.from(b).toString('base64url');
const key = (authToken: string) => crypto.createHmac('sha256', authToken).update('rescuerelay/relay-token/v1').digest();

/** Short-lived signed token for the WebSocket URL. The WebSocket upgrade has no other authentication. */
export function signRelayToken(claims: Omit<RelayClaims, 'exp'>, authToken: string, ttlMs = 120_000, now = Date.now()): string {
  const payload = b64(JSON.stringify({ ...claims, exp: now + ttlMs }));
  const mac = b64(crypto.createHmac('sha256', key(authToken)).update(payload).digest());
  return `${payload}.${mac}`;
}

export function verifyRelayToken(token: string | null | undefined, authToken: string, now = Date.now()): RelayClaims | null {
  if (!token || !authToken) return null;
  const [payload, mac, extra] = token.split('.');
  if (!payload || !mac || extra !== undefined) return null;
  const expected = crypto.createHmac('sha256', key(authToken)).update(payload).digest();
  let given: Buffer;
  try { given = Buffer.from(mac, 'base64url'); } catch { return null; }
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
  try {
    const c = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as RelayClaims;
    if (typeof c.cs !== 'string' || typeof c.exp !== 'number' || c.exp < now) return null;
    return c;
  } catch {
    return null;
  }
}
