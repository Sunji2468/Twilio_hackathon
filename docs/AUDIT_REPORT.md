# Final application audit

Branch `audit/final-handoff`, created from `feature/map-routing`. Every check ran against isolated databases in `/tmp`; the development database was not used.

## How the app was reviewed
- **Page audit** (`scripts/audit-pages.mjs`): Chromium visited every page as each demo role (anonymous, restaurant, organization, administrator) at 1360 px and 390 px, 50 page views in total, on data with an active and a completed donation. Each page view recorded:
  - horizontal overflow;
  - console and page errors;
  - failed API calls;
  - broken images;
  - axe-core accessibility violations rated serious or critical.

  Screenshots were reviewed by hand.
- **Interaction audit** (`scripts/audit-interactions.mjs`): 17 checks across the main buttons and forms:
  - mobile menu, user switcher and notifications;
  - New donation (validation, preview, submit);
  - organization accept, with its required handling confirmation;
  - restaurant confirm, Copy pickup link and organization settings save;
  - directory dialog and landing role buttons;
  - simulator scenario, automatic run, simulated GPS and completion;
  - every admin tab, and organization verification.
- **Error states:** every data-loading page was loaded while its API returned HTTP 500.
- **Security review:** code reading plus anonymous and cross-role requests against a running server, and a live SSE check per viewer. See [SECURITY.md](../SECURITY.md).
- **Analytics:** formulas were read and checked against the rendered numbers. Meals rescued per day was checked against handover times in the app time zone.

## Confirmed issues and fixes
| # | Area | Issue | Fix |
|---|---|---|---|
| 1 | Navigation | Opening `/app` sent restaurant and organization users to the **admin** page, because the redirect ran before the user list loaded | Redirect waits for the session (`src/App.tsx`) |
| 2 | Layout | Mobile pages overflowed horizontally (404 px and 658 px on a 390 px screen): donation card badge and footer rows could not wrap, and grid cards would not shrink, so the admin tables stretched the page instead of scrolling | `.card` gets `min-width: 0`; card rows wrap |
| 3 | Accessibility | Muted text below 4.5:1 contrast (`text-forest-800/50` to `/70`, overlay captions, metric hints, ember buttons, activity icons) | Raised to 75% opacity, or darker tokens (computed ratios 4.69 to 4.97 on every background in use) |
| 4 | Accessibility | Progress bars without an accessible name | `ProgressBar` takes a `label` and announces segment values |
| 5 | Accessibility | Scrollable activity, call and table regions not reachable by keyboard | `tabIndex=0`, `role="region"`, labels |
| 6 | Accessibility | Invalid `<dl>` structures (metrics strip, restaurant card) | Restructured markup |
| 7 | Accessibility | Buttons whose `aria-label` hid their visible text (recipient list, 3D pins) | Removed the overriding labels |
| 8 | Accessibility | The closed mobile drawer stayed in the tab order and the screen-reader tree | Hidden with `invisible` below the `lg` breakpoint |
| 9 | Analytics | "Meals rescued per day" grouped by the UTC date of the reservation's last update, so an 11:10 PM handover in Charlotte showed under the next day | Grouped by handover confirmation time in the app time zone; regression test added |
| 10 | Status messages | When a page's data failed to load, dashboards showed the error **and** zero counts with "No active donations" or "No pickups", which looks like an empty account | `LoadFailed` with Retry replaces the content; the simulator now shows its load errors |
| 11 | Status messages | The missing or invalid pickup-link page used a success checkmark | Warning icon and `role="alert"` for problem states |
| 12 | Security | Anonymous access to pickups with **active confirmation codes**, donations, calls, activity, notifications and analytics | 403 for anonymous viewers |
| 13 | Security | Unmasked restaurant phone and email via `/api/restaurants/:id` to anyone | Restricted to that restaurant and administrators |
| 14 | Security | `/api/events` broadcast all activity to everyone. After filtering by donation, events without one, such as an inbound call naming the restaurant, still reached other restaurants | Per-viewer filtering with the same rules as `/api/activity`; events without a donation go only to the party they name, except clock and reset events |
| 15 | Security | Demo user switcher and open voice API in production | Switcher off unless `DEMO_MODE=true`; voice API needs a token in production; startup warnings |
| 16 | Data | Full reset left tracking sessions behind while resetting ID sequences, so a new pickup could inherit an old session and link | Full reset clears tracking tables; new selective reset never reuses IDs |
| 17 | Deployment | Per-IP rate limiting would see only the hosting proxy's address | `TRUST_PROXY` |

New tests: `tests/security.test.ts`, `tests/demoReset.test.ts`, and the per-day analytics case in `tests/workflow.test.ts`.

## Checked and found working
- **Page states:** loading states on every data page; empty states (no donations, no pickups, no opportunities, no history, no organizations found, no link issued); and the Unsplash images on the landing page, which have an offline fallback.
- **Form validation:** the New donation form blocks preview until storage method and allergens are answered, and says so ("Please fix the highlighted fields"). Accepting an offer requires the handling confirmation.
- **Analytics definitions:**
  - rescued equals confirmed handovers only;
  - success rate excludes cancelled donations;
  - estimated meals equals recorded servings.

  The numbers on the restaurant and admin pages match the database.
- **Tracking and map:** live tracking, map and routing behavior is covered by the browser checks below.

## Verification (final code)
| Check | Result |
|---|---|
| `npm run typecheck` | Pass |
| `npm test` (Vitest) | 197 passed, 14 files |
| `scripts/verify-live-tracking.mjs` (restaurant and two collectors, emulated GPS) | 29/29 |
| `scripts/verify-map-routing.mjs` (stubbed Google Maps script, mock routing) | 48/48 |
| `scripts/audit-pages.mjs` | 50/50 page views clean |
| `scripts/audit-interactions.mjs` | 17/17 |
| `npm run demo:run`, twice in a row | Same story and same impact numbers; second run removed the first run's records |
| `npm run check:secrets`, plus a scan of the full git history | No credentials (one obviously fake test value) |
| `npm run build` | Pass. Vite warns that the largest chunk is over 500 kB |

## Remaining risks
- **No real authentication.** The demo switcher must be replaced before real users (see [SECURITY.md](../SECURITY.md)).
- **No rate limiting on `/api/voice` or the dashboard API.** In-memory limiters, buses and caches assume one instance.
- **Bundle size:** the largest client chunk is over 500 kB (the 3D libraries). It loads lazily per mode, but first load on slow phones is untested.
- **Color contrast:** the axe checks covered the states the audit reached (active, completed, stale, unavailable). Rare states (needs review, unmatched, expired banners) were viewed, not measured on every role.
- **No CSP header.** Set one at deployment with Google Maps allowances.

## Not verified (missing credentials, integration or hardware)
- **Google Photorealistic 3D rendering:** imagery, van placement, scale and orientation. No Maps key.
- **Google Routes API responses:** no Routes key. Tested against documented shapes only.
- **Twilio voice, SMS and the LLM agent:** not implemented. The mock and simulator only.
- **GPS on physical phones,** including locked-phone and background behavior. Emulated browser GPS only.
- **Screen readers:** automated axe rules and keyboard reachability only. No manual VoiceOver or NVDA pass.
