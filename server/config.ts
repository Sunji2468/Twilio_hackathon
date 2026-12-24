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
  /** Fictional placeholder; shown on the public landing page only. */
  placeholderPhoneNumber: '(704) 555-0142',
};

export type AppConfig = typeof config;
