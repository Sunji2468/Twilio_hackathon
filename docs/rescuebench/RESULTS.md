# RescueBench results

> **SYNTHETIC BENCHMARK. Fictional restaurants, organizations and donations. Not real-world food rescue impact.**

Generated 2026-12-24T20:46:12.188Z from commit `e22f92b` on darwin arm64, Node v22.24.0, local PostgreSQL (throwaway schema).
Scenario clock: 2025-01-15T04:02:00.000Z (Tuesday 11:02 PM, America/New_York). Regenerate with `npm run bench`.

**11 of 11 scenarios passed · 108 of 108 checks passed.**

| Scenario | Checks passed | Time (ms) | Result |
|---|---|---|---|
| Late-night availability (11:02 PM) | 8 / 8 | 263 | pass |
| Incompatible food categories and storage | 12 / 12 | 198 | pass |
| Partial allocations across two organizations | 12 / 12 | 237 | pass |
| Concurrent reservations for the same food | 7 / 7 | 878 | pass |
| Duplicate voice callbacks and retried webhooks | 10 / 10 | 188 | pass |
| Unanswered calls | 9 / 9 | 202 | pass |
| Transport and travel-radius limitations | 8 / 8 | 191 | pass |
| Expired reservations and missed deadlines | 9 / 9 | 263 | pass |
| Cancelled pickups | 10 / 10 | 316 | pass |
| GPS interruptions during a pickup | 11 / 11 | 328 | pass |
| Confirmed handovers and rescue accounting | 12 / 12 | 361 | pass |

## Matching performance

Measured on this machine against a local database. Timings vary between machines and runs; compare runs on the same machine only.

- Donation intake including eligibility evaluation, ranking and database writes (25 donations, 7 candidate organizations): p50 21 ms, p95 27 ms, max 49 ms.
- Pure eligibility and ranking function over 1000 synthetic candidates: 133.31 ms per evaluation (409 eligible).
- Late-night availability (11:02 PM): createAndMatchMs = 64.
- Concurrent reservations for the same food: raceTrials = 15, raceP50Ms = 15, raceMaxMs = 43.

## Checks

### Late-night availability (11:02 PM)

| Check | Expected | Actual | |
|---|---|---|---|
| eligible set equals the organizations open now or offering after-hours pickup | `["afterHours","lateOwl"]` | `["afterHours","lateOwl"]` | pass |
| daytime pantry is excluded as CLOSED | `true` | `true` | pass |
| overnight shelter (open now, nearer) ranks above the after-hours collective | `"lateOwl"` | `"lateOwl"` | pass |
| donation is awaiting a match | `"awaiting_match"` | `"awaiting_match"` | pass |
| audit: no donation is over-allocated | `0` | `0` | pass |
| audit: no donation is marked completed without full collection | `0` | `0` | pass |
| audit: analytics meals equal the collected meal quantities in the database | `0` | `0` | pass |
| audit: every relevant donation has exactly one outcome | `1` | `1` | pass |

### Incompatible food categories and storage

| Check | Expected | Actual | |
|---|---|---|---|
| daytime excluded with CLOSED | `true` | `true` | pass |
| produceOnly excluded with CATEGORY_NOT_ACCEPTED | `true` | `true` | pass |
| noVan excluded with NO_TRANSPORT | `true` | `true` | pass |
| shortRange excluded with OUT_OF_RADIUS | `true` | `true` | pass |
| coldOnly excluded with STORAGE_INCOMPATIBLE | `true` | `true` | pass |
| 12 kg with unknown servings is held for manual review and nobody is contacted | `["needs_review",0]` | `["needs_review",0]` | pass |
| produce donation reaches the produce co-op and the overnight shelter only | `["lateOwl","produceOnly"]` | `["lateOwl","produceOnly"]` | pass |
| reserving for an excluded organization is refused | `"ORGANIZATION_NOT_ELIGIBLE"` | `"ORGANIZATION_NOT_ELIGIBLE"` | pass |
| audit: no donation is over-allocated | `0` | `0` | pass |
| audit: no donation is marked completed without full collection | `0` | `0` | pass |
| audit: analytics meals equal the collected meal quantities in the database | `0` | `0` | pass |
| audit: every relevant donation has exactly one outcome | `3` | `3` | pass |

### Partial allocations across two organizations

