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
- Keep passwords and API keys in macOS Keychain. Provider OAuth stores, profiles,
  account bindings and caches belong in device storage outside checkouts. Slack
  retains its owner-only JSON OAuth store in device application data; see
  [device storage](docs/device-local-state.md).
  Never put secrets in chat, arguments, logs or Git. Verify the selected account;
  a signed-in browser alone does not prove it belongs to the requested profile.
- Separate credential storage, authentication and information access. Supporting
  one does not establish the others. Provider flows and pricing can differ.
- Preserve existing user state, avoid silent stale-cache fallback, and distinguish
  network/challenge failures from expired sessions. Never bypass verification.
- Use uv for Python and locked dependencies. Keep skills and tools reusable across
  assistant products and devices; device credentials stay local.
- Start with simple Codex/Claude Code brainstorming and concrete attempts through
  the ordinary tool or website flow. Do not begin deeper investigation or build
  diagnostic tooling until several simple attempts have failed. Then identify
  the observed failure, the question the investigation must answer, and how its
  answer will unblock the requested functionality. Keep investigations bounded
  and explain what they established beyond the initial experiments.
- Match execution to complexity. The coordinating agent owns brainstorming, the
  overall technical plan, review requests, implementation assignments, integration
  and final validation. Implement simple changes directly. For complex features,
  delegate final implementation to workers; parallelize independent features and
  their reviews when useful. Before delegation, agree on the technical approach,
  dependencies, each worker's file scope, and validation and acceptance criteria.
  Keep shared foundations under one writer. The coordinator independently runs
  integration checks and verifies results, then assigns a fresh subagent a realistic
  end-to-end task without implementation hints. Worker reports and parallel reviews
  do not replace validation of the combined result.
- Start collaborator reviews with a brief description of fixes, new behavior and
  validation. Share additional diagnostics only to answer specific review questions.
- New or materially changed tools need a fresh subagent's realistic end-to-end
  task through the documented interface. Record observed success, failure and human
  intervention. Fixtures or session reuse cannot prove live password acceptance.

## Accessors and current progress

Hotel acceptance requires verified selected-account access, including session reuse and the saved-credential recovery path. Historical Marriott/Hyatt public-price results below are parser evidence only and do not satisfy that goal. Ordinary searches now require account proof before and after retrieval; live acceptance of this integration remains pending.

| Source | Access method | Observed support |
| --- | --- | --- |
| Alaska | Dedicated background Chrome; website response parsing | A fresh consumer fetched eight live nonstop SEA–SFO options in 15.9 seconds. Currency and automatic password recovery need separate verification. |
| Delta | Firefox container; automatic Chrome extension fallback; website parsing | Repaired Firefox retrieval passed 12/12 uncached calls, averaging 22.9 seconds. A separate fresh routed round-trip consumer passed in 23s and 22s without human help. Controlled Firefox outages verified automatic Chrome password recovery and subsequent Chrome session reuse. |
| United | Chrome extension; website parsing | Chrome is the selected default. Historical repeated measurement passed 15/15 Chrome calls. After renewed human login, a fresh consumer returned nine live nonstop SEA–SFO options in 92.8s without another prompt. |
| IHG | Everyday-Chrome account connection and one-property cash/points pricing | One-room cash stay totals, taxes and included mandatory fees, reward points and cancellation terms are verified. Controlled sign-out/search verified saved-credential recovery and subsequent session reuse. Reward-stay cash fees and parking remain unverified. |
| Hilton | Everyday-Chrome selected-account connection | One-room cash and points for up to three adults. Live search verified automatic saved-credential sign-in, returned stay prices and cancellation terms, and a subsequent account check verified session reuse. Additional mandatory-fee inclusion and parking remain unverified. |
| Marriott | Everyday-Chrome selected-account connection | One-room cash and points searches for 1–3 adults. The first verified hotel can return refundable cash totals including displayed taxes/all fees and reward points for the stay; other hotels may have nightly-from amounts only. Fresh comparison passed. Live recovery acknowledged saved-credential submission, independently verified the selected account, and returned cash/points prices without human help. Reward cash fees and parking remain unverified. |
| Hyatt | Ordinary-Chrome public cash and points using initial hotel data; explicit existing-installation route | Fresh skill-only consumers passed ordinary cash, points, and cash-versus-points comparison for a dated Miami stay under [hyatt-public-r12](docs/plans/hyatt-public-prices.md): 18 cash and 16 points hotels. Separate nightly fee-inclusive and after-tax cash figures are retained when supplied. A fresh ordinary room-quote consumer under hyatt-room-quotes-r5 retrieved two cash plans and one points plan with reconciled stay amounts, policy prose and included cash-tax details in a single combined search, without new login. Device-local account binding and session-first, three-field Keychain recovery are implemented with independent post-login proof, but installed live acceptance is still pending. This passes the tested one-room cash/points quote example; broader reliability remains unproven. Complete final totals, refund guarantees, mixed payment and broader occupancy remain unverified. |

