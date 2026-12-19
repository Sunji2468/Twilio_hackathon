import fs from 'node:fs';
import { config } from '../config';
import { openDb } from './connection';
import { seedDatabase } from './seed';

if (process.argv.includes('--reset')) {
  for (const s of ['', '-wal', '-shm']) fs.rmSync(config.databasePath + s, { force: true });
}
const db = openDb(config.databasePath);
seedDatabase(db);
console.log(`Database ready at ${config.databasePath}`);