| Check | Expected | Actual | |
|---|---|---|---|
| first organization takes part of the food | `"partial"` | `"partial"` | pass |
| 15 meals remain available after a 25-meal partial acceptance | `15` | `15` | pass |
| status is partially matched | `"partially_matched"` | `"partially_matched"` | pass |
| requesting more than remains is refused | `"INSUFFICIENT_AVAILABLE"` | `"INSUFFICIENT_AVAILABLE"` | pass |
| second organization takes the remainder | `"accepted"` | `"accepted"` | pass |
| allocation is complete with nothing over-allocated | `{"reserved":40,"available":0}` | `{"reserved":40,"available":0}` | pass |
| status is matched | `"matched"` | `"matched"` | pass |
| organization capacity is enforced (overnight shelter holds 25 of 30) | `"EXCEEDS_ORG_CAPACITY"` | `"EXCEEDS_ORG_CAPACITY"` | pass |
| audit: no donation is over-allocated | `0` | `0` | pass |
| audit: no donation is marked completed without full collection | `0` | `0` | pass |
| audit: analytics meals equal the collected meal quantities in the database | `0` | `0` | pass |
| audit: every relevant donation has exactly one outcome | `2` | `2` | pass |

### Concurrent reservations for the same food

| Check | Expected | Actual | |
|---|---|---|---|
| over-allocations in 15 races of 25+25 against 40 meals | `0` | `0` | pass |
| every race had exactly one winner | `15` | `15` | pass |
| no race let both organizations reserve | `0` | `0` | pass |
| audit: no donation is over-allocated | `0` | `0` | pass |
| audit: no donation is marked completed without full collection | `0` | `0` | pass |
| audit: analytics meals equal the collected meal quantities in the database | `0` | `0` | pass |
| audit: every relevant donation has exactly one outcome | `0` | `0` | pass |

### Duplicate voice callbacks and retried webhooks

| Check | Expected | Actual | |
|---|---|---|---|
| a retried outbound-call request returns the same call | `[false,true,1]` | `[false,true,1]` | pass |
| only one outbound call row exists | `1` | `1` | pass |
| three simultaneous deliveries of one callback create one reservation | `1` | `1` | pass |
| duplicates are flagged and return the same pickup | `true` | `true` | pass |
| reserved quantity counts the callback once | `20` | `20` | pass |
| a second, different acceptance from the same organization is refused | `"ALREADY_RESERVED"` | `"ALREADY_RESERVED"` | pass |
| audit: no donation is over-allocated | `0` | `0` | pass |
| audit: no donation is marked completed without full collection | `0` | `0` | pass |
| audit: analytics meals equal the collected meal quantities in the database | `0` | `0` | pass |
| audit: every relevant donation has exactly one outcome | `1` | `1` | pass |

### Unanswered calls

| Check | Expected | Actual | |
|---|---|---|---|
| no answer is recorded on the match | `"no_answer"` | `"no_answer"` | pass |
| the food stays available and the donation stays open | `[40,"awaiting_match"]` | `[40,"awaiting_match"]` | pass |
| the next eligible organization can still be called | `"OK"` | `"OK"` | pass |
| when every eligible organization fails to answer, the donation is unmatched with a stated reason | `["unmatched",true]` | `["unmatched",true]` | pass |
| unanswered calls never count as rescued food | `0` | `0` | pass |
| audit: no donation is over-allocated | `0` | `0` | pass |
| audit: no donation is marked completed without full collection | `0` | `0` | pass |
| audit: analytics meals equal the collected meal quantities in the database | `0` | `0` | pass |
| audit: every relevant donation has exactly one outcome | `1` | `1` | pass |

### Transport and travel-radius limitations

| Check | Expected | Actual | |
|---|---|---|---|
| organization without transport is excluded with NO_TRANSPORT | `true` | `true` | pass |
| organization beyond its own travel radius is excluded with OUT_OF_RADIUS | `true` | `true` | pass |
| no call can be placed to an organization without transport | `"ORGANIZATION_NOT_ELIGIBLE"` | `"ORGANIZATION_NOT_ELIGIBLE"` | pass |
| with a 12-minute deadline, organizations that cannot arrive in time are excluded (CANNOT_MEET_DEADLINE) | `true` | `true` | pass |
| audit: no donation is over-allocated | `0` | `0` | pass |
| audit: no donation is marked completed without full collection | `0` | `0` | pass |
| audit: analytics meals equal the collected meal quantities in the database | `0` | `0` | pass |
| audit: every relevant donation has exactly one outcome | `2` | `2` | pass |

