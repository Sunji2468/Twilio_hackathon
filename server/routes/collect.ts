import { Router, type Request } from 'express';
import { z } from 'zod';
import { config } from '../config';
import { AppError } from '../domain/errors';
import { parse, wrap } from '../http';
import { RateLimiter } from '../services/rateLimit';
import * as tracking from '../services/trackingService';

/**
 * Collector API, authorised only by the pickup link's bearer token (Authorization: Bearer rrp_…).
 * Unknown tokens are counted per client address so link tokens cannot be guessed (HTTP 429 after the limit).
 */
export const collectRouter = Router();
export const authFailures = new RateLimiter(config.tracking.authFailureLimit.max, config.tracking.authFailureLimit.windowMs, () => tracking.trackingClock.now());
const perToken = new RateLimiter(config.tracking.requestsPerMinute, 60_000, () => tracking.trackingClock.now());
export const resetCollectLimits = () => { authFailures.reset(); perToken.reset(); };

collectRouter.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

async function ctx(req: Request): Promise<tracking.CollectorContext> {
  const ip = req.ip ?? 'unknown';
  if (authFailures.blocked(ip)) throw new AppError(429, 'TOO_MANY_ATTEMPTS', 'Too many invalid pickup links from this address. Try again later.');
  const header = req.header('authorization') ?? '';
  const token = /^Bearer\s+(\S+)$/i.exec(header)?.[1];
  try {
    const c = await tracking.authenticateCollector(token);
    if (!perToken.hit(String(c.session.id))) throw new AppError(429, 'RATE_LIMITED', 'Too many requests for this pickup link.');
    return c;
  } catch (err) {
    if (err instanceof AppError && err.status === 401) authFailures.hit(ip);
    throw err;
  }
}

collectRouter.get('/session', wrap(async (req, res) => res.json(await tracking.collectorView(await ctx(req)))));
collectRouter.post('/start', wrap(async (req, res) => {
  const c = await ctx(req);
  const body = z.object({ consent: z.boolean() }).safeParse(req.body);
  await tracking.startTracking(c, body.success ? body.data.consent : undefined);
  res.json(await tracking.collectorView(await tracking.authenticateCollector(/^Bearer\s+(\S+)$/i.exec(req.header('authorization') ?? '')?.[1])));
}));
const Position = z.object({
  lat: z.number(), lon: z.number(), accuracy: z.number(), heading: z.number().nullable().optional(), speed: z.number().nullable().optional(), timestamp: z.number(),
}).strict();
collectRouter.post('/positions', wrap(async (req, res) => res.status(202).json(await tracking.submitPosition(await ctx(req), parse(Position, req.body)))));
collectRouter.post('/gps-state', wrap(async (req, res) => { await tracking.reportGpsState(await ctx(req), parse(z.object({ state: z.string() }), req.body).state); res.json({ ok: true }); }));
for (const action of ['pause', 'resume', 'stop'] as const) {
  collectRouter.post(`/${action}`, wrap(async (req, res) => { await tracking.setSharing(await ctx(req), action); res.json({ ok: true, status: action === 'resume' ? 'active' : action === 'pause' ? 'paused' : 'stopped' }); }));
}
collectRouter.post('/arrived', wrap(async (req, res) => res.json({ status: (await tracking.collectorStatus(await ctx(req), 'arrived')).status })));
collectRouter.post('/collected', wrap(async (req, res) => res.json({ status: (await tracking.collectorStatus(await ctx(req), 'food_collected')).status })));
collectRouter.post('/delay', wrap(async (req, res) => {
  const b = parse(z.object({ minutes: z.number().int(), note: z.string().max(200).optional() }), req.body);
  res.json({ statedEta: await tracking.reportDelay(await ctx(req), b.minutes, b.note) });
}));
collectRouter.post('/cancel', wrap(async (req, res) => {
  await tracking.collectorCancel(await ctx(req), parse(z.object({ reason: z.string().trim().min(1).max(300) }), req.body).reason);
  res.json({ ok: true });
}));
