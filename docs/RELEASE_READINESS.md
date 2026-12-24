# Release readiness

Status of every RescueRelay capability, as of the `feature/simplify-impact` pull request. Each row says how it is
verified. Four categories:

- **Implemented**: built and verified by automated tests. Runs with no external service.
- **Simulated**: works end to end, but a stand-in replaces the real-world counterpart. Always labeled as simulated in the UI.
- **Live integration**: talks to a real external service when credentials are configured.
- **Unresolved**: needed before live outbound calling or a public deployment, and not built yet.

All demonstration data is fictional, and no figure in the app or in RescueBench is real-world food rescue impact.

## Implemented

| Capability | Verified by |
|---|---|
| Donation intake (form and voice operations), validation, unknown-as-unknown, manual review for missing safety information | `tests/workflow.test.ts`, `tests/api.test.ts`, RescueBench "Incompatible categories" |
| Matching: mandatory eligibility (hours incl. overnight and after-hours, categories, storage, allergen info, capacity, radius, transport, deadline, verification, call consent), scoring, radius expansion, unmatched reasons | `tests/domain.test.ts`, `tests/workflow.test.ts`, RescueBench "Late-night availability", "Transport limitations", "Unanswered calls" |
| Atomic reservations, partial allocations, organization capacity, no over-allocation under concurrency | `tests/workflow.test.ts`, RescueBench "Partial allocations", "Concurrent reservations" (15 races, 0 over-allocations) |
| Idempotent voice operations (`eventId`), duplicate callbacks and retried webhooks | `tests/api.test.ts`, RescueBench "Duplicate voice callbacks" |
| Reservation TTL, deadline expiry, cancellation with reason, quantity release | `tests/workflow.test.ts`, RescueBench "Expired reservations", "Cancelled pickups" |
| Confirmation-code handover as the only way food counts as rescued; partial collection reopens the remainder | `tests/workflow.test.ts`, RescueBench "Confirmed handovers" and the accounting audit after every scenario |
| Impact analytics with date ranges, local-day buckets, completed vs partial, units never converted to meals | `tests/impact.test.ts` (16 tests), RescueBench accounting audit |
| Opt-in collector GPS tracking: links, consent, validation, stale and unavailable states, session end | `tests/tracking.test.ts`, RescueBench "GPS interruptions", `scripts/verify-live-tracking.mjs` |
| Access control for the demo roles: anonymous 403 on scoped reads, restaurant contacts limited to owner and admin, per-viewer event stream | `tests/security.test.ts` |
| Production safeguards: demo switcher off, simulator off, voice API 503 without token, security headers, `TRUST_PROXY` | `tests/security.test.ts`, `tests/api.test.ts` |
| Registration with authorized phone numbers, admin approval, sandbox accounts and cleanup | `tests/accounts.test.ts`, `tests/demo.test.ts` |
| Simplified frontend (Landing hero, Restaurant dashboard, Donations, Pickups, Organizations, Impact) | `npm run audit:pages` (all roles, desktop, tablet and mobile, axe serious and critical), `npm run audit:interactions`, `scripts/verify-hero.mjs`, `tests/heroStory.test.ts` |
| Demo tooling: `demo:run`, selective `demo:reset`, full reset, isolated audit database | `tests/demoReset.test.ts`, manual run on an isolated database |
| Secret hygiene | `npm run check:secrets` (working tree) and a pattern scan of every commit in this pull request |

## Simulated (labeled in the UI)

| Capability | Stand-in | What replaces it |
|---|---|---|
| Calls to recipient organizations (default) | `MockVoiceService` plus `SimulationDriver`, answering from each organization's seeded behavior | `OUTBOUND_MODE=live`: `TwilioVoiceService`, only to `OUTBOUND_ALLOWLIST` numbers. Implemented, not yet tried on a real phone (spec 6.10) |
| Organization answers during a live restaurant call | Simulated organization calls, `VOICE_SIMULATION_STEP_MS` apart | Real outbound calls |
| Driving routes and route ETA | `MockRoutingProvider`, "Simulated route (not real roads)" | Google Routes API (`GOOGLE_ROUTES_API_KEY`) |
| Vehicle positions in demos | GPS simulator, "Simulated GPS" | A collector's phone with the pickup link |
| Organizations, restaurants, history | Fictional seed data, "(fictional)" | Real registrations, after authentication exists |
| Landing hero story | Illustrative 3D animation, "Illustrative · not live data" | Stays illustrative by design |
| Demo user switcher | `X-Demo-User` header | Real authentication |

## Live integrations (when credentials are configured)

