/**
 * Creates or resets the website sign-in (email and password) of an account that already exists, for example one
 * registered before sign-in was added. It uses the database in .env.
 *
 *   npm run set-login -- --list
 *   $env:LOGIN_PASSWORD = "a long password"
 *   npm run set-login -- --phone "(704) 555-0123" --email you@example.com
 *   npm run set-login -- --type restaurant --id 12 --email you@example.com
 *
 * The password is read from LOGIN_PASSWORD (not from the command line, so it stays out of shell history).
 * With a --phone the account is found by one of its authorized numbers. Existing sign-ins keep their email unless --email is given.
 */
import '../server/env';
import { config } from '../server/config';
import { connectDb, disconnectDb, getDb } from '../server/db/connection';
import { maskPhone, normalizePhone } from '../server/domain/phone';
import { hashPassword } from '../server/passwords';

const arg = (name: string) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : undefined; };
if (!config.database.url) { console.error('DATABASE_URL is not set.'); process.exit(1); }
await connectDb({ url: config.database.url, schema: config.database.schema, caCertPath: config.database.caCertPath || undefined });
try {
  const db = getDb();
  if (process.argv.includes('--list')) {
    for (const [type, table] of [['restaurant', 'rescuerelay_restaurants'], ['organization', 'rescuerelay_organizations']] as const) {
      const rows = await db.prepare(`SELECT id, name, verification_status s, email FROM ${table} WHERE COALESCE(name,'') NOT LIKE '%(demo%' ORDER BY id`).all();
      for (const r of rows) {
        const has = await db.prepare(`SELECT 1 FROM rescuerelay_users WHERE ${type}_id = ?`).get(r.id);
        console.log(`${type.padEnd(12)} id=${String(r.id).padEnd(4)} ${String(r.s).padEnd(9)} ${has ? 'has sign-in' : 'NO sign-in'}  ${r.name}`);
      }
    }
    process.exit(0);
  }
  let type = arg('type') as 'restaurant' | 'organization' | undefined, id = Number(arg('id'));
  const phone = arg('phone');
  if (phone) {
    const e164 = normalizePhone(phone);
    const row = e164 ? await db.prepare('SELECT restaurant_id, organization_id FROM rescuerelay_account_phones WHERE e164 = ?').get(e164) : undefined;
    if (!row) { console.error('No account has that phone number.'); process.exit(1); }
    type = row.restaurant_id ? 'restaurant' : 'organization'; id = row.restaurant_id ?? row.organization_id;
    console.log(`Found a ${type} for ${maskPhone(e164)}.`);
  }
  if ((type !== 'restaurant' && type !== 'organization') || !Number.isInteger(id) || id <= 0) { console.error('Give --phone "<number>", or --type restaurant|organization with --id <n>. Use --list to see accounts.'); process.exit(1); }
  const password = process.env.LOGIN_PASSWORD ?? '';
  if (password.length < 8) { console.error('Set LOGIN_PASSWORD to a password of at least 8 characters first.'); process.exit(1); }
  const acct = await db.prepare(`SELECT name, contact_name, email FROM ${type === 'restaurant' ? 'rescuerelay_restaurants' : 'rescuerelay_organizations'} WHERE id = ?`).get(id);
  if (!acct) { console.error('No such account.'); process.exit(1); }
  const hash = await hashPassword(password);
  const existing = await db.prepare(`SELECT id, email FROM rescuerelay_users WHERE ${type}_id = ?`).get(id);
  const email = (arg('email') ?? existing?.email ?? acct.email ?? '').trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { console.error('Give a valid --email.'); process.exit(1); }
  const clash = await db.prepare('SELECT id FROM rescuerelay_users WHERE lower(email) = ? AND id <> ?').get(email, existing?.id ?? 0);
  if (clash) { console.error('That email already belongs to another sign-in.'); process.exit(1); }
  if (existing) await db.prepare('UPDATE rescuerelay_users SET password_hash = ?, email = ? WHERE id = ?').run(hash, email, existing.id);
  else await db.prepare('INSERT INTO rescuerelay_users (name, email, role, restaurant_id, organization_id, created_at, password_hash) VALUES (?,?,?,?,?,?,?)')
    .run(`${acct.contact_name} \u00b7 ${acct.name}`, email, type, type === 'restaurant' ? id : null, type === 'organization' ? id : null, new Date().toISOString(), hash);
  console.log(`${existing ? 'Updated' : 'Created'} the sign-in for "${acct.name}". Sign in at /sign-in with ${email}.`);
  const status = (await db.prepare(`SELECT verification_status s FROM rescuerelay_${type === 'restaurant' ? 'restaurants' : 'organizations'} WHERE id = ?`).get(id))!.s;
  if (status !== 'verified') console.log(`Note: the account is "${status}". It can sign in only after an administrator approves it.`);
} finally {
  await disconnectDb();
}
