/**
 * Shows how the system would treat a call from a phone number (the same lookup the voice line uses).
 *   npm run whois -- "(704) 555-0123"
 * Prints the account type and name, or "unknown". Phone numbers are never printed in full.
 */
import '../server/env';
import { config } from '../server/config';
import { connectDb, disconnectDb } from '../server/db/connection';
import { maskPhone, normalizePhone } from '../server/domain/phone';
import { identifyCaller } from '../server/services/accountService';

const input = process.argv.slice(2).join(' ').trim();
if (!input) { console.error('Usage: npm run whois -- "<phone number>"'); process.exit(1); }
if (!config.database.url) { console.error('DATABASE_URL is not set.'); process.exit(1); }
await connectDb({ url: config.database.url, schema: config.database.schema, caCertPath: config.database.caCertPath || undefined });
try {
  const e164 = normalizePhone(input);
  if (!e164) { console.log('That is not a valid phone number.'); } else {
    const c = await identifyCaller(e164);
    console.log(`Number ${maskPhone(e164)}:`);
    if (c.kind === 'restaurant') console.log(`  restaurant "${c.name}" (approved). The agent would take a donation.`);
    else if (c.kind === 'organization') console.log(`  organization "${c.name}" (approved). The agent would offer nearby food.`);
    else if (c.kind === 'unapproved') console.log(`  ${c.accountType} "${c.name}" is ${c.status}. The agent would say the account is not approved yet.`);
    else console.log('  unknown. In demo mode the agent asks whether the caller is a restaurant or an organization.');
  }
} finally {
  await disconnectDb();
}
