# Demo guide

All data is fictional. The walkthrough below runs locally with simulated calls labeled **Simulated**; no call or SMS is placed. To show the real phone line, call the Twilio number (see [docs/VOICE_TESTING.md](docs/VOICE_TESTING.md)): a restaurant calls to donate, an organization calls to claim, and on the demo line an unregistered caller picks a role and gets a sandbox account. Use `DEMO_MODE=true` locally to show the dashboards beside the call.

## Before you present (2 minutes)
1. `npm install` (once), then `npm run dev`. The API runs on :3001 and the web app on http://localhost:5173.
2. Open two browser windows side by side:
   - **Window A, restaurant:** http://localhost:5173. Choose **Dana Whitfield · Maple Street Kitchen** in the **Demo user** switcher.
   - **Window B, collector (optional):** a phone-sized window, or your phone on the same network over HTTPS (geolocation needs a secure context).
3. Optional dry run: `npm run demo:run`. Each run first removes the previous run's demo records, so you can rehearse as often as you like.

## The 3-minute walkthrough
Start the scripted story in a terminal with a pause between steps:
```bash
DEMO_DELAY_MS=6000 npm run demo:run
```
The script prints each step and a link to the donation's tracking page. Open the link in window A as soon as it appears. Everything below then updates on its own. Never reload the page.

| Time | What happens (script output) | What to show and say |
|---|---|---|
| 0:00 | **Restaurant donation intake.** Maple Street Kitchen calls. The caller is identified from its number and 45 hot meals (30 chicken with rice, 15 vegetable stew) are registered with a midnight deadline | "One phone call. The agent records only what the kitchen knows: unknowns stay unknown, and missing safety details would send this to manual review." Show the item list, allergens and deadline on the tracking page |
| 0:25 | **Organization matching.** Organizations are ranked by distance, deadline, capacity, availability and need; ineligible ones are excluded with reasons | Open **Organization responses**: Eastside is closed, Hope Food Pantry doesn't take prepared meals, three are eligible. "Distances are straight-line and labeled that way." |
| 0:45 | **Multiple recipient responses.** Westside declines (no transportation). Night Outreach accepts **25 of 45** (partial acceptance). Helping Hands accepts the remaining **20** | Watch the live activity feed and the 45/45 matched bar. "Quantities are reserved atomically, so two organizations can never claim the same food." |
| 1:10 | **Two pickup assignments.** The restaurant confirms both by phone. Each gets its own confirmation code | Open **Pickup coordination**: two pickups, two codes. "Matched is not rescued. Nothing counts yet." |
| 1:20 | **Secure pickup links.** A link is issued for each collector. The script prints Helping Hands' link | "The link is single-purpose, expires, and only its hash is stored. SMS sending is the next integration." Optionally open the printed link in window B to show the collector page with consent first |
| 1:30 | **Simulated GPS movement.** Night Outreach's van drives toward the restaurant | **Live pickup tracking** card: the van moves on the coordinate view, "Simulated GPS", remaining route, route ETA, straight-line distance and the collector's stated arrival, each labeled. Click **Follow**, then **All pickups**, then **Restaurant view** |
| 2:05 | Helping Hands' collector opens the link and **starts without sharing location**, then reports a 5-minute delay | "Location is opt-in. Without it the restaurant still sees status and the stated arrival time." |
| 2:20 | **Arrival and handover confirmation.** Both collectors arrive. The restaurant enters each code | "Arrival alone doesn't count. Food counts as rescued only when the restaurant confirms the handover with the collector's code." The pickups turn **Completed**, tracking ends and the link stops working |
| 2:40 | **Final impact statistics** | Open **Impact** (`/app/analytics`): meals rescued, completed rescues, success rate, meals per day. "Every number comes from confirmed handovers only." |

**If something goes wrong:** run `npm run demo:run` again. It cleans up its own records first.

### Doing it by hand instead
1. As **Platform Admin**, open **Voice simulator** and click **Load late-night scenario** (11:02 PM, 45 meals).
2. On that donation, for Westside: **Initiate call**, then **Answered**, then **Declined**. For Night Outreach: quantity 25, **Partial acceptance**. For Helping Hands: 20, **Accepted**.
3. Click **Restaurant confirmation received** for each pickup.
4. **Drive with simulated GPS** on a pickup to move its van. **Stop simulated GPS** when done.
5. Step each pickup through en route, arrived and food collected, then **Handover**, or press **Complete all pickups**.
6. Open the **Impact** page.

To show the real collector flow instead of simulated GPS:
1. As the organization (for example Night Outreach), use **Copy pickup link** on its pickup card.
2. Open the link in window B and agree to share location.
3. The restaurant window shows **Live GPS** within seconds.

## Resetting demo data safely
| Command | Removes | Keeps |
|---|---|---|
| `npm run demo:reset -- --dry-run` | Nothing; reports what would be removed | Everything |
| `npm run demo:reset -- --yes` | Demo-created records: donations with `is_simulated = 1` that are not seed history, with their items, matches, reservations, pickups, tracking sessions, positions, notifications and activity; simulated calls; and their idempotency records | Restaurants, organizations, users, the seeded history, and every non-simulated record (real calls or donations from a Twilio integration) |
| `POST /api/simulator/reset-demo-records` (`{"dryRun": true}` to preview) | Same as `demo:reset`, while the server is running | Same |
| **Reset demo data** button in the Voice simulator (`POST /api/simulator/reset`) | **Everything**, real records included. Then re-seeds | Nothing |
| `npm run seed -- --reset` | Truncates every `rescuerelay_` table and re-seeds | Nothing |

Notes:
- `demo:reset` works on `DATABASE_URL` and can run while the server is up. Remote databases also need `ALLOW_REMOTE_RESET=true`. It never reuses IDs, so donation references keep counting up between runs.
- The full reset and `seed --reset` are for development databases only. Never run them where real data matters.
- The simulator routes, including both resets, are disabled when `NODE_ENV=production` unless `ENABLE_SIMULATOR=true`.

## Other things to try
- **Manual review:** as a restaurant, submit a donation with the form and choose "Unknown" for storage. It enters manual review. As Platform Admin, approve it under **Operations › Review queue**.
- **Organization role** (for example Night Outreach): accept with a quantity, arrival time, contact and the handling confirmation, or decline with a reason. Edit hours, categories and consent under **Availability & settings**.
- **Reservation expiry:** accept an offer but don't confirm it. In the simulator, advance the clock 31 minutes. The reservation expires and the quantity reopens.
- **Cancellation:** cancel a pickup with a reason. The quantity reopens for the next organization, and any live tracking ends.
- **Duplicate callbacks:** send the same `eventId` twice to any `/api/voice` route. The second response has `"duplicate": true` and changes nothing.
- **Photorealistic 3D:** needs `VITE_GOOGLE_MAPS_API_KEY`; see [GOOGLE_MAPS_SETUP.md](GOOGLE_MAPS_SETUP.md). Without a key the tab explains the setup and offers the other views.
