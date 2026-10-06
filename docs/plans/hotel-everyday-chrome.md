# Everyday Chrome for hotel tools

Revision: **everyday-hotels-r3**. Status: jointly agreed design; implementation and live acceptance incomplete.

## Objective and context

Every hotel sign-in and search must use the user's connected everyday Chrome profile. The user explicitly rejected separate managed Chrome profiles. Changing browser profile must not reduce search features or verification; moving the browser access layer is our implementation work. Preserve location, exact/flexible dates, guests/rooms, budgets, cash, numerical points, native mixed payments, fees and cancellation evidence. Certificates remain lower priority.

The required recovery order remains existing session, then authorized saved credentials, then a genuine human fallback. All private state is device-local outside Git. This plan supplements `docs/plans/multi-hotel-search.md`; its browser/profile rule supersedes the managed IHG design in `docs/plans/ihg-background-search.md`.

## Design and constraints

- Normal tools use a user-installed Hotels extension in the selected everyday Chrome profile. No dedicated user-data directory, Playwright browser launch, remote debugging, profile switching or cookie/profile copy. Deprecated operational entry points return an actionable migration error even if called directly. Preserve old data inert.
- Separate connection transport, expected account identity and fresh authentication evidence. Authenticate the localhost token/origin/port. A per-installation identifier in extension-local storage is pinned during explicit attachment; a human-readable connection alias names the selected installation without enumerating Chrome profile directories. Unexpected or concurrent second instances fail closed. Reinstall/reset requires explicit reattachment and live identity verification.
- Account bindings and quote-cache provenance include provider, account alias, connection and installation. Old salt/digest may constrain the expected identity; it cannot prove an ordinary-Chrome session. Compare independently observed current identity before committing new bindings and before/after publishing account-dependent quotes. A mismatch stops without overwriting the alias; the human may sign into the expected account. Changing the alias/account is a separate explicit rebind, never implicit adoption.
- Reuse the current session first. Only verified missing-session evidence permits the already authorized fixed native credential helper to act in that same connected browser. Unknown state, provider refusal, document/instance change and identity mismatch never authorize credential work.
- Credential bytes never reach assistant reasoning, chat, loggable request envelopes, debug captures, errors, or result serialization. Exclude credential inputs structurally from diagnostics; buffer clearing is secondary. Submit at most once. Provider rejection marks the provider/alias as needing attention; later automatic commands do not resubmit until successful human login or explicit reauthorization.
- Challenges end automation and hand the owned tab to the human; never solve/bypass a challenge or restart password submission. Human login is foreground, bounded, cancellable and automatically detected using provider identity evidence. Preserve incomplete human-login tabs with explicit ownership metadata for retry/cleanup. Close completed owned tabs and descendants; never adopt/navigate/close unrelated tabs.
- Extension provider activity is quiescent without a host request: no routine provider polling, injection or tab enumeration. Idle connection heartbeat is allowed. Do not mutate browser-level data. Recheck shared provider session/query state when the human may be using another tab; minimize persistent site preference changes.
- Public-price paths need no login and make no account-specific-rate claim. Unsupported capability is explicit. Missing native mixed fields, fee applicability or cancellation evidence stays unverified; do not manufacture totals or substitute generic cards for richer quotes.

## Source integration map

Local source audit identifies managed IHG auth in `packages/hotel-harness/src/session.ts`, pricing in `src/search.ts` and `src/providers/ihg.ts`, plus managed IHG/Marriott recovery in `packages/credential-worker/src/entry.ts`. `packages/hotel-harness/src/browser-connection.ts` also currently starts Chrome with a custom user-data directory despite calling it ordinary Chrome. Settings in `src/hotel-browser-state.ts` must be detached from that directory.

Reuse extension owned-tab and pinned-document operations in `packages/browser-extension/src/hotel/tabs.ts`, account flow in `flow.ts`, authenticated host transport in `host.ts`, and explicit existing transport-route patterns. Add fixed provider operations and capabilities, never generic navigation/evaluate/fetch commands.

IHG parsing in `packages/hotel-harness/src/providers/ihg.ts`, `rooms.ts`, `quotes.ts` and `offers.ts` preserves native destination resolution, exact dates/adults, room-only rates, taxes, refunds, numerical rewards and genuine Points & Cash. Extract browser-safe pure helpers or return bounded projections for host parsing. Current supported IHG occupancy remains one room, 1–4 adults, no children, USD; do not silently approximate unsupported requests.

IHG response capture must be armed before website submission/navigation and correlated with the owned document/query. Source alone does not establish fetch versus XHR or document replacement. Resolve this through bounded owned-tab investigation before accepting price integration. Do not guess private requests or inject indiscriminately into unrelated IHG tabs.

## Implementation sequence

1. Remove normal dedicated-profile launches and prevent managed auth/search/recovery fallbacks, including old installed-worker invocation through normal hotel calls. Reject obsolete profile-directory selection; preserve existing transport identity, account expectations and old files. This cutover is an incomplete milestone, not retrieval acceptance.
2. Add installation pinning and explicit ordinary-browser account routing. Move IHG identity detection and human login into owned everyday-Chrome tabs, then same-browser credential recovery. Public Marriott/Hyatt pricing stays ordinary; auth remains accurately unsupported until independently implemented.
3. Implement IHG native query/response capture and reuse existing rate normalization. Preserve explicit capabilities and reverify identity/query before publication. Scope caches to new provenance.
4. Resolve remaining provider-specific failures and run fresh ordinary consumers for each provider and a cross-provider comparison. Do not mark complete until every requested retrieval requirement is demonstrated or explicitly agreed unsupported.

## Verification and acceptance

Regression tests must prove obsolete auth/search/recovery entry points cannot start managed Chrome or invoke an old managed recovery worker; connection setup creates no browser directory and never launches a selected managed profile. Test source/profile validation, legacy-settings migration, instance ambiguity/pinning, identity mismatch, stale capabilities, malformed/oversized capture, document replacement, session-only-before-credentials, credential rejection suppression, cancellation and owned-tab cleanup. Idle tests must demonstrate no provider action with no request. Secret fixtures must never appear in result/log/diagnostic output.

Run `npm run check`, `npm run build:hotel-browser-extension`, and affected tests with `node --import tsx --test` for hotel harness, extension and credential worker. Test doubles establish regressions only. Fresh subagents must use `skills/hotel-search/SKILL.md` and ordinary `npm run hotel -- ...` commands with real dates/provider responses. Include IHG cash, points and mixed-only queries; queries/fees/policies/account/cleanup evidence must survive the migration. A setup/login-required response validates fallback only; after the human step repeat the same ordinary request.

All-four completion requires real dated prices from IHG, Hilton, Marriott and Hyatt, plus a fresh comparison. One-provider success, auth-only success, fixtures, migration-required errors, or blocked provider are not completion.

## Alternatives, risks and recovery

Keeping managed IHG as a fallback violates the user's requirement. Copying profiles/cookies confuses account provenance and is excluded. Generic browser commands or guessed endpoints broaden access without proving the hotel contract and are excluded. Broad document-start collectors that run in unrelated tabs are excluded. Preserve original state for recovery; do not downgrade back into prohibited launches. Failed extension upgrades must return an actionable update error and leave user tabs/state untouched.

Unresolved: IHG response capture across full navigation, full ordinary IHG credential/search implementation, provider-specific Marriott reliability and authenticated Marriott/Hyatt capabilities. These remain work, not accepted limitations inferred from fixtures.

## Joint planning and evidence

Codex and Claude Code explicitly aligned with **everyday-hotels-r3** before implementation. Discussion used the user requirements and generic browser architecture; source integration above was audited locally. Claude's initial blanket credential prohibition was rejected because the user explicitly required saved-credential recovery. Both agreed to preserve an expected identity while requiring fresh authentication in the connected browser. Final refinements cover structural secret exclusion, rejection suppression, human challenge handoff and explicit-only account rebinding. Design agreement does not establish code review or live acceptance.

On 2026-09-19, a fresh ordinary Hilton consumer returned Miami Nov 23–26 cash, points and Points & Money through the existing connected browser. IHG's old managed search was cancelled after the requirement changed and returned no quotes. Neither is acceptance of this migration. Raw evidence/session handles remain in local scratch, not this tracked document.


## Implementation checkpoint — 2026-09-19

Milestone 1 now prevents legacy hotel browser launches and native recovery even
through the old direct entry points. Connection setup writes version 2 metadata
without a browser directory; old metadata is inert. Legacy browser copying and
its setup prerequisite are removed. Hilton worker capability v2 is checked before
the native helper because old workers cannot read the new settings. Enrollment
and flight recovery remain independent.

