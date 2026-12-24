# RescueRelay

One call. Less waste. More meals.

RescueRelay coordinates urgent food donations. A restaurant with unexpected leftovers calls, and the platform finds nearby recipient organizations that can collect the food tonight, contacts them, splits the food between them if needed, and tracks the pickup until the restaurant confirms the handover.

**Simulation first.** Without keys everything runs locally: calls to organizations are simulated by `MockVoiceService`, all organizations are fictional, and nothing is dialed or texted. With Twilio and OpenAI keys the **inbound restaurant phone line** is live (Twilio Conversation Relay, see [TEAMMATE_HANDOFF.md](TEAMMATE_HANDOFF.md)); outbound calls to organizations stay simulated until `TwilioVoiceService` exists. Google Maps and Routes are optional ([GOOGLE_MAPS_SETUP.md](GOOGLE_MAPS_SETUP.md)). Feature status: [docs/RELEASE_READINESS.md](docs/RELEASE_READINESS.md). The licence (MIT) is a proposal and needs the project owners' approval.

## Quick start

Requires Node 20+ (tested on 22 and 24) and a PostgreSQL database.

```bash
cp .env.example .env   # then set DATABASE_URL, DIRECT_URL and TEST_DATABASE_URL (see Database below)
npm install            # also generates the Prisma client
npm run db:deploy      # applies the migrations to DIRECT_URL (or DATABASE_URL)
npm run dev            # API on :3001, web app on http://localhost:5173
```

The database is seeded with fictional demo data on first start. The simulator needs no Twilio or AI keys.

### Phone numbers and accounts
Restaurants and organizations register at `/register` with their address and a list of authorized phone numbers, and an administrator approves them (Operations, Account approvals). The system recognizes a caller by the number they call from. **This version does not prove that a registrant owns a number** (no SMS or call-back code), and caller ID can be spoofed, so an organization's exact pickup details are only given out after it claims food.

### Database

RescueRelay uses PostgreSQL through Prisma. All tables live in the `rescuerelay` schema and are prefixed `rescuerelay_`, so the database can be shared with other projects. Put `?schema=rescuerelay` in `DATABASE_URL` and `DIRECT_URL`. Only `prisma migrate deploy` is run against hosted databases (`npm run db:deploy`). Migrations are authored against a local database with `npm run db:dev -- migrate dev --name <name>`, which refuses anything but localhost. `npm test` needs a local PostgreSQL in `TEST_DATABASE_URL` and refuses anything else. Each test file runs in its own temporary schema.

| Command | Purpose |
|---|---|
| `npm run dev` | API (tsx watch) and Vite dev server together |
| `npm test` | Vitest suite (domain, workflow, HTTP) |
| `npm run typecheck` | Client and server type checks |
| `npm run build` | Typecheck and production client build into `dist/` |
| `npm start` | Serve API and built client on `:3001` (after `npm run build`) |
| `npm run seed -- --reset` | Delete and re-seed the database |
| `npm run demo:run` | Scripted end-to-end demonstration through the voice operations (see [DEMO_GUIDE.md](DEMO_GUIDE.md)) |
| `npm run demo:reset -- --dry-run` / `--yes` | Remove only demo-created records; keeps seeded and real data |
| `npm run check:secrets` | Fail if a tracked file looks like it contains a credential |
| `npm run bench` | RescueBench: matching, allocation and accounting scenarios on fictional data ([docs/rescuebench/](docs/rescuebench/README.md)) |
| `npm run dev:voice` | App plus a Cloudflare tunnel for the Twilio voice webhook |
| `node scripts/isolated-db.mjs create\|drop rescuerelay_<name>` | Throwaway local database for audits and demo runs |
| `npm run audit:pages`, `npm run audit:interactions` | Browser audits (accessibility, overflow, errors, main buttons) against an isolated server |

## Try it in two minutes

