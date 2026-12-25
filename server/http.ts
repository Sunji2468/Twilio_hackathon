import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { ZodTypeAny, z } from 'zod';
import { getDb } from './db/connection';
import { AppError, forbidden } from './domain/errors';
import type { Actor, Row } from './services/types';
import type { Viewer } from './services/queries';
import { isAdminSession } from './adminAuth';
import { userIdFromRequest } from './userAuth';

export const wrap = (fn: (req: Request, res: Response) => unknown | Promise<unknown>): RequestHandler =>
  (req, res, next) => { Promise.resolve().then(() => fn(req, res)).catch(next); };

export function parse<S extends ZodTypeAny>(schema: S, data: unknown): z.infer<S> {
  const r = schema.safeParse(data);
  if (!r.success) throw new AppError(400, 'VALIDATION_ERROR', 'Request validation failed', r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })));
  return r.data;
}

export const idParam = (req: Request, name = 'id'): number => {
  const n = Number(req.params[name]);
  if (!Number.isInteger(n) || n <= 0) throw new AppError(400, 'INVALID_ID', `Invalid ${name}`);
  return n;
};

declare module 'express-serve-static-core' {
  interface Request { viewer: Viewer; actor: Actor; demoUser: Row | null }
}

/**
 * Demo user switcher: `X-Demo-User: <users.id>`. Replace with real auth before public deployment.
 * EventSource cannot send headers, so `GET /api/events?demoUser=<id>` is accepted for that one stream.
 *
 * The switcher lets anyone act as any user, including the administrator. It is on in development and tests.
 * In production (NODE_ENV=production) it is off unless DEMO_MODE=true is set explicitly; with it off every request
 * is anonymous, so only public pages work until real authentication replaces it. Read at call time for tests.
 */
export const demoUsersEnabled = () => process.env.NODE_ENV !== 'production' || process.env.DEMO_MODE === 'true';
export async function demoUser(req: Request, _res: Response, next: NextFunction) {
  try {
    const load = async (id: number) => (id ? (await getDb().prepare('SELECT * FROM rescuerelay_users WHERE id = ?').get(id) as Row | undefined) : undefined);
    let u: Row | undefined;
    if (demoUsersEnabled()) {
      const fromQuery = req.method === 'GET' && req.path === '/events' && typeof req.query.demoUser === 'string' ? req.query.demoUser : undefined;
      u = await load(Number(req.header('x-demo-user') ?? fromQuery));
    }
    // A signed-in user (cookie) works in every mode. The header above only works where the switcher is on.
    if (!u) { const sid = userIdFromRequest(req); if (sid) u = await load(sid); }
    req.demoUser = u ?? null;
    if (u) {
      req.viewer = { role: u.role, restaurantId: u.restaurant_id, organizationId: u.organization_id };
      req.actor = { role: u.role, label: u.name.split(' \u00b7 ')[1] ?? u.name, restaurantId: u.restaurant_id, organizationId: u.organization_id };
    } else if (!demoUsersEnabled() && isAdminSession(req)) {
      // Production: a valid administrator cookie (see adminAuth.ts).
      req.viewer = { role: 'admin' }; req.actor = { role: 'admin', label: 'Administrator' };
    } else {
      req.viewer = { role: 'public' }; req.actor = { role: 'system', label: 'Anonymous' };
    }
    next();
  } catch (e) { next(e); }
}

/** Baseline response headers. A Content-Security-Policy is left to deployment (Google Maps needs its own allowances). */
export function securityHeaders(_req: Request, res: Response, next: NextFunction) {
  res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY', 'Permissions-Policy': 'geolocation=(self), camera=(), microphone=()' });
  next();
}
export function requireRole(req: Request, ...roles: Array<'restaurant' | 'organization' | 'admin'>) {
  if (!roles.includes(req.viewer.role as never)) throw forbidden(`This action requires one of: ${roles.join(', ')}.`);
}

export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction) {
  if (err instanceof AppError) return res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details ?? null } });
  const e = err as { type?: string; message?: string };
  if (e?.type === 'entity.parse.failed') return res.status(400).json({ error: { code: 'INVALID_JSON', message: 'Malformed JSON body', details: null } });
  console.error(err);
  return res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Unexpected server error', details: null } });
}
