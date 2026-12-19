export const config = {
  port: Number(process.env.PORT ?? 3001),
  databasePath: process.env.DATABASE_PATH ?? './data/rescuerelay.db',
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
  /** Fictional placeholder; shown on the public landing page only. */
  placeholderPhoneNumber: '(704) 555-0142',
};

export type AppConfig = typeof config;
