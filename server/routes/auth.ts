import { Router } from 'express';
import { z } from 'zod';
import { getDb } from '../db/connection';
import { AppError } from '../domain/errors';
import { hitLimit } from '../services/voiceRate';
import { adminSignInConfigured, clearAdminCookie, isAdminSession, passcodeMatches, setAdminCookie } from '../adminAuth';
import { parse, wrap } from '../http';
import { verifyPassword } from '../passwords';
import { clearUserCookie, setUserCookie, userIdFromRequest, userSessionConfigured } from '../userAuth';

/**
 * Sign-in. Two kinds:
 * - Restaurants and organizations: email and password, only once an administrator has approved the account.
 * - The administrator: one shared passcode (ADMIN_PASSCODE).
 * Wrong guesses are limited per address and per email, so passwords cannot be guessed by trying.
 */
export const authRouter = Router();

const Login = z.object({ email: z.string().trim().toLowerCase().email().max(120), password: z.string().min(1).max(200) });

authRouter.get('/me', wrap(async (req, res) => {
  const uid = userIdFromRequest(req);
  const me = uid ? await getDb().prepare('SELECT id, name, role FROM rescuerelay_users WHERE id = ?').get(uid) : undefined;
  res.json({ signedIn: !!me || isAdminSession(req), admin: isAdminSession(req), user: me ? { id: me.id, name: me.name, role: me.role } : null, configured: adminSignInConfigured() });
}));

authRouter.post('/login', wrap(async (req, res) => {
  const ip = req.ip ?? 'unknown';
  const wrong = new AppError(401, 'WRONG_CREDENTIALS', 'That email and password do not match an account.');
  // Administrator passcode form (kept for the admin sign-in page).
  if (typeof req.body?.passcode === 'string') {
    if (!adminSignInConfigured()) throw new AppError(503, 'ADMIN_SIGN_IN_OFF', 'Administrator sign-in is not set up on this server.');
    if (!(await hitLimit(`admin:login:${ip}`, 8, 15 * 60_000))) throw new AppError(429, 'TOO_MANY_ATTEMPTS', 'Too many attempts. Try again in a few minutes.');
    if (!passcodeMatches(req.body.passcode)) throw new AppError(401, 'WRONG_PASSCODE', 'That passcode is not correct.');
    setAdminCookie(req, res);
    return void res.json({ admin: true });
  }
  if (!userSessionConfigured()) throw new AppError(503, 'SIGN_IN_OFF', 'Sign-in is not set up on this server.');
  const { email, password } = parse(Login, req.body);
  if (!(await hitLimit(`login:ip:${ip}`, 20, 15 * 60_000)) || !(await hitLimit(`login:email:${email}`, 6, 15 * 60_000))) throw new AppError(429, 'TOO_MANY_ATTEMPTS', 'Too many attempts. Try again in a few minutes.');
  const db = getDb();
  const u = await db.prepare('SELECT id, name, role, restaurant_id, organization_id, password_hash FROM rescuerelay_users WHERE lower(email) = ?').get(email);
  const ok = await verifyPassword(password, u?.password_hash);
  if (!u || !ok || u.role === 'admin') throw wrong; // the administrator signs in with the passcode, not here
  const acct = u.role === 'restaurant'
    ? await db.prepare('SELECT verification_status s FROM rescuerelay_restaurants WHERE id = ?').get(u.restaurant_id)
    : await db.prepare('SELECT verification_status s FROM rescuerelay_organizations WHERE id = ?').get(u.organization_id);
  if (acct?.s === 'pending') throw new AppError(403, 'ACCOUNT_PENDING', 'Your account is waiting for approval. You can sign in once an administrator has approved it.');
  if (acct?.s !== 'verified') throw new AppError(403, 'ACCOUNT_NOT_APPROVED', 'This account was not approved. Please contact the RescueRelay team.');
  setUserCookie(req, res, u.id);
  res.json({ user: { id: u.id, name: u.name, role: u.role } });
}));

authRouter.post('/logout', wrap((_req, res) => { clearAdminCookie(res); clearUserCookie(res); res.json({ admin: false, signedIn: false }); }));
