import fs from 'node:fs';
/**
 * Loads `.env` (git-ignored) into process.env when present, before config is read. Variables already set in the
 * environment win. Uses Node's built-in loader; there is no dotenv dependency.
 */
if (fs.existsSync('.env')) {
  const before = { ...process.env };
  process.loadEnvFile('.env');
  for (const [k, v] of Object.entries(before)) process.env[k] = v;
}
