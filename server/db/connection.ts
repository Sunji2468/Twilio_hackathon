import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs';
import { PrismaPg } from '@prisma/adapter-pg';
import pg from 'pg';
import { PrismaClient } from '../generated/prisma/client';

/**
 * PostgreSQL access through Prisma.
 *
 * The business logic (server/services) was written against a synchronous SQL API. To migrate it with identical
 * behavior, `getDb()` returns a small executor that keeps the same `prepare(sql).get/all/run(...args)` shape but is
 * asynchronous and runs through Prisma's raw query API (`$queryRawUnsafe`) on the active connection or transaction.
 * New code (accounts, caller identification, voice) uses the typed Prisma client from `prisma()`.
 *
 * - Placeholders: `?` is rewritten to `$1, $2, ...`.
 * - Numbers: bigint and decimal results (COUNT, SUM) are returned as JS numbers.
 * - Transactions: `tx(fn)` opens a Prisma interactive transaction and makes it the active one for everything
 *   awaited inside `fn` (AsyncLocalStorage). Nested `tx()` calls join the outer transaction. Top-level write
 *   transactions are serialized with a Postgres advisory lock, which preserves the single-writer behavior the
 *   logic was designed around.
 * - Shared database: every table lives in the `rescuerelay` schema and has the `rescuerelay_` prefix. Raw SQL is written with
 *   the bare prefixed name (`rescuerelay_users`); `qualify()` turns it into `"<schema>".rescuerelay_users`, so nothing depends
 *   on connection state such as search_path (which does not survive transaction-mode poolers).
 */
export type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

type Client = Pick<PrismaClient, '$queryRawUnsafe' | '$executeRawUnsafe'>;

export interface RunResult { changes: number }
export interface Statement {
  get(...args: unknown[]): Promise<Row | undefined>;
  all(...args: unknown[]): Promise<Row[]>;
  run(...args: unknown[]): Promise<RunResult>;
  /** For INSERT statements: runs with `RETURNING id` appended and returns the new id. */
  insert(...args: unknown[]): Promise<number>;
}
export interface Executor {
  prepare(sql: string): Statement;
  /** Runs an INSERT and returns the generated `id` (appends RETURNING id). */
  insert(sql: string, ...args: unknown[]): Promise<number>;
  /** Runs one or more statements without parameters (DDL, TRUNCATE). */
  exec(sql: string): Promise<void>;
}

export interface ConnectOptions {
  url: string;
  schema?: string;
  caCertPath?: string;
  maxConnections?: number;
}

const LOCK_KEY = 727001; // arbitrary constant for the global write lock
const store = new AsyncLocalStorage<PrismaClient>();
let root: PrismaClient | null = null;
let pool: pg.Pool | null = null;
let currentSchema = 'rescuerelay';

