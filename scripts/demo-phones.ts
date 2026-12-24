/**
 * Attach YOUR phone numbers to demo accounts so real calls are recognized, without editing source files or
 * committing numbers anywhere. Numbers are given on the command line and stored only in the database.
 *
 *   npm run demo:phones -- --restaurant "Maple Street=+17045550100" --org "Hope Food=+17045550101"
 *
 * Each value is "<part of the account name>=<phone number>". The account's authorized numbers are REPLACED by the
 * new one (a number can belong to one account only). Prints the OUTBOUND_ALLOWLIST value for the organizations.
 * Use --list to show the seeded account names.
 *
 * To fix the contact person used in the greeting:  --restaurant-contact "Maple Street=Dana"  or  --org-contact "Hope Food=Walter"
 */
import '../server/env';
import { config } from '../server/config';
import { connectDb, disconnectDb, getDb, tx } from '../server/db/connection';
import { maskPhone, normalizePhone } from '../server/domain/phone';

type Kind = 'restaurant' | 'organization';
const args = process.argv.slice(2);
const pairs: { kind: Kind; match: string; number: string }[] = [];
const contacts: { kind: Kind; match: string; name: string }[] = [];
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--restaurant' || a === '--org' || a === '--organization') {
    const v = args[++i] ?? '';
    const at = v.lastIndexOf('=');
    if (at < 1) { console.error(`Expected "name=number", got "${v}"`); process.exit(1); }
    pairs.push({ kind: a === '--restaurant' ? 'restaurant' : 'organization', match: v.slice(0, at).trim(), number: v.slice(at + 1).trim() });
  }
  if (a === '--restaurant-contact' || a === '--org-contact') {
    const v = args[++i] ?? '';
    const at = v.lastIndexOf('=');
    if (at < 1) { console.error(`Expected "name=contact person", got "${v}"`); process.exit(1); }
    contacts.push({ kind: a === '--restaurant-contact' ? 'restaurant' : 'organization', match: v.slice(0, at).trim(), name: v.slice(at + 1).trim() });
  }
}

if (!config.database.url) { console.error('DATABASE_URL is not set.'); process.exit(1); }
await connectDb({ url: config.database.url, schema: config.database.schema, caCertPath: config.database.caCertPath || undefined });
const db = getDb();

if (args.includes('--list') || (pairs.length === 0 && contacts.length === 0)) {
  for (const t of ['restaurants', 'organizations'] as const) {
    const rows = await db.prepare(`SELECT id, name FROM rescuerelay_${t} ORDER BY id`).all();
    console.log(`${t}:\n${rows.map((r) => `  ${r.id}  ${r.name}`).join('\n')}`);
  }
  if (pairs.length === 0 && contacts.length === 0) console.log('\nUsage: npm run demo:phones -- --restaurant "Maple Street=+1704..." --org "Hope Food=+1704..."');
  await disconnectDb();
  process.exit(0);
}

const allowlist: string[] = [];
try {
  await tx(async () => {
    for (const c of contacts) {
      if (!/\p{L}/u.test(c.name)) throw new Error('A contact person needs a name with letters.');
      const table = c.kind === 'restaurant' ? 'rescuerelay_restaurants' : 'rescuerelay_organizations';
      const rows = await db.prepare(`SELECT id, name FROM ${table} WHERE LOWER(name) LIKE ?`).all(`%${c.match.toLowerCase()}%`);
      if (rows.length !== 1) throw new Error(`"${c.match}" matched ${rows.length} ${c.kind} accounts. Use --list and a more specific name.`);
      await db.prepare(`UPDATE ${table} SET contact_name = ? WHERE id = ?`).run(c.name, rows[0].id);
      console.log(`${c.kind} "${rows[0].name}": contact person set to "${c.name}"`);
    }
    for (const p of pairs) {
      const e164 = normalizePhone(p.number);
      if (!e164) throw new Error(`"${p.number}" is not a valid phone number.`);
      const table = p.kind === 'restaurant' ? 'rescuerelay_restaurants' : 'rescuerelay_organizations';
      const col = p.kind === 'restaurant' ? 'restaurant_id' : 'organization_id';
      const rows = await db.prepare(`SELECT id, name FROM ${table} WHERE LOWER(name) LIKE ?`).all(`%${p.match.toLowerCase()}%`);
      if (rows.length !== 1) throw new Error(`"${p.match}" matched ${rows.length} ${p.kind} accounts. Use --list and a more specific name.`);
      const acct = rows[0];
      const taken = await db.prepare('SELECT restaurant_id, organization_id FROM rescuerelay_account_phones WHERE e164 = ?').get(e164);
      if (taken && (taken.restaurant_id ?? taken.organization_id) !== acct.id) throw new Error(`${maskPhone(e164)} already belongs to another account.`);
      await db.prepare(`DELETE FROM rescuerelay_account_phones WHERE ${col} = ?`).run(acct.id);
      await db.prepare(`INSERT INTO rescuerelay_account_phones (${col}, e164, label) VALUES (?,?,'Demo number')`).run(acct.id, e164);
      await db.prepare(`UPDATE ${table} SET phone = ? WHERE id = ?`).run(e164, acct.id);
      if (p.kind === 'organization') allowlist.push(e164);
      console.log(`${p.kind} "${acct.name}" now answers to ${maskPhone(e164)}`);
    }
  });
  if (allowlist.length) console.log(`\nTo allow real outbound calls to these organizations while testing, put this in .env:\nOUTBOUND_ALLOWLIST=${allowlist.join(',')}`);
} catch (e) {
  console.error((e as Error).message);
  process.exitCode = 1;
} finally {
  await disconnectDb();
}
