import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import { readCookie } from './adminAuth';

/**
 * Sign-in for restaurant and organization users. After a correct email and password the server sets a signed,
 * HttpOnly, SameSite=Strict cookie holding the user id and an expiry. Every request re-reads the user row, so
 * changing a role or removing a user takes effect at once.
 */
export const USER_COOKIE = 'rr_user';
export const USER_SESSION_MS = 7 * 24 * 3600_000;

/** SESSION_SECRET is best. Without it a key is derived from another server secret, so a deployment never runs unsigned. */
function secret(): string {
  return process.env.SESSION_SECRET || process.env.ADMIN_PASSCODE || process.env.TWILIO_AUTH_TOKEN || (process.env.NODE_ENV === 'production' ? '' : 'development-only-session-secret');
}
export const userSessionConfigured = () => secret().length >= 12;
const sign = (payload: string) => crypto.createHmac('sha256', crypto.createHash('sha256').update(`rr-user-session:${secret()}`).digest()).update(payload).digest('base64url');

export function makeUserCookieValue(userId: number, now = Date.now()): string {
  const payload = Buffer.from(JSON.stringify({ u: userId, exp: now + USER_SESSION_MS })).toString('base64url');
  return `${payload}.${sign(payload)}`;
}

/** The user id in a valid, unexpired cookie value, otherwise null. */
export function verifyUserCookieValue(value: string | undefined, now = Date.now()): number | null {
  if (!value || !userSessionConfigured()) return null;
  const [payload, sig, extra] = value.split('.');
  if (!payload || !sig || extra !== undefined) return null;
  const want = Buffer.from(sign(payload)), got = Buffer.from(sig);
  if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return null;
  try {
    const { u, exp } = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { u?: number; exp?: number };
    return Number.isInteger(u) && typeof exp === 'number' && exp > now ? (u as number) : null;
  } catch { return null; }
}

export const userIdFromRequest = (req: Request): number | null => verifyUserCookieValue(readCookie(req, USER_COOKIE));

export function setUserCookie(req: Request, res: Response, userId: number): void {
  const secure = req.secure || process.env.NODE_ENV === 'production';
  res.append('Set-Cookie', `${USER_COOKIE}=${makeUserCookieValue(userId)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${USER_SESSION_MS / 1000}${secure ? '; Secure' : ''}`);
}
export function clearUserCookie(res: Response): void {
  res.append('Set-Cookie', `${USER_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`);
}
