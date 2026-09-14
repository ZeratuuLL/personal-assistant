# Personal Assistant

A personal assistant harness layer for Codex and Claude Code. Skills load
automatically. This README is for development, not ordinary user assistance.

## Design principles

- One tool request owns source/profile selection, session reuse, credential login,
  fetching and bounded recovery. Agents should not orchestrate those internal steps.
- Prefer background, nonvisual access; allow visible human login as the final
  fallback when session reuse and saved credentials cannot finish. Return short, organized plain text with clear
  prices/units, freshness and actionable failures; keep page noise inside the tool.
- Apply hard requirements at the earliest stage that has enough verified data.
  Share filtering and cache-coverage rules across sources; keep website parsing
  and native selections in each adapter. Skip secondary reads for excluded flights.
- Keep credentials in macOS Keychain and private browser state outside checkouts.
  Never put secrets in chat, arguments, logs or Git. Verify the selected account;
  a signed-in browser alone does not prove it belongs to the requested profile.
- Separate credential storage, authentication and information access. Supporting
  one does not establish the others. Provider flows and pricing can differ.
- Preserve existing user state, avoid silent stale-cache fallback, and distinguish
  network/challenge failures from expired sessions. Never bypass verification.
- Use uv for Python and locked dependencies. Keep skills and tools reusable across
  assistant products and devices; device credentials stay local.
- Start collaborator reviews with a brief description of fixes, new behavior and
  validation. Share additional diagnostics only to answer specific review questions.
- New or materially changed tools need a fresh subagent's realistic end-to-end
  task through the documented interface. Record observed success, failure and human
  intervention. Fixtures or session reuse cannot prove live password acceptance.

## Accessors and current progress

| Source | Access method | Observed support |
| --- | --- | --- |
| Alaska | Dedicated background Chrome; website response parsing | A fresh consumer fetched November SEA–LAX outbound and selected-return choices live in 27 and 21 seconds. Currency and automatic password recovery need separate verification. |
| Delta | Ordinary-Chrome extension; website parsing | A fresh consumer fetched November SEA–LAX outbound and selected-return choices live in 66 and 39 seconds without human help. An October SEA–JFK request still fails currency validation on a partially loaded list; reliability across layouts remains unresolved. |
| United | Ordinary-Chrome extension; website parsing | The three-airline consumer test completed November SEA–LAX search after human verification: initial retrieval took 180 seconds including that interaction; selected returns reused the session and took 115 seconds. Speed remains unresolved. |
| IHG | Separate hotel worktree, saved browser session | Hotel implementation is developed separately; this branch does not yet integrate its credential recovery. |
| Marriott / Hilton | Planned | No hotel accessor implemented here. |

One fresh subagent completed a live SEA–LAX November 16–19 comparison through the
skill and ordinary tools: five selected-return recommendations, with Alaska, Delta
and United represented. Every successful call fetched live data; United needed
human verification. This is a working example, not universal route acceptance.

All three flight sources support one-way searches by omitting the return date.
Trips arriving and departing at different airports use two independent one-way
searches, with separate ticket prices. Delta/United remain limited to one adult
and cash. Live Florida consumers verified Alaska one-way retrieval and United
SEA–MCO with zero nonstop matches; a separate United SEA–LAX search returned
nonstop USD154 fares. Delta currency coverage and large United result lists
exposed parser failures. Their fixes are installed and regression-tested. With
Delta deferred by the user, a Florida consumer completed both Alaska and United
for November6 outbound and November13–15 returns. Alaska provided five nonstop
pairs; United returned no matching nonstops. United returns took42–54 seconds
per successful live request; one transient browser read required a retry.

A later October comparison completed 22 live Alaska Main/nonstop searches in
10.7–17.5 seconds each. United reached a password page less than two hours after
a successful live search; credential recovery handed over to human login without
a recorded password form action and eventually timed out. Session lifetime and
automatic recovery reliability remain unresolved.

Flight search supports local filters, per-person pricing and a one-week cache with
forced refresh. Cached results are tied to the verified account for each source.
Delta and United can skip details and fare groups outside hard time, stops, duration and
cabin limits. A narrowed capture can serve later narrower searches; broader
requests fetch again unless a suitable cached capture exists.
Alaska currency is still unverified; booking is outside scope.
The shared flight setup command supports Alaska, Delta and United: enroll missing
credentials, establish the selected account session and verify it. It reuses the
existing Keychain dialog and login flow. Fresh Delta setup passed in 41 seconds
using the stored session without human help; United setup still needs live acceptance.
Credentials can be stored independently of an accessor once enrollment supports
that source. Stored credentials do not mean its password or login was verified.

