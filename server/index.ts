import './env'; // must stay first: loads .env before config is read
import { config, missingVoiceSettings } from './config';
import { connectDb } from './db/connection';
import { seedDatabase } from './db/seed';
import { createApp } from './app';
import { loadClock } from './services/clock';
import { sweep } from './services/maintenance';
import { backfillAccountPhones, ensureSandboxAccounts } from './services/accountService';
import { cleanupSandbox } from './services/maintenance';
import { ANCHOR } from './db/seed';
import { attachRelayServer } from './voice/twilio/RelayServer';

if (!config.database.url) {
  console.error('DATABASE_URL is not set. Copy .env.example to .env and set it (see README).');
  process.exit(1);
}
await connectDb({ url: config.database.url, schema: config.database.schema, caCertPath: config.database.caCertPath || undefined, maxConnections: config.database.maxConnections });
await seedDatabase();
await backfillAccountPhones();
await ensureSandboxAccounts(ANCHOR);
await loadClock();
setInterval(() => { sweep().catch((e) => console.error('sweep failed', e)); }, 15_000);
setInterval(() => { cleanupSandbox(config.voiceAgent.sandboxRetentionHours).catch((e) => console.error('sandbox cleanup failed', e)); }, 60 * 60_000);
const server = createApp().listen(config.port, () => {
  const missing = missingVoiceSettings();
  console.log(`RescueRelay API on http://localhost:${config.port}`);
  console.log(missing.length ? `Voice line: off (missing ${missing.join(', ')}). The simulator still works.` : `Voice line: on. Twilio voice webhook: ${config.twilio.publicBaseUrl}/twilio/voice`);
});
attachRelayServer(server);
