import '../env';
import { config } from '../config';
import { openDb } from './connection';
import { resetDemoRecords } from './resetDemo';
/**
 * npm run demo:reset -- --dry-run   reports what would be removed
 * npm run demo:reset -- --yes       removes demo-created records from DATABASE_PATH (stop the server first)
 * Keeps restaurants, organizations, users, seeded history and all non-simulated records.
 */
const dryRun = !process.argv.includes('--yes');
const db = openDb(config.databasePath);
const removed = resetDemoRecords(db, { dryRun });
console.log(`${dryRun ? 'Dry run (nothing changed). Would remove' : 'Removed'} from ${config.databasePath}:`, removed);
if (dryRun) console.log('Run again with --yes to remove them.');