The Firefox container experiment keeps source/profile sessions isolated inside one
managed browser. Both United and Delta needed another human login within hours;
longer sessions have not been demonstrated. The experiment now focuses on actual
flight-search time through the ordinary tool. A live United search returned
three nonstop Main-fare choices in about 32 seconds of harness execution, but a
fresh-date consumer request timed out after 29 seconds. Delta
reached account verification but then failed while executing the search form; no
fares were returned. A matched Chrome control also needed human verification, so
a speed advantage remains unproven. The flight skill and public commands are
unchanged; installation packaging is deferred. Firefox searches now run without
search deadlines so slow completions can be measured. Cancellation and account
verification remain in place; login recovery is measured separately. A fresh
skill consumer returned United Main/nonstop fares in 77.9 seconds; its next Delta
request verified the account but then spent about9.7minutes preparing/searching
before ending cancelled without fares. The old console verification prompt had
misled us about where it was waiting; human participation is not confirmed. This
small pilot does not establish a timing distribution or a Firefox speed advantage.

The latest Firefox Delta fixes address a missed airport input and late account
confirmation; both passed code review and focused checks. The next ordinary
request reached the results URL but received a protection document and no fares.
It was interrupted after14m35s, not a completed latency measurement.

A native-headless Firefox probe returned Delta fares, but the first ordinary
consumer lost its newly verified login when switching back to background search.
The launcher was terminating Firefox without reliably saving recent session state.
The tool now asks Firefox to quit normally and verifies the final session write
before restarting. A fresh skill consumer then completed the entire flow: human
verification, automatic continuation, background restart and six live Delta
Main/nonstop choices. The December 20 SEA–LAX request took 204.6 seconds including
login recovery and human verification; retrieval after continuation took 29 seconds.
The first three Main Classic fares were USD249 per person. All 480 enabled tests
and a separate real browser restart fixture pass. This proves that example works;
longer session life and a speed advantage over Chrome remain unproven.

The repeated Chrome/Firefox benchmark covered four routes and both airlines,
with three repetitions planned. Login verification blocked all four browser/airline
combinations before repeated comparisons completed. Only two Delta Firefox initial
searches succeeded (17.3 and 22.1 seconds, different requests); there are no matched
successful pairs or completed round trips, so no average speed comparison is
supported. Connecting-flight dialog mismatches and an unsupported Honolulu fare
layout prevented retrieval. A reviewed candidate now stops the unsupported-dialog
hang and records bounded layout diagnostics; the underlying retrieval fixes still
need live evidence. This candidate is installed after restoring the earlier benchmark
bundles. See the existing
[Firefox experiment plan](docs/plans/firefox-account-setup.md) for the measured coverage.

## What we tried and learned

- **Checkout-local profiles** caused repeated setup across worktrees. Device-local
  profiles now preserve sessions independently of branches and checkouts.
- **Clean browser exits and abandoned locks** exposed session/locking problems.
  Session restoration, owned-tab cleanup and OS-held locks address that lifecycle;
  they cannot prevent a provider from expiring its session.
- **Headless airline access** works for Alaska searches. United repeatedly hit
  HTTP2 errors; Delta returned HTTP 444 for required page data. Those results do
  not establish bad credentials or prove every background approach impossible.
- **Hidden headed tabs, WebKit and alternate Chrome launchers** did not establish
  a reliable end-to-end replacement. A launched Chrome also crashed. These paths
  are secondary; adding launch variants alone did not solve authentication.
- **Direct Alaska requests** returned schedules, but fare/return differences left
  parity unverified. They have not replaced the working search adapter.
- **Ordinary-Chrome extension requests** first reached Delta where managed browsers had
  failed. Early probes established transport; later account and search results are listed above.
  The original prototype tied installation to an alias. The new package uses one
  device connection with profiles selected per request; live generic connection is verified.
- **Full-page load waits** blocked usable login forms while a resource remained unfinished. A controlled Chrome fixture reproduced this; the updated runner uses document readiness and records distinct failure causes. Live provider recovery still needs verification.
- **Extension updates** originally required a desktop Reload click. A packaged
  local update page now activates changed code through Chrome’s supported API;
  remote activation was verified without restarting Chrome or new permissions.
