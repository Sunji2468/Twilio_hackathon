export const config = {
  port: Number(process.env.PORT ?? 3001),
  /** PostgreSQL. DATABASE_URL may be a pooler; the schema is always rescuerelay (shared database, see prisma/schema.prisma). */
  database: {
    url: process.env.DATABASE_URL ?? '',
    schema: 'rescuerelay',
    caCertPath: process.env.DATABASE_CA_CERT_PATH ?? '',
    maxConnections: Number(process.env.DATABASE_MAX_CONNECTIONS ?? 10),
  },
  timezone: process.env.APP_TIMEZONE ?? 'America/New_York',
  voiceApiToken: process.env.VOICE_API_TOKEN ?? '',
  matching: {
    /** Search radii (miles) tried in order when no eligible organization is found. */
    radiiMiles: [5, 10, 15] as number[],
    /** Illustrative weights. They must sum to 1. They are applied only after mandatory eligibility checks. */
    weights: { distance: 0.25, deadline: 0.3, capacity: 0.2, availability: 0.15, need: 0.1 },
    /** Planning assumption only, used to estimate arrival. It is NOT a driving-time guarantee. */
    assumedAverageSpeedMph: 25,
    requireVerifiedOrganizations: true,
    requireCallConsent: true,
  },
  reservationTtlMinutes: 30,
  /** Live pickup tracking. Times here are real wall-clock time (GPS is real-world), not the demo clock. */
  tracking: {
    /** How often the collector's browser sends its latest position. */
    sendIntervalMs: Number(process.env.TRACKING_SEND_INTERVAL_MS ?? 5000),
    /** Server rejects positions arriving faster than this per session (HTTP 429). */
    minServerIntervalMs: Number(process.env.TRACKING_MIN_INTERVAL_MS ?? 2000),
    /** A live position older than this is reported as stale. */
    staleAfterMs: Number(process.env.TRACKING_STALE_AFTER_MS ?? 45_000),
    /** Pickup links expire after this many minutes even if the pickup is still open. */
    linkTtlMinutes: Number(process.env.TRACKING_LINK_TTL_MINUTES ?? 720),
    /** Only the most recent N positions are kept per session (short trail, not a history). */
    maxTrailPoints: Number(process.env.TRACKING_MAX_TRAIL_POINTS ?? 30),
    /** Positions are deleted this many minutes after a session ends. */
    retentionMinutesAfterClose: Number(process.env.TRACKING_RETENTION_MINUTES ?? 60),
    /** Readings with worse accuracy than this are rejected as unusable. */
    maxAccuracyMeters: 2000,
    /** Device timestamps may be at most this far in the future, or this old. */
    maxClockSkewMs: 120_000,
    maxReadingAgeMs: 10 * 60_000,
    /** Failed token attempts allowed per client address per window before HTTP 429. */
    authFailureLimit: { max: 20, windowMs: 5 * 60_000 },
    /** Requests allowed per token per minute. */
    requestsPerMinute: 120,
    streamTicketTtlMs: 60_000,
  },
  /**
   * Driving routes and route-based ETA for live pickups.
   * ROUTING_PROVIDER: `google` (Routes API, needs GOOGLE_ROUTES_API_KEY), `mock` (offline, labeled simulated) or `none`.
   * Default: `google` when a key is set, otherwise `mock`. The key is server-side only and never sent to browsers.
   */
  routing: {
    provider: (process.env.ROUTING_PROVIDER ?? '').trim().toLowerCase(),
    googleApiKey: (process.env.GOOGLE_ROUTES_API_KEY ?? '').trim(),
    timeoutMs: Number(process.env.ROUTING_TIMEOUT_MS ?? 8000),
    deviationMeters: Number(process.env.ROUTING_DEVIATION_METERS ?? 75),
    offRouteReadings: Number(process.env.ROUTING_OFF_ROUTE_READINGS ?? 2),
    minRecalcIntervalMs: Number(process.env.ROUTING_MIN_RECALC_INTERVAL_MS ?? 30_000),
    maxRecalcsPerSession: Number(process.env.ROUTING_MAX_RECALCS_PER_PICKUP ?? 10),
    maxRequestsPerMinute: Number(process.env.ROUTING_MAX_REQUESTS_PER_MINUTE ?? 60),
    maxAccuracyForDeviationM: 100,
  },
  /** Twilio voice. All four are needed for the real phone line; without them the app runs as a simulation. */
  twilio: {
    accountSid: (process.env.TWILIO_ACCOUNT_SID ?? '').trim(),
    authToken: (process.env.TWILIO_AUTH_TOKEN ?? '').trim(),
    phoneNumber: (process.env.TWILIO_PHONE_NUMBER ?? '').trim(),
    /** Public https URL of this server (tunnel or production domain). Used for TwiML URLs and signature validation. */
    publicBaseUrl: (process.env.PUBLIC_BASE_URL ?? '').trim().replace(/\/+$/, ''),
  },
  openai: {
    apiKey: (process.env.OPENAI_API_KEY ?? '').trim(),
    model: (process.env.OPENAI_MODEL ?? 'gpt-4.1-mini').trim(),
  },
  voiceAgent: {
    /** simulated: organizations answer from seeded behavior. live: real calls, only to OUTBOUND_ALLOWLIST numbers. */
    outboundMode: process.env.OUTBOUND_MODE === 'live' ? ('live' as const) : ('simulated' as const),
    outboundAllowlist: (process.env.OUTBOUND_ALLOWLIST ?? '').split(',').map((s) => s.trim()).filter(Boolean),
    /** Unregistered callers (judges) get a sandbox account instead of a refusal. */
    demoPublicMode: process.env.DEMO_PUBLIC_MODE === 'true',
    maxCallSeconds: Number(process.env.VOICE_MAX_CALL_SECONDS ?? 360),
    maxTurns: Number(process.env.VOICE_MAX_TURNS ?? 40),
    maxToolRounds: 4,
    silenceSeconds: Number(process.env.VOICE_SILENCE_SECONDS ?? 8),
    silenceGraceSeconds: 6,
    /** Rough text-to-speech speed, used to time silence prompts and the end of a call. */
    speakingCharsPerSecond: 14,
    /** A tool slower than this makes the agent say "One moment." */
    fillerMs: 1500,
    /** Pause between simulated organization calls, so a restaurant on the phone hears updates one at a time. */
    /** Wait before speaking a donation update, so updates that arrive together are told together. */
    noteDelayMs: 1200,
    simulationStepMs: Number(process.env.VOICE_SIMULATION_STEP_MS ?? 3500),
    /** Extra wait after the last words before the call is ended. */
    hangupGraceMs: 1200,
    /** After a goodbye with no hang-up call, how long to wait for the caller before ending the call. */
    farewellMs: 3000,
    /** Demo (sandbox) donations and calls are deleted after this many hours. */
    sandboxRetentionHours: Number(process.env.SANDBOX_RETENTION_HOURS ?? 24),
    inboundPerCallerPerHour: Number(process.env.VOICE_CALLS_PER_CALLER_HOUR ?? 5),
    outboundPerDay: Number(process.env.VOICE_OUTBOUND_PER_DAY ?? 30),
    inboundPerDay: Number(process.env.VOICE_CALLS_PER_DAY ?? 100),
    /** Conversation Relay speech settings. Empty means Twilio's default. */
    language: process.env.VOICE_LANGUAGE ?? 'en-US',
    ttsProvider: process.env.VOICE_TTS_PROVIDER ?? '',
    voice: process.env.VOICE_TTS_VOICE ?? '',
    transcriptionProvider: process.env.VOICE_STT_PROVIDER ?? '',
    speechModel: process.env.VOICE_STT_MODEL ?? '',
  },
  /** Fictional placeholder; shown on the public landing page only. */
  placeholderPhoneNumber: '(704) 555-0142',
};

export type AppConfig = typeof config;

/** Names of the settings the real phone line still needs (never their values). */
export function missingVoiceSettings(): string[] {
  const miss: string[] = [];
  if (!config.twilio.accountSid) miss.push('TWILIO_ACCOUNT_SID');
  if (!config.twilio.authToken) miss.push('TWILIO_AUTH_TOKEN');
  if (!config.twilio.phoneNumber) miss.push('TWILIO_PHONE_NUMBER');
  if (!config.twilio.publicBaseUrl) miss.push('PUBLIC_BASE_URL');
  return miss;
}
/** True when Twilio webhooks and the relay WebSocket can be served. */
export const isTwilioConfigured = (): boolean => missingVoiceSettings().length === 0;
