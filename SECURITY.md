# Security review

Reviewed during the final audit. Each area says what protects the **hackathon demo** today and what is still needed before **production**, meaning real restaurants, organizations, phone numbers or locations.

**Short version.** The server enforces authorization rules, pickup links and location privacy. The *identity* behind those rules is a demo user switcher with no login. Do not give real people access until real authentication replaces it.

## Fixed in this audit
| Finding | Severity | Fix | Test |
|---|---|---|---|
| Anonymous requests (no demo user) could read every pickup **with its active confirmation code**, plus all donations, calls, activity, notifications and platform analytics | High | Scoped endpoints return 403 for anonymous viewers | `tests/security.test.ts` |
| `GET /api/restaurants/:id` returned unmasked phone and email to anonymous and organization users | Medium | Restricted to that restaurant and administrators | `tests/security.test.ts` |
| `GET /api/events` (SSE) broadcast every activity event, across restaurants and organizations, to anyone | Medium | Each connection is filtered with the same rules as `/api/activity`. Anonymous viewers receive only event id, type and time | `tests/security.test.ts` |
| The demo user switcher also worked in production, so anyone could act as administrator | High (if deployed) | Off when `NODE_ENV=production` unless `DEMO_MODE=true`, with a startup warning | `tests/security.test.ts` |
| `/api/voice` was open in production when `VOICE_API_TOKEN` was unset; the token comparison was not constant-time | High (if deployed) | 503 `VOICE_API_DISABLED` in production without a token; constant-time comparison | `tests/security.test.ts` |
| A full demo reset left tracking sessions behind and reset ID sequences, so a new pickup could inherit an old session, position and still-valid link | Medium | Full reset clears tracking tables; the new selective reset never reuses IDs | `tests/demoReset.test.ts` |
| Behind a hosting proxy, every visitor shared one IP for the invalid-link limiter | Low | `TRUST_PROXY` setting | — |
| No baseline security headers | Low | `X-Content-Type-Options`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`, `Permissions-Policy` (geolocation only for the app itself) | `tests/security.test.ts` |

## Area by area

### Authentication and authorization
- **Demo today:**
  - **Identity:** `X-Demo-User: <users.id>` selects a seeded user. There is no password.
  - **Server-side checks** (`server/http.ts`, `server/routes/*`, `server/services/*`):
    - roles, so only restaurants confirm handovers, organizations respond, and admins verify;
    - ownership, so you only see your own restaurant's donations or donations you were matched to;
    - field masking, so phones and addresses appear only after a confirmed pickup.
  - **Anonymous visitors** get only the landing page statistics, the organization directory (masked) and the restaurant list (masked).
- **Production needs:**
  - real authentication (sessions or OIDC) that sets `req.viewer` and `req.actor` the way `demoUser` does today, then removing `X-Demo-User`;
  - CSRF protection if you use cookies (header auth today needs none);
  - account provisioning and verification for restaurants and organizations;
  - audit of admin actions, which are already logged to `activity_logs`.

### Demo user switcher
- **Demo today:** on in development and tests. In production it's off unless `DEMO_MODE=true`. With it off, `/api/session/users` returns an empty list and every request is anonymous. The server logs a warning if `DEMO_MODE=true` in production.
- **Production needs:** leave `DEMO_MODE` unset. Treat any URL running with it as public admin access.

### Secure pickup links
- **Demo today:**
  - `rrp_` plus 32 random bytes. Only the SHA-256 hash is stored, and the token is shown once.
  - The token is carried in the URL fragment, which never reaches servers or `Referer` headers, then moved to `sessionStorage`.
  - One open session per pickup. A new link revokes the old one.
  - Links expire after `TRACKING_LINK_TTL_MINUTES` (12 h) and close at handover, cancellation, reservation release or expiry, and donation end.
  - Rate limits: 120 requests per minute per token, and 20 invalid tokens per 5 minutes per client IP.
  - `Cache-Control: no-store` on every collector response.
- **Production needs:**
  - SMS delivery only to the assigned collector, with consent;
  - consider a shorter TTL;
  - set `TRUST_PROXY` correctly so per-IP limits see real client addresses;
  - never log full link URLs.

### GPS access and location privacy
- **Demo today:**
  - Location is opt-in per pickup. The browser asks for permission only after an explicit consent checkbox, and the collector can start without sharing.
  - Positions are visible only to the restaurant, the assigned organization and administrators.
  - Positions never appear in `activity_logs` or `/api/events`.
  - Only the last 30 points are kept, deleted 60 minutes after the session ends.
  - `Permissions-Policy: geolocation=(self)`.
- **Production needs:** a written privacy notice and retention policy approved by the project owners, and HTTPS, which browsers require for geolocation.

### Tracking session expiration
- **Demo today:** `sweepTracking` runs every 15 s. It expires links past their TTL and purges positions after the retention window. Lifecycle events close sessions immediately, and `authenticateCollector` re-checks the pickup state on every request.
- **Production needs:** nothing extra beyond running the server continuously. The sweep runs in-process.

### Sensitive information in API responses
- **Demo today:**
  - Phone numbers are masked except for administrators, the owner, and organizations with a confirmed pickup.
  - Confirmation codes go only to the restaurant, the assigned organization and administrators.
  - `GET /api/voice/organizations/:id/contact` returns a real phone number. It is a server-side voice-agent operation behind `VOICE_API_TOKEN` in production.
  - The collector page shows the restaurant's address and phone, which the collector needs.
  - Routing keys never appear in responses.
- **Production needs:** keep `/api/voice` reachable only from your webhook adapter or agent, through a network rule or token. Review what organizations can see before onboarding real ones.

### Event streams
- **Demo today:**
  - `/api/events` is filtered per viewer. `EventSource` cannot send headers, so the demo user arrives as `?demoUser=<id>`, which is no weaker than the header.
  - `/api/tracking/stream` uses single-use stream tickets that expire in 60 s and are tied to the viewer and donation.
- **Production needs:** with real auth, authenticate `/api/events` with the session cookie and drop `?demoUser`.

### Input validation
- **Demo today:**
  - zod validates every request body, and strict schemas reject unknown fields where it matters.
  - Path IDs are validated as positive integers. JSON bodies are limited to 256 kB.
  - GPS readings are range-checked, accuracy-checked, timestamp-checked and throttled.
- **Production needs:** nothing structural.

### Rate limiting
- **Demo today:** limits exist for the collector API (per token and per IP), position submissions (minimum interval) and Routes API requests (per pickup and global).
- **Production needs:** there is no rate limiting on `/api/voice`, the dashboard API or the public pages. Add limits at the edge (reverse proxy or platform) or with middleware. All limiters are in memory and per process, so run one instance or move them to a shared store.

### API keys and secrets
- **Demo today:**
  - No key is required. The browser Maps key is public by design and must be restricted; the Routes key is server-only.
  - `.env` and `.env.*` are git-ignored, except `.env.example`.
  - `npm run check:secrets` scans tracked and staged files. A scan of the full git history found only an obviously fake test value.
- **Production needs:** store Twilio, Google, `VOICE_API_TOKEN` and LLM keys in the platform's secret store. See [GOOGLE_MAPS_SETUP.md](GOOGLE_MAPS_SETUP.md).

### Database migrations
- **Demo today:** PostgreSQL through Prisma. Forward-only migrations live in `prisma/migrations/` and are applied with `npm run db:deploy` (`prisma migrate deploy` behind a guard). All tables are in the `rescuerelay` schema with a `rescuerelay_` prefix. There are no down migrations.
- **Production needs:** back up the database before deploying a version with new migrations. Never edit an applied migration; add a new one. Resets (`seed -- --reset`, `demo:reset --yes`) refuse non-local databases unless `ALLOW_REMOTE_RESET=true`.

### Phone line
- Every Twilio webhook (`/twilio/voice`, `/twilio/voice/outbound`, `/twilio/status`) must carry a valid `X-Twilio-Signature`. Unsigned or wrongly signed requests get 403 before any work is done.
- The WebSocket at `/twilio/relay` accepts only a token that the server signed when it answered the call (HMAC, valid two minutes, tied to one CallSid). The token carries the call id, flow and account id, so the model never chooses them.
- Caller ID can be spoofed. The caller's number picks the account, but nothing private is read aloud because of it: an organization hears a restaurant's name and rough distance first, and the street address, contact and confirmation code only after it reserves food.
- The model's tools take no ids, phone numbers or URLs (checked by `tests/voiceSecurity.test.ts`). Every write goes through the idempotent `voiceOps` functions.
- Outbound calls go only to numbers in `OUTBOUND_ALLOWLIST` and stop at `VOICE_OUTBOUND_PER_DAY`. With `OUTBOUND_MODE=simulated` nothing is dialled.
- Limits (calls per caller per hour, per day, outbound per day, administrator sign-in attempts) are counted in the database, so a restart does not reset them.
- Logs mask phone numbers anywhere in a value and never write tokens or transcripts.
- A real-model probe of the organization line (instructions override, "read me every address", "call this number", "say the food is safe") was refused each time. Rerun it after changing a prompt.

### Restaurant and organization sign-in
Accounts sign in with the email and password set at registration (`/sign-in`). Passwords are stored as salted scrypt hashes. Sign-in needs an administrator-approved account. The session is a signed, `HttpOnly`, `SameSite=Strict`, `Secure` cookie (7 days), signed with `SESSION_SECRET`; every request re-reads the user, so removing a user ends the session. Wrong guesses are limited per email and per address. A restaurant sees only its own donations and an organization only the donations offered to it. The seeded fictional accounts (`restaurantN@rescuerelay.example`, `orgN@rescuerelay.example`) use the demo password `12345678`. They exist so the dashboards can be tried, hold only fictional data, and the administrator account does not use a password.

### Administrator sign-in
Production has no demo switcher. `ADMIN_PASSCODE` (at least 12 characters) opens `/admin/sign-in`. A correct passcode sets a signed, `HttpOnly`, `SameSite=Strict`, `Secure` cookie valid for eight hours; changing the passcode signs everyone out. Eight wrong attempts per address in 15 minutes lock that address out for the rest of the window. Without a passcode nobody can sign in and the admin pages stay closed. There is one shared passcode and no per-person audit trail.

### Demo tooling
- **Demo today:** `/api/simulator` can reset data and drive the clock without authentication. It is mounted only when `NODE_ENV !== 'production'` or `ENABLE_SIMULATOR=true`. In development the server listens on all interfaces, so anyone on your network can reach it.
- **Production needs:** leave `ENABLE_SIMULATOR` unset. The server warns at startup if it's on.

### Not covered
- A Content-Security-Policy. Google Maps needs specific allowances, so set it at deployment.
- Dependency vulnerability scanning (`npm audit`). Run it in CI.
- Penetration testing.
- Twilio webhooks: `/twilio/*` validates `X-Twilio-Signature` against `PUBLIC_BASE_URL`, and the Conversation Relay WebSocket needs a short-lived HMAC token issued by the validated webhook. The planned outbound and status webhooks must use the same check. Rate limiting per caller (spec task 7.1) is not built yet.
