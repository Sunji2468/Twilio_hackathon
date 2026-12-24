import './env'; // must stay first: loads .env before config is read
import { config } from './config';
import { connectDb } from './db/connection';
import { seedDatabase } from './db/seed';
import { createApp } from './app';
import { loadClock } from './services/clock';
import { sweep } from './services/maintenance';
import { backfillAccountPhones } from './services/accountService';

if (!config.database.url) {
  console.error('DATABASE_URL is not set. Copy .env.example to .env and set it (see README).');
  process.exit(1);
}
await connectDb({ url: config.database.url, schema: config.database.schema, caCertPath: config.database.caCertPath || undefined, maxConnections: config.database.maxConnections });
await seedDatabase();
await backfillAccountPhones();
await loadClock();
setInterval(() => { sweep().catch((e) => console.error('sweep failed', e)); }, 15_000);
createApp().listen(config.port, () => {
  console.log(`RescueRelay API (simulation mode, no external services) on http://localhost:${config.port}`);
});