Each airline owns its access route. Alaska keeps headless Chrome, Delta tries
Firefox then Chrome, and United uses Chrome. The tool considers reusable sessions
before Keychain recovery, verifies the selected profile on each route, and keeps
browser caches separate. Confirmed empty results finish normally. Unknown cleanup,
conflicting account proofs or an uncertain password submission stop recovery;
these conditions cannot justify another password attempt. Browser choice stays
inside the tool and does not change the public search command.

A fresh subagent completed an April 13, 2027 SEA–SFO comparison through the skill
and ordinary tool: five Main/standard-economy recommendations covering all three
airlines. United quoted USD 129, Delta USD 197, and Alaska 173.74 with currency
unverified. The successful captures were live but spread over several hours;
Delta and United needed earlier human verification. This establishes retrieval
after setup, not universal unattended login or a simultaneous price comparison.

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

The Firefox experiment isolates source/profile sessions in containers inside one
managed browser, with the same flight skill and public commands. Both United and
Delta still needed human verification within hours; longer session life has not
been demonstrated. Early searches exposed form, protection-page and session-write
failures. Normal browser shutdown now verifies the session write before restart;
a fresh consumer completed human verification, automatic continuation and a
background Delta search. Installation packaging remains deferred.

The latest fresh skill-only consumer verified the repaired Delta Hawaii and
Chicago paths. SEA–HNL February 2–9 returned Main Classic round-trip quotes of
USD647 per person. Initial retrieval took145 seconds including human recovery;
selected returns took25 seconds with session reuse. ORD–SEA January12 returned
Main Classic nonstop and connecting options in26 seconds with reuse. These are
successful examples, not a timing distribution or proof of longer sessions.

Before the Firefox navigation repair, a four-scenario, three-repeat measurement completed63 calls:54 successes,
eight natural failures and one operator-censored call. Nine conditional return
positions were not run. Chrome succeeded33/33; Firefox21/30. Five successful United
queries returned zero matching nonstops. The following averages include only
successful fare searches with session reuse; recovery, failures and empty results
are excluded. They describe different surviving subsets and are not browser
speed comparisons. Experimental search deadlines and observation settings were
aligned; these are not production Chrome latency figures.

| Source/browser | One-way mean seconds (n) | Initial + selected-return mean seconds (n) |
| --- | ---: | ---: |
| Delta Chrome | 108.4 (4) | 229.6 (6) |
| Delta Firefox | 35.1 (4) | 61.0 (2) |
| United Chrome | 92.5 (5) | 173.1 (3) |
| United Firefox | 104.5 (4) | 217.1 (3) |

Round-trip sums are active tool time. United round trips cover only the San
Francisco scenario; Delta pools San Francisco and Hawaii. No category completed
all six matched warm pairs, so those observations alone did not establish an overall speed or session-lifetime advantage. The repaired Delta cohort below is separate. The existing
[Firefox experiment plan](docs/plans/firefox-account-setup.md) records medians,
ranges, failure durations, recovery and both cohorts separately. Normal browser
bundles were restored after measurement.

