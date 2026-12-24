import '../env';
import { config } from '../config';
import { connectDb, disconnectDb } from './connection';
import { resetDatabase } from './reset';
import { seedDatabase } from './seed';
import { backfillAccountPhones } from '../services/accountService';

if (!config.database.url) { console.error('DATABASE_URL is not set.'); process.exit(1); }
const host = new URL(config.database.url).hostname;
const local = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(host);
await connectDb({ url: config.database.url, schema: config.database.schema, caCertPath: config.database.caCertPath || undefined });
if (process.argv.includes('--reset')) {
  if (!local && process.env.ALLOW_REMOTE_RESET !== 'true') {
    console.error(`Refusing to reset a remote database (${host}). Set ALLOW_REMOTE_RESET=true if you really mean it. Only RescueRelay tables are touched.`);
    await disconnectDb();
    process.exit(1);
  }
  await resetDatabase();
} else {
  await seedDatabase();
  await backfillAccountPhones();
}
console.log(`Database ready (${host}, schema ${config.database.schema})`);
await disconnectDb();
