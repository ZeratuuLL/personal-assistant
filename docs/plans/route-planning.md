# Route planning tool — combined plan and reference spec

Revision: D2. Status: implemented locally and source-reviewed; three live retrieval scenarios passed.
Date: 2026-09-13 UTC. Supersedes research revision C because the user explicitly
included driving arrive-by and authorized implementation in a separate worktree.

## Objective and scope

Give agents one small API-based tool for straight-line and route distances,
driving traffic duration/ETA, public transit and rail-only travel, a selected
departure, and a recommended departure for an arrival deadline. Keep endpoint,
time, buffer, data source and uncertainty explicit. APIs are the primary path;
there is no browser parser, account creation, billing change, booking, calendar
write, monitoring or agent wakeup in this feature. MCP and walk/bicycle-only
routing are deferred; ordinary CLI plus discoverable skill is the first interface.

## Design and evidence

Google Routes Compute Routes is the backend. Native arrivalTime applies only to
TRANSIT; DRIVE uses a bounded set of departureTime queries. Past explicit
non-transit departures are prohibited by the reference. Current/future driving
uses TRAFFIC_AWARE_OPTIMAL and the default BEST_GUESS. staticDuration is a
historical baseline without live traffic, not a free-flow guarantee. Transit
allowedTravelModes is a preference; hard rail-only requests validate actual steps.