- **Delta’s standalone login route** reset guest state during checks. Checks now use the homepage; recovery opens its observed login dialog. An early response observer is best effort, with a later check retained. Controlled tests and live recovery/reopen passed; long-term reuse still needs proof.
- **Human completion initially stalled** because the account response could arrive
  before the periodic observer. Observing navigation earlier fixed the controlled
  reproduction and fresh-consumer task. United manual completion and account verification
  after reopening are now verified; automatic password acceptance is a separate claim.
- **United return pages** normalize the passenger field and load fare families only
  after expansion. Strict parsing initially rejected a valid return; observed
  formats and complete panel capture now have explicit checks.
- **Delta flight responses** lacked a verified live pricing/return contract. The active adapter now reads the website’s explicit result count, fare panels and flight details. Multiple research tabs changed shared search state; query checks prevent accepting another search’s results. Lazy panels and Sold Out fares need explicit handling.
- **United account parsing** initially omitted the payload’s `data` envelope because fixtures repeated the same wrong assumption. Tracing the website’s public response wrapper exposed the mismatch; strict parsing and fixtures now use that contract.
- **Session polling deadlines** could give a final readiness check just one millisecond, then close a healthy tab. A deterministic reproduction confirmed it; optional polls now reserve time for a readiness check within the existing deadline.
- **Return-search cost and form timing** caused separate failures: United spent most of its time reading fare panels; Delta finished airport preparation at the polling boundary without submitting. Selected-return searches now skip discarded outbound fares, and a ready Delta form gets one final validated first submission. Delta and United live returns now pass.
- **Premature readiness failures** closed United’s tab after one slow read-only probe, before the broader readiness allowance expired. Bounded retries of that probe now recheck the tab and origin; the next ordinary live return search passed. Flight selections and password submissions are not retried by this fix.
- **Repeated panel calls** added substantial overhead to United’s116-second search. Combined panel reads halved page calls, but a fresh live search still took130 seconds (27 connecting,100 in browser work); speed remains unresolved. Reusing verified readiness later cut that counter from30 to2 seconds, but browser work stayed about101 seconds; it did not establish a speedup, so that extra readiness path was removed. A delayed page timer also exposed a timeout race, so the tool enforces the same panel deadline outside the page.
- **Operating-airline filtering** silently removed every Delta/United option because
  their captures contain marketing codes but no verified operator code. These
  sources now reject that restriction explicitly before cache or browser work.
- **Filtering after capture** caused United to open panels for flights the user
  had already ruled out. Early filtering now passes packaged browser checks with
  identical choices and fewer panel reads. Delta now uses the same shared rules;
  its initial implementation had dropped the scope and expanded every panel.
  Delta's fresh live request succeeded with automatic credential recovery, but an
  identical follow-up failed query validation. Neither establishes a speedup;
  A later fresh United search after login verification completed in 31 seconds;
  this is a successful live sample, not a controlled speed comparison.
- **Website result/form changes** blocked otherwise authenticated October searches: United initially exposed 35 of 39 flights behind Show all; Delta renamed its airport controls. The adapters now reveal the complete United list before filtering and recognize both observed Delta control IDs. Later searches exposed unavailable United fare cells, Premium Plus and Economy without Basic; those variants now have explicit parsing. Delta also reached a result-row count mismatch. Browser regression tests cover the changes; current live reliability is still being checked.
- **United stream comparison** observes existing responses alongside page parsing.
  Late events stopped earlier comparisons; the candidate now follows the reviewed
  website build and rejects unsupported data. It must match independently read
  flights and prices before response-based retrieval can be enabled. Packaged tests
  pass; live full parity and a speed improvement remain unverified.
- **United remembered-account pages** could skip identifier selection and stop
  automatic recovery. The tool now tries the website's Switch accounts control
  before entering the selected profile's credentials, including the combined login
  layout. A full visible remembered account can also match the selected profile
  before one saved-password attempt; final account verification is still required.
  A form that cannot accept the saved identifier uses an explicit human
  fallback instead of submitting an incompatible value. Browser regressions pass;
  live recovery is still being verified.
- **Consolidated setup** initially used Alaska-only account proof. It now uses each
  provider’s proof and distinguishes session reuse, credential attempts and human
  verification instead of mislabeling extension recovery as reuse.
