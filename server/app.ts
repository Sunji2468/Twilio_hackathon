import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { coreRouter } from './routes/core';
import { simulatorRouter } from './routes/simulator';
import { voiceRouter } from './routes/voice';
import { collectRouter } from './routes/collect';
import { trackingRouter } from './routes/tracking';
import { adminAccountsRouter, registerRouter } from './routes/accounts';
import { twilioRouter } from './routes/twilioWebhooks';
import { getDb } from './db/connection';
import { authRouter } from './routes/auth';
import { demoUser, errorHandler, securityHeaders } from './http';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.use(securityHeaders);
  // Liveness and database check for the container health check and uptime monitors. Reveals nothing else.
  app.get('/healthz', async (_req, res) => {
    try { await getDb().prepare('SELECT 1 AS ok').get(); res.json({ ok: true }); } catch { res.status(503).json({ ok: false }); }
  });
  app.use(express.json({ limit: '256kb' }));
  // Which proxy hops to trust for req.ip (used by the per-address pickup-link limiter). Behind a hosting platform's
  // proxy set TRUST_PROXY (for example `1` for one hop); with the default, every visitor would share the proxy's address.
  const trust = process.env.TRUST_PROXY ?? 'loopback';
  app.set('trust proxy', /^\d+$/.test(trust) ? Number(trust) : trust === 'true' ? true : trust === 'false' ? false : trust);
  app.use('/twilio', twilioRouter); // Twilio webhooks: signature-checked, no demo user
  app.use('/api/auth', authRouter);
  app.use('/api', demoUser);
  app.use('/api/collect', collectRouter);
  app.use('/api', trackingRouter);
  app.use('/api/voice', voiceRouter);
  app.use('/api/register', registerRouter);
  app.use('/api/admin/accounts', adminAccountsRouter);
  // Developer tooling. Disabled automatically in production unless ENABLE_SIMULATOR=true.
  if (process.env.NODE_ENV !== 'production' || process.env.ENABLE_SIMULATOR === 'true') app.use('/api/simulator', simulatorRouter);
  app.use('/api', coreRouter);
  app.use('/api', (_req, res) => res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Unknown API route', details: null } }));

  const dist = path.resolve('dist');
  if (fs.existsSync(path.join(dist, 'index.html'))) {
    app.use(express.static(dist));
    // SPA fallback for client-side routes (Express 5 does not accept a bare '*' pattern).
    app.use((req, res, next) => (req.method === 'GET' && !req.path.startsWith('/api') ? res.sendFile(path.join(dist, 'index.html')) : next()));
  }
  app.use(errorHandler);
  return app;
}
