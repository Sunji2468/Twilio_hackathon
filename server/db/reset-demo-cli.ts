import '../env';
import { config } from '../config';
import { connectDb, disconnectDb } from './connection';
import { resetDemoRecords } from './resetDemo';
/**
 * npm run demo:reset -- --dry-run   reports what would be removed
 * npm run demo:reset -- --yes       removes demo-created records from DATABASE_URL
 * Keeps restaurants, organizations, users, seeded history and all non-simulated records.
 * A remote database needs ALLOW_REMOTE_RESET=true as well, as with `npm run seed -- --reset`.
 */
if (!config.database.url) { console.error('DATABASE_URL is not set.'); process.exit(1); }
const host = new URL(config.database.url).hostname;
const local = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(host);
const dryRun = !process.argv.includes('--yes');
if (!dryRun && !local && process.env.ALLOW_REMOTE_RESET !== 'true') {
  console.error(`Refusing to change a remote database (${host}). Set ALLOW_REMOTE_RESET=true if you really mean it.`);
  process.exit(1);
}
await connectDb({ url: config.database.url, schema: config.database.schema, caCertPath: config.database.caCertPath || undefined });
const removed = await resetDemoRecords({ dryRun });
console.log(`${dryRun ? 'Dry run (nothing changed). Would remove' : 'Removed'} from ${host} (schema ${config.database.schema}):`, removed);
if (dryRun) console.log('Run again with --yes to remove them.');
await disconnectDb();
