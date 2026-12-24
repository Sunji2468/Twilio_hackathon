#!/usr/bin/env node
/**
 * Guarded wrapper around the Prisma CLI. The database is shared with other projects, so:
 *
 *   node scripts/prisma-safe.mjs local  <prisma args>   authoring/testing: TEST_DATABASE_URL, must be localhost.
 *                                                        Allows migrate dev / reset / deploy / status.
 *   node scripts/prisma-safe.mjs hosted <prisma args>   DIRECT_URL (or DATABASE_URL): ONLY `migrate deploy`
 *                                                        and `migrate status`, and the URL must contain schema=rescuerelay.
 *
 * Every target must name the `rescuerelay` schema, so nothing is ever written to `public`.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';

if (fs.existsSync('.env')) process.loadEnvFile('.env');

const [target, ...args] = process.argv.slice(2);
const die = (msg) => { console.error(`prisma-safe: ${msg}`); process.exit(1); };
const hostOf = (u) => { try { return new URL(u).hostname; } catch { return null; } };
const isLocal = (h) => h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]';
const withSchema = (u) => { const x = new URL(u); if (!x.searchParams.has('schema')) x.searchParams.set('schema', 'rescuerelay'); return x; };

if (!['local', 'hosted'].includes(target) || args.length === 0) die('usage: prisma-safe.mjs <local|hosted> <prisma args...>');
const sub = args.slice(0, 2).join(' ');

let raw;
if (target === 'local') {
  raw = process.env.TEST_DATABASE_URL;
  if (!raw) die('TEST_DATABASE_URL is not set.');
  if (!isLocal(hostOf(raw))) die(`refusing: TEST_DATABASE_URL host "${hostOf(raw)}" is not localhost.`);
  if (!['migrate dev', 'migrate reset', 'migrate deploy', 'migrate status', 'migrate diff'].includes(sub)) die(`"${sub}" is not allowed on the local target.`);
} else {
  raw = process.env.DIRECT_URL || process.env.DATABASE_URL;
  if (!raw) die('DIRECT_URL / DATABASE_URL is not set.');
  if (!['migrate deploy', 'migrate status'].includes(sub)) die(`only "migrate deploy" and "migrate status" are allowed on a hosted database (got "${sub}").`);
}

const url = withSchema(raw);
if (url.searchParams.get('schema') !== 'rescuerelay') die(`refusing: schema must be "rescuerelay", got "${url.searchParams.get('schema')}".`);
url.searchParams.delete('pgbouncer'); // the CLI needs a session connection, not a transaction pooler

const bin = process.platform === 'win32' ? 'npx.cmd' : 'npx';
const r = spawnSync(bin, ['prisma', ...args], { stdio: 'inherit', shell: process.platform === 'win32', env: { ...process.env, PRISMA_CLI_URL: url.toString() } });
process.exit(r.status ?? 1);
