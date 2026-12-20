import './env'; // must stay first: loads .env before config is read
import { config } from './config';
import { openDb, setDb } from './db/connection';
import { seedDatabase } from './db/seed';
import { createApp } from './app';
import { sweep } from './services/maintenance';

const db = openDb(config.databasePath);
setDb(db);
seedDatabase(db);

setInterval(() => { try { sweep(); } catch (e) { console.error('sweep failed', e); } }, 15_000);

if (process.env.NODE_ENV === 'production') {
  if (process.env.DEMO_MODE === 'true') console.warn('SECURITY WARNING: DEMO_MODE=true in production. Anyone can act as any user, including the administrator. Use only for a closed, temporary demo.');
  if (!process.env.VOICE_API_TOKEN) console.warn('Voice API disabled: VOICE_API_TOKEN is not set (all /api/voice routes return 503).');
  if (process.env.ENABLE_SIMULATOR === 'true') console.warn('SECURITY WARNING: ENABLE_SIMULATOR=true in production. /api/simulator can reset data and is unauthenticated.');
}
createApp().listen(config.port, () => {
  console.log(`RescueRelay API (simulation mode, no external services) on http://localhost:${config.port}`);
});
