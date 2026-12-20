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

createApp().listen(config.port, () => {
  console.log(`RescueRelay API (simulation mode, no external services) on http://localhost:${config.port}`);
});
