#!/usr/bin/env node
/**
 * npm run bench: runs RescueBench (tests/rescuebench.test.ts) against a throwaway schema in the local test database
 * and writes docs/rescuebench/results.json and docs/rescuebench/RESULTS.md. Needs TEST_DATABASE_URL (see README).
 * Results are synthetic and describe software behavior on fictional data, not real-world food rescue impact.
 */
import { spawnSync } from 'node:child_process';
const r = spawnSync('npx', ['vitest', 'run', 'tests/rescuebench.test.ts'], { stdio: 'inherit', shell: process.platform === 'win32', env: { ...process.env, RESCUEBENCH_REPORT: '1' } });
if (r.status === 0) console.log('\nRescueBench report: docs/rescuebench/RESULTS.md');
process.exit(r.status ?? 1);
