# Demo guide

All data is fictional. All calls are simulated and labeled **Simulated**.

## The late-night scenario (about 3 minutes)

1. `npm run dev`, open http://localhost:5173, choose **Administrator** (Operations view).
2. Open **Voice simulator**. Click **Load late-night scenario**. This sets the demo clock to 11:02 PM (frozen), simulates Maple Street Kitchen calling, and creates a 45-meal donation with a 12:00 AM deadline. Matching runs automatically.
3. Click **Open tracking page**. You will see:
   - A: Eastside Community Shelter, 1.2 mi, **Closed** (no after-hours pickups).
   - B: Hope Food Pantry, 1.8 mi, **Ineligible** (does not accept prepared meals, no hot holding).
   - C: Westside Community Kitchen, 2.1 mi, eligible, simulated to decline for transportation.
   - D: Night Outreach Collective, 2.3 mi, simulated to accept 25 meals.
   - E: Helping Hands Network, 3.4 mi, simulated to accept the remaining 20.
4. Back in the simulator choose either path:
   - **Predictable, manual:** on the donation, press **Initiate call** for C, then **Answered**, then **Declined**. Repeat for D with quantity 25 (**Partial acceptance**) and E with 20 (**Accepted**). Press **Restaurant confirmation received** for each pickup.
   - **Automatic:** press **Run automatic simulation**. The clock advances a minute per step.
5. The tracking page shows **All 45 meals matched. Awaiting pickup. Food has not yet been marked as rescued.**
6. In the simulator press en route, arrived, food collected, then **Handover** for each pickup (or **Complete all pickups**). Only now do meals count as rescued and the analytics change.

## Other things to try

- **Restaurant role**: submit a donation with the form (preview and confirm step). Choose "Unknown" for storage and watch it enter manual review. As Administrator approve it under Operations, Review queue.
- **Organization role** (for example Night Outreach): accept with a quantity, arrival time, contact and the handling confirmation, or decline with a reason. Edit hours, categories and consent under Availability & settings.
- **Reservation expiry**: accept an offer but do not confirm. In the simulator advance the clock 31 minutes. The reservation expires and the quantity reopens.
- **Cancellation and reassignment**: cancel a pickup with a reason. The quantity reopens and the next eligible organization can take it.
- **No match**: pause every organization or advance past the deadline to see the unmatched and expired reasons.
- **Duplicate callbacks**: send the same `eventId` twice to any `/api/voice` route. The second response has `"duplicate": true` and changes nothing.
- **Reset**: **Reset demo data** in the simulator restores the seed.