Gmail and Calendar use explicit `--source google --profile NAME` with
`./bin/google`. Gmail supports date/keyword/from/to/label searches and decoded
message/thread reads and label discovery; Calendar supports list/get, free/busy,
conditional edits and ordinary event creation. Official Google Python libraries
and secure OS credential storage replace the gws runtime. Saved profiles preserve
account identity across worktrees; v1 profiles require explicit reauthorization.
[Google setup and commands](docs/google-workspace.md) ·
[Reference spec and acceptance evidence](docs/plans/google-workspace-profiles.md).
Live verification status is recorded in the spec; tests and dry-runs alone do not
establish live retrieval or editing.

Calendar invitation management adds visible attendee response counts and notes,
own-account accept/tentative/decline, organizer cancellation, and alternative-time
proposal drafts. Native Google time proposals require the Calendar UI; the API
tool returns an explicitly unsent draft and event link.
[Invitation behavior and acceptance](docs/plans/google-calendar-invitations.md).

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
- **Rebuilding the native Keychain Accessor** complicated access permissions. A stable
  signed accessor with a separately replaceable signed worker preserves that identity.
- **Interactive Keychain approval** succeeded while the next background read was
  still denied. Migration now checks access in a separate noninteractive accessor
  process before reporting success. Normal OS authorization restored background
  access for Delta and United; that does not establish airline login success.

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
[Hotel skill](skills/hotel-search/SKILL.md) ·
[Hotel provider requirements and verification](docs/plans/multi-hotel-search.md) ·
[Everyday-Chrome migration](docs/plans/hotel-everyday-chrome.md) ·
[Historical IHG verification](docs/plans/ihg-background-search.md) ·
[Authentication requirements and current verification](docs/authentication-design.md) ·
[Keychain Accessor setup](packages/credential-accessor/README.md) ·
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

- **Overnight Delta durations and Hawaii cabins** exposed two independent parsing defects. The response’s day count tracks a calendar change; adding it to elapsed hours counted an overnight trip twice. Hawaii pages also contain Delta One alongside Main. The parser now checks the calendar offset, preserves elapsed hours, and can exclude recognized Delta One inventory from Main-only requests without guessing an exact fare product. Broader requests that need an unsupported product still fail explicitly. Live Chicago retrieval now passes, including connections. A later Hawaii request exposed unfamiliar fares on connecting flights that the user had excluded: flight summaries now pass through the shared hard filters before their fares are parsed. Relevant unknown fares still fail explicitly. Regression tests and fresh skill-only Hawaii initial/selected-return and Chicago acceptance now pass. The repeated comparison above preserves remaining failures.
- **Already-closed Firefox tabs** could leave an ownership entry behind and cause
  the host to reject a valid result. After failed removal, a successful complete
  native tab inventory now confirms absence before clearing that entry. Unknown
  cleanup still fails safely. The actual producer reproduction and focused
  regressions pass; a fresh ordinary-tool consumer returned three United nonstop
  Economy Standard options in35.8seconds without human verification. This does
  not establish the cause of earlier live failures.

- **Delta Firefox navigation timing** let a read reach the previous document after a successful search or fare selection. A read-only results-readiness gate now waits for the expected results document before reading filters or fares. It never repeats the selection. A fresh consumer then completed 12/12 uncached one-way, initial and selected-return searches without human help or retries (mean 22.9s, range 17.7–30.9s). This supports the repair for those scenarios; it does not prove longer sessions.
- **Cross-browser recovery** needs explicit route, cleanup and password-submission evidence. Legacy boolean results could not safely migrate another credential attempt. The installed route contract preserves account identity across independent browser proofs and stops on contradictory or missing evidence. A fresh consumer passed Alaska but reached Keychain access denial for Delta and United after the native accessor upgrade. The misleading account-binding error was corrected and background Keychain access was subsequently verified. Two controlled Firefox outages then proved live Chrome fallback: saved-password recovery without human help (151.4s overall), followed by session reuse (121.6s). Both include the normal 35s unavailable-browser check and are separate from the Firefox latency cohort.
