import './env'; // must stay first: loads .env before config is read
import { config, missingVoiceSettings } from './config';
import { connectDb } from './db/connection';
import { seedDatabase } from './db/seed';
import { createApp } from './app';
import { loadClock } from './services/clock';
import { sweep } from './services/maintenance';
import { backfillAccountPhones, backfillDemoPasswords, ensureSandboxAccounts } from './services/accountService';
import { cleanupSandbox } from './services/maintenance';
import { pruneLimits } from './services/voiceRate';
import { ANCHOR } from './db/seed';
import { adminSignInConfigured } from './adminAuth';
import { attachRelayServer } from './voice/twilio/RelayServer';
import { resumeOpenDonations } from './voice/agent/orchestrator';
import { setVoiceService } from './voice';
import { TwilioVoiceService } from './voice/TwilioVoiceService';

if (!config.database.url) {
  console.error('DATABASE_URL is not set. Copy .env.example to .env and set it (see README).');
  process.exit(1);
}
await connectDb({ url: config.database.url, schema: config.database.schema, caCertPath: config.database.caCertPath || undefined, maxConnections: config.database.maxConnections });
await seedDatabase();
await backfillAccountPhones();
await backfillDemoPasswords();
await ensureSandboxAccounts(ANCHOR);
await loadClock();
setInterval(() => { sweep().catch((e) => console.error('sweep failed', e)); }, 15_000);
setInterval(() => { cleanupSandbox(config.voiceAgent.sandboxRetentionHours).catch((e) => console.error('sandbox cleanup failed', e)); pruneLimits().catch((e) => console.error('rate prune failed', e)); }, 60 * 60_000);
if (process.env.NODE_ENV === 'production') {
  if (!adminSignInConfigured()) console.warn('Administrator sign-in is off: set ADMIN_PASSCODE (at least 12 characters), or no one can open the admin pages.');
  if (process.env.DEMO_MODE === 'true') console.warn('SECURITY WARNING: DEMO_MODE=true in production. Anyone can act as any user, including the administrator. Use only for a closed, temporary demo.');
  if (!process.env.VOICE_API_TOKEN) console.warn('Voice API disabled: VOICE_API_TOKEN is not set (all /api/voice routes return 503).');
  if (process.env.ENABLE_SIMULATOR === 'true') console.warn('SECURITY WARNING: ENABLE_SIMULATOR=true in production. /api/simulator can reset data and is unauthenticated.');
}
const server = createApp().listen(config.port, () => {
  const missing = missingVoiceSettings();
  console.log(`RescueRelay API on http://localhost:${config.port}`);
  console.log(missing.length ? `Voice line: off (missing ${missing.join(', ')}). The simulator still works.` : `Voice line: on. Twilio voice webhook: ${config.twilio.publicBaseUrl}/twilio/voice`);
});
attachRelayServer(server);
if (config.voiceAgent.outboundMode === 'live') {
  if (missingVoiceSettings().length) console.warn('OUTBOUND_MODE=live but Twilio is not fully configured; calls to organizations stay simulated.');
  else {
    setVoiceService(new TwilioVoiceService());
    console.log(`Outbound calls: LIVE, allowlist of ${config.voiceAgent.outboundAllowlist.length} number(s).`);
    await resumeOpenDonations();
  }
}
