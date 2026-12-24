# RescueBench

RescueBench is a reproducible evaluation of RescueRelay's matching, allocation and rescue accounting.
It runs on fictional data only. **Its results describe how the software behaves in synthetic scenarios.
They are not, and must never be presented as, real-world food rescue impact.**

## Run it

```bash
npm run bench                               # runs the suite and writes RESULTS.md and results.json here
npx vitest run tests/rescuebench.test.ts    # same checks, no report (also part of `npm test`)
```

Requirements: the local test database from the README (`TEST_DATABASE_URL`, localhost only). Each run creates a
throwaway Postgres schema, builds the fixture, and drops the schema afterwards. Development data is never touched.
No Twilio, OpenAI, Google or other network service is called.

## Fixture

`tests/rescuebench/fixtures.ts` builds one restaurant and seven recipient organizations. Every name is prefixed
`[RescueBench]` and ends in `(fictional)`. The scenario clock is fixed at Tuesday 11:02 PM (America/New_York), when
most pantries are closed. Each organization exists to exercise one rule:

| Organization | Distance | Built to test | Expected for hot prepared meals |
|---|---|---|---|
| Late Owl Shelter | 1.5 mi | open 8 PM to 6 AM (overnight window) | eligible, ranked first |
| After-Hours Collective | 2.5 mi | closed, but offers after-hours pickup | eligible |
| Daytime Pantry | 1.0 mi | closed, no after-hours pickup | excluded `CLOSED` |
| Produce Co-op | 2.0 mi | accepts produce only | excluded `CATEGORY_NOT_ACCEPTED` |
| No-Van Mission | 1.2 mi | no transport | excluded `NO_TRANSPORT` |
| Short-Range Kitchen | 3.0 mi | travels at most 1 mi | excluded `OUT_OF_RADIUS` |
| Cold-Storage Pantry | 1.8 mi | no hot holding | excluded `STORAGE_INCOMPATIBLE` |

## Scenarios

Each scenario rebuilds the fixture and drives the same service functions that the HTTP routes and the voice agent
call (`createDonation`, `recordOrganizationResponse`, `requestOutboundCall`, `updateCallStatus`, `confirmPickup`,
`cancelPickup`, `confirmHandover`, `sweep`, the tracking service). Organization and restaurant steps run as those
parties, so permission rules are exercised too.

| Scenario | What is checked |
|---|---|
| Late-night availability | exact eligible set at 11:02 PM, overnight window handling, ranking order |
| Incompatible categories | each exclusion code; produce reaches only compatible organizations; unknown servings go to manual review; excluded organizations cannot reserve |
| Partial allocations | 25 + 15 of 40 meals; status moves partially matched → matched; over-requests and organization capacity are refused |
| Concurrent reservations | 15 races of two simultaneous 25-meal reservations against 40 meals: exactly one winner, zero over-allocation |
| Duplicate voice callbacks | retried outbound-call request and three simultaneous deliveries of one acceptance produce one call and one reservation |
| Unanswered calls | no answer is recorded, food stays available, the next organization can be called, and when every eligible organization fails the donation is unmatched with a reason |
| Transport limitations | `NO_TRANSPORT` and `OUT_OF_RADIUS` exclusions; no call can be placed; tight deadlines exclude late arrivals |
| Expired reservations | unconfirmed reservations expire after the TTL and release quantity; confirmed ones do not; a missed deadline expires the donation as unsuccessful |
| Cancelled pickups | reason required; only the assigned parties can cancel; quantity is released; completed pickups cannot be cancelled; only the real handover counts |
| GPS interruptions | not started → simulated → stale → unavailable → recovered → ended; the handover is unaffected |
| Confirmed handovers | nothing counts before handover; wrong codes and organization self-confirmation are refused; partial collection reopens the remainder and is reported as partial, not completed |

After every scenario an **accounting audit** re-derives each donation's quantities from the reservations table and
checks:
- no donation is over-allocated;
- no donation is marked completed without full collection;
- the analytics service's meals rescued equals the collected meal quantities in the database;
- every relevant donation has exactly one outcome.

## Matching performance

`matchingPerformance()` measures two things:
- **Intake latency.** This is end-to-end donation creation against the fixture, including validation, eligibility, ranking and database writes. It reports p50, p95 and max over 25 donations.
- **Ranking cost.** This is the time the pure `evaluateOrganizations` function takes over 1,000 synthetic candidates.

Timings depend on the machine and database, so compare runs on the same machine only.

## Showing the suite can fail

To confirm the checks are not vacuous, the over-allocation guard in `reserveQuantity` was disabled temporarily.
RescueBench then failed the partial-allocation scenario, and all 15 concurrent races over-allocated. The guard
was restored. Repeat this kind of mutation check whenever a scenario is added.

## Limits

- The data is synthetic. Real organizations answer calls late, change their minds, and misreport quantities in ways a fixture does not capture.
- Distances are straight-line and travel times use a fixed average speed (`config.matching.assumedAverageSpeedMph`). No road routing is involved.
- Voice calls are simulated at the service boundary. The benchmark does not measure speech recognition, the language model or Twilio delivery.
- GPS positions are simulated and flagged as simulated. They never show as live GPS.
