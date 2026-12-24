import { Router } from 'express';
import { AppError } from '../domain/errors';
import { hitLimit } from '../services/voiceRate';
import { adminSignInConfigured, clearAdminCookie, isAdminSession, passcodeMatches, setAdminCookie } from '../adminAuth';
import { wrap } from '../http';

/** Administrator sign-in. Wrong passcodes are limited per address, so the passcode cannot be guessed by trying. */
export const authRouter = Router();

authRouter.get('/me', wrap((req, res) => { res.json({ admin: isAdminSession(req), configured: adminSignInConfigured() }); }));

authRouter.post('/login', wrap(async (req, res) => {
  if (!adminSignInConfigured()) throw new AppError(503, 'ADMIN_SIGN_IN_OFF', 'Administrator sign-in is not set up on this server.');
  const ip = req.ip ?? 'unknown';
  if (!(await hitLimit(`admin:login:${ip}`, 8, 15 * 60_000))) throw new AppError(429, 'TOO_MANY_ATTEMPTS', 'Too many attempts. Try again in a few minutes.');
  if (!passcodeMatches(req.body?.passcode)) throw new AppError(401, 'WRONG_PASSCODE', 'That passcode is not correct.');
  setAdminCookie(req, res);
  res.json({ admin: true });
}));

authRouter.post('/logout', wrap((_req, res) => { clearAdminCookie(res); res.json({ admin: false }); }));