1. Open http://localhost:5173 and choose a role, or use the **Demo user** switcher in the header (no real login).
2. Go to **Voice simulator**, click **Load late-night scenario**, then **Run automatic simulation**.
3. Open the tracking page. See [DEMO_GUIDE.md](DEMO_GUIDE.md) for the full walkthrough.

## Technology

React + TypeScript + Vite, Tailwind CSS, Lucide icons, Recharts, React Router. Node + Express 5, PostgreSQL with Prisma, zod. Server-Sent Events for live updates. Vitest and supertest.

## Project structure

```
shared/                 Vocabulary and event catalog used by server and client
server/
  config.ts             Matching weights, radii, reservation TTL, timezone
  db/                   Connection, migrations, seed data, reset
  domain/               Pure logic: geo, availability, donor rules, matching engine
  services/             Donations, matching, reservations, pickups, calls, analytics, clock
  voice/                VoiceService interface, MockVoiceService, SimulationDriver
  routes/               core (app API), voice (agent operations), simulator (dev tools)
src/
  pages/                Landing, dashboards, tracking, directory, analytics, simulator
  components/tracking/  scene model + 2D / 3D neighborhood visualization
  context/, lib/        Session/live events, API client, formatting
tests/                  Unit, workflow and HTTP tests
docs/                   Event contract for visualizations
```

## Documentation

- [TEAMMATE_HANDOFF.md](TEAMMATE_HANDOFF.md): Twilio, LLM voice agent, SMS and deployment handoff, with exact operations and payloads
- [SECURITY.md](SECURITY.md): security review, demo versus production
- [GOOGLE_MAPS_SETUP.md](GOOGLE_MAPS_SETUP.md): Google services, key restrictions, fallbacks, verification
- [docs/RELEASE_READINESS.md](docs/RELEASE_READINESS.md): implemented, simulated, live and unresolved, feature by feature
- [docs/rescuebench/](docs/rescuebench/README.md): RescueBench method and latest results (synthetic, not real-world impact)
- [docs/AUDIT_REPORT.md](docs/AUDIT_REPORT.md): audit findings and fixes (written before the Postgres migration)
- [ARCHITECTURE.md](ARCHITECTURE.md): layers, database schema, donation lifecycle, matching algorithm
- [API_CONTRACT.md](API_CONTRACT.md): endpoints, schemas, errors
- [VOICE_INTEGRATION.md](VOICE_INTEGRATION.md): the Voice Service interface and how to replace the mock with Twilio
- [DEMO_GUIDE.md](DEMO_GUIDE.md): demo walkthrough
- [docs/3D_TRACKING.md](docs/3D_TRACKING.md): 3D assets, controls, simulation rules and verification
- [docs/LIVE_TRACKING.md](docs/LIVE_TRACKING.md): opt-in collector GPS sharing, routing and ETA, the photorealistic vehicle map, privacy, browser limits and verification
- [docs/VISUALIZATION_EVENTS.md](docs/VISUALIZATION_EVENTS.md): events a future 3D digital twin consumes

## Safety stance

- RescueRelay never decides a food is safe. A match is not an approval.
- Missing information is stored as unknown and shown as unknown. It is never guessed.
- Donations with unknown storage or unknown servings (for non-portion units) are held for manual review. No organization is called until an administrator approves, and the approval is audited.
- Organization requirements (categories, storage, hours, allergen information, transport, call consent, verification) are mandatory checks before any scoring.
- Food counts as rescued only after the restaurant confirms the handover.
- Distances are straight-line (Haversine) estimates, never driving distances.

## Remaining work before a public deployment

See [docs/RELEASE_READINESS.md](docs/RELEASE_READINESS.md). In short: real authentication and authorization (the demo switcher must go), outbound Twilio calls and SMS, approved local food-safety policies in `server/domain/policy.ts`, HTTPS and secrets management, rate limiting, a production database/backup plan, disabling `/api/simulator` (off automatically when `NODE_ENV=production`), licensed photography (landing photos are hotlinked from Unsplash and fall back to a flat colour offline), accessibility audit, and legal review of call-consent and recording rules.
