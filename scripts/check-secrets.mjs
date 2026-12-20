#!/usr/bin/env node
/**
 * Fails if a tracked or staged file looks like it contains a real credential (Google, Twilio, OpenAI-style keys,
 * private keys) or if a .env file is tracked. Run before committing: `npm run check:secrets`.
 * Test fixtures with obviously fake values are allowed by the ALLOW list.
 */
import { execSync } from 'node:child_process';
import fs from 'node:fs';
const files = execSync('git ls-files -co --exclude-standard', { encoding: 'utf8' }).split('\n').filter(Boolean);
const PATTERNS = [
  ['Google API key', /AIza[0-9A-Za-z_-]{35}/g],
  ['Twilio Account SID', /\bAC[0-9a-f]{32}\b/g],
  ['Twilio API key SID', /\bSK[0-9a-f]{32}\b/g],
  ['OpenAI-style secret key', /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}/g],
  ['Private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/g],
];
const ALLOW = [/AIzaTestTest/];
const problems = [];
for (const f of files) {
  if (/(^|\/)\.env($|\.)/.test(f) && !f.endsWith('.env.example')) problems.push(`${f}: environment file must not be committed`);
  if (/node_modules|\.(png|jpe?g|glb|gif|webp|ico|db)$/.test(f) || !fs.existsSync(f)) continue;
  const text = fs.readFileSync(f, 'utf8');
  for (const [name, re] of PATTERNS) for (const m of text.matchAll(re)) if (!ALLOW.some((a) => a.test(m[0]))) problems.push(`${f}: possible ${name} (${m[0].slice(0, 8)}…)`);
}
if (problems.length) { console.error('Possible secrets found:\n  ' + problems.join('\n  ')); process.exit(1); }
console.log(`No secrets found in ${files.length} files.`);
