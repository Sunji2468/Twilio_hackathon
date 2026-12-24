import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { ZodTypeAny, z } from 'zod';
import { getDb } from './db/connection';
import { AppError, forbidden } from './domain/errors';
import type { Actor, Row } from './services/types';
import type { Viewer } from './services/queries';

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

/** Demo user switcher: `X-Demo-User: <users.id>`. Replace with real auth before public deployment. */
export async function demoUser(req: Request, _res: Response, next: NextFunction) {
  const id = Number(req.header('x-demo-user'));
  const u = id ? (await getDb().prepare('SELECT * FROM rescuerelay_users WHERE id = ?').get(id) as Row | undefined) : undefined;
  req.demoUser = u ?? null;
  req.viewer = u ? { role: u.role, restaurantId: u.restaurant_id, organizationId: u.organization_id } : { role: 'public' };
  req.actor = u ? { role: u.role, label: u.name.split(' · ')[1] ?? u.name, restaurantId: u.restaurant_id, organizationId: u.organization_id } : { role: 'system', label: 'Anonymous' };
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