/** Prefixes every `rescuerelay_*` table name with the active schema. */
export function qualify(sql: string, schema = currentSchema): string {
  return sql.replace(/(?<![\w".])rescuerelay_[a-z_]+\b/g, (m) => `"${schema}".${m}`);
}

/** Rewrites `?` placeholders to `$n`, skipping single-quoted string literals. */
export function toPgSql(sql: string): string {
  let out = '';
  let n = 0;
  let inStr = false;
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (ch === "'") {
      if (inStr && sql[i + 1] === "'") { out += "''"; i++; continue; }
      inStr = !inStr;
    }
    out += ch === '?' && !inStr ? `$${++n}` : ch;
  }
  return out;
}

const isLocalHost = (h: string) => ['localhost', '127.0.0.1', '::1', '[::1]'].includes(h);

function normalize(v: unknown): unknown {
  if (typeof v === 'bigint') return Number(v);
  if (v && typeof v === 'object') {
    const o = v as { toNumber?: () => number };
    if (typeof o.toNumber === 'function') return o.toNumber(); // Prisma Decimal
    if (v instanceof Date) return v.toISOString();
  }
  return v;
}
const normalizeRow = (r: Row): Row => { for (const k of Object.keys(r)) r[k] = normalize(r[k]); return r; };
const clean = (args: unknown[]) => args.map((a) => (a === undefined ? null : a));

const client = (): Client => {
  const c = store.getStore() ?? root;
  if (!c) throw new Error('Database not connected. Call connectDb() first.');
  return c;
};

const executor: Executor = {
  prepare(sql: string): Statement {
    const text = toPgSql(qualify(sql));
    return {
      get: async (...args) => {
        const rows = (await client().$queryRawUnsafe(text, ...clean(args))) as Row[];
        return rows[0] ? normalizeRow(rows[0]) : undefined;
      },
      all: async (...args) => ((await client().$queryRawUnsafe(text, ...clean(args))) as Row[]).map(normalizeRow),
      run: async (...args) => ({ changes: Number(await client().$executeRawUnsafe(text, ...clean(args))) }),
      insert: async (...args) => {
        const rows = (await client().$queryRawUnsafe(`${text} RETURNING id`, ...clean(args))) as Row[];
        return Number(rows[0].id);
      },
    };
  },
  async insert(sql: string, ...args: unknown[]): Promise<number> {
    return executor.prepare(sql).insert(...args);
  },
  async exec(sql: string): Promise<void> {
    await client().$executeRawUnsafe(qualify(sql));
  },
};

export function buildPool(opts: ConnectOptions): pg.Pool {
  const u = new URL(opts.url);
  const schema = opts.schema ?? u.searchParams.get('schema') ?? 'rescuerelay';
  for (const k of ['schema', 'pgbouncer', 'sslmode', 'connection_limit']) u.searchParams.delete(k);
  let ssl: pg.PoolConfig['ssl'];
  if (isLocalHost(u.hostname)) ssl = undefined;
  else if (opts.caCertPath) ssl = { ca: fs.readFileSync(opts.caCertPath, 'utf8'), rejectUnauthorized: true };
  else {
    ssl = { rejectUnauthorized: false };
    console.warn('DATABASE_CA_CERT_PATH is not set: the database connection is encrypted but the server certificate is not verified.');
  }
  if (!/^[a-z_][a-z0-9_]*$/i.test(schema)) throw new Error(`Invalid schema name "${schema}"`);
  return new pg.Pool({ connectionString: u.toString(), ssl, max: opts.maxConnections ?? 10 });
}

/** Connects Prisma. Safe to call once at startup (and once per test file). */
export async function connectDb(opts: ConnectOptions): Promise<PrismaClient> {
  if (root) await disconnectDb();
  currentSchema = opts.schema ?? new URL(opts.url).searchParams.get('schema') ?? 'rescuerelay';
  pool = buildPool(opts);
  root = new PrismaClient({ adapter: new PrismaPg(pool, { schema: opts.schema ?? new URL(opts.url).searchParams.get('schema') ?? 'rescuerelay' }) });
  await root.$connect();
  return root;
}

export async function disconnectDb(): Promise<void> {
  const r = root;
  root = null;
  pool = null;
  if (r) await r.$disconnect();
}

/** Typed Prisma client (inside `tx()` it is the transaction client). */
export function prisma(): PrismaClient {
  const c = store.getStore() ?? root;
  if (!c) throw new Error('Database not connected. Call connectDb() first.');
  return c;
}

/** Raw SQL executor with the legacy `prepare(...).get/all/run` shape. */
export function getDb(): Executor {
  return executor;
}

/**
 * Runs fn in a transaction. Nested calls join the outer transaction. Top-level transactions take a global
 * advisory lock so writers serialize, as they did under SQLite's IMMEDIATE transactions.
 */
export async function tx<T>(fn: () => Promise<T>): Promise<T> {
  if (store.getStore()) return fn();
  if (!root) throw new Error('Database not connected. Call connectDb() first.');
  return root.$transaction(async (t) => {
    await t.$executeRawUnsafe(`SELECT pg_advisory_xact_lock(${LOCK_KEY}, hashtext('${currentSchema}'))`);
    return store.run(t as unknown as PrismaClient, fn);
  }, { timeout: 20_000, maxWait: 15_000 });
}

export function inTransaction(): boolean {
  return !!store.getStore();
}