### Expired reservations and missed deadlines

| Check | Expected | Actual | |
|---|---|---|---|
| an unconfirmed reservation expires after the TTL | `["expired",1]` | `["expired",1]` | pass |
| expired quantity returns to available | `40` | `40` | pass |
| a reservation the restaurant confirmed does not expire on the TTL | `"confirmed"` | `"confirmed"` | pass |
| past the deadline with nothing collected, the donation expires | `"expired"` | `"expired"` | pass |
| expired donations count as unsuccessful, never as rescued | `[0,1]` | `[0,1]` | pass |
| audit: no donation is over-allocated | `0` | `0` | pass |
| audit: no donation is marked completed without full collection | `0` | `0` | pass |
| audit: analytics meals equal the collected meal quantities in the database | `0` | `0` | pass |
| audit: every relevant donation has exactly one outcome | `1` | `1` | pass |

### Cancelled pickups

| Check | Expected | Actual | |
|---|---|---|---|
| cancelling without a reason is refused | `"REASON_REQUIRED"` | `"REASON_REQUIRED"` | pass |
| another organization cannot cancel this pickup | `"FORBIDDEN"` | `"FORBIDDEN"` | pass |
| pickup is cancelled and its reservation released | `["cancelled","released"]` | `["cancelled","released"]` | pass |
| the full quantity is available again | `40` | `40` | pass |
| a completed pickup cannot be cancelled afterwards | `"INVALID_TRANSITION"` | `"INVALID_TRANSITION"` | pass |
| only the completed handover is counted (25, not 50) | `25` | `25` | pass |
| audit: no donation is over-allocated | `0` | `0` | pass |
| audit: no donation is marked completed without full collection | `0` | `0` | pass |
| audit: analytics meals equal the collected meal quantities in the database | `25` | `25` | pass |
| audit: every relevant donation has exactly one outcome | `1` | `1` | pass |

### GPS interruptions during a pickup

| Check | Expected | Actual | |
|---|---|---|---|
| before the collector starts, tracking is not started | `"not_started"` | `"not_started"` | pass |
| a fresh simulated position shows as simulated GPS (never as live) | `"simulated"` | `"simulated"` | pass |
| no update for longer than the stale threshold shows as stale | `"stale"` | `"stale"` | pass |
| a device that loses its fix shows as unavailable | `"unavailable"` | `"unavailable"` | pass |
| tracking recovers when positions resume | `"simulated"` | `"simulated"` | pass |
| the handover succeeds despite the interruption | `"completed"` | `"completed"` | pass |
| tracking ends after the handover | `"ended"` | `"ended"` | pass |
| audit: no donation is over-allocated | `0` | `0` | pass |
| audit: no donation is marked completed without full collection | `0` | `0` | pass |
| audit: analytics meals equal the collected meal quantities in the database | `20` | `20` | pass |
| audit: every relevant donation has exactly one outcome | `1` | `1` | pass |

### Confirmed handovers and rescue accounting

| Check | Expected | Actual | |
|---|---|---|---|
| reserved, confirmed and arrived food is not yet rescued | `0` | `0` | pass |
| a wrong confirmation code is refused | `"INVALID_CODE"` | `"INVALID_CODE"` | pass |
| the organization cannot confirm its own handover | `"FORBIDDEN"` | `"FORBIDDEN"` | pass |
| collected quantity records what was handed over (25 + 10) | `35` | `35` | pass |
| the 5 meals not collected reopen for matching | `5` | `5` | pass |
| meals rescued equals confirmed handovers only | `35` | `35` | pass |
| a donation collected in part is partial, not completed | `{"completed":0,"partial":1}` | `{"completed":0,"partial":1}` | pass |
| a fully collected donation is completed and adds its meals | `[1,55]` | `[1,55]` | pass |
| audit: no donation is over-allocated | `0` | `0` | pass |
| audit: no donation is marked completed without full collection | `0` | `0` | pass |
| audit: analytics meals equal the collected meal quantities in the database | `55` | `55` | pass |
| audit: every relevant donation has exactly one outcome | `2` | `2` | pass |

