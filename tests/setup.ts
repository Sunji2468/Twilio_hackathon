import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll } from 'vitest';
import { connectDb, disconnectDb } from '../server/db/connection';
import { config } from '../server/config';
import { setSessionDeps } from '../server/voice/agent/deps';
import { loadFlow } from '../server/voice/agent/flows';
import { UnavailableLlm } from '../server/voice/agent/llm';

/**
 * Per test file: create a private schema in the LOCAL test database, apply the Prisma migrations to it, connect
 * the app to it, and drop it afterwards. Refuses to run against anything that is not localhost.
 */
if (fs.existsSync('.env')) process.loadEnvFile('.env');
const base = process.env.TEST_DATABASE_URL;
if (!base) throw new Error('TEST_DATABASE_URL is not set. Create the local test database (see README) and add it to .env.');
const host = new URL(base).hostname;
if (!['localhost', '127.0.0.1', '::1', '[::1]'].includes(host)) throw new Error(`Refusing to run tests: TEST_DATABASE_URL host "${host}" is not localhost.`);

// Tests must never call OpenAI or Twilio, whatever is in .env.
config.openai.apiKey = '';
config.twilio.accountSid = ''; config.twilio.authToken = ''; config.twilio.phoneNumber = ''; config.twilio.publicBaseUrl = '';
setSessionDeps({ llm: new UnavailableLlm(), loadFlow });

const schema = `t_${process.pid}_${crypto.randomBytes(3).toString('hex')}`;
const migrationsDir = path.resolve('prisma/migrations');

function plainUrl(): string {
  const u = new URL(base!);
  u.searchParams.delete('schema');
  return u.toString();
}

beforeAll(async () => {
  const client = new pg.Client({ connectionString: plainUrl() });
  await client.connect();
  try {
    await client.query(`CREATE SCHEMA "${schema}"`);
    await client.query(`SET search_path TO "${schema}"`);
    const dirs = fs.readdirSync(migrationsDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
    for (const d of dirs) await client.query(fs.readFileSync(path.join(migrationsDir, d, 'migration.sql'), 'utf8'));
  } finally {
    await client.end();
  }
  await connectDb({ url: plainUrl(), schema, maxConnections: 5 });
});

afterAll(async () => {
  await disconnectDb();
  const client = new pg.Client({ connectionString: plainUrl() });
  await client.connect();
  try { await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); } finally { await client.end(); }
});
