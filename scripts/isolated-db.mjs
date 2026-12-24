#!/usr/bin/env node
/**
 * Throwaway LOCAL database for browser audits and demo runs, so they never touch your development data.
 *
 *   node scripts/isolated-db.mjs create rescuerelay_verify   creates the database, applies prisma/migrations, prints DATABASE_URL
 *   node scripts/isolated-db.mjs drop rescuerelay_verify     drops it
 *
 * The server connection is taken from TEST_DATABASE_URL (or DATABASE_URL) in .env and must be on localhost.
 * Then run a server against it, for example:
 *   DATABASE_URL=<printed url> PORT=3079 npx tsx server/index.ts
 */
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
if (fs.existsSync('.env')) { const before = { ...process.env }; process.loadEnvFile('.env'); Object.assign(process.env, before); }
const [cmd, name] = process.argv.slice(2);
if (!['create', 'drop'].includes(cmd) || !/^rescuerelay_[a-z0-9_]+$/.test(name ?? '')) {
  console.error('Usage: node scripts/isolated-db.mjs create|drop rescuerelay_<name>'); process.exit(2);
}
const base = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
if (!base) { console.error('Set TEST_DATABASE_URL or DATABASE_URL in .env.'); process.exit(1); }
const u = new URL(base);
if (!['localhost', '127.0.0.1', '::1', '[::1]'].includes(u.hostname)) { console.error(`Refusing: ${u.hostname} is not localhost.`); process.exit(1); }
u.searchParams.delete('schema');
const admin = new URL(u); admin.pathname = '/postgres';
const target = new URL(u); target.pathname = `/${name}`;
const c = new pg.Client({ connectionString: admin.toString() });
await c.connect();
try {
  if (cmd === 'drop') { await c.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`); console.log(`Dropped ${name}.`); process.exit(0); }
  await c.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  await c.query(`CREATE DATABASE "${name}"`);
} finally { await c.end(); }
const t = new pg.Client({ connectionString: target.toString() });
await t.connect();
try {
  await t.query('CREATE SCHEMA IF NOT EXISTS rescuerelay');
  await t.query('SET search_path TO rescuerelay');
  const dir = path.resolve('prisma/migrations');
  for (const d of fs.readdirSync(dir, { withFileTypes: true }).filter((x) => x.isDirectory()).map((x) => x.name).sort())
    await t.query(fs.readFileSync(path.join(dir, d, 'migration.sql'), 'utf8'));
} finally { await t.end(); }
target.searchParams.set('schema', 'rescuerelay');
console.log(target.toString());