| Integration | State | Evidence and limits |
|---|---|---|
| Twilio voice line (Conversation Relay): restaurants, organizations and the demo line | Implemented. Signature-checked webhook, signed WebSocket token, caller identification by authorized number | Real calls in development reached the agent and were used to tune voice settings (spec 3.11, 4.10). A full late-night intake and an organization claim by phone are still open (spec 5.9, 6.10). Automated: `tests/twilio.test.ts`, `tests/agent.test.ts`, `tests/intake.test.ts`. Not yet listen-tested at volume (spec 7.7) |
| Organization claim by phone and system calls to organizations | Implemented. `list_options`, `begin_claim`, `confirm_claim`, `record_response`; outbound webhook and status callbacks; live orchestrator; allowlist and daily cap | `tests/orgvoice.test.ts` with a scripted model and a fake Twilio client. Prompt-injection probe with the real model on the claim line (spec 7.5). No real outbound call yet (spec 6.10) |
| OpenAI voice agent (restaurant intake) | Implemented. Streaming, tools, confirm-before-submit, interruption, silence, call limits | Scripted call tests with a fake model. Real-call quality not yet reviewed at volume |
| Public demo line for unregistered callers | Implemented behind `DEMO_PUBLIC_MODE=true` | `tests/demo.test.ts` |
| Google Photorealistic 3D map | Implemented behind `VITE_GOOGLE_MAPS_API_KEY` | Tested against a stub. Real rendering not seen (no key) |
| Google Routes API | Implemented behind `GOOGLE_ROUTES_API_KEY` | Tested against documented response shapes. No live call made |
| Address geocoding at registration (Census, Nominatim) | Implemented with fallbacks | Tested with fakes |

## Before turning on live outbound calling
The code is done (spec phase 6 and 7). Do not set `OUTBOUND_MODE=live` until these are done.
- [x] `TwilioVoiceService` with the allowlist enforced inside the service (spec 6.6, 7.2)
- [x] `POST /twilio/voice/outbound` and `POST /twilio/status`, signature-checked and idempotent (spec 6.7)
- [x] Outbound offer prompt and `record_response` tool; a call with no recorded response counts as no answer (spec 6.8, 6.9)
- [x] Organization claim-by-phone tools (spec 6.1 to 6.3)
- [x] Per-caller, per-day and outbound daily limits, kept in the database (spec 7.1)
- [x] Log masking test (spec 7.3)
- [x] Prompt-injection pass (spec 7.5)
- [ ] A real two-phone test of both directions (spec 6.10)
- [ ] Twilio geographic permissions and usage alerts; OpenAI spending limit (spec 7.6)
- [ ] Consent: organizations' consent to automated calls is recorded (`auto_call_consent`), but call recording notices, quiet hours and the legal review are not done
## Unresolved before a public demonstration or deployment

- [x] Administrator sign-in with a passcode (`ADMIN_PASSCODE`, `/admin/sign-in`). Restaurants and organizations have no web login: they use the phone line. A public deployment shows public pages plus the admin area; the demo switcher stays off unless `DEMO_MODE=true`
- [ ] Hosting: Dockerfile, `docker-compose.prod.yml`, Caddy and `/healthz` are written but the image has not been built and nothing is deployed (spec 8.4 to 8.8)
- [ ] Secrets in the platform's secret store (`VOICE_API_TOKEN`, Twilio, OpenAI, Google)
- [ ] Database backups and a restore test
- [ ] SMS delivery of pickup links with consent and STOP handling
- [ ] Content-Security-Policy (Google Maps needs specific allowances)
- [ ] `npm audit` in CI; no penetration test yet
- [ ] Physical-phone GPS testing (only emulated browser GPS so far)
- [ ] Licensing: confirm the MIT licence and copyright line, and audit third-party assets (Unsplash hotlinks, `public/models`, `public/geo`) (spec 9.1, 9.2)
- [ ] Approved local food-safety policy values in `server/domain/policy.ts`. RescueRelay never certifies food as safe
- [x] `ARCHITECTURE.md`, `VOICE_INTEGRATION.md`, `README.md` and `API_CONTRACT.md` describe the phone line and Postgres. `docs/LIVE_TRACKING.md` may still mention SQLite in places

## Known limits worth stating in a demo

- Matching distances are straight-line estimates. Arrival times are planning estimates, not guarantees.
- Ranking cost grows with the number of organizations. RescueBench measures about 130 ms to evaluate 1,000 synthetic candidates on a laptop, against about 20 ms end to end for today's handful of organizations. Profile it before a large network.
- The Impact page counts a donation in the period it was created in. A late-night donation handed over after midnight still belongs to its creation day's period, while the chart plots it on its handover day.

## Release gates for this pull request

| Gate | Result |
|---|---|
| `npm run typecheck` | Pass |
| `npm test` | 383 tests pass |
| `npm run build` | Pass (one chunk-size notice for the lazy-loaded 3D scene) |
| `npm run check:secrets`, plus a scan of every commit in the PR | No findings |
| `npm run bench` | 11 of 11 scenarios, 108 of 108 checks |
| User journeys (page and interaction audits, hero verification, `demo:run`) | See the pull request description for the run on an isolated database |
