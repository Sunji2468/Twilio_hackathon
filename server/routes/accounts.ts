import { Router } from 'express';
import { z } from 'zod';
import { AppError, notFound } from '../domain/errors';
import { idParam, parse, requireRole, wrap } from '../http';
import { OrganizationRegistrationSchema, RestaurantRegistrationSchema } from '../schemas';
import { VERIFICATION_STATUSES } from '../../shared/domain';
import { RateLimiter } from '../services/rateLimit';
import {
  addAccountPhone, listAccountPhones, listPendingAccounts, registerOrganization, registerRestaurant, removeAccountPhone, setCoordinates, setRestaurantVerification,
  type AccountType,
} from '../services/accountService';
import { setVerification } from '../services/orgService';

/** Public registration. Accounts start as `pending` and cannot do anything until an administrator approves them. */
export const registerRouter = Router();
export const registrationLimiter = new RateLimiter(10, 60 * 60_000);
registerRouter.use((req, _res, next) => {
  if (!registrationLimiter.hit(req.ip ?? 'unknown')) return next(new AppError(429, 'RATE_LIMITED', 'Too many registrations from this address. Try again later.'));
  next();
});
const reply = (r: { id: number; type: string; verificationStatus: string; geocoded: boolean }) => ({
  id: r.id, type: r.type, verificationStatus: r.verificationStatus, geocoded: r.geocoded,
  message: 'Registration received. An administrator will review it before your phone line is activated.',
});
registerRouter.post('/restaurant', wrap(async (req, res) => res.status(201).json(reply(await registerRestaurant(parse(RestaurantRegistrationSchema, req.body))))));
registerRouter.post('/organization', wrap(async (req, res) => res.status(201).json(reply(await registerOrganization(parse(OrganizationRegistrationSchema, req.body))))));

/** Administrator tools for accounts and their authorized phone numbers. */
export const adminAccountsRouter = Router();
adminAccountsRouter.use((req, _res, next) => { try { requireRole(req, 'admin'); next(); } catch (e) { next(e); } });
const typeParam = (v: string | string[] | undefined): AccountType => {
  if (v === 'restaurant' || v === 'organization') return v;
  throw notFound('Account type');
};
adminAccountsRouter.get('/pending', wrap(async (_req, res) => res.json({ accounts: await listPendingAccounts() })));
adminAccountsRouter.post('/:type/:id/verification', wrap(async (req, res) => {
  const type = typeParam(req.params.type), id = idParam(req);
  const status = parse(z.object({ status: z.enum(VERIFICATION_STATUSES) }), req.body).status;
  if (type === 'restaurant') await setRestaurantVerification(id, status, req.actor.label);
  else await setVerification(id, status, req.actor.label);
  res.json({ id, type, verificationStatus: status });
}));
adminAccountsRouter.get('/:type/:id/phones', wrap(async (req, res) => res.json({ phones: await listAccountPhones(typeParam(req.params.type), idParam(req)) })));
adminAccountsRouter.post('/:type/:id/phones', wrap(async (req, res) => {
  const b = parse(z.object({ phone: z.string().trim().min(7).max(30), label: z.string().trim().max(60).default('') }), req.body);
  const type = typeParam(req.params.type), id = idParam(req);
  await addAccountPhone(type, id, b.phone, b.label);
  res.status(201).json({ phones: await listAccountPhones(type, id) });
}));
adminAccountsRouter.delete('/phones/:phoneId', wrap(async (req, res) => { await removeAccountPhone(idParam(req, 'phoneId')); res.json({ ok: true }); }));
adminAccountsRouter.post('/:type/:id/coordinates', wrap(async (req, res) => {
  const b = parse(z.object({ lat: z.number().min(-90).max(90), lon: z.number().min(-180).max(180) }), req.body);
  await setCoordinates(typeParam(req.params.type), idParam(req), b.lat, b.lon);
  res.json({ ok: true });
}));