Source review found and resolved shared-helper bypass, the remaining copy path,
old-worker settings compatibility, and empty obsolete-directory arguments. The
focused follow-up suite passed 96 tests with one existing skipped browser fixture;
the preceding broader suite passed 201 with one existing skip. These establish
regressions only. A fresh ordinary IHG price consumer returned the explicit
migration error and no quotes: price acceptance failed, as expected at this
incomplete checkpoint.

Milestone 2 is in progress: IHG extension identity checks, explicit existing
connection routing, installation pinning and incomplete human-login ownership.
These additions have not passed live acceptance. Installation IDs are per
extension installation; ownership resumption must also respect browser-session
boundaries. Chrome documents tab IDs as unique within a browser session and
extension session storage as surviving worker suspension but clearing on browser
restart or extension reload/update. See [Tabs API](https://developer.chrome.com/docs/extensions/reference/api/tabs#type-Tab)
and [Storage API](https://developer.chrome.com/docs/extensions/reference/api/storage#storage_areas).


The account/transport checkpoint now includes IHG signed-in-control plus live UID
verification in pinned documents, an additive extension capability probe, explicit
existing-connection routing and per-installation verification. Only explicit
attachment may update an installation pin after independently verifying the
previously expected account. Ordinary checks/login retain the pin. Human login
ownership is persisted before handoff, retained on interruption and resumed only
within the verified browser session. Completed cleanup closes the owned set;
failed cleanup cannot return authentication success.

Combined isolated regressions passed 487 tests with one existing skipped fixture.
The final explicit-reattachment regression suite passed 11 tests. Native source
review found the missing reattachment path; it was fixed and reviewed again with
no blocking findings in that delta. This is not a Claude implementation review.

Acceptance still pending: the source extension is 0.1.88, not installed or live
validated by this checkpoint. IHG native pricing and saved-credential recovery
remain disabled during migration. Hilton and the public provider paths have not
yet adopted installation pinning throughout. Browser/extension reset while an IHG
human tab is retained deliberately refuses stale ownership without adopting or
closing tabs; a supported user-facing reset/recovery path remains to implement.
Do not call these gaps accepted behavior or mark the broader hotel goal complete.


### Live connection checkpoint — 2026-09-19

Hotels 0.1.88 was installed and reloaded in the existing everyday Chrome instance.
The provider-free installation probe passed; connection identity and existing
account binding were preserved. The ordinary IHG route is configured. The first
normal `auth attach` returned site-permission-required before opening a provider
tab. Its misleading Hilton-only instruction was corrected to name the requested
hotel site. The extension site-access page is open for the user to grant IHG.
This validates transport/setup progress, not IHG account or price acceptance.

The next bounded capture investigation follows r3: one owned IHG background tab,
one exact native query and at most one selected-property transition. Return only
fixed search-form states and selected endpoint method/status, document/transition
counts, safe query echoes and bounded public response field shape. Do not export
headers, cookies, credentials, account bodies, arbitrary request/response text or
browsing history. Observe fetch and XHR before native submission; retain reduced
old-document observations through a sender/document-pinned bridge. New-document
boot capture remains an explicit question; no broad document-start collector or
private API replay is authorized by this investigation.

The fresh three-provider ordinary comparison returned no prices: Hilton required
a settings-v2 worker update, Marriott lost its pinned document while reading
result hints, and Hyatt discarded a non-success capture as `page-invalid`. These
failures do not establish unavailability. The normal credential updater exposed
a stale acceptance fixture: it packaged protocol 1 workers against the protocol 2
helper and treated compatible protocol 2 as the negative case. Correct the test
fixture to derive its compatible protocol from the compiled helper source and
use the next protocol for the incompatible test. Preserve all signature/ACL tests
and the requirement that acceptance pass before installation. No native helper
upgrade or credential re-enrollment is part of this fix.

Claude's source-free architecture critique confirms the document-replacement
capture gap and prioritizes embedded public price data before network capture.
The investigation now counts source-known public price shapes in bounded embedded
application JSON before native submission, with no raw JSON/state exported. This
is diagnostic evidence only, not a rate result or proof of data absence elsewhere.


### Implementation checkpoint — ordinary Chrome diagnostics

The normal credential updater now passes all 13 native acceptance checks, installs
the settings-v2 worker, and preserves the existing protocol-2 native helper bytes.
A fresh ordinary Hilton consumer then reached the helper but returned
`CREDENTIAL_ACCESS_DENIED`; no prices were retrieved. Repeated Keychain approval
or credential re-enrollment is not an accepted workaround.

Hotels 0.1.89 adds closed, finite Hyatt initial-capture failure evidence from the
same existing read. It distinguishes envelope/document/schema failures and the
validated parser rejection status/counters without exporting raw application
state. Pricing proof, one-read behavior, cleanup and error precedence are
unchanged. The additive closed schema requires Hyatt capability 14; stale workers
fail with update-required. This diagnostic release does not itself fix pricing.

IHG native-form/capture investigation remains developer-only and is not part of
the installed normal worker. Its event bridge validates and reconstructs fixed
fields before forwarding; the host requires the already attached IHG installation
identity before dispatching provider work. Cancellation before dispatch remains
terminal even if a late installation reply arrives. Embedded-data inspection
returns bounded shape counts only. The IHG site grant and subsequent ordinary
authentication are still prerequisites for a live probe.

The installed 0.1.89 connection passed its provider-free probe and its reload tab
closed. A fresh ordinary Hyatt consumer still returned no prices, now specifically
`reader-rejected/not-found`, with two scripts and zero Flight scripts, rows or
candidates. This establishes absence of the expected initial-data scripts at the
read, not the cause. A bounded same-read refusal classification may distinguish a
provider refusal from an intermediate page without exporting page text, adding
reads, retrying or relaxing price validation. All-four live acceptance remains
incomplete. The integrated diagnostic release passed 184 focused regressions plus
normal type checking and build; fixtures are not live acceptance.

Hyatt refusal diagnostic revision `hyatt-refusal-diagnostic-r1` narrows the next
step to an existing-reader `not-found` outcome. In that same invocation, inspect
only the original matching navigation response status and at most 32 visible
public headings/alerts using bounded text/ancestor guards excluding form/private
regions. Export finite status/refusal enums only. A matching 403 or unambiguous
access-denied heading can yield access-denied; 429 or the supported rate-limit
heading can yield rate-limited; a supported human-verification heading can yield
challenge. Conflicting, stale, missing or bounded-out evidence stays unknown.
HTTP 200 does not prove an intermediate page. Preserve not-found/counters and
all query/price guards, read count, deadlines, failure cleanup and success output.
This diagnostic schema requires Hyatt capability15. Regression coverage includes
hidden/private/misleading headings, conflicting signals, matching navigation,
bounds, redaction and unchanged captures. It adds no requests, waits, retries or
alternate browser modes. Root and source reviewer agree on this bounded delta;
it does not reopen the underlying ordinary-Chrome design.

The bounded IHG diagnostic passed source re-review with no remaining blocking
findings. Six additional synthetic host tests cover installation mismatch,
connection changes, second authenticated peers and cancellation before dispatch
or persistence; they run the actual host with mocked sockets/files and do not
open a listener or provider. Together with the prior focused suites, 190 tests
passed. The developer probe remains undeployed, and selectors/capture viability
remain untested against IHG; this review does not satisfy ordinary live acceptance.

Hyatt refusal diagnostics are integrated in Hotels0.1.90 (card capability15).
Final affected Hyatt regressions passed 140 tests; unchanged IHG components and
its host boundary passed 62, for 202 focused tests across the final relevant
runs. Type checking, extension build and diff whitespace checks passed. The
installed extension preserves its connection/account binding, passes the
provider-free connection probe, and closes its own update tab. This is still
implementation/diagnostic validation, not four-provider live price acceptance.

The fresh 0.1.90 Hyatt consumer reached the provider after an identical-command
local IPC permission retry. The actual search document returned navigation
HTTP 429, with zero Flight scripts and no candidate data. The same-read diagnostic
classified rate-limited and the ordinary tool stopped with ACCESS_DENIED/refusal;
no prices were returned and no further provider retry was attempted. This proves
the new refusal diagnostic is useful on a live failure, not successful search or
login state. Ordinary output did not independently confirm tab cleanup; it did
not report cleanup-failed. The latest all-source status remains IHG permission/
ordinary-price migration pending, Hilton credential access denied, Marriott
result-document replacement, and Hyatt rate-limited. Do not mark the goal complete.

### Marriott continuation: Hotels0.1.91

The direct reader now permits one bounded read of a positively identified ready
replacement after a successful HTTP response yielded no query proof/rates and a
passive hint injection rejected. See `marriott-direct-results.md`,
replacement-read-r3 for jointly aligned scope, review and test evidence. Device
connection/account/config were preserved by the normal updater; existing Chrome
passed the installation probe. Fresh ordinary Marriott acceptance still failed:
HTTP200, absent destination/rates after the bounded wait, no replacement in that
run. No live repair success is claimed. Hilton Keychain denial, Hyatt429 and IHG
permission/binding/pricing migration remain unresolved; all-four goal incomplete.

## IHG continuation — everyday-hotels-r4 / ihg-ordinary-r1

Status: jointly aligned on 2026-09-19; Phase 0 authorized for implementation;
live evidence gates and the broader four-provider objective remain incomplete.

The objective remains a transferable personal-assistant hotel tool that reuses
the user's existing everyday-browser login, tries saved credentials only after a
verified missing session, and finally gives a request-owned tab to the user for
login. It must search IHG, Hilton, Marriott and Hyatt by destination, dates,
occupancy, rooms, price and supported payment mode, then compare fresh results.
For IHG this revision preserves the existing authenticated account/installation
contract and all ordinary-only browser restrictions. The developer diagnostic
remains separate from normal search.

Phase 0 may extract the legacy IHG list and room parsers from their Playwright
transport and add closed, unadvertised validators, allowlisted public-data
projections, correlation/provenance types, and lifecycle regressions. Coverage
includes list dates and paired hotel codes; room currency and occupancy; room-only
plans; cash totals, fees and cancellation; reward daily totals; and provider-native
Points & Cash equations. A destination mismatch or missing destination proof must
produce `query-unverified` and no prices. Phase 0 must not contact IHG, enable an
ordinary pricing operation, advertise a pricing capability, change the current
migration error, weaken account/query proof, or permit the old managed route.

Gate A starts only after ordinary IHG site permission and attachment to the
expected account. Back up the exact normal worker, install the reviewed diagnostic
for one query, and restore the worker even on failure. Verify restoration with a
handshake showing the exact pre-Gate-A capability set. Run Miami for 2026-11-23
through 2026-11-26, one room, two adults, USD, using the bound profile. Confirm
request-owned tab cleanup. Record negative observations as evidence. Classify only
the city/catalog mechanism:

- E: an evidenced embedded public-data catalog path.
- N: usable native catalog responses observed in the same document.
- X: required catalog data occurs only during unobservable replacement-document
  boot.

Missing evidence remains unknown. Stop on X or unknown mechanism, 403/429,
challenge, unconfirmed submission, absent/conflicting query proof, transport
ambiguity, or unconfirmed cleanup. Do not replay private requests, install a broad
document-start collector, inject into unrelated tabs, or fall back to another
browser mode.

After E or N, separately plan, review and run a one-property investigation. The
only transition is a visible native property selection from the captured list;
run it separately from Gate A with the same backup, restoration and stop rules.
The city diagnostic cannot establish the room-rate document contract. A property
mechanism that is X or unknown blocks room-price publication.

Phase 1 implements exactly the evidenced catalog and selected-property mechanisms.
The smallest pricing milestone is one documented search command, a current
verified bound session, one correlated native catalog query, and one property's
bounded native room evidence. A temporary scan limit of one must be explicit and
enforced; it neither changes the documented default nor completes full-scan
acceptance. Do not advertise or dispatch the IHG ordinary pricing capability until
this operation is executable and evidenced.

Price publication requires positive destination/query correlation, current
expected-account proof before and after account-dependent capture, unchanged
connection and installation provenance, exact dates/occupancy/currency/property,
validated native price semantics, and confirmed cleanup. A missing rendered
destination echo may be advisory only when an independent validated native proof
correlates the selected destination, owned submission, document transition and
hotel set. Missing or conflicting destination proof forbids prices. This revision
does not silently downgrade to anonymous cash. Fees and reward/mixed absence stay
explicitly unverified where the provider does not prove them; Points & Cash is
never manufactured from a points conversion.

The first milestone may use `--refresh` and session reuse only. It is incomplete
until the ordinary cache proves freshness, coverage and full provenance, and the
same-installation ladder proves session reuse, one saved-credential attempt after
verified missing-session evidence, then human fallback with owned-tab continuity.
Unknown state, identity mismatch, refusal, document/installation change,
credential rejection suppression or uncertain cleanup never authorizes password
work. Acceptance requires fresh ordinary cash, points, mixed-only and combined
searches, normal bounded scanning, cache validation, and separate evidence for
reuse, recovery and human fallback. It also requires a fresh independent consumer
comparison across all four providers; fixtures, diagnostics or post-human-login
prices do not substitute for these live gates.

Planning used Codex Astra at medium effort with source access and Claude Fable at
requested xhigh effort in the existing source-free session. Claude accepted the
source-aware corrections that the diagnostic sees only the catalog, destination
proof is a publication gate, the first authenticated slice cannot fall back to
anonymous cash, no inert capability should be advertised, and scan-one/session-
only work is a milestone. Codex then aligned on those same boundaries. Both
providers explicitly align on **everyday-hotels-r4 / ihg-ordinary-r1**. Claude did
not inspect repository source and no live success is inferred from this agreement.

### Phase 0 checkpoint — dependency-light native parsing

The IHG catalog projection, destination resolution, exact result-query matching
and room-link construction now live in `ihg-native-data.ts`, separate from the
Playwright adapter. The existing room parser and these helpers share a lightweight
provider-query predicate that imports only hotel types and finite errors; the
legacy `request.ts` export remains compatible. The first review rejected an
intermediate extraction because it still imported `request.ts` and therefore
retained the session/browser/provider dependency cycle. That import was removed,
and the same source-aware reviewer approved the corrected diff with no remaining
blocking findings. Ordinary IHG dispatch still returns
`ihg-search-migration-pending`; no worker capability or provider path changed.

Type checking passes. The focused query, catalog, room, mixed-payment and refusal
suite passed 38 tests with two browser-only fixtures skipped. The full repository
suite passed 2,639 tests with zero failures and 134 intentional skips (2,773 total)
when run with the local socket, lock and build permissions its integration
fixtures require. A preceding sandboxed run produced filesystem/socket `EPERM`
failures and is not acceptance evidence. Live IHG site permission, attachment,
Gate A and the separate selected-property investigation remain pending.

### IHG interactive permission handoff amendment

Revision: everyday-hotels-r4 / ihg-ordinary-r1-permission-handoff-r1, jointly
aligned on 2026-09-19. This is a prerequisite repair for Gate A; it does not
change the IHG pricing mechanism or count as live price evidence.

An explicit interactive IHG attach or manual-setup request may open exactly one
active extension-owned `sites.html` tab when the IHG optional host permission is
missing. The page contains fixed provider text and a single IHG permission
control. Only that user click invokes `permissions.request`, for the IHG origin
alone. The pending request observes the result within its existing deadline,
closes and verifies removal of its owned setup tab, then resumes the same pinned
request only if the worker connection remains current. The worker's existing
single-active-operation rule refuses concurrent attachment.

Checks, searches and background work remain UI-silent and return
`permission-required`. Closing or denying the setup page, timeout, cancellation,
connection replacement, or uncertain cleanup stops before any provider page,
credential work or account proof. Cleanup touches only the recorded setup tab;
unrelated tabs are never enumerated or modified. A failed setup-tab removal
becomes `cleanup-failed` and cannot continue attachment. Tests cover an existing
grant, grant-and-resume once, denial/close/timeout/cancellation, late grants,
cleanup failure, concurrent refusal, and preservation of unrelated tabs.

Codex source review and the existing source-free Claude Fable session both
explicitly align on this amendment. Their refinements require request-owned tab
registration before foregrounding, bounded observation, exact-origin grant,
same-request/connection revalidation and terminal cleanup failure. Claude also
recommended distinct finite failure reasons and event-driven grant/close
observation; the implementation may retain bounded polling only as a fallback.

Live checkpoint: Hotels0.1.92 was built, copied into the existing device-local
installation and reloaded through its self-closing extension page. A fresh
`hotel auth attach --source ihg --profile lifeng_wei` opened the single-provider
permission page, accepted the user-granted IHG origin, closed that page, resumed
the same request, reused the everyday-Chrome IHG login, verified the expected
account and reported that all owned tabs closed. The focused account/host suite
passed 80 tests, type checking passed, and source re-review approved the two race
fixes: independently bounded cleanup and terminal close-before-late-grant.
This satisfies the permission/attachment prerequisite for Gate A; it does not
yet establish IHG catalog or room-price retrieval.

### Gate A checkpoint and entry-observation amendment

Revision: everyday-hotels-r4 / ihg-entry-observation-r1, jointly aligned on
2026-09-20. The first temporary Gate A run used the reviewed one-shot operator,
the existing bound Hotels installation, and the documented Miami query for
2026-11-23 through 2026-11-26. It stopped in the entry phase after 66 ms with
`context-changed`, zero observed document changes, no form action, no query
submission, no capture and confirmed owned-tab cleanup. The ordinary worker was
restored byte-for-byte; an ordinary account login immediately reused the saved
IHG session and verified the account. A redundant raw post-restore signature
read timed out, so it is not claimed as evidence; the successful ordinary host
negotiation and account operation establish that the restored worker was live.

This result is too early to identify a redirect, authentication failure or
unsupported form. Before changing an accepted route or repeating Gate A, run one
separate observation-only entry diagnostic. It may open one inactive owned IHG
entry tab and sample for at most 10 seconds, at most 20 times and across at most
four document identities. Its closed output contains only a finite route class,
finite readiness state, bounded document epoch count, and terminal reason. Known
route classes are the fixed reservation entry and dated search-result paths plus
strict locale-prefixed equivalents supported by source; any other same-origin
path is `unrecognized-same-origin`. Extension/blank, IHG, and other origin
classes are distinguished without exporting a URL, path, query, page text or
arbitrary origin.

The diagnostic cannot inspect or mutate forms, submit a query, read account SDK
state, page text, embedded application state, requests, responses, storage or
credentials. It cannot dismiss consent, sign-in or challenge surfaces. It stops
on an off-origin or unrecognized route, malformed metadata, excessive document
transitions, cancellation, connection change or uncertain cleanup. Success
requires the same recognized ready route and document identity in two settled
samples plus verified removal of the exact owned tab. It uses the existing
installation pin and the reviewed private-artifact, restoration and cancellation
controls. A fresh ordinary account check/login is a separate precondition before
any later Gate A run and is not part of this observer.

Codex source review and the existing source-free Claude Fable session align on a
separate bounded observation step and prohibit another query attempt from the
current evidence. Claude suggested recording an authentication tri-state; the
source-aware refinement omits it because route diagnosis does not require page
content or account SDK access, and ordinary authentication already has a separate
verified operation. A stable known entry permits a separately planned guard fix;
a newly recognized public route requires source audit before allowlisting; a
sign-in, consent, challenge, cross-origin or unknown route stops without retry.

Live checkpoint: the reviewed entry observer returned `stable-entry` after
6,859 ms with confirmed cleanup. Its three finite samples were reservation entry
pending/no document, then the same reservation entry ready twice in document
epoch zero; only one document epoch was observed. The exact ordinary worker was
restored, and the ordinary account command then verified the saved IHG account
and closed its owned tabs. The wrapper's redundant raw capability-signature read
timed out after restoration, as it did in the earlier run; exact byte/inventory
restoration and the successful ordinary account operation completed afterward,
so the raw signature is not claimed as evidence.

Revision: everyday-hotels-r4 / ihg-entry-stability-r1, jointly aligned on
2026-09-20. Before another Gate A run, the existing query diagnostic's entry
settle helper will require two consecutive ready pins with identical exact
internal href and document ID, separated by at least 250 ms. Pending/loading
resets the candidate; another valid pin replaces it. The helper continues to
accept only its two exact IHG route shapes, requires a committed document ID,
preserves the 30-second entry deadline and four-document cap, and reserves enough
time for the second sample. Every later action retains its independent fresh
re-pin. Tests cover ready/pending/ready, changed href, same-URL document
replacement, repeated blank/precommit state, stable success, cancellation and
deadline exhaustion. No route, form behavior, submission behavior, retry after
action, account access or capture surface changes.

Codex source review and Claude Fable xhigh both align on this narrow stability
guard. They agree the observation supports waiting for stable committed entry
readiness but does not prove the cause of the earlier failure or validate any
form/query/pricing behavior. One further Gate A run requires implementation and
source review and retains the existing one-shot backup, restoration, private
artifact and owned-cleanup controls.

Second Gate A checkpoint: after the approved stability guard, the one-shot run
again stopped in entry with `context-changed`, now after 192 ms, with confirmed
cleanup and no form, query, capture or network action. Because 192 ms is below
the 250 ms stability minimum, no stable pin was accepted. Exact restoration
completed. The immediate ordinary account read was inconclusive, the next
read-only check reported signed out, and the normal login ladder then verified
the account and closed its owned tab without a user reply.

Revision: everyday-hotels-r4 / ihg-entry-race-order-r1, jointly aligned on
2026-09-20. The entry pin helper will interpret its isolated document guard only
after a bounded post-read of the same owned tab. A rejected or empty injection
becomes pending only when the post-read supplies positive evidence of a permitted
navigation transition: an accepted pending URL or an accepted changed exact
href. Cancellation, timeout, malformed/off-origin/unsupported navigation,
post-read failure, and an unexplained injection failure with the same href and no
pending URL remain terminal. The stability candidate resets and the next sample
must still satisfy all route, ready, exact href/document and 250 ms checks.

Tests cover rejected and empty injections with changed, pending and unchanged
URLs, off-origin transitions, post-read failure, cancellation and deadline
exhaustion. Routes, deadlines, document caps, forms, submission, capture and the
independent pre-action re-pin do not change. Codex source review and Claude Fable
xhigh align on this positive-navigation-evidence rule. A further Gate A run is
conditional on implementation and source approval under the same restoration
controls; this revision establishes nothing about query or pricing behavior.

Third Gate A checkpoint: after the approved navigation-order refinement, the
one-shot run stopped in entry after 186 ms with the same finite
`context-changed` result, confirmed cleanup, and no form/query/capture/network
action. Exact restoration and the ordinary saved-account check succeeded. The
permitted-navigation catch did not apply, leaving the source-identified case in
which Chrome exposes the accepted href while the tab still reports loading and
the transitional document disappears before post-read navigation metadata exists.
This is a bounded hypothesis, not a proven root cause.

Revision: everyday-hotels-r4 / ihg-entry-complete-r1, jointly aligned on
2026-09-20. Before the first isolated document guard, the diagnostic requires an
accepted exact IHG entry href, no pending navigation and tab status `complete`.
An accepted pending URL or accepted loading tab remains pending without any
injection. Missing, unknown or unsupported status and unsafe route metadata stop
terminally using the existing finite entry failure; they do not wait for the
deadline. All later document, stability, deadline, cap and pre-action checks stay
unchanged. Tests prove loading never injects, loading-to-complete can proceed,
perpetual loading times out, complete-page unexplained injection failures remain
terminal, pending navigation precedes status, and cancellation remains terminal.

Codex source review and Claude Fable xhigh align on this readiness gate. Claude
recommended a distinct wire subreason for missing status; the source-aware plan
retains the existing finite `context-changed` result because the gate is a
temporary developer diagnostic and no decision depends on subdividing that
terminal case. If an otherwise valid IHG tab remains loading for the full 30
seconds, do not extend the deadline; separately plan main-frame navigation-event
evidence before changing the gate. Another live Gate A run requires implementation
and source approval and establishes nothing about query or pricing in advance.

Fourth Gate A checkpoint: the complete-tab gate advanced into the form and then
stopped after 45.9 seconds with `form-unavailable`, confirmed cleanup and no
submission/capture. The final form state was
`destination-options-pending`: the exact destination input had been written,
but no selected option or later control readiness existed. The source focuses,
writes and dispatches input/change, then immediately blurs the destination before
the separately bounded option poll. Existing fixtures preload options and did
not model asynchronous focus-dependent autocomplete.

Revision: everyday-hotels-r4 / ihg-destination-focus-r1, jointly aligned on
2026-09-20. Destination fill retains its one initial focus after the existing
native setter and input/change events; it neither refocuses nor refills during
polling. Guest-field writes retain their current blur behavior. Destination
polling reports finite focus loss separately from absent options, while keeping
the exact current option selector, safe-label match, one click and readback.
No keyboard events, selectors, routes, dates, guests, submission, capture or
deadline change. Tests cover async focus-dependent option creation, absence of
destination blur, unchanged guest blur, focus loss, and existing synchronous
refusal/navigation guards.

Codex source review and Claude Fable xhigh align that this narrow correction is
supported for one reviewed experiment, without proving causation. If the option
poll still fails while focus remains retained, stop interaction changes and plan
a bounded structural autocomplete diagnostic before another run.

Fifth Gate A checkpoint: the complete-only gate timed out in entry after 34.7
seconds with confirmed cleanup and no injection or form action. This proves
tab-level `complete` is not a reliable prerequisite on IHG. Earlier entry
observation obtained stable ready main-document evidence at 6.9 seconds, and a
separate Gate A run sometimes reached the form under the complete gate, so the
tab status is nondeterministic relative to the usable main document.

Revision: everyday-hotels-r4 / ihg-loading-transition-r1, jointly aligned on
2026-09-20. Exact accepted IHG tabs with status `loading` or `complete` may run
the isolated document guard. A rejected injection or empty result becomes
pending only when a bounded post-read proves the same exact href, no pending
navigation and explicit `loading` status. The same failure at `complete`, or any
missing/unknown status, malformed/untrusted row, unsafe navigation, cancellation
or deadline, remains terminal. Valid ready-document evidence may enter exact
href/document stability while tab-level status remains loading. At most ten
consecutive loading-injection failures are tolerated before the existing finite
entry failure; the 30-second deadline remains authoritative.

Tests reproduce loading failure followed by ready document A and the same ready
document after 250 ms, plus the cap and all terminal boundaries. No new manifest
permission, route, form or query behavior is introduced. Codex source review and
Claude Fable xhigh align on the rule. If it still fails in entry, stop guard
changes and separately review a main-frame navigation-event diagnostic and its
permission impact.

Sixth Gate A checkpoint: the approved loading transition still stopped in entry
after 56 ms with `context-changed`, confirmed cleanup, no stable document and no
form action. Elapsed time cannot safely distinguish missing tab metadata,
rejected route/status, injection failure or malformed document evidence. The
post-restore ordinary account check was inconclusive because no owned ordinary
tab was available; this does not alter the probe's recorded entry failure.

Revision: everyday-hotels-r4 / ihg-entry-branch-diagnostic-r2, jointly aligned
on 2026-09-20. Add an exact developer-only `entry-diagnostic` request variant
containing source, profile, nonce and mode, and rejecting any query field. It
uses the native probe's same tab, guard, pin and stability implementation, then
stops after stable entry and the existing pre-action re-pin. Embedded-state
inspection, form operations, capture and submission are structurally
unreachable in this mode.

The versioned result records the first terminal entry diagnostic independently
of the overall outcome and at most sixteen samples derived only from existing
reads. The diagnostic contains closed stage/reason/status classes, a saturated
loading-failure count and an `unmapped` reason for any terminal exit without an
explicit mapping. Samples contain only elapsed time and finite tab-status,
route, pending-navigation, injection and guard classes; unobserved values are
null and a truncation flag records omitted later samples. It never serializes
URLs, paths, queries, tab/document identifiers, returned row contents,
exception messages, cookies, credentials, page text or account/refusal
inferences. Late operations cannot mutate frozen evidence. Diagnostics never
change acceptance, retry, deadline, document-cap, outcome or cleanup precedence;
cleanup failure may override the outcome while retaining the earlier evidence.

Tests cover each terminal branch, rejected/empty/multiple/malformed/untrusted
evidence, missing/unsafe route and status before and after injection, the
loading-failure cap, deadline/cancellation, cleanup precedence, exact schemas,
sample bounds, secret canaries and structural unreachability of every operation
after the pre-action re-pin. The diagnostic remains durable only in developer
tooling. One reviewed live entry-only run under the existing exact backup,
restoration and private-artifact procedure is the acceptance experiment; no
query run or guessed guard change is bundled with it.

Entry diagnostic acceptance checkpoint: the reviewed v2 entry-only run completed
`entry-observed` in 7.1 seconds with confirmed owned-tab cleanup. It first saw an
accepted pending reservation navigation, then obtained ready document evidence
twice while tab status remained `loading`, stabilized the exact document and
passed the pre-action re-pin. `entryDiagnostic` remained null, samples were not
truncated, and no query, account, embedded-state, form, capture or submission
operation ran. Exact ordinary Hotels 0.1.92 worker and manifest bytes, modes, key
and capability signature were restored. The legacy account check remained
`SESSION_UNKNOWN / ihg-owned-tab-unavailable`; that is neither logout evidence nor
successful account verification.

Revision: everyday-hotels-r4 / ihg-destination-focus-acceptance-r1, jointly
aligned on 2026-09-20. Run the reviewed v2 `native-query` probe exactly once with
the existing Miami November 23–26, 2026, one-room/two-adult/USD query and no code
change. The result retains the r2 entry diagnostics, and the form result already
distinguishes `destination-focus-lost` from `destination-options-pending`. Use
the same private artifact, installation pin, exact backup/restoration, ordinary
signature and owned-cleanup controls.

The first finite non-progress state ends the run. Entry diagnostics, focus loss,
options pending with focus retained, ambiguous destination/readback, unavailable
or mismatched date/guest controls, login context, challenge, 403/429, unsafe
navigation, uncertain submission, document/deadline limits, cancellation,
transport ambiguity or cleanup failure are all terminal for this attempt. Never
repeat submission. If options remain pending with focus retained, the next change
must be a separately planned bounded structural autocomplete diagnostic. The run
may establish only the destination-focus behavior, a finite form failure, or a
submission mechanism class; it cannot establish login, ordinary search or prices.

Destination-focus acceptance checkpoint: after an infrastructure-only ordinary
extension reload restored its capability handshake, the single v2 native-query
run reached the form and stopped after 23.0 seconds with
`destination-options-pending`. Entry stabilized with ready document evidence
while tab status remained `loading`; `entryDiagnostic` was null. The destination
input remained focused because the distinct `destination-focus-lost` state did
not fire, but no selected destination or later control readiness existed. No
date, guest, submission or capture action ran. Owned cleanup succeeded and exact
ordinary Hotels 0.1.92 worker/manifest restoration was independently verified.

Revision: everyday-hotels-r4 / ihg-autocomplete-structure-r2, jointly aligned on
2026-09-20. Add a disjoint developer-only `autocomplete-diagnostic` request. Its
validated query is used only by the unchanged `fill-destination` action exactly
once after the shared entry stability and pre-action pin guards. That fill is the
last mutation. The diagnostic never invokes destination selection or reads option
labels, and cannot reach dates, guests, account/embedded state, capture,
submission or navigation.

After the fill, a passive observer samples the same pinned document and input at
approximately 0, 1, 5 and 14 seconds within an absolute 15-second window. It
uses only fixed selector inventory and bounded established scopes. The closed
schema records finite input ambiguity/type/connected/focused/disabled/readonly/
visibility classes; finite ARIA role, autocomplete, expanded, has-popup, busy,
live and atomic classes; bounded token-resolution results for controls, owns and
active-descendant without exporting tokens; capped option/listbox/datalist/native
option/live-region counts; visible/hidden/disconnected counts; same-form,
outside-form and explicitly unowned relationships; and closed document-focus,
visibility and active-element classes. Continuous observation records up to four
finite `aria-expanded` and `aria-busy` transitions so short open/close cycles are
not missed by sparse samples.

Mutation observation begins after the fill and is limited to the pinned input's
parent/subtree plus explicitly linked containers. It uses a fixed attribute
filter, ignores character data, caps processed records/nodes globally, marks
overflow incomplete, disconnects on every terminal path and cannot mutate frozen
evidence. It records only child/attribute/near-input/live-region categories, never
attribute values, arbitrary names, IDs, classes, text, input values, query echoes,
URLs, accessible names, markup, shadow DOM, frames, performance/resource timing,
page globals, account SDKs, network or event listeners. Focus loss is recorded;
if it terminates observation, the stop-moment sample is retained. Document or
input replacement, unsafe context, cancellation, deadline or cleanup failure is
terminal.

Tests use throwing getters and mutation methods plus secret canaries to prove the
observer cannot read private content or act. They cover delayed/hidden/native and
linked outside-form suggestions, unresolved/duplicate references, brief ARIA
transitions, bounds/overflow, focus and identity changes, cancellation, late
callbacks, exact schemas, the one-fill-last-mutation boundary and owned cleanup.
One reviewed live run uses the existing private artifact and exact restoration
procedure. Visible linked non-option structures justify only a separately
reviewed selector/source audit; hidden, unlinked, unresolved, overflow or absent
structures remain inconclusive; none automatically authorize interaction.

Autocomplete diagnostic checkpoint: the first reviewed v3 run stopped before the
fill at 62 ms with finite entry evidence: the newly owned tab reported explicit
`loading` status while both URL and pending URL were absent. Cleanup succeeded,
no form mutation occurred and exact ordinary Hotels 0.1.92 restoration was
verified. This identifies the earlier 56 ms entry failure as the same Chrome
precommit tab state rather than a provider or form result.

Revision: everyday-hotels-r4 / ihg-precommit-missing-url-r1, jointly aligned on
2026-09-20. Pending-URL validation remains first. Only the exact state
`url === undefined`, `pendingUrl === undefined`, `status === 'loading'` becomes
pending without injection. `about:blank` remains pending. Empty, null, malformed
or unsafe URLs are not included, and missing URL with `complete`, missing or
unknown status remains terminal. The existing 30-second entry deadline bounds a
state that never commits; no additional count cap is added because count is not
wall time and slower systems must retain the established deadline semantics.

Tests prove zero injection and no stability from missing/loading samples, the
transition from missing/loading to accepted ready document A and stable A,
perpetual missing/loading timeout, missing/complete terminal, unsafe pending URL
terminal and unchanged cancellation. After implementation and source review,
run the passive autocomplete diagnostic once under the same exact restoration
controls. No native-query rerun or form behavior change is part of this revision.

Autocomplete structure acceptance checkpoint: after the evidence-based precommit
fix, the reviewed v3 diagnostic completed its one fill and passive observation.
The exact input stayed connected, visible and focused in the DOM with combobox/
list autocomplete semantics, but the document remained hidden and lacked document
focus. `aria-expanded` stayed false, no busy transition occurred, no linked
listbox/datalist/role option appeared and the bounded observer saw zero mutations
through 14.3 seconds. No selection or later form action ran; cleanup succeeded and
ordinary Hotels 0.1.92 bytes were restored exactly. This proves only that this
inactive background document did not start autocomplete under the tested input
event path; it does not distinguish a visibility/focus gate from a keyboard gate.
Foreground activation is excluded by the user's non-disruptive-search requirement.

Revision: everyday-hotels-r4 / ihg-direct-route-viability-r1, jointly aligned on
2026-09-20. Add a disjoint developer-only direct-results diagnostic that builds
one fixed-origin/path URL from the validated query using only the existing closed
parameter inventory and original requested destination. The requested destination
is explicitly untrusted as provider resolution. Navigate one newly owned inactive
tab once, then reuse exact precommit handling, document stability, pinning,
deadlines, cancellation and cleanup. No form, autocomplete, account SDK, capture,
request replay, property selection or price parser is reachable.

The closed result keeps `queryVerified=false` unconditionally and never exports
the URL or query values. It records only the final finite route class; for each
allowlisted expected parameter, a finite `preserved`, `absent` or `changed` state
after requiring at most one instance; duplicate/conflicting parameters are
terminal; and the existing reduced embedded-state shape counts as structural
observation only. Preserved parameters do not establish query acceptance, changed
destination does not establish correct server resolution, and embedded shapes do
not establish usable data or prices. Any redirect/mismatch/unknown route,
challenge/refusal, deadline, connection ambiguity or cleanup failure stops without
alternate encoding, destination expansion or retry.

Tests cover exact deterministic encoding and duplicate rejection, month/year/day
boundaries, one room/zero children/adults one through four, the fixed public rate
parameter, tri-state preservation, redirect and refusal classes, inactive owned
lifecycle, structural unreachability of interaction/account/capture/price code,
frozen closed results, canary privacy and cleanup precedence. Resolve the dormant
ordinary capability handshake non-disruptively before the temporary swap, then
perform one reviewed run under exact restoration. The experiment can establish
only background route viability and source-known shape presence; ordinary search,
destination acceptance, account state, availability and prices remain unproved.

Direct-route viability checkpoint: the reviewed v4 run reached the exact IHG
results route in the inactive owned tab, preserved all nine requested parameters,
obtained ready isolated document evidence and cleaned up successfully. Roughly
250 ms after hydration, IHG rewrote the URL while leaving every allowlisted
parameter equal by decoded value. The current `url-changed` class cannot
distinguish parameter reordering, re-encoding or a fragment from added parameters,
and its two throw sites failed to map the terminal entry reason. Exact ordinary
Hotels 0.1.92 worker and manifest bytes were restored. This establishes route
viability only; destination acceptance, availability and prices remain unproved.

Revision: everyday-hotels-r4 / ihg-direct-url-delta-r1, jointly aligned on
2026-09-20. Replace the conflated `url-changed` result with a bounded delta that
records only closed classes: allowlisted parameter order (`same`/`reordered`),
encoding (`identical`/`re-encoded`), fragment presence, saturated extra-parameter
count, short/long extra-value class, and same/new-document continuity. Never
export an extra key, value, fragment, URL or query. Keep missing, changed or
duplicate requested parameters terminal. A results URL with all requested
parameters preserved and no extras may settle through order, encoding or fragment
canonicalization; extra parameters and residual unclassified changes remain
terminal. Map every direct terminal into entry evidence before throwing so this
path cannot end `unmapped`.

After stability, classify the final pinned URL and document continuity before any
refusal or embedded-state read. Only exact or harmlessly canonicalized URLs may
continue through the unchanged refusal/state/refusal/repin sequence. Keep
`queryVerified=false`: preserved `qDest` shows only that the client retained the
request, not that IHG resolved it. Bump the developer probe schema to v5; ordinary
extension capabilities and files remain unchanged.

Tests cover exact, reordered, re-encoded and fragment-only URLs in the same and a
replacement document; short/long and saturated extra parameters; every mapped
terminal; unstable URLs; closed validators; and secret canaries in extra keys,
values, fragments and raw encodings. After source review, one run under the same
private artifact, exact backup/restoration and owned-cleanup controls is allowed.
Accept either a mapped terminal extra-parameter classification or a
`route-observed` result with reduced embedded-state shape counts. A canonicalized
route with shapes advances to a separately planned property/price mechanism;
extra parameters trigger only a targeted cache-only source audit. Refusal,
unclassified delta, instability, excessive document replacement or cleanup
failure stops without retry.

IHG v5 checkpoint: the reviewed follow-up reached the inactive results route with
all nine parameters exact, the same document, no extra parameters or fragment,
no fixed refusal marker, and confirmed owned cleanup. The document exposed zero
`application/json` script elements and all reduced embedded-state shape counts
were zero. This proves route viability only. `queryVerified` remained false, and
the result established no destination acceptance, account state, HTTP status,
currency, availability or price.

Revision: everyday-hotels-r4 / ihg-list-surface-control-r1, jointly aligned on
2026-09-20. Add a disjoint developer-only `list-surface-diagnostic` after the
accepted direct entry/refusal/shape/refusal/repin sequence. A serialized isolated
reader samples at approximately 0/5/15/30 seconds within a 32-second internal
deadline and a 34-second execution bound while validating the exact href and
document root on each scheduled 250 ms check. It uses
one child-list-only observer and saturated counters. It never activates the tab,
changes the page, or stops early merely because counters saturate.

Each sample records only bounded structural counts: total elements and JSON
scripts; fixed IHG `select-roomrate` links, distinct five-character property-code
count, and `hoteldetail` links; visible progress/live/alert/password/challenge,
form and main-element classes; and ResourceTiming counts for exactly the existing
IHG `/graphql/v1/hotels` and `/availability/v3/hotels/offers` paths with finite
initiator classes. It exports no href, code, text, attribute value, resource URL,
query value or credential. Password or challenge context stops as unsafe.

The pure classifier returns rendered-list, network-observed, active, quiet or
inconclusive. A rendered list advances only to a separately reviewed one-property
price investigation; network-only evidence permits only a bounded rendered-source
read; quiet evidence stops and reconsiders IHG Phase 1; active or incomplete
evidence permits one bounded re-plan without repeating this probe. Bump the
developer schema to v6. Ordinary extension files and behavior remain unchanged.
Tests cover fixed paths and deduplication, known endpoint filtering and initiator
classes, privacy canaries, unsafe context, document changes, deadlines, bounds,
classification, direct-mode separation, host/worker versioning and cleanup. One
live run is allowed only after Claude source review of the frozen implementation.

IHG v6 checkpoint: the single approved run retained one structural sample 5.6
seconds after navigation: an interactive hidden document with 869 elements, 100
links, one live region, 136 resource entries, no fixed property/detail links,
known catalog endpoints, JSON carrier, progress, password, challenge, form or
main element. Seven child-list records occurred through reader elapsed 101 ms,
then the exact href/root guard stopped `document-changed`. All direct parameters
were still exact at entry, cleanup succeeded and ordinary 0.1.92 restoration was
verified. The closed evidence cannot distinguish a same-document canonical href
rewrite from a same-Document `documentElement` replacement.

Revision: everyday-hotels-r4 / ihg-hydration-root-r1, jointly aligned on
2026-09-20. This is the one bounded re-plan allowed by the v6 active/inconclusive
result and the last inactive list-surface revision. Reader v2 splits href, root
and Document identity failures. It accepts only a same-origin/path rewrite with
the same nine exact-once decoded query values, no extras and an optional fragment;
all other href changes stop. It may adopt at most four replacement roots while
the same Document and window remain authoritative, immediately checking the new
root for a visible password or challenge. A missing root may span only three
scheduled wakes. The child-list observer attaches to `document` so a root swap
and subsequent new-root mutations remain in one lineage.

The v2 result adds saturated counts for href rewrites, root replacements and root
swap records, first/last transition times, and monotone root/href epochs on each
sample. It exports no href, query value, code, text, attribute or resource name.
The flow adds a closed reader/resettle/refusal/repin/complete step marker. After
the reader it pins once, requires the same document ID, reclassifies the final
URL through the existing direct protocol, stores that closed classification, and
only then performs the final refusal check, repin and embedded-state assignment.
Developer schema becomes v7; ordinary extension source remains unchanged.

Tests must cover root adoption and unsafe replacement, missing/root limits,
canonical and terminal href variants, four/five rewrite bounds, key parity with
the direct URL inventory, document-level mutation lineage, monotone transition
schema, final resettle success and failure, replacement-document rejection, late
refusal, invalid reader output, direct-mode separation and cleanup precedence.
One source-reviewed live run is permitted under exact backup/restoration. A
rendered list advances to a separately reviewed one-property investigation;
network-only evidence permits one bounded source read; quiet moves to an offline
render-gating audit. Active or inconclusive evidence, any transition limit,
terminal href delta, refusal or cleanup failure stops this inactive-list path
without another revision or retry.

## Four-provider production decision

Revision: everyday-hotels-r5 / four-provider-production-r1, jointly aligned on
2026-09-20. This revision supersedes further work under the inactive IHG list
path.

The ordinary interface must return real dated prices for IHG, Hilton, Marriott
and Hyatt from the user's everyday Chrome, reusing the saved session, then saved
credentials, then a human step where provider authentication applies. Owned tabs
must be cleaned up and partial failures must remain truthful.

The final IHG v7 diagnostic retained the exact nine requested parameters at
entry in the same document. The hidden page hydrated from 865 to 1,352 elements
with 267 mutations, but exposed no property/detail links and issued no known
catalog or offers request. IHG then added two short query parameters; the closed
guard stopped at resettle and cleanup succeeded. The inactive list path is
closed: do not add another hidden-tab diagnostic, retry or URL variation.

### 2026-09-24 IHG production-route amendment

Revision `everyday-hotels-r6 / ihg-public-contract-r1` supersedes the IHG
production assumptions in `four-provider-production-r1`. The successful r2
public-asset cache diagnostic and subsequent offline inspection established a
closed route that remains inside one owned inactive everyday-Chrome tab. It has
five one-shot phases: destination clarification, direct-channel redirect,
results navigation, one-property projection, and offers. It uses no activation,
focus, new window, managed browser, cookie export, or raw response export.

Destination clarification must resolve to one exact or unique-prefix city.
Redirect output must use the same origin and exact hotel-search path. Results
must preserve the clarified destination, dates, occupancy and fixed
best-available-rate class. Property projection admits one exact select-room-rate
anchor with the same stay and a five-character property code, plus bounded safe
card name/address text. Offers must echo that code and stay and must satisfy the
existing room-only cash projection contract. Missing property evidence returns
a closed unavailable/site-changed result; it does not authorize activation.

The page's public client configuration is read and consumed inside the same
pinned MAIN-world function that issues a request and never crosses an extension,
host, log, artifact, cache, or error boundary. Requests omit credentials. Tests
must use a key canary and prove that no serialized result or host message retains
it. HTTP 403/429, any non-2xx response, ambiguity, query or document mismatch,
account or installation drift, cancellation, and cleanup failure are terminal.
There is one attempt per phase and no retry.

Before production IHG work, perform one read-only, offline cache audit. Inputs
are IHG search/results application bundles already present in the connected
Chrome HTTP cache through the existing cache-only asset capability, or private
artifacts already saved from that capability. Do not make a provider request,
inject into a page or open a tab. Record only closed findings, never bundle text:

- results render gating: visibility, focus, intersection, none-found or unknown;
- catalog trigger: boot-only, post-hydration, interaction or unknown;
- for `/availability/v3/hotels/offers` and `/graphql/v1/hotels`, method; whether
  the body is derivable from the validated query and constants, needs a page
  runtime value or is unknown; and whether auth is cookie-only, page-token or
  unknown;
- the two short rewrite keys: known-constant, known-property-code or unknown.

The audit selects one gate. G1, visibility or focus gating: activation is
required, IHG remains migration-pending, and the user is asked once whether a
brief owned-tab activation is acceptable. G2, no visibility gate (none-found or
interaction), non-boot-only trigger, derivable request and cookie-only auth:
implement a pinned hidden-document same-origin native request without activation.
G3, a page runtime value or token is required: native re-request is infeasible;
IHG remains pending unless same-document capture becomes proven, and activation
is considered only if G1 also holds. G4, a decision input is unknown: stop and
leave IHG pending. No live IHG run is allowed for G3 or G4.

An authorized production IHG route is a separately versioned
`hotel-ihg-search-v1` capability. Its closed phases are initialization,
initial-account, entry, form, destination-proof, results, property,
final-account, completed and cleanup. It reuses the guarded form sequence and
requires both the selected destination and exact `qDest` on the pinned results
URL. G2 permits one bounded native catalog request and one offers request from
the pinned document. A user-approved activation variant owns one tab, never
focuses the window, activates it for a fixed few-second cap, restores the prior
active tab only when the owned tab is still active and the prior tab still
exists in the same window, and otherwise returns a closed `restore-skipped`
warning. It scans one property. Only validator-backed room-only cash, fee and
cancellation data may publish; points and Points & Cash remain unverified.
Account and installation identity are checked before and after, and cache writes
occur only after cleanup and the final checks. A verified sign-out reports the
credential rung as unavailable for IHG, uses the existing manual account flow,
and repeats search at most once. Extension credential recovery is deferred.

For Hilton, preserve and render a failure stage only when it is composed from
closed phase, account-stage and native-failure enums; drop arbitrary text. Add an
offline regression, then permit one combined cash-and-points acceptance to
identify the phase. Make no search behavior change before that evidence.

For Marriott, add one regression for the exact observed HTTP-200 sparse branch:
hint reads succeed with destination=false and rate=false, two passes expire, and
the outcome is query-unverified with no replacement read. Do not add iframe
reading, timing, reload or live retry without new evidence. Hyatt behavior is
unchanged; its one attempt in the final comparison treats HTTP 429 as terminal.

Implementation order is: record this checkpoint; run and record the cache-only
audit; add Hilton rendering and its regression; add the Marriott regression; run
typecheck, extension build and focused tests; reinstall the Hotels extension
while preserving connection, account binding and installation identity; run a
provider-free probe; run one combined Hilton acceptance; implement and
source-review IHG only under an authorized gate; then run a fresh no-history
four-provider comparison.

Any unknown gate input, refusal, identity/installation mismatch, unsupported
document replacement, cleanup failure or activation without an explicit user
decision stops IHG. Terminal outcomes are never retried within an operation.
Marriott and Hyatt make no live request before the final comparison. Managed
browsers, the legacy Playwright adapter, legacy worker recovery, cookie/token or
raw page/bundle export, arbitrary URLs, broad document-start collectors, iframe
reads, timing increases and blind retries are out of scope.

## 2026-09-24 continuation checkpoint

Hilton no longer blocks the four-provider goal. Hotels `0.1.128` preserved the
installed extension identity and added only closed catalog diagnostics. Its one
ordinary acceptance reused the saved account and completed a bounded Miami
cash-and-points search: twenty catalog hotels, three planned, three priced, with
refundable, non-refundable, points, taxes and disclosed service charges retained
where the provider response supported them. Mandatory-charge completeness stays
explicitly unverified.

Marriott remains downstream of authentication. Its latest ordinary run loaded an
HTTP-200 top document but retained no destination control or rate surface: the
initial snapshot was query-unverified with destination absent, rates unparsed and
zero candidates/properties; the bounded final snapshot timed out at price-read.
The exact false-hints same-document branch already has an offline regression, so
another parser, wait or retry change is not authorized by this evidence. The next
review target is a developer-only lifecycle comparison that can distinguish an
ordinary dense tab from an extension-owned sparse tab without reading credentials,
storage, cookies, form values, frame bodies or raw page text.

Claude's follow-up source review replaces the user-tab comparison as the essential
pair. T1 is the current owned inactive Marriott results tab in the user's existing
window. T2 opens the same fixed results URL in a separate owned normal window with
`focused:false`; it never activates a tab or focuses the window and removes the
whole window during cleanup. A borrowed user tab remains an optional control, not
a prerequisite. Both legs retain only closed lifecycle, bounded layout and existing
price-projection fields. A focused T2 window, active T1 tab, provider refusal, URL
delta, document replacement, deadline or unconfirmed cleanup stops the experiment.
No production search change is authorized before this pair produces a finite result.

The same review rejected IHG tab activation as the next implementation. The revised
developer diagnostic uses the T2 owned unfocused normal-window lifecycle, drives the
existing guarded IHG form once, arms the document-start lease before one submit,
records only `pin-null-route`, `pin-null-loading` or `read-null` when capture fails,
re-proves the bound account and removes the whole owned window. It remains offline
until its code and the Marriott pair are reviewed.

The locked-screen run reported an unfocused requested-normal window as maximized,
which proved that locked-screen evidence was not transferable. The later unlocked,
provider-free probe requested the shared 640×480 right-adjacent shape, accepted
Chrome position clamping, and authoritatively observed an unfocused normal window,
a visible owned document, and confirmed cleanup. Both provider diagnostics now
require that same normal state and bounded size, reject fullscreen environments
before creation, and read pinned document visibility before any provider-affecting
action. A hidden document returns
`document-hidden` with whole-window cleanup, no IHG submission/registration and no
Marriott samples. Reviewed live acceptance now requires the Mac to be unlocked and
Chrome outside fullscreen; it does not require another login.

Two live IHG runs proved that a newly created unfocused IHG window starts signed
out even though the mandatory ordinary account check immediately restores and
verifies the account through the saved-credential path. A subsequent handoff run
proved the inactive IHG tab authenticates successfully in the existing everyday
Chrome window. Moving that exact tab into the bounded unfocused window then made
the account proof remain pending until the bounded deadline. Cleanup, exact worker
restoration and the immediate ordinary account check all succeeded. This closes
the window-handoff path: production IHG work must keep its owned inactive tab in
the existing window and must remain silent. A visible bounded window may be used
only for a finite request-contract investigation; it is not a production search
mechanism.

### 2026-10-02 Hotels199 reload and recovery follow-up

The installed Hotels manifest and Chrome Hotels details page both verified
0.1.199 after an agent-operated reload. The previous card-based accessibility
selection had acted on Flights; targeting the exact Hotels details URL fixed
that operator error. No user reload was needed. The temporary Chrome enhanced
accessibility setting was restored afterward.

Hotels199 installs all three offscreen wakeup assets, connects the worker before
awaiting offscreen creation, serializes offscreen creation, and restores it on
the reconnect alarm. Hilton account and price tabs now use existing windows by
default. Regression checks cover missing assets, overlapping worker activation
and no new-window creation. These checks do not establish indefinite reconnect
reliability.

A fresh skill-only subagent made one ordinary Hilton search for Miami,
November23–26,2026, two adults/one room, cash and points, three hotels, refresh.
It completed in approximately40seconds, exit0, captured2026-10-03T01:06:25.376Z.
Three hotels were scanned and two priced. Hampton Brickell returned USD545.68
nonrefundable (USD62.78 taxes included) and150,000 points plus displayed USD0
refundable. Grayson returned186,000 points plus displayed USD0 refundable,
without a cash quote. YOTEL failed network-error at room-rates. No human login,
credential prompt or retry occurred. CLI did not expose owned-tab cleanup; a
subsequent read-only Chrome inventory found only the existing Extensions tab
and zero hotel tabs. Final totals and additional mandatory fees remain unverified. This is partial live
retrieval, not complete cash/points coverage or proof of password recovery.

IHG unavailable-Keychain human fallback now distinguishes a verified human
login from a saved-password attempt: a later failed search cannot invent a
password-effect suppression marker. Verified manual setup/check finishes
without a redundant account read.42 fallback cases and12 related regressions
passed, with one existing opt-in browser skip; typecheck and skill validation
passed. Claude reviewed the corrected branches and found both prior findings
resolved. Installed live fallback remains unverified. Existing ambiguous
password suppression was preserved. The caller-context-check to native-worker
binding-acquisition race remains open. All-four-provider acceptance is incomplete.


### Hotels201 live account detection — 2026-10-02

Claude reviewed the bounded open-shadow Hyatt account reader with no blockers.
The agent installed and reloaded Hotels0.1.201 and verified that version in
Chrome; no user reload was required. All18 account-page/flow tests passed.
One ordinary Hyatt auth check now recognized signed-out and reached the missing
credential branch, replacing the prior account-document-unrecognized failure.
The returned generic CREDENTIAL_SETUP_REQUIRED wording incorrectly implied a
broken shared accessor; the harness now reports CREDENTIAL_NOT_ENROLLED for
this specific status. No password was submitted. Signed-in identity detection
and saved-password recovery remain unverified. The owned Marriott investigation
tab was closed and temporary enhanced accessibility restored to false.

Hotels200 Marriott public search still returned SITE_CHANGED with no rates.
Its usable resource snapshot showed three same-origin script loads with2xx
responses and zero recognized application assets. This does not establish an
authentication cause or justify a password attempt. IHG's earlier ambiguous
password suppression remains in place. Four-provider acceptance is incomplete.


### Hyatt integrated third tier — Hotels202 candidate

Hyatt account protocol v3 adds credential-free manual attach/check. The original
request first verifies a session, then tries available saved credentials; parsed
native unavailable results at status or recovery enter manual completion. Explicit
setup retains enrollment; check/login never enroll. Generic thrown error codes
do not establish native unavailable provenance. The active traditional-login tab
is left untouched while at most12 inactive proofs,30seconds apart, check for
completion. Only signed-out can continue polling; challenge/denial/unknown are
terminal. A stable account proof requires a second independent fresh document,
clean owned-tab/host cleanup and unchanged device context before publication.
Human completion never arms password-attempt suppression.

The first Claude review found redirect assumptions and missing status fallback;
these were corrected.24 manual flow regressions,31 isolated native-helper cases,
42 session-first harness cases, and4 bundled-worker regressions passed, along
with transport tests and typecheck. These are offline evidence only. Installed
live human completion and saved-password acceptance are still unverified.

The follow-up Claude review confirmed redirect and native-status fixes, then
identified suppression instructions pointing to a suppressed command and a
missing keep-open instruction. The shared suppression message now names
`browser open` followed by `auth check`; Hyatt's prompt explicitly says keep
the tab open until completion. The first probe reserves150seconds for both
proofs and cleanup. Final manual24/24, native-helper31/31 and typecheck passed.
Hotels0.1.202 was installed and reloaded by the agent without user clicks;
fresh ordinary-tool account readiness acceptance is now being attempted.

Fresh Hotels202 consumer acceptance reached the integrated human tier through
`hotel auth check --source hyatt --profile lifeng_wei`. The first local attempt
failed at tsx IPC before provider access; the identical approved invocation
reached live sign-out, unavailable credentials and the login-required notification.
Root independently verified the owned tab at Hyatt's traditional password route.
The same process remained running on subsequent polls; no second invocation or
manual route workaround was used. This proves entry to the human tier, not
completed login, identity binding, or password recovery.

Fresh Hyatt202 acceptance terminated with LOGIN_TIMEOUT after reaching manual
sign-in; no account proof was established and no second invocation was started.
The diagnostic timestamp is2026-10-03T02:14:36.204Z. This remains a verified
missing-credential human dependency, not successful account acceptance.

The next Marriott destination observation reached a fully bootstrapped homepage
(2180 elements,14 public controls,28 app-script resources with2xx) but failed
input-readiness/input-disabled. Its reader currently combines native disabled,
read-only and aria-disabled into that single reason. A single cache-only public
code read succeeded for21/22 modules; destination module70160 contains a
readOnly condition and a separate dropdown input. No field was force-enabled or
filled against a disabled state. Narrow diagnostic differentiation is underway
before any native interaction change.

Hotels203 destination capability7 is installed. Claude source review found no
protocol mismatch;81 targeted root host tests passed, plus focused page tests
and typecheck. One live destination observation now reports the specific
input-readiness/input-readonly on the current bootstrapped Marriott homepage
(2177elements,14public controls). It did not fill or click that field. This
grounds a one-click public chooser investigation; it does not prove a working
search or justify forcing editable state. The cache-only module evidence came
from older26.9.2 while current page scripts identify26.9.4, so no selector or
route change is inferred solely from the older source. In native public-select
mode, the older input-disabled reason can also mean an unavailable submit
button; the current observed stage was specifically input-readiness.

Hotels204 destination capability8 installed and reviewed by Claude.119 focused
regressions and82 root host transport tests passed. The first reload inspection
found no control and performed no reload; re-establishing the exact Hotels details
surface allowed the verified reload. One live observe-only click then returned
opener-click/input-readonly with captured current context. Controls grew14->15
and now include `Dropdown-downshift-0-input`, label `Where next?`, exact name
`input-text-Destination ` (one trailing space). The original readonly input remains.
This proves the current public click opens a distinct chooser input; it does not
yet prove filling, autocomplete, submission, requested dates, or prices. The next
change is bounded acquisition of that exact observed alternative only following
this operation's opener click. No attribute removal or window resize is involved.