- **Saved-session tests** initially looked like credential-recovery success, but
  no password was submitted. Acceptance now distinguishes those claims explicitly.
- **Rebuilding the native Keychain helper** complicated access permissions. A stable
  signed helper with a separately replaceable signed worker preserves that identity.

Keep these observations current when a later fix changes the evidence. Detailed
requirements and test results belong in the existing feature spec, not this overview.

## Development entry points

The agent handles repository setup with `npm run setup`; macOS credential support
uses `npm run setup:credentials`. Users complete only secure enrollment or genuine
OS/provider verification. Node 22+, uv, Chrome and Swift tools are prerequisites.
Use `npm run check` and `npm test`; opt-in browser fixtures use
`FLIGHT_BROWSER_TEST=1`. Develop features in separate branches/worktrees.

[Route planning guide](docs/route-planning.md) ·
[Route planning skill](skills/route-planning/SKILL.md) ·
[Flight skill](skills/flight-search/SKILL.md) ·
[Authentication requirements and current verification](docs/authentication-design.md) ·
[Credential helper setup](packages/credential-helper/README.md) ·
[Browser extension setup](packages/browser-extension/README.md)

Browser regressions: `npm run test:united-search` and
`npm run test:delta-search`, with `FLIGHT_TEST_CHROME` set when needed. They use
isolated synthetic airline pages and accounts; they do not prove live access.

Live acceptance uses a fresh subagent making one ordinary tool call for an example
user request. It should return useful results or a clear login-required response.
After human login, repeating that call is acceptable; automatic same-request
continuation is optional. A working login fallback alone does not prove retrieval.

- **Result expansion timing** let United’s successful Show all click use up its initial loading allowance before confirming the expanded list. One bounded confirmation period fixed that reproduction; a fresh live ordinary request then returned fares in 109 seconds.
- **Delta fare layouts** include sold-out outbound cells, mixed cabin-family labels and Premium Select. Treating every cell as one simple label rejected valid search pages. Explicit parsing now preserves native fare names and applies cabin comparisons to every known mixed tier; live acceptance remains separate from regression checks.

- **Delta currency controls** were sometimes entirely unmounted; looking for a
  hidden selected control did not solve the live failure. The response covered
  only the first page, and discarded connecting flights had duration differences.
  Currency checks now distinguish list expansion from pricing: every quoted fare
  needs matching USD evidence, while irrelevant duration differences do not stop
  pagination. Uncovered fares still fail safely; live acceptance remains pending.
- **One-way and regional fare layouts** exposed browser injection dropping null
  fields and United First columns offering only Flexible fares. Both contracts
  now have explicit parsing and regression coverage; United one-way retrieval
  subsequently passed live.
- **Large United lists** exceeded the original 50-flight bound before nonstop
  filtering. The ordinary parser now allows 250 flights while retaining complete
  counts, early filtering and a strict message-size limit. Larger or oversized
  results fail clearly instead of being truncated. Live Miami searches now pass,
  returning zero matching nonstops for the checked dates.

- **United nearby airports and similar connections** caused whole-page refusals
  before nonstop filtering. Explicit nearby-airport notices now allow reading the
  list while keeping exact requested airports, and ordered layover details
  distinguish otherwise identical connecting summaries. Both passed live Miami
  searches; browser fixtures verify excluded flight panels stay closed.
- **A transient United state read** was classified as a terminal parsing error.
  Its precise read-only execution failure now uses the existing single retry;
  real parser, selection and authentication failures keep their original handling.
  Controlled tool tests verify retry limits and cleanup; live reliability is
  reported separately from those tests.

- **Overnight Delta durations and Hawaii cabins** exposed two independent parsing defects. The response’s day count tracks a calendar change; adding it to elapsed hours counted an overnight trip twice. Hawaii pages also contain Delta One alongside Main. The parser now checks the calendar offset, preserves elapsed hours, and can exclude recognized Delta One inventory from Main-only requests without guessing an exact fare product. Broader requests that need an unsupported product still fail explicitly. Live Chicago retrieval now passes, including connections. A later Hawaii request exposed unfamiliar fares on connecting flights that the user had excluded: flight summaries now pass through the shared hard filters before their fares are parsed. Relevant unknown fares still fail explicitly. Regression tests pass; fresh Hawaii selected-return acceptance and repeated browser timing remain in progress.