Primary sources checked during planning:
- [Compute Routes](https://developers.google.com/maps/documentation/routes/reference/rest/v2/TopLevel/computeRoutes)
- [Traffic settings](https://developers.google.com/maps/documentation/routes/config_trade_offs)
- [Transit](https://developers.google.com/maps/documentation/routes/transit-route)
- [Geocoding v4 addresses](https://developers.google.com/maps/documentation/geocoding/geocoding)
- [Geocoding v4 place IDs](https://developers.google.com/maps/documentation/geocoding/places-geocoding)
- [Places Text Search](https://developers.google.com/maps/documentation/places/web-service/text-search)
- [Pricing](https://developers.google.com/maps/billing-and-pricing/pricing)
- [SKU triggers](https://developers.google.com/maps/billing-and-pricing/sku-details)
- [Routes policies](https://developers.google.com/maps/documentation/routes/policies)

Google covers the requested modes in one service. HERE is the strongest alternative
if native driving arrival-time or park-and-ride becomes central. Mapbox alone
lacks transit; OpenTripPlanner requires regional feeds/hosting; Maps Grounding
Lite lacks selected times and live traffic. Website routing worked in one earlier
research example, but proves neither API parity nor utility acceptance.

## Public interface and input contract

`bin/route-plan plan` supports flags or `--request-file FILE` (`-` for stdin), with
plain text by default and `--json` for a versioned structured response. Both paths
use the same validation and execution. Reject unknown fields and contradictory
inputs before network or credential access. No secret may be supplied in requests.

JSON inputs:
- origin/destination: one of `{address: TEXT}`, `{query: TEXT}`, `{place_id: ID}`,
  `{lat_lng: {latitude: NUMBER, longitude: NUMBER}}`. A string means a full address.
- modes: unique list of `drive` and/or `transit`, default `[drive]`.
- depart_at: `now` (default) or timestamp; mutually exclusive with arrive_by.
- arrive_by: timestamp, seeks an arrival with buffer; covers both modes.
- arrival_deadline: optional timestamp to evaluate a known departure, incompatible
  with arrive_by. It does not alter Google's departure-based route request.
- earliest_departure: only valid with drive arrive_by; default request-received time.
- time_zone: optional explicit IANA zone; required for offset-free local times.
- buffer_minutes: finite nonnegative number, default 0, maximum 1440, always shown.
- transit_preference: `any` or `rail` (default any); rail_only: boolean (default false).
  Transit options require transit mode. rail_only also sends the rail preference.
- units: metric or imperial (default metric), presentation only.

CLI offers ordinary --origin/--destination full addresses; explicit alternative
--origin-query/--destination-query, --origin-place-id/--destination-place-id,
--origin-coordinates/--destination-coordinates. Repeated --mode selects comparison.
`auth status` checks readable enrollment only; `auth enroll` reads a secret from a
hidden interactive TTY prompt. No automatic enrollment or Cloud configuration.

Timestamps must include a date/time. Accept RFC3339 offsets directly. An offset-free
local timestamp must round-trip through the supplied IANA zone without a DST gap
or ambiguity; otherwise require an explicit offset. Never inherit host timezone.
All arithmetic is UTC; output uses the supplied zone, otherwise explicitly UTC.
The skill resolves relative dates and place ambiguity from user context. Travel
departure time does not schedule a subagent to run later.

## Locations, distance and credentials

Use Geocoding v4 for an address or place ID, and Places Text Search (New) for
explicit named-place query, pageSize 3 with a narrow mask including ID, display
name, formatted address, coordinates, types and attribution. Coordinates bypass
resolution. Accept exactly one precise candidate; multiple, partial, or only
coarse locality/country/route matches require clarification with labeled candidate
IDs. Do not attempt fuzzy ranking to override ambiguity or silently try another
resolver. A full address may need a more precise entrance for a large venue.
Resolve once and share that exact pair across modes and probes. Requests use
place IDs when available, otherwise given coordinates. Compute approximate
surface great-circle distance (mean Earth radius, haversine) from resolved points;
label it approximate and distinct from Google road/station-snapped route distance.
An ellipsoidal geodesic dependency adds precision unnecessary for this planning use.

Use Python 3.12 with existing uv/httpx lock and standard-library zoneinfo and math.
A small isolated macOS Security-framework ctypes wrapper stores the key in one
non-synchronizable generic-password item, service personal-assistant.routes.google,
account default. Reads disable OS interaction and restore the previous setting;
setup permits normal OS authorization and uses hidden TTY entry. Use SecItemUpdate
for replacement, SecItemAdd only when missing, preserving an old key if update
fails. Never delete-and-readd, weaken ACLs, or expose secret in argv, environment,
chat, logs or error payloads. Avoid keyring's delete-before-add implementation and
the airline-specific signed credential helper. Native access is isolated/testable;
unsupported OS and Keychain denial have actionable errors. Enrollment does not
prove key validity, API enablement or billing.

## HTTP boundary and accounting

Fixed Google endpoints only; key goes in X-Goog-Api-Key, no redirects and no
ambient proxy configuration. Use minimal response masks, no polyline or raw body
output, no persisted provider results. Classify missing setup, invalid key,
API disabled, key restrictions, billing, quota, transport/provider failure and
malformed data separately when provider evidence permits. Do not echo raw provider
errors or headers; unknown 403 remains access_denied rather than inventing cause.

One shared operation deadline of 60 seconds, maximum 18 HTTP attempts including
retries, maximum 2 retries across the invocation and 1 per logical request.
Per-attempt timeout is bounded by remaining time and 10 seconds. Retry transient
transport, 408, 429 and 5xx once when Retry-After is absent or <=2 seconds; permanent
quota/config reasons are not retried. Stop on long Retry-After, never sleep beyond
deadline. Driving search has an additional 10-attempt cap (including retries).
Sequential execution is sufficient for V1; each mode failure preserves other
completed results. All attempts count, even failed requests. Return per-service,
per-mode counts and inferred SKU categories, explicitly not actual billing data.

Driving traffic requests are Compute Routes Pro (currently 5,000 no-cost monthly,
then $10/1,000 in first paid band); simple transit is Essentials (10,000, then $5).
Geocoding has its own allowance; named searches request Text Search Pro fields.
A user-level arrive-by request is several Pro calls, not one. Do not estimate an
account bill from these counters. A demo key may support prototype Routes and
Geocoding without billing, but coverage and quotas require live verification;
Places may require a normal configured key. Do not obtain or accept terms silently.

## Driving timing and arrive-by search

Known departure: route duration + queried departure = estimated arrival. For now,
omit departureTime, record dispatch and completion instants; expose the dispatch
ETA and a completion-adjusted ETA estimate (completion + duration). For deadline
comparison, both estimates meeting the cutoff means meets, both missing means
misses, and straddling means uncertain_due_to_query_latency. Neither is a bound
or guarantee; traffic may change during the request. Future timestamps must still be future at dispatch;
expired input yields actionable stale_departure. Provider fallback that loses the
requested traffic basis leaves route details displayable but deadline feasibility
unknown and cannot yield an arrive-by recommendation.

Arrival cutoff T = arrive_by - buffer. Earliest E = explicit earliest or received
now. Operational lower bound L = max(E, ceil-to-minute(now + 2 minutes)); report the
requested E and effective L so this guard is visible. Search only [L,T]; omitted E means request-received time. A wide window reduces
coverage under the same request cap and is disclosed. A narrow/empty window returns
no_suitable_departure, not physically impossible. Candidate timestamp must remain
at least 30 seconds in the future before dispatch.

Bounded heuristic, never a monotonic boundary proof:
1. Query T for a duration seed. Then query floor-to-minute(T - observed duration),
   clipped to [L,T]. Iterate this correction for at most 4 unique probes total.
   Track visited timestamps; stop corrections at cycles or duplicate proposals.
2. If no feasible checked sample exists, use up to 2 unique coarse probes at L and
   midpoint(L,T). An empty route at one time does not eliminate any interval.
3. If a feasible checked sample exists and a probe remains (maximum 7 unique
   exploratory probes), try one midpoint between latest feasible and nearest later
   checked timestamp. This improves a candidate, with no global optimality claim.
4. Select latest feasible observed departure and query that exact timestamp again.
   Reserve up to 2 logical verification calls, counting retries in the 10-attempt
   mode cap; exploration must preserve 2 attempts. If final result expires, loses
   traffic evidence or misses T, optionally verify the next-earlier feasible sample.
   No tolerance permits arrival later than T. A candidate is successful only after
   exact fresh verification and still-future departure at completion.
5. Statuses distinguish evidence: verified_candidate requires the final requery;
   no_suitable_departure means the bounded exploratory schedule completed without
   material failure, at least one valid traffic-aware route was observed, and none
   met T; no_route_at_checked_times means all completed samples were empty with no
   material failures. search_incomplete means timeout, exhausted retry budget,
   expiry, provider failure, or failed verification prevented a supported conclusion.
   An empty operational window also returns no_suitable_departure with an explicit
   window reason and zero samples. None proves physical impossibility. Return a
   verified candidate as “latest verified among checked samples; not proven the
   latest possible departure.”

Every sample records requested departure, dispatch/completion times, status,
duration, arrival, traffic basis and HTTP count. Text summarizes samples; JSON
retains provenance. Travel time is an estimate, no guarantee or confidence interval.

## Transit and deadline evaluation

Use native arrivalTime=T or selected departureTime, no driving routingPreference.
Request alternative routes for rail preferences/rail_only, one HTTP request.
Validate actual step vehicle enums for rail_only (walking allowed, at least one
rail step required); reject buses/ferries/unknown vehicles with
no_matching_itinerary, not proof no train exists.

Normalize every step's mode, staticDuration and transit stop anchors. Validate
chronological order across transit legs and sufficient walking transfer duration.
Journey departure = first boarding minus all access walk durations; final arrival
= last alighting plus all egress walk durations. Missing anchors/walk durations or
inconsistent chronology yield timing_unknown. Do not substitute readiness plus
route.duration. Show readiness, actual journey departure, initial wait, boarding
and alighting stops/times, line/vehicle, transfers, total walking, itinerary elapsed
and total elapsed from readiness separately. Cross-check route duration for gross
inconsistency with derived itinerary. Walking-only transit response has no transit
itinerary and is reported explicitly. Do not claim real-time transit delays without
provider evidence or ticket/seat availability. Arrive-by transit must start in the
future and meet T. Depart-at transit must not start before readiness.

Deadline evaluation uses derived/verified arrival plus buffer, signed slack or
shortfall; unknown evidence produces unknown feasibility. Parking, airport security
and indoor venue movement are only covered by the user's buffer, not invented legs.

## Output, files and verification

Version route-plan.v1 JSON: status, normalized request, resolved endpoints,
straight_line_distance_meters, per-mode results, request_accounting, source and
warnings. Top-level partial preserves successful mode results and displayable degraded
routes; a sole degraded driving route is partial with unknown deadline feasibility.
This resolves the status ambiguity identified in code review without labeling
traffic fallback as a fully reliable success. Plain text is short
and uses the same facts, with resolved labels, distances, departure/arrival, timing
basis, deadline buffer/slack and request count. Always include Google Maps textual
attribution and provider attribution returned by Places, plus a review link. Maps
URLs do not encode the requested planning time; explicitly say so. No route cache
or private-location diagnostic log. Consumers must respect Google retention/display
terms; this implementation is not a blanket assessment of every LLM host's terms.

Files: packages/route_planning/{models,credentials,client,timing,search,planner,
render,cli}.py; tests under packages/route_planning/tests; bin/route-plan;
skills/route-planning/SKILL.md; docs/route-planning.md; this combined plan/spec.
Use existing pyproject.toml/uv.lock; no new dependency needed. README gets only a
small discovery link. Existing airline, hotel and workspace utilities are unchanged.

Sequence: align D2 and save this spec; implement independent components with
isolated workspaces where parallel writing is useful; focused regression tests;
normal CLI smoke tests; fresh consumer live acceptance; inspect diff and create a
draft PR if GitHub is available; separate Claude review of exact PR head/spec;
fix valid findings and obtain updated review. No merge authorized by this plan.

Verification commands: uv run python -m unittest discover -s
packages/route_planning/tests -v; bin/route-plan --help; skill-creator
quick_validate.py skills/route-planning. Run existing checks for any changed shared
integration. Tests cover DST folds/gaps, time offsets, same-point/antimeridian
haversine, strict location ambiguity, HTTP secret/error/redirect/retry boundaries,
shared budgets, deadline arithmetic, nonmonotonic traffic/cycles, final revalidation
failures, near-now expiry, transit access/wait/transfers/missing fields, hard rail
validation, partial modes, SKU counts and text/JSON contract.

Fresh consumer acceptance: provide only the skill and a realistic task to compare
Seattle Space Needle to SEA, drive and rail-oriented transit, generated future
departure/deadline with 10-minute buffer; separately drive arrive-by and current
drive. One ordinary documented command per case, actual provider data. Record
latency, counts, source and usability. A real missing-key/setup result is a valid
fallback check only; live retrieval remains blocked until secure enrollment and
the same ordinary call is repeated. Mocked provider tests never count as live
acceptance. Do not call the feature complete with this gate blocked.

## Risks, recovery and critique record

Main risks: regional coverage, coarse endpoints, future traffic uncertainty,
nonmonotonic candidate estimates, short windows, API enablement/quota and device
Keychain access. Recover with explicit partial/error output, bounded retries,
secure enrollment guidance and a review URL; never silently switch time/mode/place.
No destructive migration: remove new entry point/skill to roll back; credentials
remain device-local. Missing key is expected to be the only human setup dependency.

Research C was independently explored and aligned by parent Codex and Claude.
For D2, Claude and a separate Codex planner independently proposed implementation
and critiqued C. Parent accepts explicit Places queries (v4 address geocoding cannot
resolve arbitrary POIs), separate credentials and bounded search. Parent rejects
Claude's 120-second feasibility tolerance; deadline success is exact. The reference
explicitly prohibits past driving timestamps, correcting Claude's contrary reading.
Parent accepts the Codex planner's operational guard and exact revalidation but
reduces grid calls in favor of fixed-point first plus limited coarse fallback.
Python avoids new timezone/geodesic dependencies; approximate great-circle was the
original promised distance. A small Security binding avoids argv exposure and
keyring's delete-before-add update behavior. Parent Codex aligns with D2 subject to
other-provider review. External session IDs/raw outputs remain in local scratch.

D2 incorporates the independent Codex planner's three material corrections: no
implicit 24-hour truncation, latency-adjusted ETA is an estimate rather than a
conservative bound, and explicit failed-search status criteria. Claude aligned D1
and accepted the credential/timing decisions, but described a grid not present in
D1; D2 review explicitly reiterates fixed-point-first plus two coarse fallback
probes, not a five-point initial grid. Source remained unchanged until the D2 alignment recorded below.

D2 alignment completed before source implementation: Claude Code explicitly
aligned with exact D2 after reading the integrated revision and the independent
Codex critique, acknowledged the fixed-point-first correction, and found no
remaining material blocker. The independent Codex planner explicitly aligned with
exact D2 and confirmed all three requested corrections. Parent Codex also aligns.
Both planning sessions completed successfully; no source files were modified by
reviewers. Live provider acceptance was pending at planning completion.

## Implementation and acceptance evidence

Implementation follows D2 in isolated worktrees: Python CLI/skill, typed API
resolver, bounded traffic-aware search, stop-anchored transit timing, consistent
text/JSON output and separate Keychain storage. No dependency or shared TypeScript
integration changes. Automated fixture tests validate timing, request formation,
partial results, budgets and credential boundaries; these do not establish live
provider correctness. The skill validator passed using the system Python runtime.

Fresh consumer acceptance on 2026-09-13 UTC: an independent agent read only the
skill/tool guide and ran ordinary documented trip commands for Seattle full
addresses. The drive/transit departure comparison (08:00 Monday September14,
09:15 deadline, 10-minute buffer) and driving arrive-by (09:00, 15-minute buffer)
both returned setup_required, exit2, with the expected hidden-enrollment guidance.
Normal execution approval resolved the environment's initial uv-cache restriction.
No browser, credential improvisation or mock provider was used in this acceptance.
The interface was judged clear. This is a PASS for missing-key fallback only.

At the initial acceptance attempt, live route retrieval was blocked pending
user-owned Google Maps API-key enrollment. No distance, traffic prediction,
transit itinerary or recommended departure had passed real-provider acceptance.
The follow-up after enrollment is recorded below. Raw commands/output/latency and
session metadata remain in local scratch; the tool stores no route-response cache.

The final HTTP boundary enforces the operation deadline during socket/TLS reads,
slow raw/compressed streams and DNS. DNS runs in a short-lived process receiving
only fixed public Google hostname/port; timeout kills and reaps it. Numeric TCP
connections preserve the original Google TLS hostname. A small isolated private
httpx transport backend hook is covered against the existing locked httpx 0.28.1 /
httpcore 1.0.9; dependency upgrades must rerun those checks. Real loopback header/body
trickle tests and a sleeping resolver-process cleanup test pass. No Google key or
private location enters the DNS process. These are network regression checks, not
real Maps acceptance.

Local Claude code review of implementation snapshot bee8bb0 (no PR, publishing
blocked by automatic approval review) found two follow-ups: a sole degraded driving
route should remain a displayable partial result, and a fresh current-driving /
named-place scenario was missing. The first is resolved by explicitly retaining
partial data while withholding deadline confidence, with a CLI regression. A new
fresh consumer ran the ordinary current-drive request using named Places queries;
it returned the expected setup_required response in about 0.113 seconds after
normal execution approval. This covers input/setup fallback only: no Places request
can execute before key enrollment. At that point comparison, arrive-by and
current-drive retrieval remained blocked until enrollment and repeated actual calls.

Parent review additionally reproduced malformed transit vehicle metadata raising an
unhandled TypeError, which could discard another mode's successful response. Strict
bounded text validation now turns this into a per-mode provider_invalid_response;
regressions retain the other mode and validate overnight transit timing. The HTTP
private hook now rejects unverified dependency versions before constructing the
transport; supported versions match uv.lock. Source-level corrections stay within
D2; the degraded/partial wording resolves the review's status-contract ambiguity.

Final local review record (2026-09-13 UTC): Claude Code reviewed source head
`97c3d9238e849ac7f5c0a4ce93b7fc75b5b755ee` against base
`2402657accf7e1642890459061f3fe95acfd634f` and spec D2. Verdict: source-review
approved, with no remaining blocking source findings. The reviewer inspected the
actual fixes and regressions, confirmed all six reported resolutions, and retained
the live-acceptance blocker. The full suite passed: 86 tests, including real
loopback network and resolver-process checks; diff whitespace checks passed.
This record-only update does not change the reviewed runtime or test code.

At that local review, no PR existed: automatic approval review had rejected
publishing without explicit permission. The user subsequently authorized creating
the PR and requesting Claude Code review. The post-creation verdict and any
finding dispositions will be recorded in the PR discussion for the exact head
commit and spec revision; earlier local reviews do not replace that review.
At that review, native Keychain enrollment and Google API retrieval had not been
live-tested; the required post-enrollment follow-up is recorded below.

## Live acceptance after key enrollment

On 2026-09-13, the user reported enrollment, and the ordinary auth-status command
confirmed that the device Keychain key was readable without exposing its value.
A fresh independent consumer read only the skill and tool guide, then used the
documented CLI for all three required scenarios with actual Google responses.
All commands completed with exit 0. No source changes, alternate provider, mock
data, credential changes or endpoint guesses were needed. The initial uv-cache
sandbox restriction was resolved through normal execution approval for the same
ordinary command.

| Scenario | Observed result | HTTP attempts |
| --- | --- | --- |
| Current driving, named Space Needle to named SEA | Both Places resolved; drive ok; 22.1 km road, 19.4 km approximate straight-line, 20.7-minute traffic estimate | 3: two Places, one drive |
| Full-address comparison, September 14 at 08:00 PDT; 09:15 deadline, 10-minute buffer | Both modes ok; drive arrives 08:23:15, rail-preferred transit 09:02:52; both meet the 09:05 cutoff | 4: two Geocoding, one drive, one transit |
| Same full addresses, September 14 arrival by 09:00 PDT, 15-minute buffer | verified_candidate: depart 08:20, estimated arrival 08:44:20; explicit requery matches and meets the 08:45 cutoff by 40 seconds | 7: two Geocoding, five drive |

Source: [Google Maps](https://maps.google.com/). The comparison and arrive-by calls
reported 1.206 and 0.761 seconds of operation time, respectively, with no retries.
Those times exclude orchestration/approval overhead and are observations, not a
latency guarantee. The current plain-text call did not expose an exact operation
elapsed time, so no precise latency claim is made for it.

Parent independently checked UTC/PDT conversions, buffer cutoffs, per-mode
feasibility, transit readiness versus waiting/journey time, and the exact driving
verification sample. Transit elapsed from 08:00 readiness was 62m52s, including
7m38s initial waiting; the derived journey was 55m14s. Its one-second difference
from provider duration was visible, without changing the arrival or cutoff check.
The named airport and literal street-address inputs resolved to different provider
points; results retain their respective resolved endpoints. These tests do not
establish airport-terminal access, regional coverage, strict rail-only behavior,
live transit delays, a globally latest departure, or guaranteed arrival.

The three required live retrieval gates are passed. Claude Code independently
cross-checked the actual consumer evidence against D2, re-derived the timing and
buffer arithmetic, and verified the checked-departure search trace. Verdict:
all three scenarios PASS, with no blocking discrepancies. This acceptance applies
to execution head `7cae277976291495e887e3168981febd7f030114`. Runtime and tests
remain unchanged from source-reviewed head `97c3d9238e849ac7f5c0a4ce93b7fc75b5b755ee`;
the prior source approval and 86-test regression result still apply. This final
record-only update changes no runtime, test or skill behavior. The user-authorized
publication and post-creation review are tracked separately as recorded above.

Pre-publication repository checks passed: `npm run check`, and `npm test` with
299 passed and 89 skipped. The first standard-suite attempt stopped two setup
tests because this fresh worktree lacked the generated browser-extension bundle;
building it with `npm run build:browser-extension` resolved that prerequisite and
the full suite passed. No shared source or dependency lock file changed.
