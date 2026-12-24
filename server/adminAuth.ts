import crypto from 'node:crypto';
import type { Request, Response } from 'express';

/**
 * Administrator sign-in for production, where the demo user switcher is off.
 * One shared passcode (ADMIN_PASSCODE) gives a signed, HttpOnly, SameSite=Strict cookie that lasts eight hours.
 * The cookie is signed with a key derived from the passcode, so changing the passcode signs everyone out.
 */
export const ADMIN_COOKIE = 'rr_admin';
export const ADMIN_SESSION_MS = 8 * 3600_000;
const MIN_PASSCODE = 12;

const passcode = () => (process.env.ADMIN_PASSCODE ?? '').trim();
export const adminSignInConfigured = () => passcode().length >= MIN_PASSCODE;
const key = () => crypto.createHmac('sha256', passcode()).update('rescuerelay-admin-cookie-v1').digest();
const sign = (payload: string) => crypto.createHmac('sha256', key()).update(payload).digest('base64url');

export function passcodeMatches(given: unknown): boolean {
  if (!adminSignInConfigured() || typeof given !== 'string') return false;
  const a = crypto.createHash('sha256').update(given).digest();
  const b = crypto.createHash('sha256').update(passcode()).digest();
  return crypto.timingSafeEqual(a, b);
}

export function makeAdminCookieValue(now = Date.now()): string {
  const payload = Buffer.from(JSON.stringify({ exp: now + ADMIN_SESSION_MS })).toString('base64url');
  return `${payload}.${sign(payload)}`;
}

export function verifyAdminCookieValue(value: string | undefined, now = Date.now()): boolean {
  if (!value || !adminSignInConfigured()) return false;
  const [payload, sig, extra] = value.split('.');
  if (!payload || !sig || extra !== undefined) return false;
  const want = Buffer.from(sign(payload)), got = Buffer.from(sig);
  if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return false;
  try { const { exp } = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { exp?: number }; return typeof exp === 'number' && exp > now; } catch { return false; }
}

export function readCookie(req: Request, name: string): string | undefined {
  for (const part of (req.header('cookie') ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return undefined;
}

export const isAdminSession = (req: Request): boolean => verifyAdminCookieValue(readCookie(req, ADMIN_COOKIE));

export function setAdminCookie(req: Request, res: Response): void {
  const secure = req.secure || process.env.NODE_ENV === 'production';
  res.append('Set-Cookie', `${ADMIN_COOKIE}=${makeAdminCookieValue()}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${ADMIN_SESSION_MS / 1000}${secure ? '; Secure' : ''}`);
}
export function clearAdminCookie(res: Response): void {
  res.append('Set-Cookie', `${ADMIN_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`);
}
