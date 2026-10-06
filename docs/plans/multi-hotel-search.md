# Hotel search and comparison — revision3.4 (implementation and live acceptance in progress)

Current objective: make IHG, Hilton, Marriott and Hyatt search work through one
tool and skill, as expanded in revision3.5-four-source-pricing-r2 below. Support destination, exact dates or an
arrival range, guest and room counts, price limits, cash, points and native mixed
payment where available; reward-night certificates are lower priority. Reuse the
selected saved login before credential recovery and human fallback. Completion
requires a fresh subagent's live comparison through the documented interface,
including the requested input and payment coverage. Login success, fixtures and
explicit unsupported results alone do not meet that goal.

Current status: IHG has live one-room cash, points and native mixed results.
Hilton now has fresh live one-room cash, reward and native Points & Money results
through its saved ordinary-Chrome session; see
`docs/plans/hilton-native-prices.md` revision3.6-Hilton-native-prices-r3. Hilton also returned one live unequal-two-room cash total. IHG multiroom, Hilton
multiroom reward/mixed, Marriott and Hyatt dated retrieval, and the four-provider
acceptance comparison remain open. The detailed expanded requirements are in revision3.4 below; earlier
one-room limits describe implementation stages, not the final scope. Preserve the
working IHG baseline and the shared flight/Firefox credential service.

## Initial design and earlier verification

The following records the initial narrower scope and the evidence that led to
revision3.4. Later identified revisions supersede it where explicitly stated.

Scope: explicit source/profile; one room/no children/1–4 adults; destination and dates; room-only cash refundable/nonrefundable, points, and fees. No booking, identity guessing, new vault, fingerprint spoofing, challenge bypass, launch experiments or automatic visible windows. Saved sessions precede one credential recovery; bounded typed human fallback last. Authentication storage, actual password acceptance, saved-session reuse and information access are separately evidenced.

Evidence so far: both the selected device profiles exist and native status says enrolled. Both normal public login URLs returned HTTP200 and actual username/password forms in existing quiet Chrome. Both homepages later returned access-denied/error documents despite HTTP200. Those failures are not expired-login proof. At planning time no passwords had been submitted; current attempt evidence is recorded below. Do not blindly retry or change fingerprint; use observed ordinary website navigation for exploration. Search/auth mechanism not yet proven.

Architecture: small provider registry keyed by standalone HotelSource ihg|hilton|marriott in hotel-harness/src/sources.ts; AccountSource imports that type, runtime allowlist expanded explicitly. No flow field. Website-specific modules own session/identity/navigation/results/room/points/form contracts. Use existing background Chrome where accepted; different existing transport remains possible only with evidence and revised agreement. No speculative new transport work now.

Stable contract:
- HotelAdapter id, homeURL, loginURL (may equal home); sessionState(Page), readIdentity(Page); search(Page,HotelQuery):HotelResult; loadRooms(Page,HotelQuery,HotelOption,resolvedDestination): {rooms,pointsChecked,pointsError?}. The HotelOption includes an observed roomLink. Source chooses/validates room navigation; no fabricated URL convention generalized across providers.
- Common layer owns explicit source/profile validation, OS lock, selected account binding, clean browser lifecycle, before/after protected identity checks, one recovery envelope, account-provenance-bound caches, filtering/ranking/limits and plain-text rendering.
- Shared query/result/quote types move out of IHG parser. Existing IHG exports remain compatible where helpful. Cash amount fields become optional where source does not prove them; quote must contain at least one evidenced amount and currency, with explicit taxes/fees inclusion status and raw fee information. Never fill unknown taxes/fees with zero or force an unverified quote into refundable/nonrefundable bucket. Unknown cancellation offers can be omitted with coverage note. Points absence only proven by actual UI/data covering selected query, otherwise unverified. Existing IHG complete totals remain unchanged and fees already included are never added twice.
- Generic cache serial revision increases; source and account provenance remain hashed; provider hotel IDs hashed for filenames; parser version included; filters applied before room reads. Wrong date/occupancy/destination/currency/account/challenge invalidates relevant data rather than stale fallback. Truncated listing/room/rate coverage is explicit.
- Worker adapters recoverHiltonAccount/recoverMarriottAccount mirror IHG outer signature, own independent strict login recognition. Secrets only native helper -> sealed worker stdin -> observed same-origin form. Validate origin/form before fill and submit, one password action, verify protected stable identity, close cleanly before binding. First bind requires submitted password plus success or explicit human enrollment on fresh candidate. No raw account payloads in transcripts. Credential enrollment never proves acceptance.
- Source-specific finite errors and labels replace IHG text in generic CLI. One canonical skill documents three sources and honest support maturity.

Sequence / ownership:
1. Agree and track this spec before source edits. Continue read-only site exploration, using isolated anonymous profiles. Record observed selectors and safe schemas; no credentials exposed. Public login contract can inform auth adapter but successful identity contract still needs protected observation.
2. Land common infrastructure with stable interface and IHG adapter; unimplemented providers explicitly fail unavailable. Review and test IHG regression before workers use it.
3. Codex implements Hilton. Separate Claude worker in isolated temporary worktree implements Marriott against the common commit and this spec; existing Claude planner remains review-only. Different source/profile/browser directories avoid concurrent writers or profile collisions. Worker owns provider modules, recovery module, source-specific tests only; Codex owns registry/worker dispatch/build/skill/spec integration. Worker can explore Marriott website, but never access raw Keychain secrets or mutate accounts/bookings. Coordinate any live credential attempt through installed helper.
4. Integrate both adapters, build/install sealed worker preserving native helper identity, test actual ordinary credential recovery once per provider; stop on rejection/verification and continue independent provider work. If identity or form ambiguous, improve from evidence before any further password action; no blind repeats. Human login only if final actual fallback requires it.
5. Unit/browser checks for source/profile isolation, wrong identity/query, date/occupancy/currency, taxes+fees, points presence/absence/unverified, restore cleanup, one-password recovery bound. Full typecheck/build/tests; fresh independent consumer uses only skill+ordinary tool for each provider and realistic November Miami stay. Repeat after genuine fixes/human verification. Monitor owned processes/windows/focus/crashes. Recheck IHG ordinary search after integration. Existing reviewer examines final diff against spec, finding dispositions recorded. No PR/push yet requested.

Acceptance: three adapters implemented; IHG regression retained; live provider results and recovery/reuse evidence separately recorded. Access denial/human fallback is actionable handling, not successful hotel retrieval. Complete live acceptance requires useful comparable cash/points/fee evidence per provider, with any unsupported quote field explicitly unverified. If site blocks progress, retain implementation and evidence but do not claim completed live support. No remaining owned tabs/processes after completed operations, no visible popup/focus stealing in ordinary background requests.

Risks/recovery: provider challenges or MFA may require user; incomplete quote contracts need honest partial fields/coverage; avoid moving interface during parallel work. Preserve failed candidates and existing bindings; no native helper ACL changes. Revert individual provider commits if integration breaks IHG. Unknown provider mechanism/identity/search schemas resolved by observation; significant architectural changes reopen joint planning.

Codex response to critique: agree on provider-specific internals, no flow metadata, shared AccountSource type and staged stable interface before writer split. Correct one assertion: current CashQuote requires all tax/fee totals, so it is not yet fully provider-neutral; explicit unknown fields are necessary. We should not assume visible/manual is needed merely because a provider is new; preserve user’s quiet requirement and only invoke human after real fallback evidence.

## Alignment and exploration handoff

Codex and Claude Code explicitly aligned on revision2 before implementation. Claude’s substantive critiques resolved: provider-specific internals rather than shared parsing/login, standalone HotelSource in AccountSource, stable common commit before parallel writers, and separate evidence for credential storage, password acceptance and retrieval. Codex corrected the existing quote type’s required-total assumption; both agreed unknown amounts must remain unknown.

Marriott React-generated IDs must not become fixed selectors. Use observed stable labels and form structure. Anonymous homepage edge-error documents require explicit detection even on HTTP200. Verify access through the selected profile after authenticating before committing to substantial search parsing; blocked homepages do not themselves prove the whole provider inaccessible. Hilton’s ordinary public Miami directory has since loaded its complete search UI in the same anonymous background profile. Treat cause of homepage failures as unknown, not a proven fingerprint cause.

## Verification commands

- `npm run check` and `npm run build`
- `npm test`
- `HOTEL_BROWSER_TEST=1 node --import tsx --test packages/hotel-harness/test/*.test.ts` (isolated browser fixtures)
- `npm run build:credential-worker` and `npm run setup:credentials` after reviewed worker changes
- A fresh consumer’s ordinary `npm run hotel -- search --source SOURCE --profile PROFILE --destination DESTINATION --check-in DATE --check-out DATE --adults 1 --refresh`, repeated for all three sources with current future dates and observed destination labels.

## Current progress

Planning and common provider infrastructure are complete (common commit42b619f). IHG parsing remains provider-specific and shared quotes permit explicit unknown amounts. Additional quote validation rejects named all-in totals unless both tax and fee inclusion are evidenced; generic verified stay totals render without an unverified-total warning.

Hilton authentication and strict one-password recovery are implemented; pricing navigation is in progress. A single real native-helper attempt submitted the saved password but returned LOGIN_UNCONFIRMED. This is neither proven password acceptance nor rejection. Reopening its preserved candidate without another password action returned signed-out with no protected identity. Human sign-in availability has been requested; no automatic visible window or password retry. Monitoring that attempt and the read-only reopen found no on-screen window, focus activation, or new Chrome crash. Synthetic tests cover accepted-response/fresh-SDK confirmation, identity mismatch, MFA, real HTTP403 classified as access denial, and foreign form/submit destinations receiving no credential fill.

Hilton's ordinary Miami directory and date-selection navigation work anonymously. The actual dated shopMultiPropAvail request for the selected dates/occupancy returns HTTP403/Forbidden. Generic directory lead rates are not dated quotes. Room/points/cancellation/fee contracts remain unobserved, and blocked retrieval must not become empty availability or invented totals.

Marriott authentication was implemented by a separate Claude worker, reviewed independently, and integrated into the hotel branch. Root review corrected form-action pinning, stale authenticated evidence after failed probes, bounded requests, successful same-origin login redirects, and acceptance of HTTP500 bodies as identity evidence. Anonymous sign-in loads; anonymous search/property navigation returned access denial. Neither proves behavior after authenticated access. Its first ordinary saved-password attempt submitted once but remained unconfirmed; a read-only reopen remained signed out at both observations. No further password action was made. Human sign-in, protected identity acceptance and live room/points/fees remain pending. Monitoring both Marriott processes found no visible window, focus activation or new crash. Root also found and fixed an early-return integration bug: helper stdout and the recorded outcome must agree after common cleanup. A real entry-pipeline fixture now verifies success and unconfirmed outcomes for all three hotels.

Current checks: common infrastructure typecheck/build passed and full suite338passed/99skipped/0failed before later auth changes. Quote-focused checks19passed/1skipped/0failed. Hilton synthetic browser fixture passed all scoped cases. New providers are not claimed working end-to-end; new-provider consumers remain blocked on sign-in and successful pricing contracts. The integrated suite passed348tests with118skipped before the separate worker-outcome regression, which also passed. An earlier fresh IHG consumer failed post-search account verification twice, despite a read-only homepage check retaining full authentication. Phase diagnostics returned46query-matched hotels but no results-page sign-in proof through15seconds. After a later signed-out check, one normal Keychain recovery restored full verification and a fresh consumer retrieved cash and numerical points; its JSON output-limit failure is being corrected under revision3.1. The existing Claude planning session remains independent for review; a separate Claude session implements Marriott.


## Review checkpoints

Independent Claude Code review (read-only, separate from Marriott implementation) cleared Hilton authentication/quote validation at7d45b21 and Marriott authentication integration atd496565 plus the reviewed working integration changes. Root subsequently found a missed dispatch early-return defect: the emitted result and persisted recovery outcome disagreed. It was fixed at565d0ab and covered by a real worker-entry subprocess regression for all three providers. Claude re-reviewed that correction and Hilton navigation at a35e15f against revision2, explicitly acknowledged the earlier review gap, and found no remaining blockers in that scoped checkpoint. This verdict covers authentication and truthful incomplete-navigation handling, not successful Hilton/Marriott pricing, pending human sign-in, the IHG results-page investigation, or a PR. No PR exists yet.


## Revision3 — observed recovery and final account checks

The objective, three-provider scope, recovery order and acceptance criteria above remain unchanged. This revision records new live evidence and two bounded corrections; it does not declare incomplete providers finished.

A fresh IHG consumer failed the results-page account check twice. Earlier diagnostic pages lacked the account header and SDK, while a companion homepage showed authentication. We jointly explored proving identity through a temporary background homepage in the same browser context. That proposal depended on shared cookie identity and needed confirmation on the exact populated results document, with separate evidence for room pages. Reconstructed direct URLs were insufficient evidence: they showed the application but zero hotels.

The next normal-flow diagnostic stopped at a signed-out homepage. The ordinary tool then recovered IHG through its existing Keychain credential with one password submission, verified the account, and verified a reopened session. A subsequent normal website search retained the exact resulting page: 46 hotels appeared, and both the results and room pages exposed their own full sign-in controls, protected SDK identity matching the selected binding, and normal application structure. One room read returned nine room types. All diagnostic-owned browsers closed.

Decision: retain direct identity verification. Do not implement the proposed companion-page fallback; the new evidence does not establish its necessity on a valid recovered session. The earlier missing account surface remains unexplained, so SESSION_UNKNOWN continues to fail without automatically retrying a password. Successful Keychain recovery, enrollment, live search and a fresh consumer test remain separate evidence. DOM markers or a remembered identity alone never authenticate a page.

Corrections to implement against the existing contract:
- Attach room quotes to the returned hotel only after post-load account verification succeeds. Currently an identity NETWORK_ERROR can be caught after quotes were attached, leaving unverified quotes renderable. Preserve validation, account checks and cache behavior, but never retain those quotes on a failed post-check.
- Describe Hilton and Marriott rate retrieval as unfinished. Their authentication adapters and observed navigation exist; successful dated result/room parsing remains unavailable. Use an explicit PRICING_UNAVAILABLE error for those unfinished contracts, distinct from a real provider ACCESS_DENIED or SITE_CHANGED response. The source list and skill must state the limitation plainly.

Verification: a regression through the real search orchestration must show a post-load identity NETWORK_ERROR produces no attached room quotes or room cache; successful verification still returns quotes. Typecheck, build, targeted tests and the existing suite remain required. A fresh subagent must read the documented skill and run the ordinary IHG November Miami request against the real provider, without implementation hints. Fixtures and diagnostics do not replace this acceptance. Hilton/Marriott live rates and protected human sign-in remain pending; do not claim all three complete.

Alignment: Codex and Claude Code explicitly aligned with this revision3 before source edits. Claude inspected the new evidence, withdrew the earlier structural-absence hypothesis, confirmed no companion fallback is justified, and approved the room-attachment and provider-status corrections. The homepage wait is bounded; post-search identity checks remain direct checks, not an additional 15-second wait. Raw session metadata and transcripts remain in ignored local notes.


### Revision3.1 — documented output limits

A fresh consumer retrieved live IHG cash and 43,000 reward points, but its ordinary `--json --limit 1 --room-limit 1` command returned 46 hotels and 20 room types. This violates the existing documented output-filter behavior and truncates tool output. Correct the JSON presentation to use the same name/brand/distance/hotel/room limits as plain text, while preserving the full internal result and cache. Include `totalHotelsReturned` and per-hotel `totalRoomTypesReturned` so truncation is explicit. This restores the existing contract; search scope, authentication and quote parsing do not change. Add a regression for selection, limits, counts and non-mutation, then have the same independent consumer repeat its exact ordinary request. Live prices succeeded; output usability has not passed until that repeat succeeds.


Current revision3.1 checks: typecheck and both builds pass; the full suite reports 352 passed, 118 skipped, zero failed. The changed Hilton browser fixture reports eight passed, zero skipped/failed. Real search-orchestration fixtures cover failed/successful post-load verification, and JSON regression covers filters, limits, original counts and non-mutation. These are regression evidence, not new-provider live acceptance.

The fresh September 13 consumer's first request returned Miami Airport East cash totals of USD319.90 refundable and USD271.60 non-refundable, plus 43,000 reward points for November23–25, one adult. Cash tax/fee inclusion was evidenced; reward cash fees remained unknown. It used the ordinary skill/tool and no human login. Monitoring both owned Chrome processes found no on-screen windows, focus activation or new crashes. The request's JSON display-limit failure prevents calling this acceptance complete until its unchanged normal request passes after the fix.


## Final checkpoint and handoff — September 13

Code checkpoint `2cbc3f9a65d1228feb59060171ae167cedf9eb9f` was reviewed by independent Claude Code against revision3.1. Verdict: no blocking correctness or regression findings in the account-check ordering, JSON limits, unavailable-pricing errors or documentation changes. Review inspected actual code and meaningful regression tests; it does not declare the unfinished Hilton/Marriott rate adapters complete. No PR exists. The installed worker was updated using normal credential setup, which preserved the native helper and verified Keychain access across worker updates.

The same independent consumer repeated its exact ordinary live IHG request after the output fix. It passed both price retrieval and usability: one Miami Airport East hotel, one room type, with original counts of 46 hotels and 20 room types. Refreshed room capture at 2026-09-13T13:31:19Z returned USD319.90 refundable, USD271.60 non-refundable and 43,000 points for November23–25, one adult. Both cache flags were false. Cash taxes/fees were included; reward-night cash charges stayed explicitly unverified. There was no human fallback, custom browser workaround or pending operation. Monitoring the two owned Chrome processes found no on-screen window, focus activation or new crash. The source listing correctly reported only IHG rate retrieval and unfinished Hilton/Marriott pricing. The initial JSON usability failure is resolved by this live retest; regression fixtures alone were not treated as acceptance.

Remaining work: Hilton and Marriott each need a usable signed-in session after their single unconfirmed saved-password attempts and signed-out reopens. Human availability is pending; no visible login window or repeated password attempt is running. Once available, use the ordinary visible login one provider at a time, retain it until verification/cancellation, then observe real dated results and implement room-only cancellation, taxes/fees and points parsing. Reuse the shared session/Keychain flow, retain strict account checks, and repeat fresh normal-tool acceptance for each provider. All-three completion remains explicitly unachieved.


## Revision3.2 — explicit manual-login completion (implemented; live acceptance pending)

The user completed a Marriott login in Chrome, but verification and a subsequent clean reopen returned ACCESS_DENIED; the homepage itself returned HTTP403. Authentication is unverified, not disproven. No repeated password submission occurred. The saved human-enrollment candidate is preserved. Firefox exploration is separate from production Chrome account binding and does not establish tool support.

Confirmed defect: manual login promises an unlimited human wait, yet initial navigation errors and provider verification exceptions close the browser. Marriott verification also makes live session requests every500ms while the user types. That traffic is confirmed; causing the provider denial is only a hypothesis. The old suggestion to run auth check after closing is invalid for an unbound candidate: it can initiate Keychain recovery and cannot resume the held lock.

Chosen correction: the ordinary auth login CLI requires a retained interactive terminal and waits for Enter on its existing stdin after the user says website sign-in is complete. The agent retains the process and supplies that completion signal; the user does not run terminal commands. No site authentication polling occurs while waiting. Each signal performs one bounded read-only identity verification over the owned login page and its live popups, preferring the newest owned page; a denied stale page must not conceal a verified newer popup. Errors are reported without closing the manual window or submitting passwords, and further verification requires another explicit completion. Initial navigation denial or network failure also reports and leaves the manual page available without retrying navigation. Browser/tab closure and cancellation finish with saved state preserved. EOF or missing interactive input returns the named LOGIN_INPUT_UNAVAILABLE error; it never implies success or leaves an orphan wait.

A verified identity must match an existing binding. First enrollment binds only the specifically created fresh human-handoff candidate after identity verification and clean browser closure. The known candidate from this same human enrollment can be deliberately resumed and verified; arbitrary unbound candidates cannot be silently adopted. No new persistent resume protocol is introduced in this revision. Normal search, Keychain recovery, passwords, account validation, background behavior and pricing scope remain unchanged.

Implementation: add a small manual completion/input module, connect it to the existing visible login and initial navigation handling, update CLI help/errors and the canonical skill. Keep browser ownership and locking in existing components. Prefer stdin to a sentinel/socket/new completion command: it gives one owner and explicit EOF cleanup; preserving a recorded process handle is already required for human login. The present exploration scripts are not the product interface.

Acceptance and verification: regression tests must show zero auth requests before completion, one verification per signal, retained window on navigation403 and failed verification, owned-popup selection, identity mismatch rejection, successful verified completion, page-close cancellation, and EOF cleanup. Check types/build and scoped browser fixtures. A fresh agent must use the skill and ordinary tool against the real provider; live access denial/login-required fallback may be recorded, but fixtures or blocked retrieval do not establish successful Marriott login/search. Keep the three-provider feature incomplete until its existing live requirements pass.

Alignment: Codex and the existing independent Claude Code planner explicitly align on revision3.2 before source edits, including named EOF behavior and initial navigation handling. Claude withdrew its unsupported rate-limiting-causation claim and its auth-check-as-completion suggestion after checking the actual code. Both agree known enrollment-candidate continuity is valid only with strict observed identity and clean close; neither asserts that identity is currently verified. Raw dialogue and session metadata remain in ignored notes.


Revision3.2 verification: typecheck/build pass; nine isolated browser/input regressions pass with no skips or failures. The full suite reports354passed/120skipped/0failed. Independent Claude Code inspected the actual tracked diff and new files against this revision and reported no blocking findings. The code review is not live acceptance. The current Marriott check used a scoped diagnostic with the production browser/provider utilities, not a fresh consumer's ordinary tool call: its exact saved Chrome candidate returned main-frame HTTP403 on the homepage, and closed cleanly without an account binding or password replay. A single check of the already-open Firefox session reported signed-out; its profile remains separate. No further provider retries were made to manufacture an acceptance result. A fresh normal-tool manual-login test and successful Marriott account/search reuse remain pending.

## Marriott access investigation — September 13, 2026

The user reports that Marriott opens and accepts login in another ordinary Chrome
profile. Our dedicated candidate has returned homepage access denial under visible
Playwright Chrome, background LaunchServices/CDP Chrome, and headless Chrome.
Changing from direct sign-in to the homepage did not resolve it. These sequential
observations do not isolate a particular browser flag, cookie, server-side state,
or account issue, and do not establish incorrect credentials or a global outage.

A sanitized live trace with installed Chrome 153.0.8010.37 and Playwright 1.63.0
showed an HTTPS redirect from `/` to `/default.mi`, followed by HTTP 403 from
`AkamaiGHost` over HTTP/2 and TLS 1.3. The response was a 384-byte Access Denied
document, not a disk-cache or service-worker response. No login controls loaded.
Headless reported its normal HeadlessChrome user agent and webdriver state; these
observations do not prove why the server denied access. No credentials or account
probes were submitted during the trace, and no cookie/token values were logged.
The owned process exited; the saved candidate is preserved. Saved-tab cleanliness
was not certified, so later quiet operations must retain the existing setup check.

Codex and independent Claude Code reviewed the launch paths and evidence. No
specific invalid launch option was identified. The preferred next diagnostic is
a fixed, read-only Marriott operation through the existing ordinary-Chrome
extension, in the browser profile the user already reports working. Repeated
managed-browser login attempts are not the next step. This is a prospective path,
not implemented Marriott extension support or a successful authentication claim.

Before implementation, establish the current extension baseline with the concurrent
flight work and update the joint plan. The hotel checkout's extension lacks Marriott
permissions and provider dispatch. Preserve newer Chrome/Firefox routing and the
combined installed credential worker. Users may need to grant Marriott site access
or enable the extension in the working Chrome profile; the diagnostic itself must
not require another password attempt. Gate the diagnostic explicitly: adding a
provider must not enable incomplete recovery, manual-login or search operations,
or send Marriott requests through an existing airline fallback.

First distinguish successful page access from authentication. A login-reuse proof
requires explicit full-authentication state plus a protected, nonempty member
identity, with consistent authentication checks. An accessible origin or a remembered
member number alone is insufficient. Current-browser authentication is distinct from
binding it to the requested tool profile. Do not force a new password attempt merely
to reuse the existing flight binding function; first-binding behavior needs its own
reviewed design. After a successful fixed read, continue with account binding, session
reuse, credential recovery and dated pricing. An ambiguous or denied result remains
unverified and should guide the next investigation rather than trigger blind retries.

The diagnostic and collaborator transcripts are local ignored evidence. This addition
updates investigation status only; revision 3.2 implementation and live-acceptance gaps
above remain unchanged.


## Revision 3.3 — bounded offline browser preparation (implemented; preparation accepted)

The user reports successful Hilton login in plain Chrome using the same dedicated
profile that failed under the visible Playwright launcher. The plain diagnostic
had no page observer, so automatic completion/closure remains an unmet product
requirement. The immediate saved-session check failed during browser preparation,
before any deliberate homepage or identity check; it does not disprove the login.

A disposable local page with a never-finishing resource reproduced the startup
hang. Preparation removes Playwright's startup blank, so persistent launch can wait
for a restored page's full load before returning. Enabling offline emulation from
context construction and keeping the blank allowed startup, but one restored
request reached the local server before emulation applied. Preserve the offline
requirement rather than treating that request as acceptable. A further local
prototype with a rejecting loopback proxy completed in 900 ms, sent zero requests
to the fixture, and retained the synthetic session cookie on a subsequent ordinary
launch. This is regression evidence, not Hilton authentication acceptance.

Chosen design: limit the correction to explicit saved-tab preparation. Reuse the
existing directory/symlink validation, invalidate old clean proof, and start a
loopback proxy on an OS-selected port before launching Chrome. The proxy rejects
HTTP and CONNECT with a fixed response, never forwards traffic or logs requests,
and destroys its own sockets/listener on every exit. Pass its URL through the
public Playwright proxy option with loopback bypass disabled. Launch headless with
the existing credential protection/session-restore options, a startup blank,
construction-time offline emulation, and a 15-second launch timeout. Register the
context with existing browser-directory bookkeeping, drain only the explicitly
authorized dedicated profile, then retain the existing connected + empty pages +
clean close requirement before recording readiness. Do not relax that proof.

General search/manual launch defaults, provider identity/recovery rules, account
binding, the shared signed worker, and installed browser extensions are unchanged.
The proxy is preparation-only and must not affect the subsequent ordinary launch.
No raw cookie/session-file editing, fingerprint changes, hidden targets, or new
credential attempts are involved. Startup failure leaves readiness unverified.

Implementation: add a small rejecting-proxy helper; reuse directory validation in
the preparation-specific launch; add local browser and failure-cleanup regressions.
Acceptance requires bounded completion with a hanging restored page, no requests
reaching the local fixture during preparation, zero remaining proxy connections,
no owned Chrome processes, a valid clean-session marker, and retained session
cookies on a later ordinary launch. Verify symlink rejection and proxy teardown
after launch failure. Run typecheck/build, focused browser tests, then the normal
regression suite. A fresh consumer must exercise the documented ordinary tool
before calling the utility complete; local fixtures are not live E2E acceptance.

Next live step: prepare the known Hilton human-enrollment candidate, reopen through
the current background browser, verify protected identity, close cleanly, and only
then establish its binding if verified. Only after binding exists may the ordinary
authentication check run; it otherwise invokes credential recovery. Access denial,
unknown identity or startup failures remain distinct outcomes. Automatic plain
Chrome completion, future credential acceptance and Hilton dated pricing remain
open regardless of this preparation result.

Alignment: Codex and the existing independent Claude Code reviewer explicitly
aligned on revision 3.4 before source edits. Review emphasized explicit directory
registration, proxy binding before Chrome launch, socket cleanup, and binding
before normal-tool verification. Offline emulation alone is insufficient, as the
observed restored request demonstrates; the proxy closes that startup gap. Raw
collaboration records and synthetic diagnostics remain in ignored local scratch.


Revision 3.3 verification: typecheck and build pass. The regression suite has
356 passing tests, 121 skips and no failures. Six focused preparation/quiet-session
tests pass, including real Chrome against a disposable hanging localhost page:
no restored site requests, retained synthetic session cookie, clean marker and no
remaining owned process. The existing independent Claude reviewer inspected the
actual source diff and new files and returned no blocking findings. No worker or
extension was deployed.

A fresh consumer used the hotel skill and ordinary command
`npm run hotel -- auth prepare --source ihg --profile lifeng_wei --clear-saved-tabs`.
After an initial sandbox IPC denial and normal escalation, it exited 0 and returned
that IHG saved-window state was ready and login data preserved. This accepts the
preparation utility; it does not prove Hilton authentication or rate retrieval.

The known Hilton human-enrollment candidate was then prepared successfully using
the actual helper: clean-session proof was true and no Chrome owner remained.
A scoped background reopen reached the Hilton Honors homepage but received HTTP
403 before protected identity verification. Its owned page/browser closed with
clean-session proof true and no owner remaining. No password was submitted and no
account binding was created. User-reported successful plain-Chrome login remains
distinct from unverified automated reuse; the refusal does not establish that the
saved login was lost. Automatic completion detection for the plain-Chrome path is
still unimplemented. Preserve the candidate and do not repeat credentials or
managed-browser launch variants in response to this refusal.

## Revision 3.4 — usable hotel search and comparison (implementation in progress; supersedes auth-only goal)

The user's expanded objective is working live hotel search across IHG, Hilton and
Marriott, with Hyatt as an additional target. Authentication is a prerequisite,
not the deliverable. The normal skill and tool must support location, stay dates,
guest count, room count, budget and payment selection. Cash, points and mixed
cash-plus-points offers belong in the result when the provider offers them;
free-night certificates are lower priority and may remain explicitly unsupported.
The goal is not complete merely because Hilton login or a browser fixture passes.

Preserve session reuse first, then at most one eligible stored-credential recovery,
and human help only when required. Do not replay passwords after network/access
refusal or change browser modes simply to retry a refusal. Human completion must
be detected and verified, with only owned tabs/popups closed. Existing saved
profiles and the working IHG/flight paths must survive changes. There is no booking,
payment, certificate redemption or account mutation in scope.

Required search semantics:

- Location resolves to the requested city/area/property; ambiguity stays explicit.
  Exact check-in/check-out is the baseline. A bounded flexible-date search should
  support a date window and stay length, including requested weekday restrictions,
  and report the dates actually checked rather than claim an exhaustive optimum.
- Guests and rooms describe actual occupancy. Native provider controls and returned
  query evidence must match. Do not multiply a one-room quote and call that verified
  multi-room availability. Adults, children/ages and distribution require explicit
  semantics; unsupported arrangements fail before provider work.
- Cash budgets apply to the full requested stay and rooms in an explicit currency.
  Points use a separate points budget/unit. Mixed payment reports both components.
  Never compare loyalty-program points as interchangeable money. Optional user
  valuations may support labeled comparisons; cash-equivalent valuations are not
  provider quotes.
- Keep the prior focus on room-only refundable/nonrefundable offers, omitting paid
  breakfast/packages unless requested. State cancellation conditions and whether
  taxes/mandatory resort or amenity fees are included. Add excluded charges only
  when their amount and basis are established; preserve unknown charges as unknown.
- Filter eligible room offers before applying the final display limit. Provider
  scan limits are distinct from display limits. Unverified summary 'from' prices
  cannot satisfy a hard stay-total budget or establish the cheapest result.
- Payment coverage distinguishes available, checked-but-unavailable, unsupported,
  and failed/unverified. A missing quote is never interpreted as zero cost or proof
  the provider universally lacks that payment option.
- Query validation, provider routing, recovery, parsing and diagnostics stay in the
  tool. Cache identity includes account, occupancy, dates, currency/payment scope
  and parser version. A narrower capture cannot silently answer broader criteria.

Comparison must preserve each provider's capture time, checked query, scan coverage,
room/offer conditions, exact currency and loyalty program, fee uncertainty and
partial failures. One provider's failure does not erase useful other results or
become an empty-availability claim. Normal tools must expose a concise comparison
suitable for an assistant; they must not require ad hoc browser scripts.

Implementation milestones under joint design discussion:

1. Establish reliable ordinary-browser access and first account connection for
   Hilton/Marriott without discarding successful logins or automatically binding
   an arbitrary browser peer. Existing airline extension capabilities/manual proof
   are insufficient. Coordinate any shared extension/worker deployment with the
   concurrent Firefox work and preserve its separate compiled/runtime paths.
2. Define and implement the common query, offer, payment, coverage and comparison
   contracts, then adapt the existing IHG behavior without regressing its verified
   cash/points path.
3. Observe actual provider search/room/payment contracts and implement Hilton,
   Marriott, and Hyatt where access permits. Each provider operation must verify
   the actual requested dates/occupancy and return normalized evidence.
4. Run fresh-subagent live acceptance through the documented skill and ordinary
   tool interface: a realistic same-trip cross-provider comparison, followed by
   coverage for multi-room/guest/budget/payment requests and saved-session reuse.
   Use real provider data, no injected data or implementation hints. Fix usability
   failures and repeat the same ordinary request after required human setup.

Core acceptance requires usable verified search results across IHG, Hilton and
Marriott for a common example trip, with truthful payment/fee coverage and a fresh
consumer comparison. Hyatt is an additional target, not silently declared working.
Fixtures verify parsing, validation, isolation and recovery invariants but do not
count as provider acceptance. Access-blocked, unfinished, or untested behavior
remains open; a useful login-required fallback alone does not establish search.

Status: account milestone 3.4A-r2 and common-query milestone 3.4B-r1 are implemented with regression coverage and independent review. The ordinary Hilton connection still needs live installation/acceptance. Provider pricing milestone C and the required live multi-provider comparison remain open.

Public payment research informs the new contract but does not prove live adapter
support. Preserve each provider's native product label and refund semantics:
[IHG Points & Cash](https://www.ihg.com/content/us/en/customer-care/member-tc)
purchases additional points; [Hilton Points & Money](https://www.hilton.com/en/hilton-honors/terms/)
is a selectable combination; [Marriott Cash + Points](https://help.marriott.com/s/article/marriott-cash-plus-points)
is a property-offered award distinct from cash room upgrades; and
[Hyatt Points + Cash](https://world.hyatt.com/content/gp/en/rewards/free-nights-upgrades.html?icamp=hpe_hycom_pay-with-points-and-cash)
has room/product-specific online availability. Points nights and free-night
certificates are distinct. Program fee waivers and published conversion formulas
must not substitute for the actual quoted stay total or prove availability.
Do not hardcode award charts from program pages. Hyatt's public form exposes the
needed search concepts, but its live result/access contract remains unverified.

### Milestone 3.4A-r1 — selected ordinary-browser account connection (aligned)

Codex and the existing independent Claude Code reviewer explicitly align on this
revision before implementation. The core goal remains search across three hotel
providers; this milestone supplies the Hilton access prerequisite only.

Use a separate hotel extension entry point/bundle within the existing browser
extension package and a private connection root per selected hotel source/profile.
Reuse installation, private-file, hashing and browser API types where suitable.
Generate a distinct token, port and extension ID for that connection; do not change
the installed flight connection, compiled entry point, capability handshake or
Firefox runtime/cancellation semantics. This costs one installation in the intended
Chrome profile but avoids a flight peer claiming a hotel connection. Adding hotel
support to the sealed credential worker later still requires coordinated deployment.

`hotel browser setup --source hilton --profile NAME` prepares the bundle and returns
its concrete installation folder/instructions. A documented optional
`--browser-directory` selects an existing dedicated browser under that source/profile,
with directory/symlink checks; do not scan or silently adopt unknown candidates.
Selection is device-local. The agent may select the exact existing candidate whose
human-login provenance is recorded in local task notes. Setup can open ordinary
installed Chrome without debugging/headless flags. Normal reads use that running
browser and do not restart or switch its mode. The user installs/enables the
extension and grants its narrowly scoped Hilton permission in the selected profile.

`auth attach` is the first-connection operation. Open only an owned Hilton homepage
tab and inspect full authentication plus protected member identity. If already
signed in, do not open a password form. In an extension-owned confirmation page,
show the requested source/profile and masked identity, and require one explicit
account-selection click. Tie the confirmation to the current request nonce. Recheck
full authentication and the same identity after the click, close all owned tabs,
then return salted identity proof, confirmation evidence and explicit cleanup proof.
Raw member identity stays in the browser. Persist a new hotel-specific binding only
under the normal profile lock and after validating all evidence against the request,
source/profile and pinned extension ID. Never fabricate password-submission proof,
silently bind an arbitrary authenticated peer, or overwrite an existing binding.

The configured transport determines normal `auth setup`, `auth check` and
`auth login` routing; no transport switch occurs as a reaction to HTTP403.
Setup detects prerequisites and enters first connection when ready. Check verifies
an existing binding without a password. Login first reuses a matching session;
when necessary it shows its owned provider tab and detects human completion
within a bounded fifteen-minute window. The tool verifies the expected identity
and closes only its own tabs/popups. Missing setup or connection is actionable.
The managed Hilton credential recoverer must not run silently on an extension
route; ordinary-extension credential recovery remains an explicit later milestone.
Existing managed bindings and saved profile data remain intact.

Implement a small hotel-specific typed request/result protocol, initially allowing
only Hilton account actions. Pin localhost origin/token, protocol/capabilities,
source/profile, request ID and document origin/ID. No arbitrary URL or script is
accepted from callers. Reuse the established document-pinned MAIN-world injection
pattern, but not the airline-specific AccountTab origins/fallbacks. Register owned
tabs and opener descendants, including the extension confirmation page. Cancellation
waits for cleanup acknowledgment before releasing the listener; absent cleanup
proof is an error and cannot establish a binding.

The Hilton probe uses the site's `getIsLoggedIn()` state before and after its
existing `getGuestInfo()` result. While the user types, observe only local state;
do not call refresh/fetch-guest helpers or repeatedly initiate authentication
requests. At most one guest lookup is made when full state becomes true in a
particular document; new navigation has its own pinned document. Unknown pages,
transport failures and mismatched accounts are distinct from expired credentials.
Manual flows permit correction while the owned page remains open; cancellation and
timeout preserve login data and close only owned pages.

Implementation boundaries: new hotel protocol/host/worker/page/owned-tab and
confirmation assets, a separate build target, and hotel-side setup/binding/session
routing. Preserve current flight runtime code and IHG managed behavior. The old
Playwright-shaped HotelAdapter is not an ordinary-browser transport abstraction;
new search transport dispatch will be explicit at the service boundary in later
milestones, not hidden inside a Page identity method.

Verify protocol validation, wrong peer/scope/nonce rejection, first-binding consent,
identity changes, document navigation, cancellation/timeout cleanup, unrelated-tab
preservation, no repeated password/guest requests, setup reuse and binding file
protections. Use packaged-extension browser fixtures plus host/workflow regression
tests and typecheck/build. Then a fresh consumer must use the normal attach/setup
and later check operations with the real saved session. Human installation and
first account confirmation are recorded. A fixture or successful manual page is
not live acceptance; blocked real access remains open. These account tests do not
complete the separate cross-provider search goal.

Critique resolution: first binding requires actual account selection rather than
merely widening airline source types; explicit configured auth routing makes later
ordinary checks possible; isolated connections avoid exact-capability coupling to
flight deployments; and budget filtering belongs after bounded room-price capture,
not at the summary/name-filter stage. Live Hilton SDK timing remains to be observed.
The full milestone-B query schema/limits require their own final alignment before
implementation; the requirements above remain authoritative meanwhile.


### Milestone 3.4B-r1 — hotel request and comparison contract (aligned)

Codex and Claude Code align on this revision, including the payment refinements
and explicit multi-room guard below. It implements the common search contract;
provider access and observed parser work follow separately. Unsupported capability
is truthful intermediate behavior, not completion of the user goal.

**Inputs and scope.** Keep the source/profile exact-stay CLI. Internally use one
canonical occupancy array of `{adults, childAges}`, one entry per room. Translate
legacy `--adults A` to a single room at the CLI boundary; do not keep parallel live
adult/occupancy truths in HotelQuery. `--rooms N --adults A` explicitly means A
adults per room. `--room-adults 2,1` allows unequal occupancy and conflicts with
`--adults`; `--child-ages '[[7],[]]'` supplies ages per room. Bound input to nine
rooms, eight adults and six children aged 0–17 per room; these are tool bounds,
not a claim about every provider's policy. Enforce stricter observed provider
limits before launching a search. Defaults remain one room, one adult, USD, and
cash plus points. Payment selections are cash, points, cash_points; reward-night
certificates may return a clear deferred capability.

The compare CLI accepts repeated sources and matching profiles, or one explicitly
supplied profile alias for all listed sources. Never choose a personal account by
default. Exact check-in/out conflicts with an inclusive arrival-from/through window
plus nights. Flexible expansion is shared, at most 31 stays and four providers;
weekdays-only excludes Friday/Saturday nights. Run bounded sequential operations
per profile and report actual dates examined without sampling or claiming a global
optimum. Location resolution remains explicit; ambiguity is not silently resolved.

**Quotes and budgets.** Cash price bounds are in the explicit query currency for
all requested rooms and nights. Normalize only an actual provider offer for that
occupancy, with payment kind, rate/product labels, room selections, cancellation,
source link, capture time, cash and/or program-specific points components, and
explicit amount scope. Cash fields preserve tax and mandatory-fee inclusion.
Unknown mandatory charges make a hard budget unverified. Add excluded fees only
once with proven amount and basis. Never multiply a one-room quote into multi-room
availability, or multiply a nightly rate into a stay total when native totals or
multi-night benefits may change it. Points budgets retain the program unit; no
cross-program currency equivalence or invented conversion.

Mixed offers must be actually quoted, never assembled from separate cash/points
rates. Retain the provider-native mechanism and component refund rules (including
non-refundable points purchases), and mark a sampled split as one of multiple
possible combinations rather than the only or best split. The exact cash/points
components must satisfy their respective supplied budgets. Existing sparse room
payment fields may be extended additively, but the normalized facade must preserve
these semantics and cannot claim evidence missing from an old capture.

**Search pipeline and coverage.** A scan limit (default 10, maximum 30 hotels) is
separate from the final display limit (default 3, maximum 10). Apply cheap name/brand
filters, price up to the scan limit, then apply offer eligibility/budgets/ranking and
finally the display limit. Directory 'from' prices cannot establish budget matches
or cheapest hotels. Report candidate/scanned/priced counts and truncation; any
cheapest claim is limited to the priced set. Preserve independently eligible
refundable and nonrefundable room-only rates; paid breakfast/packages remain out
unless requested.

Per-payment coverage distinguishes available, checked-unavailable, unsupported,
unverified/error and not-requested. Per-provider/stay outcomes retain partial
failures instead of erasing others' results or interpreting failure as no rooms.
After an access, account, setup or cancellation failure, skip later stays for that
provider with an explicit not-run reason. Planned dates and attempted dates remain
distinct; a flexible request must not multiply credential/access retries.
Cache identity/version includes account, occupancy, currency, payment and parser
coverage; narrow captures cannot satisfy broader criteria. Bump the result version
when canonical occupancy changes. Explicit service dispatch selects a managed
adapter or ordinary-browser implementation; never disguise extension calls as a
Playwright Page. IHG's existing one-room captures can be adapted only with proven
query/currency/price inclusion; its unextended multi-room path must reject clearly.

**Implementation and verification.** Implement models, validation, expansion,
scan-before-display orchestration, cache coverage, offer normalization and concise
comparison projection first. CLI and rendering may proceed after the type boundary
is fixed; provider interaction changes require observed contracts in milestone C.
Test invalid/unequal room arrangements, flexible dates, unknown/double-counted fees,
program-specific points, partial failures, cache coverage, pricing before display
limits and explicitly a multi-room request against the old single-room-only IHG
adapter (unsupported, never a one-room quote). Preserve relevant IHG regressions.

A fresh subagent must use only the documented skill and ordinary tool for a live
same-trip IHG/Hilton/Marriott comparison, then multi-room, guest, flexible-date,
budget and payment coverage. Initial example: Miami November 23–25, followed by
November 23–25 arrivals for two nights, two rooms/two adults per room and USD1200
all-room cash budget. Dates/location may change to an actually available realistic
trip with the change reported; all three core providers still need useful verified
quotes. Blocked providers, login-only success and fixtures are not a search pass.
Hyatt remains an additional target. Save actual acceptance evidence and remaining
gaps before claiming completion.

Critique resolution: canonicalize occupancy inside the query rather than adding a
competing adults scalar; preserve mixed-payment mechanism/refund differences and
multiple splits; native full-stay totals take precedence over arithmetic that could
miss benefits; explicitly test the unsupported old multi-room path. No open design
blocker remains for B. Live provider behavior is not inferred from this agreement.

### Milestone 3.4A-r2 — current cached account identity (aligned correction)

Codex and Claude Code explicitly align on this refinement before browser source
changes. It supersedes A-r1's once-per-document guest snapshot. Reviewing the
implementation exposed that a retained response could miss an SDK account change
while the first-account confirmation was open, defeating its identity recheck.

The observed public Hilton SDK has an own `guestInfoPromise` data field;
`getGuestInfo()` returns that promise. The site replaces it when login/refresh
completes and clears it when invalidating a session. The tool must only observe
that existing site-created promise. In a pinned MAIN document, require full signed-in
state, inspect the own value descriptor (reject accessors), require a native page
Promise, and await it with a three-second bound. Verify the same auth client,
current promise and full sign-in state again after await. If the promise changes,
retry a bounded local observation; do not use its old result. Rechecking after
consent reads the current promise and rejects a changed account. Remove the
page-global retained guest snapshot. Re-awaiting a settled native promise makes
no requests; never invoke guest fetch, refresh or authentication methods. While
signed out, observe only local full-state and login controls.

This preserves the requirement of zero tool-initiated guest/auth requests while
allowing same-document human completion and actual current-identity verification.
It does not claim an indefinitely valid session or server verification that the
site itself did not perform. Missing/unrecognized local fields remain unknown.
Protocol, masked first-account consent, source/profile proof and owned-tab cleanup
remain unchanged. Closing the confirmation page must cancel promptly and close
its owned provider tab.

Regression cases replace the SDK promise (not merely mutate the old response),
change it during await, switch accounts during confirmation while logged-in stays
true, complete same-document login, and reject failed/non-Promise/accessor state.
Assert zero guest/auth calls and prompt confirmation-close cancellation. Packaged
fixtures are regression evidence; real normal-tool account reuse remains required.

Node review at checkpoint7472c21 plus private-root/asset-preflight fixes found no
blocking correctness/regression issues. Real-socket host tests34 and temporary
workflow tests23 passed (57 total); browser-side integration and live acceptance
were not covered by that verdict. No PR has been created for this milestone.


### Revision 3.4 integration checkpoint — September 13

The isolated Hilton account connection and canonical query/comparison service are
implemented. Independent Claude review found no blocking issues in the account
flow at milestone A-r2 or the common contract at B-r1. A subsequent capability
guard prevents all unfinished Hilton/Marriott searches from reading accounts or
starting credential recovery; auth commands remain available. Its focused
regressions prove zero profile, account, browser and credential calls.

Integrated validation: `npm run check` passed. `npm test` passed 435 tests, with
122 opt-in tests skipped and zero failures (557 total). The packaged Hilton
extension fixture passed separately against Chrome for Testing. These are
regressions, not live account/search acceptance. Exact-date search JSON returns
one hotel result; flexible search and comparison return provider/stay outcomes.
The result's attemptedStays lists unique dates actually attempted; outcomes retain
separate provider coverage.

Live IHG exploration reused the verified selected account and submitted the
website's native two-room form for Miami, November 23–25, two adults per room.
The site returned HTTP200 with 46 hotels and the exact two-room occupancy in its
search URL. This establishes form/query behavior only. Native all-room quote
coverage and room-selection semantics are being investigated before lifting the
current one-room guard. No one-room price is multiplied into a two-room quote.

Hilton extension installation and masked first-account confirmation are pending;
no successful dated Hilton or Marriott result is claimed. Hyatt is a bounded
read-only exploration target. Successful ordinary searches and fresh-agent
comparison across the three core providers remain the completion criteria.

Independent follow-up review of `a205c5b` confirmed the provider guard is before
all side effects and found no blocking findings; the reviewer reran its six
service-boundary tests successfully. Milestone B's code review does not cover
future provider implementations. Two presentation regressions found afterward
were corrected in the subsequent display update: room display limits must retain the cheapest eligible choice
used in ranking, and text must retain captured fee rules/amounts/inclusion rather
than discard them from the normalized offer.

Hyatt's single quiet anonymous homepage attempt returned HTTP429 before any
dated query was submitted. No retry or alternate browser mode was used; the owned
browser closed and temporary profile was removed. This proves one refused access
attempt, not permanent incompatibility, credential failure or working retrieval.


### Milestone 3.4C-IHG-r1 — native one-room Points & Cash (aligned)

Objective: expose provider-returned Points & Cash alternatives through ordinary
IHG search and comparison. Keep the existing one-room, 1–4-adult, no-child, USD
boundary. Native multi-room selection/combined totals remain separate work. There
is no booking, point purchase, consent submission or certificate redemption.

**Evidence.** Native one-room/two-adult MIAFL search for November 23–25 returned
HTTP200 and preserved verified account identity before/after. The selected Points
view displayed average nightly pure points and mixed amounts. For example,
18,500 points plus USD19 per night matched the response's two-night totals of
37,000 points plus USD38. The API's `rewardNights.pointsCash.options` contains
explicit total/average points and cash, currency, depositId, ordered daily points,
purchased/redeemed point counts and consent text. The sibling `pointsCash.nonRefundable`
is shared across that reward offer's options. These are points purchases attached
to a reward booking; cancellation returns points while the cash purchase remains
non-refundable. Additional reward-stay cash fees are unverified. Do not use the
confidential generic reward `totalRate` as a guest cash quote.

**Parsing and limits.** Add a sparse mixed-quote array to RoomOption. Parse it only
when cash_points is requested. Preserve every valid native split per room/rate plan,
identified by rateCode plus depositId; deliberately do not collapse these different
purchase sizes to one cheapest winner. Allow at most 20 options per reward offer
and 100 mixed options per room across plans. Invalid/duplicate identities or
excessive counts invalidate that room's mixed capture, preserving its independently
valid cash and pure-points quotes. No cross-rate synthesis or partial truncation
masquerades as a complete set.

Reuse the existing points-only checks for ordered daily dates, nonnegative integer
daily points, total sum and the existing average-times-nights tolerance. Cash has
no daily array: validate its finite nonnegative native total/average and agreement
within 0.02 times nights. Validate positive safe-integer required/purchased/redeemed
points and required + purchased = redeemed = the validated pure-points redemption
total. Each option currency must equal both property and query currency. Require
a unique bounded depositId and nonempty bounded consent and shared nonRefundable
text. Read the latter once from pointsCash and preserve it on every option's cash
refund rules; reservation cancellation text supplies points refund conditions.
Missing prerequisite refund/points evidence cannot produce a verified mixed offer.

**Normalization and coverage.** Each actual split becomes cash_points with native
required points, the quoted cash purchase amount, the room's dates/occupancy and
the one-room full-stay scope. Preserve the provider product label and purchase
mechanism, separate cash and points refund rules, and one-of-multiple split coverage.
Do not label the combination generically refundable based on the reservation's
isRefundable flag. Cash amount is known, but cash.total remains undefined and
mandatoryCharges stays unverified because reward-stay fees remain unknown. Thus
a hard all-in cash budget cannot pass; a points budget still uses the exact program.
Mixed amounts have no artificial global cheapest ordering or cash conversion.

A missing or empty pointsCash block remains unverified: pure points availability
or pointsChecked alone does not establish mixed-payment absence. Malformed mixed
data produces error coverage with an actionable detail, while valid other payment
quotes remain usable. A valid mixed capture is available; aggregate availability
with another room's mixed failure must expose that partial failure in its detail.
Only actually corroborated native absence may become checked-unavailable.

Allow cash_points-only IHG requests at the capability boundary. Other unfinished
providers still fail before auth. Keep default cash/points selection unchanged.
The normal room response supplies data; no extra auth, new browser mode, payment
selection or recovery attempt is added. Bump parser and room-cache versions so
old captures cannot pretend they contain mixed coverage. Validate mixed cache data
before using it. Keep selected room alternatives intact under display limits.

**Verification.** Typecheck and focused tests cover actual observed shape, wrong
daily dates/sums, wrong nested currency, confidential reward cash exclusion,
duplicate/oversized/malformed options, missing conditions, independent payment
preservation, cash-only ignoring unrequested mixed data, mixed-only requests,
fee/budget uncertainty, refund rendering and old-cache rejection. Then a fresh
subagent must use the documented normal tool for a live one-room mixed request
and a same-stay payment comparison. This proves only the implemented IHG behavior;
all three core hotel providers and multi-room acceptance remain required for the
expanded goal.

Codex and Claude Code explicitly align on this exact revision before implementation.
Critique resolution: included shared nonRefundable scope,
explicit per-offer/per-room bounds, per-rate split identity, nested currency checks
and existing points validation. Codex rejects treating missing mixed data as
checked-unavailable solely because pure points were checked; the coverage rule
above preserves that distinction. Claude independently checked the pointsChecked
fast path and withdrew its earlier absence inference; no design disagreement remains.


### Fresh consumer comparison checkpoint — September 13, 17:09 Pacific

A fresh subagent read the canonical skill and ran the ordinary comparison command
for IHG, Hilton and Marriott: Miami, November 23–25, one room/two adults, explicit
selected profile per source, cash plus points, at most two hotels priced per source.
The command exited zero with explicit partial outcomes. IHG returned 46 candidates,
priced two live and displayed two; no human or credential change was required.
InterContinental Miami returned USD711.89 nonrefundable / USD780.94 refundable
and 109,000 points for its displayed lowest room choice. Kimpton EPIC returned
USD749.76 / USD925.58 and 109,000 points. Cash totals included returned taxes and
mandatory hotel fees; additional reward-night cash fees stayed unverified. These
are dated capture examples, not current guarantees or a global cheapest claim.

Hilton and Marriott returned PRICING_UNAVAILABLE before setup or login activity.
The consumer correctly reported those as unfinished retrieval and made no
authentication workaround. This verifies normal interface use and partial failure
handling, not successful three-provider comparison. No flexible-date, multi-room,
mixed-payment or Hyatt live acceptance is established by this request.


### Milestone 3.4C-IHG-r1 implementation checkpoint

Commit60fddcc adds native one-room IHG Points & Cash parsing and normalization.
Focused regressions cover actual offered splits, independent refund conditions,
unknown additional fees, program-specific budgets and cache rejection/refetch.
The parser and room-cache versions increased to8 and7 respectively. All service
cache/live validation uses the actual requested dates and currency. Defaults and
the one-room occupancy boundary remain unchanged.

Worker typecheck passed. Focused parser/quote/points regressions passed29tests
with one opt-in browser test skipped; the overlapping cache/mixed run passed19
with zero skips or failures. Independent Claude code review of60fddcc found no blocking issues and reran
focused regressions successfully. The fresh live result is recorded below. No
booking or credential operation was added.

### Milestone 3.4C-Hilton-observe-r1 — native search evidence (aligned)

**Objective and scope.** Obtain bounded native dated-search evidence in the
ordinary Chrome profile where the user reported successful Hilton login. The
existing isolated hotel connection supports account operations only, and the
current browser tools cannot inspect that ordinary profile. This development
bootstrap is separate from HotelResult, user-facing search and quote caches. It
must not advertise working Hilton retrieval. Start with exact destination/dates,
one room, one adult, no children and the site's ordinary cash search. No room
selection, points controls, booking, passwords, certificate or account mutation.

**Observed code and uncertainty.** `packages/hotel-harness/src/hilton-search.ts`
records the Hilton Miami directory entry, destination/calendar/Update controls,
`/en/search/` query parameters and the native `shopMultiPropAvail` operation at
`/graphql/customer`. Prior managed-browser navigation changed the path to
`/en/search/` but pricing returned403. That observation does not establish whether
ordinary Chrome uses same-document or full navigation. Only selector/control
knowledge is reusable: existing Playwright functions cannot be injected into the
extension. New compiled DOM interaction in an inactive tab remains unverified.

**Transport and interface.** Extend only the isolated hotel protocol/host/worker,
with an explicit observation capability requiring the current bundle. Add a fixed
`dev-observe-hilton-search-v1` request: source=hilton, explicit profile, existing
expected AccountProof and stay={destination,checkIn,checkOut}. Validate exact keys,
normal exact dates, a nonempty destination of at most160characters and fixed
occupancy. Reject caller URLs, selectors, code, tab IDs and payment/rate controls.
A developer script under `scripts/hotel-observation/`, gated by
HOTEL_DEV_OBSERVATION=1, loads the selected private connection/binding under the
existing source/profile lock. It accepts no caller-supplied identity proof and
never runs setup, attaches an account, launches Chrome or invokes recovery.
Document this development invocation here, not in the user skill or hotel CLI.

One host `pending` slot becomes a discriminated account/observation union; both
methods use the same one-active-operation, pinned origin/token, cancellation and
cleanup state machine. Never add a second independent operation slot/server.
Account result behavior remains unchanged. Observation results use their own
kind='hilton-search-evidence-v1', exact stay/proof echo, timestamp, finite outcome
and validated bounded evidence. They cannot be parsed as HotelResult or cached as
quotes. Both peers validate request/result types, bounds and operation matching.
Old hotel bundles return the existing update-required error. Prepare the new
isolated bundle before the pending human installation where possible; because
installation has not been confirmed, do not assume no old bundle is loaded.
Existing installed bundles require Reload. Flight bundles and the signed shared
credential worker are unchanged.

**Browser operation.** Use HotelTabs for one owned inactive home tab and opener
descendants. Require full current A-r2 identity matching the existing binding,
then reuse that tab for the fixed directory entry. Recheck the current search
document identity before interacting. Source, origin and top-frame document IDs
stay pinned. Fixed compiled methods select one unambiguous destination, exact
calendar dates and verify native controls/occupancy. Bound calendar movement to24
months and the whole operation to120seconds plus existing cleanup allowance.
Native setters/events and DOM clicks are the only proposed interaction; no
arbitrary execution surface is exposed to callers. If inactive interactions fail,
report that failure. There is no visible/focus-stealing, debugger, mode-switch or
fingerprint fallback. Do not use whole dynamic-card text equality as a read-only
interaction guard.

Use one asynchronous MAIN-world call for hook installation, exactly one native
Update submission, bounded response/DOM capture and hook restoration in finally.
No window-scoped cross-call result buffer or install/read handshake is needed.
A passive fetch wrapper calls the original exactly once with unchanged arguments
and returns the original outcome. It reads only a cloned matching response,
never issues/replays requests or reads headers. Restore only if the wrapper still
owns the slot; never overwrite a later wrapper. Stream clone reads with a256KiB
hard body bound and abort them during cleanup. Unsupported body/transport, missing
capture or full document replacement is a finite capture-unavailable outcome,
not a reason for another search. The provider may retry on its own; the tool
cannot trigger those retries. A403/429/challenge ends observation.

Filter before response-body inspection: exact Hilton origin, POST
`/graphql/customer`, bounded JSON object with operationName=shopMultiPropAvail;
ignore batches and all guest/login/account operations. Correlate the exact
requested dates, fixed occupancy, empty special-rate/child-age filters and native
resolved location/navigation. A stale initial Miami catalog is not dated evidence.
The page's request/response must establish those constraints; missing echo stays
unverified. Do not infer hotel-code/location binding from a URL change alone.

Export only bounded known-field projections: operation/date/occupancy/currency
metadata, explicitly observed property codes, status/parsed body-format class, and at
most3samples of known shopMultiPropAvail public property/currency/status/length-of-
stay/summary-lowest-rate fields. Preserve native field names without calculating
or claiming total/refund semantics. Unknown structure yields bounded key/type
metadata or missing evidence, not recursive dumps. Exclude guestId, member IDs,
auth/session/token fields, headers, raw errors and query text. Cap each sample
at3KiB and the entire result at24KiB, under the host32KiB bound; oversize is explicit.

DOM evidence is limited to selected destination/date controls and at most3known
same-origin booking link labels with only hotel/date/occupancy URL fields. Optional
tag/role/data-testid descriptors may locate future result parsers. No arbitrary
ancestor text, full HTML/body, hydration/app state, storage or account payloads.
Suppress unexpected email/token-like values and the observed member value before
export. The field whitelist is the primary boundary, not generic redaction.

Reverify the final document's current full account identity against the original
proof. A changed current guestInfoPromise requires a fresh local identity read;
never fetch guest data or navigate elsewhere to manufacture proof. Discard pricing
evidence on account/query/document failure. Restore hooks/listeners and close only
owned tabs/popups on every outcome, abort, timeout and disconnect. Return evidence
only after cleanup acknowledgment; leave ordinary Chrome and unrelated tabs open.

**Implementation and verification.** Edit hotel protocol/host/worker/tabs narrowly;
add fixed observation page/flow modules and a developer driver. Extract only the
existing private proof/connection helpers needed for reuse; preserve A-r2 identity
semantics. Leave normal provider guard, offers, caches, flight extension and shared
worker untouched. Regression tests cover strict protocol and limits, single-slot
busy handling, wrong peer/binding/query/document, pre/post account changes, stale
catalog, unrelated responses, no secrets/auth calls, one submission, response
limits, wrapper restoration, inactive tabs and cancellation/owned cleanup. Run
scoped types/build/unit and packaged hotel-extension fixtures, preserving account
attach/check behavior. After actual installation, masked attachment and ordinary
bound check succeed, a fresh consumer uses the documented fixed developer script
for one real future-dated search. Record returned native evidence and cleanup;
fixtures, missing capture or access refusal do not establish live success.

Next use successful native evidence to design the real dated parser; remove or
supersede this bootstrap as that implementation lands. The normal pricing guard
stays until ordinary-tool retrieval and fresh live acceptance pass. Human
installation, passive fetch compatibility, inactive UI behavior and navigation
style remain unresolved live prerequisites. This milestone cannot complete the
three-provider goal. Codex and Claude explicitly align on this exact tracked
revision before source implementation. Critique resolution fixed the one-call
hook lifecycle, reference-only reuse of Playwright control knowledge, unknown
navigation style, shared discriminated pending slot and old-bundle sequencing.
Claude accepted the decision to exclude visible fallback because the user rejects
focus/tab disturbance. During implementation, content-type metadata was clarified
to parsed body-format metadata (successful bounded JSON parsing); no HTTP headers
are read. This removes a wording conflict without expanding access. No material
design disagreement remains.


### Fresh native mixed-payment consumer — September13,17:41Pacific

At845742b, a fresh subagent read the canonical skill and made one ordinary live
comparison for IHG/Hilton/Marriott, Miami, November23–25,2026, one room/two adults,
USD and cash/points/cash_points, scan2/display2/room-limit1. The first invocation
failed before startup on sandbox IPC; the identical normally escalated invocation
exited0. No human login, credential change, shared installation or custom browser
workaround occurred. All consumer operations finished.

IHG returned two live hotels with four cash, two pure-points and twelve native
mixed offers. InterContinental Miami quoted USD711.89 nonrefundable/780.94
refundable; Kimpton EPIC quoted USD749.76/925.58. Both displayed room choices had
109,000 pure points and six native splits:89,000+USD144;69,000+USD272;59,000+USD332;
49,000+USD388;39,000+USD438;29,000+USD478. These are two-night capture examples.
Cash totals included returned taxes/mandatory fees. Mixed cash purchases remained
nonrefundable, reservation cancellation conditions were separate, and additional
reward-stay fees stayed unverified. The consumer could interpret the returned
comparison without implementation hints.

Hilton/Marriott still returned PRICING_UNAVAILABLE, with no authentication retry.
This passes the live IHG mixed-payment comparison milestone, not three-provider
retrieval, mixed-only standalone invocation, flexible dates, budgets or multi-room
live acceptance. A minor initial-list coverage wording ambiguity was clarified
afterward: unverified list amounts do not override attached room quote scopes.
Native multi-room exploration remains incomplete because probe locator guards
failed before rate selection; those are development probe failures, not provider
refusal. No verified combined two-room price is claimed.


### Hilton observation implementation checkpoint — September13,18:12Pacific

Milestone3.4C-Hilton-observe-r1 is implemented at e735f90. The fixed developer
driver is documented in `scripts/hotel-observation/README.md`; it is outside the
normal search interface. The normal Hilton/Marriott pricing guard remains in place.
The integration passes typecheck and the isolated hotel-extension build. Worker
regressions passed88focused tests, followed by8expanded page/protocol tests.
The parent ran the packaged observer fixture:1passed,0failed,0skipped in6.2seconds.
Its temporary Chrome profile used locally fulfilled synthetic pages and exercised
capture, a changed account, full document navigation, one native POST, unchanged
active tab and owned-tab cleanup. No installed extension or credential service
was changed by that fixture. This is regression evidence, not live Hilton retrieval.
The existing packaged account fixture subsequently passed1test with no skips or
failures in23.7seconds, preserving explicit account confirmation, human completion
and owned-tab cleanup through the updated bundle.
Independent Claude Code reviewed the actual 0a7a65b..e735f90 diff against this
aligned milestone and found no blocking or nonblocking issues. It independently
ran59focused non-browser tests, all passing. This verdict covers e735f90 and
3.4C-Hilton-observe-r1; it does not establish live provider acceptance.

Live prerequisites remain the selected ordinary-profile extension installation,
masked account attachment and a normal bound account check, followed by a fresh
consumer's fixed observation. No live Hilton observation or dated quote has been
returned. This checkpoint does not satisfy the three-provider completion criteria.

A saved-session-only IHG two-room diagnostic in a separate approved test gap
returned a signed-out observation before search or rate selection. Its owned
browser closed cleanly; no credential retry occurred during that restricted gap.
A read-only audit found the same bound profile and unchanged launcher as the prior
successful comparison. Expiration versus delayed authentication readiness was not
established. The ordinary tool's saved-credential recovery remains the next step
once the shared credential service is available; combined two-room pricing is
still unverified. Both test gaps were released after cleanup.


The normal `hotel browser setup --source hilton --profile PROFILE` operation
refreshed the selected device's isolated prepared extension bundle after review.
It opened/reloaded no browser and made no provider or credential call. Before/after
fingerprints verified unchanged connection identity, account binding, selected
browser settings and shared credential-worker entry. The user must still Load
unpacked or Reload this bundle in the successful ordinary Chrome profile. No
installation, bound account check or live search is inferred from file preparation.
All fixture/setup processes ended and the shared test gap was released.

### Extension labels and device storage — revision3.4D-name-storage-r1

Status: implemented; installed hotel bundle refreshed and reactivated.
The user clarified that hotel
and flight extensions may remain separate; their names must distinguish them.
The hotel bundle will be named `Personal Assistant — Hotels`, version0.1.1. The
shared installer must preserve each bundle's declared name and version instead
of overriding its name with the flight label. Setup instructions must identify
Hotels. Flight bundle code, name, version, capabilities and installation remain
unchanged. Existing extension keys, connection settings and account bindings must
survive the hotel update; no account or browser migration is part of this fix.
Hotel permissions and capability descriptions remain limited to implemented
Hilton support. Runtime consolidation is out of scope.

The branch has been rebased onto latest main at69c6dca. Current hotel profiles,
bindings, extension state and search/room caches already use the device's
`Personal Assistant/browser-profiles/SOURCE/PROFILE` directory, matching flights.
Passwords stay in Keychain. Reuse the existing flight profile-root constant to
avoid two definitions, and rename the legacy `.data/hotels` path helper so it
cannot be mistaken for the current cache store. Legacy detection/import continues
to require explicit migration; it must never become an automatic fallback or
create fresh browser state in a checkout. Preserved legacy originals are not the
active store. No saved-state format or location changes are needed.

Verification: run existing installer, hotel connection, session and migration
regressions, typecheck and hotel bundle build. Confirm distinct built/installed
manifest names and stable hotel connection/config/account fingerprints after
normal setup, plus unchanged installed flight bundle and shared worker. Coordinate
installed-bundle refresh with active flight operations. Browser Reload/live
attachment remains a separate pending step; metadata tests cannot establish live
hotel search. Full revision3.4 acceptance is still required.


Verification checkpoint for3.4D-name-storage-r1: parent typecheck, hotel bundle
build and35focused installer/connection/session/migration regressions passed with
no skips. The initial sandboxed run could not use localhost/profile-lock resources;
the identical approved run passed. Independent Claude review found no blockers
and independently passed the same35tests. A suggestion to derive the hotel-specific
instruction label from a single manifest source is deferred; current label and
instructions agree and their existing workflow regression passes.

A fresh subagent used the skill and ordinary CLI help/profile-list commands for
IHG, Hilton and Marriott; all three returned the existing selected alias and
exited0, without browser or account interaction. This verifies profile discovery,
not login validity or cross-checkout equivalence. Code inspection establishes
that their common default root is device-local; no private paths or login data
were migrated by this correction. Preserved old IHG originals remain unused by
normal operations, consistent with the user's storage clarification.

Normal hotel browser setup refreshed only the prepared hotel bundle. Before/after
fingerprints confirmed unchanged hotel connection identity, configuration, account
binding and shared credential worker. The installed hotel manifest now declares
Hotels0.1.1. Chrome activation and ordinary account attachment remain separate
from this file-level verification. The flight manifest still declares its own
Browser0.6.75; no flight bundle writes were requested or performed.

The packaged hotel updater subsequently closed its old connection and established
a fresh authenticated connection, verifying activation. Every installed flight
Chrome file matched the flight session's restored originals. A single ordinary
Hilton attachment connected but returned SESSION_UNKNOWN before any human
confirmation/login event; it established no binding and confirmed owned cleanup.
No password attempt or unchanged retry occurred.

### Hilton account-verification diagnostics — revision3.4D-Hilton-diagnostics-r1

Status: implemented, reviewed and live diagnostic verified; account attachment still fails. After the actual hotel
extension connected, one ordinary first-attachment call returned SESSION_UNKNOWN
without login/confirmation progress. This does not establish sign-out or a bad
password. Current branches discard the specific failed check. Capture that branch
as a fixed diagnostic code before another live attempt; do not broaden account
acceptance or repeat unchanged login calls.

Add an optional closed-enum `stage` to failed hotel account results only. Keep
successful proof/confirmation shapes exact and unchanged. Increment the isolated
hotel protocol and account capability plus the hotel bundle version; old peers
must request Reload. Observation result schemas and flight/shared-worker protocols
remain unchanged. The existing HotelError.step and private CLI diagnostic file
carry the validated code. CLI explanation identifies an account-read failure
without recommending another login for unknown website state.

Stages distinguish already-performed checks: missing SDK, unavailable/throwing
login-state method, pending SDK state, missing/accessor/non-native guest promise,
missing/invalid member identity, origin mismatch, document discovery failure,
changing document and scripting failure. Only fixed literals cross the boundary;
no account values, object keys, URLs, tokens, headers, page text or exceptions.
The internal pending inspection type carries its latest code so the existing
bounded readiness deadline reports the actual unresolved check. Missing or
mismatched MAIN injection results use document-discovery failure, matching the
pre-injection document check. SDK classification adds value-free presence/type
conditionals on the same SDK/method values already read, distinguishing absent
SDK, absent method and pending state without additional method calls or changing
which conditions are pending versus terminal. Navigation/scripting transients retain their
existing retry behavior and allowance. No new page reads, auth requests, password
submissions, fallbacks or account binding changes. Preserve owned-tab cleanup.

Skip a badge-only intermediate design: it would still need a rebuilt/reloaded
bundle and would hide diagnosis from the ordinary CLI. Update the result contract
once. Review the exact status/stage validator, successful proof invariants,
page-state mapping and host error path with focused regression tests. Test the
packaged account flow after protocol changes in a coordinated browser gap; fixtures
are not live success. Then a fresh consumer repeats the same ordinary attachment
request in the already-selected Chrome profile and records its actual result and
cleanup. A useful diagnostic is progress only; binding and dated hotel search must
still pass their separate live acceptance criteria. No provider-cause inference
is authorized by a stage code. Both providers must explicitly align on this
identified revision before implementation.


Codex and Claude explicitly align on this exact diagnostic revision before source
implementation. Critique resolution: whole-command timing cannot separate peer
connection delay from page readiness; badge-only diagnosis would still need an
update and would hide evidence from the CLI. MAIN-result mismatches map to
`document-discovery`; new value-free SDK conditionals preserve existing pending
versus terminal behavior and do not add method calls. Pending inspection itself
carries its last stage. No material design disagreement remains.

### Flight extension label — revision3.4E-label-r1

The user's subsequent request also names the other Chrome extension
`Personal Assistant - Flights`, after confirming it serves only airline account
access and flight search. This supersedes the earlier naming-only milestone's
requirement to retain the flight label. The flight session owns its source and
installed update. It has applied source0.6.76.1 and installed0.6.75.1 metadata
revisions, preserving the installed0.6.75 runtime; the temporary benchmark0.6.77
is not a release baseline. This hotel branch mirrors name/version0.6.75.1 on its
main0.6.75 flight baseline. No toolbar title, Firefox bundle, runtime, capability,
connection identity, browser profile or shared credential worker changes are
included. Verification compares the installed manifest's name/version with the
request and checks every other flight file against the prior verified snapshot.


Diagnostic verification checkpoint: integrated at37b4b24 from the isolated worker
commit9bcc444. Typecheck and hotel bundle build passed. Worker focused regressions
passed107tests with no skips, with12affected tests repeated after final label fixes.
Claude independently reviewed the exact implementation against
3.4D-Hilton-diagnostics-r1 and passed95touched non-browser tests, reporting no
blocking findings. Parent packaged account and observation regressions each
passed1test with no skips, including automatic completion and owned-tab cleanup.
These are controlled fixtures, not live Hilton account or pricing acceptance.

The normal setup command prepared Hotels0.1.2. Existing hotel connection, account
binding, browser settings and config match their prior verified fingerprints;
every installed Flights file and shared credential worker is unchanged. Supported
activation and a fresh normal-tool attachment are the next live checks.


The supported packaged updater then established a fresh authenticated protocol3
connection after its prior socket closed. A fresh subagent followed the skill
and normal `auth attach` interface once: it failed SESSION_UNKNOWN with the fixed
`sdk-missing` diagnostic, no login/confirmation progress and no account binding.
The process ended; extension result validation requires cleanup acknowledgement,
but the consumer did not independently inspect browser tabs. Live attachment
remains a failed acceptance task. The diagnostic identifies a missing expected
page object, not sign-out, credential rejection or a proven provider cause.

Next investigation compares the selected Honors marketing landing page with the
previously observed sign-in application before changing the fixed page route.
Anonymous public-source requests to both routes returned403 and were not retried;
that separate access mode cannot establish the ordinary browser's document state.
No wider SDK calls, weakened identity proof or unchanged login retry is justified.


### Hilton application entry — revision3.4D-Hilton-entry-r1

Status: implemented and independently reviewed; fresh live attachment still fails. The
current bare Honors marketing route has never demonstrated the expected SDK in
this project, and fresh attachment returned `sdk-missing`. Earlier direct website
observation verified the official `/en/hilton-honors/login/` application, its normal
form and public SDK. This establishes a supported application entry; it does not
prove the cause of the current marketing-page result or future login success.

Use that already-observed application route as the initial fixed account entry.
Create the same owned inactive tab, check current full state and protected identity
first, and reuse a matching saved account silently. Show the application only
when the existing flow establishes that human login or account correction is
needed; first binding still requires the masked-account confirmation. Avoid
reloading an already-current login URL merely to show it. Preserve same-origin
navigation/document checks, current-promise identity recheck, deadlines and owned
cleanup. No tool-authored logout, password submission, new account request,
provider-mode fallback or weaker account proof. Website initialization is normal
website behavior, not a new API implementation. Unknown/refused access remains
a failure, not a signal to try another route.

The hotel bundle advances0.1.2 to0.1.3. Existing account status/stage schemas and
all wire capabilities remain unchanged. Flight bundles and shared credential
worker are excluded. Bound account checks and the development observation's
initial account check use this same fixed entry. No price parser change belongs
to this correction.

Regression verification must distinguish the legacy marketing route without the
SDK from the application route, then verify silent bound reuse, signed-out human
flow without redundant navigation, confirmation recheck, cancellation and cleanup.
Run typecheck, hotel build, relevant flow/tab fixtures and packaged account and
observation tests. After independent review, refresh/reload only Hotels during a
coordinated gap and give a fresh subagent the same ordinary attachment task.
Unknown state, denied access or required human intervention remains explicitly
unresolved; no blind repeated login and no all-provider success claim. Rollback
is the preceding hotel bundle if this route introduces a regression.

Before alignment, review the previously captured public login application for an
explicit mount-time logout or session invalidation. An actual finding blocks this
entry choice; absence in inspected code is not proof about every runtime branch.
No new human approval is needed for this already-authorized account work.


Codex and Claude explicitly align on3.4D-Hilton-entry-r1. The inspected actual
login page module registers the exact route and constructs its normal AuthClient;
its login mutation occurs only in the form submission callback. No mount-time
logout/invalidation was found in the inspected page module. Uninspected wrappers
and actual runtime singleton readiness remain unknown and require live verification.
A separate generic page-observation interface and an additional human inspection
step were rejected in favor of the already-observed application entry.


Entry verification checkpoint130c88c: typecheck/build passed;20focused tests and
10final tab tests passed. Claude independently reviewed the actual diff and ran
21touched tests, reporting no blockers. Packaged account and observation fixtures
passed2tests with no skips. Normal setup and supported reload activated Hotels0.1.3;
hotel connection/binding/settings/config, installed Flights files and the shared
credential worker retained their pre-update fingerprints.

A new fresh consumer repeated the same ordinary attachment task once after this
change. It again failed SESSION_UNKNOWN with `sdk-missing`; no human progress
event or successful account binding was reported. Its process exited naturally.
This correction did not establish live account reuse or resolve the observed
failure. The normal host accepts that result only with cleanup acknowledgement;
the consumer did not independently inspect browser tabs. Do not repeat this call
unchanged or claim a working Hilton account connection. The ordinary browser's
actual document and script initialization remain unobserved by the current
normal-tool result. Further diagnosis must resolve that specific unknown without
password retries or repeatedly changing browser launch modes.


### Missing Hilton SDK document evidence — revision3.4D-Hilton-document-r1

Status: jointly aligned for implementation; no source changes at alignment. The
observed application entry also returned `sdk-missing` in a fresh live test.
Changing routes did not resolve account reuse. The remaining diagnostic gap is
what the actual ordinary-browser document contains; anonymous responses cannot
answer it. Obtain fixed classifications from that owned document before changing
authentication or retrying credentials.

When the existing SDK read is absent/null, compare the exact public titles
`Hilton Page Reference Code` and `Hilton Honors Login`, reuse the already-computed
visible sign-in-control boolean, and check for `script#__NEXT_DATA__` or a script
whose src contains `/_next/static/`. The existing sign-in boolean is broad:
a password input or Sign In control, not proof of a complete login form. Do not
add a second form query. Omit document readiness because the existing pinned
document gate already establishes parsed readiness. Proposed closed stages:
`sdk-missing-reference-page`, `sdk-missing-login-app`,
`sdk-missing-login-page`, `sdk-missing-app-shell`; preserve `sdk-missing`
for unrecognized markup. An application marker means only that HTML includes it,
not that scripts loaded or initialized. A reference title does not establish an
HTTP status or prove a challenge. The outer unknown-account result remains
unchanged. Export no raw title, page text, URL, script content, account data,
cookies, storage or exceptions. Use no generic control or diagnostic command.

Existing full-account proof, guest promise reads, pending/terminal behavior,
deadlines, masked confirmation and owned cleanup remain unchanged. Other SDK
branches keep their existing classifications. Advance the isolated account
protocol/capability and hotel bundle as needed for the closed stage set; preserve
observation and flight/shared-worker contracts. No new provider request, password
attempt, logout, changed browser mode or route fallback.

Before implementation, both providers must align on the exact classifications.
Regression tests need independently different known-reference, real-login and
unknown documents; prove only fixed literals leave the page, original success
proof stays exact and account lifecycle cleanup holds. Run the affected unit
checks, typecheck, hotel build and packaged account test; independently review
the diff, then activate only Hotels and run one new fresh normal attachment.
Successful diagnostic delivery is not successful account reuse or hotel search.
If evidence remains insufficient, preserve the unknown result and reconsider
the next bounded observation rather than retry unchanged work.

Classification order: exact reference title first; then exact login title plus
existing sign-in control, split by presence of the Next marker; then Next marker
alone; otherwise retain the existing stage. Increase isolated protocol3 to4,
account capabilityv2 tov3 and Hotels0.1.3 to0.1.4. Other contracts are unchanged.


Codex and Claude explicitly align on 3.4D-Hilton-document-r1. Review corrected
the assumption that an existing sign-in control establishes a complete form;
the design instead combines its existing broad boolean with the exact saved
public login title. The redundant document-readiness signal was removed. The
application marker records presence only, and every nonmatching document retains
the original unknown stage. Claude verified the title against the saved public
capture and reported unconditional alignment with no remaining issue.

Concurrent work correction: hotel and flight extensions have separate connections
and provider/profile operation locks. Independent hotel and flight operations do
not require a blanket pause. Coordinate only a shared credential-worker/helper
replacement, browser-wide restarts, same provider/profile use, overlapping human
interaction, or an explicitly controlled timing sample.

A fresh ordinary IHG search for Miami, November 16–19, 2026, one room and two
adults returned two Holiday Inn options in 161 seconds without human intervention.
Three-night cash totals were USD303.81/367.14 for Hialeah and USD305.46/374.16
for Miami West (nonrefundable/refundable); pure points were 50,000 and 43,000.
Cash totals include the returned taxes/fees. Both displayed hotels failed native
Points & Cash verification; reward cash fees remain unverified. The normal
response did not identify its internal recovery branch or expose a cleanup
receipt. Aggregate mixed-payment coverage was available across the scanned set
while both displayed hotels had errors, and partialFailures omitted those nested
payment errors. This is cash/points acceptance only, not complete mixed coverage
or all-provider acceptance.


Document diagnostic implementation checkpoint 5f0f0ba: typecheck and hotel build
passed, plus 89 focused tests (zero failures/skips). Claude reviewed the actual
diff against 3.4D-Hilton-document-r1 and independently passed 59 tests, with no
blocking or suggested correction. Both compiled browser fixtures passed,
including the real pending timeout returning only sdk-missing-login-app and
acknowledged removal of owned fixture tabs. Hotels 0.1.4 was prepared and
activated through its supported updater; the prior socket closed and a fresh
authenticated protocol4/account-v3 connection appeared. All 10 scoped preserved
file fingerprints (hotel connection/settings/binding/config, installed flight
files and shared worker) remained unchanged. Live account reuse is still pending
a fresh normal-tool attachment; diagnostic delivery alone is not acceptance.


Fresh live consumer after 5f0f0ba and Hotels 0.1.4: the ordinary attachment
returned SESSION_UNKNOWN / sdk-missing-login-app at
2026-09-14T04:10:08.169Z and exited1. No login/confirmation progress or password
retry occurred. Exact login title, an existing visible sign-in control and a Next
script marker were present, but the expected global SDK remained absent. This
proves diagnostic delivery in real ordinary Chrome; it does not prove hydration,
account reuse or hotel retrieval. Do not repeat the unchanged command.

Read-only IHG audit confirmed the mixed-coverage scope defect: 59 mixed-quote
validation failures across eight hotels plus eight pure-points-prerequisite
failures at another hotel. One undisplayed hotel supplied all successful mixed
quotes, so the aggregate availability is supported but does not describe the
displayed subset. Both text renderers omit per-hotel failed-payment coverage,
and the JSON partialFailures projection excludes these nested failures. Failed
quote fields were discarded, so the exact validation predicate is unknown; do
not relax arithmetic or terms checks based on this evidence alone. Explicit
coverage scope and bounded predicate diagnostics are the next IHG corrections.


### Hilton script-loading evidence — revision 3.4D-Hilton-resources-r1

Status: deferred before implementation in favor of the user-authorized temporary
visibility experiment below; source unchanged. The new live
login-app result establishes markup without the SDK. Saved public code contains
generic visibility/idle scheduling but no verified gate on AuthClient creation.
A foreground probe would change the user's requested experience; it is not the
automatic recovery design. Existing resource timings can instead positively
identify script fetch errors when present. They cannot establish hydration or
execution, and missing retained entries are not proof of unrequested/failed loads.

Only while the SDK is missing, collect an optional exact failure evidence object:
`{kind: 'hilton-next-resources', scriptCount, observedCount, httpSuccessCount,
httpErrorCount, unknownStatusCount, capped}`. Counts are integers from 0 to128;
capped is boolean. Inspect up to128 distinct actual DOM script URLs containing
`/_next/static/`, matching the already observed application marker, against at
most1024 retained resource entries with initiatorType script. Choose the latest
retained entry per matching full URL. Compare URLs internally; never export URLs,
paths, timing values, bodies, headers, cookies, storage or exception strings.
Set capped if either input exceeds its bound. Status200–399 counts as observed
HTTP success,400–599 as HTTP error;0/missing/other is unknown. observedCount must
not exceed scriptCount; the three status counts sum to observedCount. These are
nonexhaustive observations; success does not establish script execution.
Cross-origin no-cors status0 remains unknown, as specified by
[Resource Timing](https://www.w3.org/TR/resource-timing/).

Collection failure preserves the original pending stage. Carry the latest SDK
missing stage and evidence together through initial/overall readiness expiry,
clearing prior evidence if a later inspection has a different kind of stage.
Validate the exact object only on failures paired with an SDK-missing stage.
Successful proof envelopes retain their exact prior shape. Pass validated
evidence to a typed HotelError field and the private ordinary CLI diagnostic;
normal human-facing output remains concise. No request, listener, global
configuration, SDK/guest method, deadline, account proof or cleanup change.
Account protocol4 becomes5, account capabilityv3 becomesv4 and Hotels0.1.4
becomes0.1.5. Observation/flight/shared-worker behavior is unchanged; this Hilton
route requires no installed shared-worker replacement.

Implementation: collector and exact validator, paired lifecycle propagation,
private diagnostic export, focused regressions, compiled account/observation
checks, independent review, isolated Hotels update, one fresh normal attachment.
Regression cases include success/error/unknown/no entry, duplicates, cross-origin
status0, bounds/truncation and unchanged account success/signed-out behavior.
Reject malformed, leaking or success-with-evidence messages. A compiled fixture
serves a real matching script with HTTP404 and verifies a positive error count,
no exported resource URL/body, and owned cleanup through the normal operation.

Acceptance is accurate live diagnostic delivery without foreground/password
side effects. It is not authenticated account or search acceptance. If entries
are successful or unavailable, SDK initialization remains unexplained; preserve
the unknown result rather than weaken proof or start unapproved foreground
probes. Rollback is the preceding hotel bundle; device identity/configuration
and other providers' installed files must remain unchanged.


### Temporary Hilton visibility test — revision 3.4D-Hilton-visibility-test-r1

Status: jointly aligned for a single controlled experiment. The user explicitly
authorized foreground testing as temporary diagnosis, correcting our overly
broad interpretation of the preference for quiet normal searches. Claude
proposed the visibility comparison; Codex agrees with this bounded design.

Use a scratch-only extension worker and host with the existing HotelTabs
primitives. Inspect one owned login tab in background for up to20seconds; if
the SDK stays missing, show that same tab once and inspect up to20seconds.
Stop at an observed state transition and record elapsed time since show, fixed
before/after state/stage labels, whether shown and owned cleanup. Strip the
full identity inside the extension before any response. No password action,
account binding, confirmation, arbitrary URL/operation or authored provider
request. Do not treat an observed transition as causal proof: elapsed time is
a confound. This experiment does not change normal auth policy or search UX.

The scratch host authenticates the existing extension identity/token, holds the
Hilton/profile OS lock, and swaps only the installed Hotels worker and manifest.
Temporary version0.1.4.1 and probe-only capability distinguish it from production.
Restore the exact original0.1.4bytes and verify the production handshake in
finally, including handled SIGINT/SIGTERM; preserve other installed state.
Inspect scratch code and syntax before execution, then record actual evidence
and restoration. No permanent probe code ships. Claude's alignment called out
explicit identity stripping, transition-relative timing and signal-safe
restoration; these were checked in the scratch implementation before execution.


Visibility experiment result: background inspection remained pending /
sdk-missing-login-app after21.588seconds. The same owned tab was shown once and
remained at the same stage after28.576seconds foreground. Total50.338seconds;
no exception, password or account-binding action. Each phase stopped between
existing bounded inspection calls, so actual phase durations exceeded their
20-second polling target; no stricter20-second wall-clock bound is claimed.
The foreground intervention did not resolve the observed missing SDK. It does
not establish that timing/visibility can never matter on another run.

Owned cleanup was acknowledged. Original Hotels0.1.4 worker and manifest bytes
were restored exactly and its production handshake was verified. The ten
scoped hotel identity/settings and flight/shared-worker file hashes were also
unchanged. No temporary probe source or behavior was added to shipped code.
Hotel account reuse remains unresolved. Resource-loading evidence remains the
next proposed diagnostic; its final joint clarification/implementation is pending.
An earlier retained public-login DOM capture used same-origin
www.hilton.com/dx_auth2_app/_next/static/ assets; that observation does not prove
current resource delivery status.


### Temporary Hilton resource test — revision 3.4D-Hilton-resource-probe-r1

Status: Codex and Claude Code explicitly aligned. This scratch-only experiment
supersedes the pending permanent resources-r1 diagnostic proposal. The prior
foreground comparison did not resolve the missing SDK; inspect resource delivery
in one background owned login document next. No production protocol, CLI,
authentication, search or visible fallback behavior changes.

Reuse the authenticated scratch transport, Hilton/profile OS lock and exact
Hotels worker/manifest restoration from the visibility experiment. Temporarily
activate version0.1.4.2 with hotel-resource-probe-v1, observe the existing readiness
phase, then collect fixed metadata only if the SDK is absent. Close owned tabs and
restore version0.1.4 with a verified production handshake, including handled
interruptions. Preserve device identity/configuration; no shared worker writes.

Return only bounded script counts: distinct matching scripts, same-origin,
classic/module/other type, observed script resource entries, HTTP success/error/
unknown status, and truncation. Inspect the first128 raw matching DOM script
nodes before deduplication, and first1024 retained resource entries in returned
order before filtering. Match script initiators by full internal URL and choose
the latest start time within that prefix; last tie wins. Status200–399 is success,
400–599 error, and absent/zero/other status unknown. Export no URLs, paths, timings,
page contents or account identity. Counts are integers0–128 with exact shape and
sum checks; collection failure preserves the original account stage.

Verification: nine scratch collector tests passed, including serialization,
status classes, deduplication, prefix caps, script types and failure handling;
bundle and host syntax checks passed. One live resource observation remains.
Resource delivery does not prove execution or account authentication. Record the
result and exact restoration, then use evidence to choose the next implementation.
No permanent probe source ships. Claude accepted the explicit scan order and the
historical same-origin asset evidence; no material disagreement remains.


Resource experiment result: all23 distinct matching application scripts were
classic, same-origin, and had retained HTTP200–399 resource entries. Zero HTTP
errors, unknown statuses or truncation. The account stage remained
sdk-missing-login-app after27.644seconds; total27.739seconds, no foreground or
password action. Successful resource delivery alone does not prove execution.
Owned cleanup was acknowledged. Original Hotels0.1.4bytes and production handshake
were verified after restoration; four hotel identity/settings hashes were
unchanged. Next investigation concerns initialization or a changed detector
contract. The first invocation failed before any mutation because of a scratch
runner syntax error; after correcting and actually checking it, the live run
completed. The earlier claimed runner syntax validation was incomplete.


### Current Hilton public assets — revision 3.4D-Hilton-current-assets-r1

Status: Codex and Claude explicitly aligned. A normal anonymous GET of the known
login document returned403, so current script references must come from an owned
ordinary-Chrome document. Previously observed hashed URLs do not establish the
current deployment. SDK descriptor reads add no evidence beyond the existing
missing stage; no basic serialization/injection bug was found in code review.

Reuse the temporary host/lock/restore workflow, with0.1.4.3 and
hotel-assets-probe-v1. After existing background readiness, read at most128 raw
script elements and deduplicate validated public script paths: exact Hilton
origin, /dx_auth2_app/_next/static/ prefix, .js suffix, ASCII path characters,
length at most256, no query/hash/credentials. Return only paths, rejected count,
truncation and the existing fixed stage/timing/cleanup fields. The list reflects
currently present DOM elements, not a complete historical inventory. No account,
password, document content or token is exported. Restore production0.1.4 exactly.

Anonymous follow-up reads may retrieve only those observed static assets with
bounded bytes/deadlines, no cookies, authentication, UA modification or retries;
stop on denial. Compare their actual code with the saved public auth startup.
No permanent code/protocol changes. Runtime error listeners remain deferred until
owned-tab scope and startup capture timing are resolved; caught errors would
remain invisible to a global listener. This inspection is not login acceptance.


Current-assets plan revision3.4D-Hilton-current-assets-r2 adds four startup
markers grounded in the saved public bundle assignments: TURBOPACK absent/array/
dispatcher/other, nextGlobal, nextDataGlobal, and pageChunkLoader. Read only own
data descriptors; never invoke accessors or return application objects. The
three latter markers are fixed booleans. They identify observed assignment
points only, not authenticated state or completed hydration; code-version and
missing-value limitations remain explicit. R1 has not run live; combine the
additional checks into the same planned run/version.

Claude explicitly aligned conditional on dropping router, whose real public
implementation is a getter and therefore incompatible with this diagnostic's
own-data-only reads. Codex accepts and drops router; both agree on r2 with that
condition resolved. An independent code audit identified unbounded initial
Next.js entrypoint waits as a hypothesis, not a proven cause. The historical
DOM also contained23 scripts; the19 downloaded source files were a partial
subset, so differing earlier counts did not establish a deployment change.


Current-assets-r2 live result: missing SDK after21.909seconds, with TURBOPACK
dispatcher, nextGlobal, nextDataGlobal and pageChunkLoader observed. The last
marker places execution after initialize resolved; nextDataGlobal alone is
only an object-type check and cannot prove a parsed data object. All23 returned
public script paths match the earlier DOM inventory. The128-script raw prefix
was capped and rejected105 other references, so it is not a complete script
inventory. Separate anonymous GETs retrieved the23 validated static assets;
the first20 are byte-for-byte identical to the earlier saved public sources.
This provides no evidence of a changed deployment or missing static response.

Seven compiled-collector serialization tests pass. Testing the TypeScript
function through the tsx loader first exposed name-helper instrumentation;
verification now uses the actual esbuild compilation shape used by the extension.
Owned cleanup, exact production0.1.4restoration/handshake, and four saved hotel
settings hashes were verified. Authentication remains unresolved. An offline
review and possible temporary startup trace will inspect the post-initialize
rendering path; no permanent detector change has been made.


### Temporary initialization trace — revision3.4D-Hilton-init-trace-r2

Status: Codex and Claude explicitly aligned with the review corrections below.
The earlier foreground experiment verified activation/focus API completion,
not actual page visibility. It therefore did not rule out suspension of the
website's requestAnimationFrame startup gate. No runtime-error listener has run
yet, so there is no evidence that this page has no uncaught/CSP errors.

One owned login tab receives a generated fragment nonce. A temporary MAIN-world
document_start listener on the known login route activates only for that exact
nonce in the top frame. Fragments do not reach the server but can affect client
routing; this remains a diagnostic perturbation. Observe window errors, rejected
promises and CSP violations, and wrap console.error with preserved pass-through
behavior because the inspected bootstrap catches and logs exceptions. Retain
at most32 categorical observations and numeric React codes. Never export raw
messages, stacks, URLs, page contents, form values, cookies or storage. Read
string arguments or own data Error.message only. Restore the console descriptor
only if the wrapper is still owned. The listener lasts75seconds; the operation
aborts at65seconds and reserves10seconds for cleanup, covering both phases.

Sample15seconds background and up to20seconds after requesting focus on the same
owned tab. If its window is minimized, set normal before requesting focus; do
not alter other window sizes/states. In both phases record actual document
visibility/hasFocus, tab active and window state/focused; aggregate visible
samples as never/intermittent/sustained with counts. Include the earlier startup
markers, the observed __NEXT_P dispatcher and __NEXT_PRELOADREADY function,
middleware global types, React root key presence and bounded counts of the
exact Next.js-hydration measure. These are assignment/render observations, not
account proof. No SDK, framework, password or network interception.

Interpretation is fixed in advance: background SDK absence, verified visible
samples after activation, a render-marker transition and subsequent SDK presence
would support the visibility mechanism. Elapsed time remains a confound. If the
page never becomes visibly sampled, the focus intervention is inconclusive;
clean categorical logs cannot rule out caught or unlogged errors. Middleware
matcher presence alone is not causal evidence.

Use the existing authenticated scratch host and Hilton/profile lock, temporary
Hotels0.1.4.4, then restore original0.1.4worker/manifest exactly, remove only the
new listener file, and verify production handshake plus saved settings hashes.
Close only owned tabs. Restore a window changed from minimized only if its state
still matches normal and it still has the owned active tab/focus; otherwise
preserve intervening user state. Never close the window. Flight owner confirmed
no active human verification and permits the brief focus test; no shared runtime
writes or browser restart. The permanent tool remains unchanged.


Trace-r2 live result: all6 background visibility samples were hidden over
25.188seconds. After activation/focus API completion, all3 subsequent samples
were still hidden over21.331seconds. The window was maximized and reported
focused:false in both checkpoints; the tab changed from inactive to active,
while document.hasFocus changed false to true. There was no React root, hydration
measure or exposed SDK in either phase; initialize, entry dispatcher and preload
markers were present. Actual visibility was never established, so this is an
inconclusive foreground intervention and does not refute an animation-frame wait.

The early trace was active throughout: one script-resource error and seven other
window error events; these latter events can include non-script resource errors,
so they must not all be called JavaScript exceptions. No classified console,
CSP or rejection events were recorded. Unknown/caught errors remain possible.
All temporary code was removed, original0.1.4bytes/handshake verified and saved
hotel settings unchanged. Total46.690seconds. Two earlier scratch attempts
aborted before observations due test-code lifecycle problems; they supply no
provider evidence. The successful version used direct Chrome API access and
waited for the owned tab's navigation before inspecting its document.

Next proposed correction is normal macOS activation of the already-running
Chrome application before the focus phase, retaining actual visibility checks.
No permanent background/fallback behavior has changed.


Initialization trace revision3.4D-Hilton-init-trace-r3 is jointly aligned.
The authenticated temporary extension requests one host-side activation of the
already-running Chrome application through normal macOS LaunchServices. A live
authenticated extension socket is required immediately before activation. After
its acknowledgement, re-issue both tab activation and window focus, then record
windowFocusedAfterActivation and actual visibility/render/SDK samples. No new
browser/profile/debugging launch configuration is used. Chrome remains in its
resulting user-visible state after owned-tab cleanup; do not hide the whole app.

Classify the prior script-resource error as tracked Hilton static chunk versus
other/unknown without exporting its URL. This addresses an independent possible
load failure; visibility alone remains insufficient to diagnose the cause.
The temporary listener lasts90seconds, with a65second operation abort and bounded
cleanup. Use temporary0.1.4.5/capabilityhotel-init-trace-v2; restore0.1.4exactly.
Claude's three corrections—repeat both focus calls, require the live connection,
and classify tracked-chunk errors—are accepted by Codex. No claim is made about
occlusion or Spaces from the prior values alone; actual page visibility remains
the decisive measurement for whether the intervention was established.


Trace-r3 result:7 background samples over22.025seconds and8 samples after normal
Chrome application activation over25.453seconds all remained hidden. The window
continued to report focused:false; the tab became active and document.hasFocus
became true. There was still no React root, hydration measure or SDK. The one
script error was not a tracked Hilton application chunk. No categorical console,
CSP or rejection events appeared; seven other window error events remain
unclassified resource/exception events. Total47.855seconds. Original0.1.4bytes,
production handshake, removal of the temporary listener, owned-tab cleanup and
four saved hotel settings hashes were verified.

A subsequent read-only device-status check reported the console and screen
locked. That establishes the current desktop state; it does not retroactively
prove every earlier attempt was locked or establish the SDK failure's sole cause.
No verified visible phase has occurred. Further foreground tests pause until the
user unlocks the desktop and the concurrent flight Firefox verification finishes.
The next control must verify actual visible samples and render/SDK transitions.
The requirement for useful quiet access while the user is away remains unchanged;
we have not adopted a permanent foreground fallback or claimed hotel acceptance.
All temporary code is outside the shipped source and has been removed from the
installed extension. Only this plan/evidence record changed in the worktree.


Claude reviewed the final measurements and restoration; both providers agree
that no account/search success or verified visible control has been established.
The scratch runner now checks current console/screen lock state before any
extension or browser mutation and stops when locked or unknown. This guard was
verified against the currently locked device with no browser action. It applies
to the temporary visible-control test, not ordinary background searches. The
single classified script error is only evidence about that recorded event, not
a blanket exclusion of all possible chunk/registration failures.


### Unlocked control follow-up — revision 3.4D-Hilton-init-trace-r3

The user returned and unlocked the desktop. The read-only guard observed an
explicit unlocked console and active logged-in session; macOS omitted the
screen-lock key rather than returning false. The scratch guard now accepts that
combination while rejecting a true lock flag or missing positive console proof.
This changes only the temporary diagnostic preflight.

The fresh control completed in 15.566 seconds with 10/10 visible samples, a
focused window and active tab, a React root, one hydration measure and the SDK
present. Its first phase was already visible, so the later focus intervention did
not run. The tool requested an inactive tab, but the cause of its subsequent
activation was not measured. The nonce-bound trace was absent from the final
document, so this run supplies no runtime-error listener evidence. It establishes
visible initialization in this attempt, not a controlled hidden-to-visible causal
comparison or authenticated account proof.

Seven scratch collector tests passed. Owned-tab cleanup, byte-identical original
Hotels 0.1.4 restoration, a fresh production handshake, removal of the temporary
listener and unchanged account/connection/configuration/shared-worker hashes were
verified. No permanent foreground behavior was added. A fresh consumer is now
using the ordinary documented attachment and subsequent account check; its live
outcome remains the next acceptance gate.


### Temporary route/visibility control — revision 3.4D-Hilton-init-trace-r4

Status: jointly aligned by Codex and Claude with three accepted corrections.
The fresh ordinary attachment still returned SESSION_UNKNOWN at
sdk-missing-login-app without a human prompt; the subsequent check was not run.
No account attachment has been verified. The successful visible probe's user
interaction remains unknown unless the user supplies further information.

Repeat the temporary paired control once with a verified unlocked desktop and a
coordinated gap in flight measurements. Measure at least20 seconds before any
activation, matching production's initial readiness allowance, then up to20
seconds after ordinary app/tab activation. Ask the user to leave this diagnostic
page alone. Retain actual visible/hidden sample counts; a contrast is established
only with a fully sampled hidden first phase and visible second phase. Otherwise
report a single-condition observation, not a visibility comparison.

Add only fixed route categories (exact login path versus other Hilton path),
nonce-fragment match and whether every observed pinned document matches the first
observed document. Keep document IDs internal and compare across all observations,
not just the last sample of each phase. These fields help distinguish route or
document changes; unsampled transitions remain possible. No URLs, identity, SDK
calls, credentials or account binding actions. Existing operation/listener bounds,
owned-tab cleanup and original0.1.4 restoration remain unchanged. This is a
temporary test, not a permanent foreground fallback or acceptance result.


### Background session investigation — revision 3.4D-Hilton-background-session-r1

Status: Codex and Claude jointly aligned on Stage1, before implementation.
The user corrected the unlock dependency: an unlocked desktop was needed only
for the optional visible comparison. Ordinary hotel session reuse must be able
to proceed while the user is away. The prepared r4 foreground diagnostic is
deferred and does not block this investigation or redefine the product goal.

Hilton's observed public AuthClient derives a session candidate from cookie
metadata and uses a guest GraphQL request to obtain the member identity. That
request does not inherently require React or a visible page. The SDK wrappers
can also refresh or log out on errors, so this experiment calls none of them.
The existing passive-promise design remains unchanged pending actual evidence.

Stage1 opens one owned background login tab, discovers/pins its ready document
and measures only fixed booleans/enums: visibility, SDK presence, plain runtime
configuration presence, exact match to the observed same-origin customer
GraphQL endpoint, supported app name, JS-visible metadata/legacy-cookie names,
metadata parsing, user/app/temporary token category, valid guest-ID shape,
corporate category and a session-candidate boolean. Cookie/configuration values,
IDs, tokens and member numbers remain inside the browser. Reads are bounded;
duplicate metadata cookies or malformed/oversized input produce an explicit
unknown/invalid outcome. No focus, window changes, new permissions, SDK calls,
additional fetches, password attempts or cookie/storage writes. Sampling is
bounded to20 seconds with a35-second operation abort; owned cleanup and exact
original0.1.4 restoration/handshake/settings fingerprints remain required.

Interpretation is fixed in advance: compatible config and a session candidate
permit designing a single native server read as Stage2, not declaring a valid
session or identity. Missing/incompatible config requires revisiting the design,
not substituting a guessed endpoint. A negative candidate means no supported
JS-visible candidate in the installed Chrome profile; it does not prove session
expiry, absence of HttpOnly session cookies, invalid credentials or anything
about another saved browser profile. No current account binding exists, so even
a later server identity would require masked first-account confirmation before
profile attachment. Stage2 is not authorized by this plan revision alone.


Stage1 live result: completed in2.575 seconds with the observed document hidden.
Runtime configuration and the exact supported endpoint/app name were present;
valid non-corporate user metadata supplied a guest-ID candidate. The SDK was
absent. No legacy cookie name was visible. This establishes the native request's
inputs in this profile without rendering; it does not establish server acceptance.
Seven compiled collector tests passed, including malformed/duplicate/oversized
cookies, configuration getters and non-export of synthetic private values.
Owned cleanup, original0.1.4 bytes/handshake and saved settings/shared-worker
fingerprints were verified. The single server-read contract is under review.


### Native account-read probe — revision 3.4D-Hilton-background-session-r2

Status: both providers explicitly aligned with the corrections below. Before
one request, a fresh pinned MAIN check must confirm the observed exact endpoint,
app name and a truthy public app-ID configuration field. A pinned ISOLATED
function independently reads the supported user metadata and forwards guestId
in its original validated string/number type. It sends the website's exact public
guest query once to the verified same-origin endpoint with native content headers
and credentials:same-origin. No Authorization header or SDK calls. The SDK's
stray credentials header is not copied. Explicit redirect rejection, no-store,
15-second timeout and a256-KiB response bound are deliberate deviations from the
native request defaults. No retry, refresh, logout or password action follows.

Before the request, visible access-denial/verification headings stop the probe.
A successful result requires HTTP200, JSON, no GraphQL errors or incomplete flag,
returned guestId matching the candidate, a valid member-number shape, and
unchanged user metadata/origin after the response. Only fixed outcomes, HTTP
status and validation booleans leave the browser; no identifiers or response
contents. There is no account-binding write. A server identity result establishes
availability/liveness only, pending masked first-account confirmation and a later
normal-tool E2E test. Missing configuration/candidate stops before the request.
Server rejection is returned without mode switching. Server Set-Cookie behavior
is ordinary request handling, not a manual credential write by the probe.

Use the same owned-tab, source/profile lock, authenticated host and exact bundle
restoration/audit workflow. One operation has a35-second abort and bounded owned
cleanup. It runs while locked and requests no focus or window-state changes.


Stage2 live result: one native guest POST returned HTTP200 and a valid server
member identity matching the requested guest ID; metadata remained unchanged.
Both observations were hidden and the SDK absent. Total2.139 seconds. Thirteen
compiled metadata/request tests passed, including rejection without retries,
native guest-ID type, input bounds, response validation and account changes.
Original0.1.4 restoration/handshake, owned cleanup and preservation audit passed.
This proves a background verification mechanism, not ordinary-tool acceptance.

### Production background account reads — revision 3.4D-Hilton-background-account-r1

Status: jointly aligned by Codex and Claude with the corrections below. Objective:
make the ordinary Hilton account workflow reuse sessions without rendering while
preserving the existing visible human-login detector and owned-tab cleanup.
This supersedes the passive-only restriction for missing-SDK background reads;
the successful native server query is the reason for the change. Rate retrieval,
legacy-cookie background recovery and credential-worker changes are outside this
milestone. An unlocked screen is not a background-check prerequisite.

Keep the existing passive SDK inspection on rendered pages. When it reports a
missing SDK, inspect the public runtime configuration and use the tested native
guest query in the same pinned ISOLATED document. Never query from the reference
page or after an access refusal, malformed SDK or identity failure. The native
path is limited to the verified auth-app configuration and same-origin endpoint;
it is the normal background path, not a visibility workaround. Cookies/guest IDs
remain in the page; member identity may reach the extension only for the existing
salted proof and masked confirmation. The localhost result contains no raw ID.

Each logical background check performs at most one native account query. An
attachment's initial check and post-confirmation recheck are separate checks;
the latter cannot return a cached earlier result. During human login, suppress
native requests for already-queried document IDs and permit at most two native
reads on replacement documents. Do not key this on metadata changing: a
same-account login can retain metadata. The observed successful login handler
navigates, while the rendered SDK path can detect completion before/around that
navigation. Same-URL replacement still creates a new document epoch. No timer
retries, query storms, SDK mutation, refresh, logout or password attempts.

Only supported configuration plus valid app/tempLogin metadata, no legacy
candidate and a real sign-in form on the exact login route can classify a
no-candidate result as signed out. Missing/malformed/legacy inputs stay explicit
unknown. A401 may enter the existing visible human-login phase;403, malformed
response and network failures are terminal for the operation. New fixed stages
identify configuration, candidate and native-response failures. Native reads use
the tested15-second/256-KiB bounds within existing operation deadlines. Other
Hilton app configurations defer to the existing SDK during human navigation.

Implementation touches hotel native account functions, HotelTabs routing/budgets,
flow human-phase options, protocol stages/version/capability and the hotel bundle
version. Preserve source/profile matching, masked first-account confirmation,
post-confirmation identity verification, device profiles, all shared binaries and
unrelated tabs. No new browser permissions or normal background focus behavior.

Acceptance requires compiled request/parser tests; no-query reference/denial
cases; human-phase request limits and document replacement; fresh confirmation
rechecks; cancellation/document races and owned cleanup; packaged Chrome fixtures;
then a hotel-only deployment preservation audit and a fresh skill-only consumer's
normal attachment/check. Fixtures and the temporary successful POST do not pass
this final gate. First binding still needs human confirmation of the masked
account; subsequent ordinary checks must reuse the verified session while hidden.

Unknown native script execution failures are terminal: the request may already
have reached Hilton. Navigation after a native read cannot return stale identity;
background checks stop with native-session-changed, while observed human-phase
document replacement can re-arm within the existing two-read budget. Server
refusals remain terminal even if navigation happened during their response.

Claude implementation review found no blocking issues. Follow-up hardening makes
post-request pending states terminal and retains the native stage on timeout.
Read-only readiness polling is retained so late configuration/metadata can resolve.
Known human-recovery limit: after login, a non-auth-app route without a rendered
SDK cannot use this native query and may time out. This remains an explicit gap,
not evidence that saved credentials expired or permission to query another app.

Implementation verification: TypeScript check passes;126 focused tests pass with
no failures/skips, including20 compiled native-function cases. The expanded
packaged Chrome fixture passes with synthetic pages, including native account
reuse, fresh confirmation recheck,401 human same-document suppression and
replacement-document completion,403, account mismatch and owned cleanup. Claude
reviewed the actual implementation and follow-ups and found no blocking issues.
Hotels0.1.5 was installed through normal setup and its new protocol5 handshake
verified after a scoped reload. Saved profile/connection settings and shared
credential binaries matched pre-deployment hashes. Temporary probe restoration
had left worker.js mode0644; setup correctly refused it until restored to0600.
No credential data changed. Fresh ordinary-tool live acceptance is now pending.


### Missing-session fallback — revision 3.4D-Hilton-missing-session-r1

Status: Codex and Claude explicitly aligned before implementation. The fresh
ordinary0.1.5 consumer failed at native-session-missing after20 seconds, with no
human prompt; the earlier diagnostic POST success did not pass live acceptance.
Only Chrome Default registers the Hotels extension. The cause of the now-absent
session cookie is unknown. Stored credentials are enrolled; absence of session
metadata does not establish password expiry or rejection. No password was retried.

Keep the existing20-second readiness window. At its deadline, only an explicit
attach/manual request whose latest observation is native-session-missing enters
the existing owned login-page flow and emits login-required. Check remains quiet.
Reference pages, malformed/legacy candidates, configuration gaps, refusals,
network/response failures and other pending stages retain their existing outcomes.
Do not remember an earlier missing-session observation: a later SDK guest promise
or replacement document makes that evidence stale and must not trigger focus.
Claude withdrew a proposed sticky flag after this counterexample was discussed.

For a terminal site-changed/native-session-missing result, the harness returns
HOTEL_SESSION_UNAVAILABLE with auth login guidance, without diagnosing expired or
rejected credentials. No new endpoint, refresh/logout/SDK factory, automatic
password action, binding replacement or shared binary changes. Preserve the
existing human deadline, masked first binding, fresh identity recheck and cleanup.
Hotels0.1.6/protocol6/account-v5 deliberately force the updated behavior to load;
this is an operational version requirement, not a change in wire schema.

Limits remain: human navigation to a different auth-app configuration without a
rendered SDK may time out. Read-only human polling remains bounded by the existing
deadline. An already-signed-in user whose session metadata is unavailable could
see the login page and redirect onward; the normal SDK detector then verifies it.
Session renewal and ordinary-extension Keychain recovery remain separate gaps.
A tokenValidate request may participate in renewal, but server expiry extension
and the relevant runtime option were not observed; do not claim durable renewal.

Verification: focused latest-sample/action gating, zero native requests before a
candidate, one human event, continued account completion and exact actionable
error mapping; packaged synthetic missing-session→human→account confirmation→fresh
verification with owned cleanup; then a fresh live skill-only attach and reuse
check after any required human step. A working fallback is not a successful login
or proof that the broader hotel-search goal is complete.

Implementation verification for missing-session r1: TypeScript check passes;130
account regression tests pass with no failures/skips. The packaged Chrome test
passes, including absence of a native request without a candidate, a single human
prompt, completion, masked confirmation, fresh identity recheck and owned cleanup.
Claude reviewed the actual diff against the aligned revision and found no blocking
issues. The skill now explicitly says the ordinary connection needs no Enter
confirmation. Hotel-only deployment and fresh live acceptance follow; this is
still not evidence of successful live session reuse.

Live acceptance for missing-session r1 (September14): the hotel-only0.1.6 update
and scoped reload activated protocol6/account-v5 without restarting Chrome.
Settings, connection identity, existing profile data and shared credential binaries
were unchanged. A fresh subagent read the skill and used only normal auth commands
for the example request to connect Hilton and verify saved-login reuse. Attachment
returned login-required and masked-confirmation progress, then account verified
and owned tabs closed. Its initial human/password actions were not independently
observed and are not claimed as automatic credential recovery. The separate
ordinary auth check then exited successfully in about12 seconds including tool
overhead, with no human prompt or supplied input, and reported owned tabs closed.
Only the expected new account.json binding changed in the preservation audit.
This passes the immediate connection/completion/reuse milestone; it does not prove
longer-term session renewal, ordinary-extension Keychain login, dated Hilton rates,
or the full multi-provider hotel search objective.

### Revision 3.5-four-source-pricing-r2 — complete four-provider price retrieval

Status: Codex and Claude explicitly aligned before implementation. This restores
and clarifies the original goal after the Hilton account-only checkpoint was
mistakenly treated as completion. IHG, Hilton, Marriott **and Hyatt** must return
real dated hotel prices through the documented skill and ordinary tool. Login,
fixtures, diagnostic captures and unsupported-provider responses are milestones
or failures, never substitutes for this acceptance. Hyatt is now required.

Retain location, dates/arrival window, stay length, occupancy, rooms, cash/points
budgets, native payment selection, room-only refundable/nonrefundable options and
fee/cancellation truth from revision3.4. Start evidence with Miami November23–26,
2026, USD, one room/one adult; then verify two adults and a real multi-room request
per provider, flexible dates, budgets and payment choices before final completion.
Children/ages are supported only when native evidence verifies them. Certificates
remain lower priority; no booking, reservation hold, redemption or payment action.
Cash-only retrieval is interim progress; points and native mixed where offered
remain requirements. Do not manufacture multi-room totals or mixed combinations.

Current evidence: a fresh IHG consumer retrieved live cash/points at three of46
Miami hotels in123.8seconds without human help, with six valid InterContinental
Points & Cash splits and explicit additional mixed-capture failures. Hilton's
account attach and subsequent ordinary check pass, but the existing dated-search
observer returned site-changed/evidence:null. Marriott has an unimplemented rate
adapter; Hyatt is absent from the catalog. No all-provider price acceptance exists.

Chosen access: retain IHG's verified managed background browser. Develop Hilton,
Marriott and Hyatt through the scoped ordinary-Chrome hotel extension. Earlier
managed refusals do not prove universal impossibility; do not repeat those paths
without changed evidence. No fingerprint changes, challenge bypass, experimental
Chrome launchers or visibility experiments. Preserve source/profile identity,
device-local state, shared credential/Flights/Firefox components and unrelated
tabs. Use enrolled eligible credentials before genuine human fallback. Hyatt may
start with saved session/human fallback; coordinated shared-worker integration
remains a recovery task, not permanently excluded. Do not read passwords into
assistant code or logs. Necessary browser grants are actual setup steps after a
concrete bundle exists, not an extra planning approval gate.

Ordinary-Chrome discovery has an **unverified browser context**, because cookies
may already exist. It is not necessarily anonymous. Developer evidence makes no
account, tier, balance or member-rate claim. Normal saved-account searches cannot
silently downgrade to public/unverified results or reuse their caches.

Implementation sequence and boundaries:

1. Diagnose the existing Hilton observer once through finite actual flow phases
   and existing account stages. Keep missing evidence null; never export identity.
   Distinguish initial account, entry navigation, entry account, document pinning,
   search account, controls/capture, final account and cleanup. The exact failing
   phase survives terminal errors; success has an explicit completed phase. Do not
   rerun unchanged opaque failures or assume site-changed proves an access refusal.
2. Add a fixed developer entry-discovery operation for Marriott/Hyatt on the
   existing authenticated hotel transport and its **single** active operation
   slot. Compiled entries: https://www.marriott.com/search/default.mi (observed
   sitemap link), https://www.hyatt.com/ (previously observed homepage). Hyatt's
   indexed loyalty form URL is an alternate lead, not the initial route. Inputs
   are fixed source/step enums and explicit profile; never caller URLs, scripts,
   selectors, tab IDs, origins or arbitrary operation names. The developer driver
   explicitly selects an already-installed connection source/profile separately
   from the target source, reads it without setup or account claims, and retains
   its existing lock. Do not weaken readBoundHotelConnection or expand Hilton-only
   account actions to unimplemented providers. Reuse only owned-tab lifecycle and
   pin the selected provider origin/document throughout.
3. Discovery does one inactive entry navigation and bounded readiness/inspection;
   no form submission or extra fetch/auth request. It returns access classification,
   fixed phase, descriptors of public search controls (no values), relevant public
   same-origin search links, static script URLs and bounded public config markers.
   Never export cookies/storage/headers/account bodies/member values/raw page or
   error dumps. Exact fields, per-field counts/lengths and a24KiB total fit the
   existing32KiB host bound. Unsupported/oversized capture fails explicitly.
   Add only exact required Marriott/Hyatt host access; hotel-only version/capability
   update and supported scoped reload. No new general browser-control surface.
4. Use actual observed entry/native controls and public source contracts for
   bounded dated search and room-rate capture. Hilton list-level shopMultiPropAvail
   does not establish full-stay totals/refund terms; property room/rate/payment
   evidence is required. Search-app public config may need bounded inspection to
   determine supported native account reads; do not invent another auth backend.
   Source-specific readers and future discovery increments require the actual
   evidence and documented contract; material changes reopen the affected plan.
5. Add typed ordinary-browser retrieval at the current search service dispatch.
   Return validated provider-native HotelOffer[] and PaymentCoverage in an explicit
   result variant. Preserve legacy IHG normalization. Existing IHG-only full-stay
   scope, mixed-purchase shape, coverage and renderer assumptions cannot handle
   the new sources: adapt those boundaries, retain query/occupancy/account checks,
   validate before caches and rendering, and version affected cache/results.
   Generic mixed cash is a cash component; IHG-specific points-purchase wording
   applies only to that mechanism. Add Hyatt routing/loyalty/capability entries
   without accidentally enabling unsupported enrollment. No new broker/cache store.
6. Fresh normal-tool consumers retrieve each source's real dated rates, then a
   fresh consumer performs one same-trip four-source comparison. Complete the
   occupancy/budget/flexible-date/payment/reuse cases above. Fix usability failures
   and repeat the ordinary request after a real fix or required human setup.
   Retire/supersede diagnostic bootstraps after normal retrieval replaces them.

An actual refusal/challenge ends that route's operation without password/mode
retries;429 is time-dependent rate limiting, not universal route failure. Missing
permission returns an actionable browser grant. Implementation failures retain
concrete phases, are investigated and fixed before another call. Independent
providers continue; arbitrary attempt counts do not redefine the goal as complete.
All operations acknowledge bounded cleanup, including abort/disconnect/timeout.

Verification: strict request/result/phase validation, scope and data-bound tests;
compiled page serialization/privacy tests; no navigation/submission after refusal;
owned cleanup and one-slot cancellation tests; existing account/observer regressions;
packaged browser fixtures using isolated synthetic pages; hotel-only preservation
and reload audit; then real fresh-consumer acceptance. Typecheck via npm run check,
focused node --import tsx --test suites and hotel-only build precede live changes.
Fixtures and discovery cannot pass the final acceptance gate. Recovery is previous
reviewed hotel bundle with the same connection/binding; shared binaries are untouched.

Critique resolution: Claude withdrew the serial-track reading, universal access
claims, extra planning approval gate, removal of multi-room, permanent exclusion of
Hyatt recovery and count-based stopping rule. Both accepted native offers instead
of forcing providers into IHG purchase records. Codex selected the24KiB bound and
Hyatt homepage from the reviewed alternatives. Remaining uncertainty is actual
Marriott/Hyatt entry and native room-rate contracts, plus Hilton's failed phase;
these are the first implementation observations, not fabricated parser contracts.

Implementation review clarification for revision3.5-four-source-pricing-r2:
site access is available from the Hotels extension icon using fixed optional-origin
grants. Discovery reports `entry-unrecognized` with null evidence/nonzero exit when
controls, relevant links and static scripts are all empty. Empty metadata is neither
a useful discovery result nor evidence of refusal. Existing strict operation
deadlines remain enforced even if a result arrives after expiry.

### Hilton search application compatibility — revision 3.5-Hilton-search-config-r2

Status: Codex and Claude explicitly aligned before implementation. This repairs
D1's live `entry-account/native-config-unsupported` failure; it does not complete
hotel pricing. Initial login-page identity verification succeeded. A public,
cookie-free read of Hilton's official Miami page on 2026-09-14 returned 200 and
showed `APP_NAME=dx_shop_search_app`, both `DX_GRAPHQL_CLIENT_URI` and
`BROWSER_DX_GQL_URI` set to `https://www.hilton.com/graphql/customer`, a nonempty
`DX_AUTH_API_CUSTOMER_APP_ID`, and no `DX_AUTH_APP_ID_OHW`. Its public query-client
bundle reads the former app-ID and browser-endpoint fields. The guest query is
byte-identical to the existing auth query (1,141 bytes; SHA-256
`7af7ee96d8e08daefbd6e4d2e55c83074bb50ebd428b599ceaf1a3134704e288`).

The current classifier assumes the auth application and rejects the search
application before a native account request. Change it to emit only finite
`auth`, `search`, `pending` or `unsupported` classifications. The auth branch
retains its existing APP_NAME/OHW/endpoint rules. The search branch requires the
exact observed app name, its own nonempty bounded string app-ID field, and both
observed endpoint fields resolving to the exact same-origin customer URL. Missing,
foreign, conflicting or accessor-backed fields cannot authorize a request.

The tab driver passes only the finite auth/search value to the isolated native
reader. The reader validates it before reading session state or requesting the
network, then chooses one compiled URL: the existing auth URL unchanged, or the
same URL with `appName=dx_shop_search_app`. Both use `operationName=guest` and the
same observed query/body. No caller URL, arbitrary app name or operation is added.
Existing session, member identity, document pinning, request bounds, refusal,
cleanup and no-focus behavior remain required. SDK-present behavior stays valid;
the fallback also covers the actual missing-SDK timing observed in the live run.

This changes no account wire shape. Bump the Hotels account capability and overall
protocol to require the installed worker to reload; keep the extension's existing
identity and account binding. Test both app classifiers and unknown/accessor/
endpoint cases, exact selected native URLs, invalid-enum no-I/O, unchanged auth
behavior, search with and without its SDK, identity change/refusal, and packaged
background cleanup. Run `npm run check`, focused native-account/tab tests and the
packaged account/observer fixtures, then update only the Hotels bundle and repeat
the same documented live observer. A new failing phase remains work to resolve.

Critique resolved: Claude initially confused the classifier's bare endpoint
literal with the native request URL, which already has auth app/operation query
parameters. The current code and fixtures disproved that claim; Claude withdrew
it and aligned on the finite app selector. Both providers agreed the search
branch requires both observed endpoint fields and the auth branch stays unchanged.
No second guest query is needed. Availability-URL metadata compatibility is a
separate adjacent step, based on its own observed call-site contract; do not guess
an appName/operationName-only allowlist. The full four-source goal is unchanged.

### Hilton native availability URL — revision 3.5-Hilton-observer-transport-r1

Status: Codex and Claude explicitly aligned; implementation follows the public
search-app call site audited on 2026-09-14. The native cash operation constructs
five URL metadata fields: `appName`, `appVersion`, `operationName`,
`originalOpName`, `bl`, and optionally `language`. The operation's hook and
QueryProvider configure no extra variable query parameters. Its JSON-string POST
body remains compatible with the current observer. This is a matcher repair,
not a new endpoint, provider request or interpretation of lowest-rate amounts.

After the fixed origin/path/method guards, skip a URL explicitly naming another
operation before accessing its body. Only after identifying the JSON body's
`shopMultiPropAvail` operation, validate the exact unique metadata-key set.
Require `appName=dx_shop_search_app`, both operation names `shopMultiPropAvail`,
`bl=en` and optional single `language=en`. Compare `appVersion` with the bounded
plain own-data current `__ENV.APP_VER`, after checking the exact public app name;
if the version is absent or empty, accept only the source-defined
`dx_shop_search_app:0.0.1` fallback. No getters or raw metadata values are exported.
Unknown, duplicated or mismatched metadata fails `query-unverified`; unrelated
traffic remains untouched and its response is never cloned.

Retain the existing bare-URL matcher as a compatibility branch with all body and
request checks intact. Earlier bare-URL fixtures were not a successful live
availability receipt; this branch makes no claim that current Hilton uses it.
The actual supported construction for the next live run is the five-field URL.
Fragments, credentials, foreign origins, arbitrary query keys and other transports
remain rejected. Response origin/path/redirect validation needs no change.

Whitelist input keys observed in the builder: `guestId`, `guestLocationCountry`,
`arrivalDate`, `departureDate`, `numAdults`, `numChildren`, `numRooms`, `childAges`,
`ratePlanCodes`, `rateCategoryTokens`, `specialRates`, `programAccountId` and
`bookedFor`. Never export guest/context values. Non-null programAccountId/bookedFor
is outside this fixed ordinary-rate diagnostic. Existing exact date, occupancy,
currency and empty-special-rate checks remain. The points document has a distinct
`originalOpName` and is outside this cash-only observer.

Verify current URLs independent of key order; optional English language; wrong,
unknown and duplicate metadata; absent/empty version fallback and accessor traps;
unrelated account bodies/responses not inspected; selected program context and
unknown input keys rejected; and no query metadata in output. Use the combined
packaged observer fixture to cover native search-account fallback and SDK presence,
matching native URL/body, query correlation, identity/refusal and owned cleanup.
Ship observer capability v3 together with account v6, protocol8 and Hotels0.1.8.
Repeat the same live developer invocation after one hotel-only update. Successful
list evidence still does not establish room-rate totals or complete the goal.

Review resolution: validation must run after the relevant body operation is known
so drift is visible without misclassifying unrelated account traffic. A URL naming
another operation is skipped before parsing its body. Both providers accepted the
observed input whitelist; the legacy empty-query decision is explicitly recorded
above. No human approval step is introduced by this technical review.

### Compatibility implementation review and verification

The account compatibility and native availability URL repairs above are implemented.
Claude Code reviewed the account commit `2ecabcd`, the observer fixture `29e6d3a`,
and the associated metadata matcher/protocol changes against
`3.5-Hilton-search-config-r2` and `3.5-Hilton-observer-transport-r1`, with an
explicit scoped verdict of no blockers. The review does not cover subsequent
provider pricing implementation or constitute full feature acceptance.

`npm run check` passed. The combined hotel regression run had one stale protocol
assertion; after updating the expected version/capabilities, its focused suite
passed. All 160 non-browser tests passed across that run and correction, with
three opt-in browser fixtures skipped by default. The opt-in account fixture then
passed in 57.5 seconds and the observer fixture passed in 8.9 seconds, both with
zero skips. They use local synthetic responses; live pricing remains unverified
for Hilton, Marriott and Hyatt. No full-goal completion is claimed.

### `3.5-Hilton-controls-r1` — finite failed-control diagnostic

The live compatibility retry passed initial, entry and pinned-search account
checks, then returned `interaction-unavailable` at `controls-capture`. Preserve
the existing D1 finite diagnostic design and add a fixed `control` identifier
only for an interaction failure, retained if owned cleanup subsequently fails.
No page text, form values, selectors, account data or arbitrary error strings
are returned. Existing interaction/capture/navigation/account behavior is unchanged.
Allowed identifiers cover destination input/options/match/selection, opening dates,
check-in/out, flexible dates, date confirmation/verification and submit control.
The page and wire validators reject unknown identifiers, successful evidence with
a failed-control identifier, and identifiers outside controls/cleanup phases.
Regression tests must prove a real fixed-function interaction failure identifies
its step with no submission, and verify propagation, cleanup and invalid values.
This is a bounded diagnostic refinement of the already aligned D1 behavior; it
does not authorize new provider controls or count as hotel pricing acceptance.
Hotel protocol/capability/version advance together before a single live retry.

### `3.5-Hilton-control-events-r2` — aligned native form events

Public Hilton component evidence confirms two mismatches: Combobox.Option selects
on left mouse-down rather than click; calendar click selection requires nonzero
pointer coordinates, while Enter key-down selects directly. Emit one mouse-down
with button 0, bubbles and cancelable on the unique matched non-disabled option,
and one Enter key-down (key/code Enter, bubbles and cancelable) on each exact
enabled requested date. Keep the immediate enabled guard: disabled dates must
receive no keyboard event and cause no selection/submission. No new navigation,
fetch, retry, active-tab or window-focus operation is added.

Do not change the autocomplete key-up sequence yet. Its public handler can change
visibility and clear placeId, but current runtime gates and the actual failed
control are unknown. Claude withdrew claims that the live operation had already
reached the suggestion list and that suggestions always open independently of
key-up. These uncertainties are resolved by the existing finite control diagnostic.
Codex and Claude explicitly align on this r2 revision with no remaining blocker.

Fixtures must mirror the native mouse-down and coordinate-gated click/Enter
handlers and require both selected dates before confirming the aria-label. Record
a failing pre-repair fixed-function test, then passing post-repair unit and packaged
checks including disabled-date no-event/no-submit, background operation and owned
cleanup. Install event repairs together with `3.5-Hilton-controls-r1`, then repeat
one live developer observation. Any capture is bounded list evidence only; normal
room totals, all four providers and multi-room acceptance remain required.

Event repair validation: the revised fixed-function fixture failed against the
pre-repair code because no suggestion was selected despite matching typed text.
After the repair, all 33 focused diagnostic/event/protocol tests passed with zero
skips; the packaged observer fixture passed in 10.5 seconds with zero skips.
It asserts real suggestion/date selection, correct events, account checks, no
extra submit, unchanged active tabs and owned cleanup. Claude reviewed the
diagnostic plumbing and event implementation with no blockers; root inspected
the subsequently integrated event-faithful fixtures (`52e00a6`) and their actual
results. These are synthetic regression results, not live rate acceptance.
The developer command now reports validated phase/control directly in its output.

### `3.6-Hilton-booking-assets-r1` — aligned public booking contract discovery

Status: Codex and Claude explicitly aligned before execution. The fresh developer
consumer on Hotels0.1.9 passed account checks but failed at `destination-input`
with no price evidence. Stop unchanged form retries. The next step is public
booking-application contract discovery, to determine a fixed native room reader
using the existing verified ordinary browser session. Static documents are not
live quotes; final ordinary-tool four-source acceptance remains required.

The observed `bookUriBuilder` and `generateCTAFunnelUrl` construct
`/en/book/reservation/rooms/` with `ctyhocn`, `arrivalDate`, `departureDate`,
`room1NumAdults` and `displayCurrency`. Use the actual catalog property MIABVHX,
Miami November23–26 2026, one adult, USD. Perform one ordinary no-cookie HTTPS GET
on www.hilton.com, following at most three HTTPS same-host redirects. No browser,
credentials or user-agent override. HTTP403,429 or a challenge is terminal; no
retry, mode change or alternate entry. Classify any successful document before
harvesting: a sign-in shell, date stub or unrelated app is a distinct outcome.

For a normal booking document, fetch only literal same-origin JavaScript src
references, at most40,4MiB each,16MiB total, concurrency4; keep a hash/index and
sanitized contract report in local scratch. Inspect native query documents,
variables, room/rate identity, amount scope, fees, cancellation and native mixed
payment. No arbitrary endpoint/body interface, login mutation or guessed query.
The next compiled reader requires evidence and a separately aligned design.

The earlier web-tool client validation error supplied no HTTP status or Hilton
content; it is not provider refusal and that tool is not retried. Property
`localization.currencyCode` is distinct from the selected pricing currency.
Undated catalog lead rates cannot become quotes. A catalog-only reader is deferred
because it cannot satisfy room totals or cancellation requirements. Recovery from
this read-only step needs no source/device rollback. Source implementation stays
unchanged until the resulting contract is reviewed.

Public booking outcome: the single actual no-cookie HTTPS request returned403,
zero redirects. It stopped with no body/asset harvest and no further request.
A prior sandbox DNS failure returned no provider response. This does not establish
whether the existing ordinary saved browser session can access its booking page.
The IHG fresh two-room consumer also returned OCCUPANCY_UNSUPPORTED before browser
work; existing single-room success does not satisfy multi-room acceptance.

### `3.6-Hilton-booking-session-r1` — aligned saved-session booking contract probe

Status: Codex and Claude explicitly align, including Claude's120-second total
budget with named segment deadlines. This is one temporary compiled probe in local
scratch, not a new product interface. Test the ordinary saved session's booking
page through the existing Hotels connection before building summary-only output.
Only Hotels worker/manifest are temporarily replaced; retain exact originals and
restore byte-for-byte with a fresh production handshake and scoped state audit.
No shared helper, Flights extension, profile/binding or credential changes.

The fixed command carries expected account proof and exact dates; propertyMIABVHX,
one adult/room and USD are compiled constants. Use one owned inactive tab. Verify
its bound identity on the existing home/login document, navigate once to the
observed booking rooms URL, then inspect only after pinning the same-origin
returned document. Return to home for final account verification because the
booking application may have a distinct app name unsupported by the current
account classifier. Refusal/challenge is terminal and discards evidence without
another account request. Sign-in shell is a distinct outcome with no login attempt.
No focus, new Chrome process, UI submission, token refresh or pricing fetch.

Use120seconds total,20seconds initial identity,30seconds booking readiness,
15seconds collection and20seconds final identity. Timeouts identify their phase.
The self-contained collector returns bounded public APP_NAME, finite config
classifications, up to40 literal same-origin static JS src URLs without queries or
fragments, and hydration schema only. Parse at most2MiB of __NEXT_DATA__ inside
the page; export up to40 operation/original-operation names and variable key names,
plus at most256 schema paths/types globally, depth5 and1000nodes. No scalar data,
amounts, identifiers, headers, cookies or storage values leave the page. Skip
account/guest/auth/token/personal branches before traversing. Invalid/dynamic
keys are omitted with a truncation marker; they are not path segments. Output is
bounded to24KiB. Raw page and hydration remain inside the page.

Validate serialized collector on normal booking, sign-in/refusal, malformed and
oversized hydration, private values and branches, dynamic keys and script bounds.
Test before/after identity mismatch, phase timeout and owned cleanup. Verify runner
syntax and production identity/version guards before one live invocation. All
cleanup/restore checks must finish before the operation is reported. Live success
is contract evidence only; room quotes and full four-provider acceptance remain.

Saved-session booking probe result: in28.290seconds it reached the reservation
application's document with hotel/shopAvailOptions schema and25 literal
`dx_reservation_app` JavaScript URLs. The collector conservatively returned
`other-app` because APP_NAME was absent and its exact static Next route check did
not identify the dynamic `[flow]` route. Both bound-account checks passed;
cleanup completed. Original Hotels0.1.9 bytes and modes, fresh production
connection and scoped state/shared-file hashes were verified restored/unchanged.
This is metadata evidence, not a quote or proof of complete hydration coverage.
Intentional privacy/depth omissions set the truncation marker.

Continue read-only discovery from those actual script URLs using the previously
agreed public static-asset bounds: no credentials, cookies, UA override or browser;
one GET per literal URL, HTTPS same origin,4MiB each/16MiB total, concurrency4.
A refusal/rate limit ends remaining requests; no retry of the refused HTML route.
The resulting observed room query and input construction determine the next
compiled native reader. No source pricing implementation is yet approved by this
probe alone, and the all-four-source goal remains active.

### 3.6-Hilton-native-prices-r2 — implementation

Codex and Claude explicitly aligned the self-contained [native Hilton price spec](hilton-native-prices.md) before implementation. The saved-session booking path and native room/rate/payment contracts now support a fixed reader. Public static contracts and internal smoke tests do not satisfy ordinary-tool acceptance. All-four-provider and multi-room requirements remain unchanged.

### Date representation correction — September14 (3.5-four-source-pricing-r2)

The fresh weekday-date/budget comparison requested November29–December1 and
failed IHG search-parameters after the website completed its date selection.
The selected task profile's existing history confirms the resulting native
hotel-search URL used qCoD=01, while our checker required the literal string1.
The month/year encoding, guest/room counts and requested dates matched. This is
an input-representation defect, not a provider refusal or expired login.

Before implementation, the narrow expected correction is: compare qCiD/qCoD
as calendar day numbers, accepting only1–31 with at most one leading zero.
Reject blanks, whitespace, signs, decimals, exponents, three-digit padding and
out-of-range days. Keep exact destination, zero-based month/year, occupancy,
rate-plan, origin/path and native response-date validation unchanged. No extra
navigation, provider request, auth recovery or fingerprint change. Test both
padded/unpadded valid days and malformed/different days, including November29 to
December1 and a padded check-in. Then a fresh consumer repeats the ordinary
cross-month search and reports genuine results or remaining failure. This small
normalizer correction does not change the broader architecture or availability
claims. Preserve the existing checkout and private profile; all code remains in
the hotel feature worktree. Status: fix implemented, reviewed and verified by a fresh live retest.


Cross-month acceptance (September14): the day representation fix passed18 focused
tests (two optional browser fixtures skipped), typecheck and Claude review. The
first fresh consumer returned actual prices but exceeded the requested one-hotel
scan and requested extra payment modes; it was not counted as scope acceptance.
A second fresh consumer used the documented skill and exactly one ordinary search:
IHG Miami, November29–December1,2026, two adults/one room, USD cash only, scan1,
limit1 and refresh. It priced one of46 candidates with no human help or denied
tool calls: Kimpton EPIC Hotel, 2 Double City View High Floor, USD1042.60
nonrefundable or USD1250.85 refundable for both nights. Returned amenity feeUSD80,
amenity taxesUSD10.40 and city/sales taxes were already included. The refundable
rate's returned cancellation deadline was November26 at18:00 hotel local time.
This verifies the cross-month representation correction and included-tax display;
these are captured examples, not current booking guarantees or exhaustive ranking.
IHG multiroom and Marriott/Hyatt dated pricing remain unverified.


Hilton follow-up: Codex and Claude aligned [native price spec](hilton-native-prices.md)3.6-Hilton-native-prices-r6, revisionr6.2. The actual payment application establishes native per-room code/index initialization; r6 will support a bounded explicit award/mixed selection with strict final per-room verification. This is not a live multiroom reward pass. Marriott/Hyatt and the four-source comparison remain open.


# Provider entry readiness — revision 3.5-entry-readiness-r1

Status: implementation specification, 2026-09-14. This is a bounded readiness repair within the existing 3.5-four-source-pricing-r2 discovery contract; provider pricing and account support remain unfinished.

The entry collector currently stops at the first interactive/complete document. A loaded HTML document does not establish that client-rendered search controls are ready. Real Marriott entry inspection returned zero supported descriptors; Hyatt returned generic hotel-directory links and one public script but no search controls. These observations do not establish the cause of either login-form problem, nor a provider refusal. The Hyatt public script GET returned403; do not repeat that request or switch browser modes.

Change only readiness in the existing one-tab, fixed-entry operation. If a validated read has search controls, finish as today. If it has no controls, allow up to8seconds of additional passive inspection, at500ms intervals, in the same owned tab and within the existing45second overall deadline. Keep no prior document evidence: finish with the latest validated pinned read. Generic links/scripts may still produce a metadata-only ready result after that allowance; all-empty evidence remains entry-unrecognized with no account/price claim. A refusal, challenge, invalid result, navigation error, abort or overall timeout stops immediately and preserves current cleanup. No new URLs, fields, permissions, form actions, fetches, credentials, browser launch or shared runtime changes.

Acceptance: controlled delayed-control fixture becomes ready after one navigation; all-empty and metadata-only pages terminate within the allowance; late refusal wins over earlier metadata; abort and cleanup remain enforced. Run discovery page/flow/protocol tests, typecheck and Hotels-only build, then one normal developer entry call per provider with fresh output. A live entry failure remains a failure, not a hotel-price pass. The full four-provider fresh-consumer price comparison remains required.

Readiness implementation checkpoint: Hotels0.1.16 adds the bounded same-tab allowance. All24focused page/flow checks passed; the final pending-cadence alignment passed13flow checks again. Typecheck and Hotels-only build passed. Independent Codex source review approved the change; its sole nonblocking250ms pending-cadence note was corrected to the specified remaining-time-capped500ms. Provider live acceptance is recorded separately; these fixtures do not establish enabled search/login controls or prices.

### 3.5-entry-layout-r2 — aligned bounded layout diagnosis

Status: Codex and Claude explicitly aligned before implementation. The readiness-only live retest still yielded no Marriott descriptors and only Hyatt directory links/static-script metadata. It did not establish either login problem's cause. Inspect the same pinned page's structure once to decide the next concrete provider work, without broadening account or body access.

Add optional exact `layout` inside entry evidence with six integer counts: `totalElements`; `nativeControls` (all INPUT/BUTTON/SELECT including hidden/password/email); `visibleNativeControls` using the existing visibility check; `authExcludedControls` (visible ordinary native candidates after hidden/password/email exclusions, rejected by existing context before label reads); `openShadowHosts` (element.shadowRoot existence only, no traversal/content); `frames` (IFRAME elements without content or src). Each is at most24000; require visibleNativeControls<=nativeControls<=totalElements, authExcludedControls<=visibleNativeControls, and openShadowHosts/frames<=totalElements. Count the full existing successfully bounded traversal, not export-array caps. Existing walk overflow remains site-changed; never clamp or return a partial count. Existing descriptors remain unchanged. No new labels, values, bodies, account data, storage, script/frame URLs or requests.

Keep fixed entries/source/document pinning, one inactive owned tab,45-second overall deadline,8-second control allowance and cleanup. Retain valid latest evidence on entry-unrecognized/inspection only when layout is present and all descriptor arrays are empty; old null remains valid. Ready evidence can omit layout for compatibility. All other failures, refusals, timeout and cleanup failures discard it. Install matched harness/Hotels extension; no shared runtime/protocol/capability change.

Decision discipline: excluded controls justify auditing classification, not automatically removing exclusions; shadow/frame existence permits investigating their public structure, not claiming search is there or adding grants; small/large element counts do not prove authentication, refusal, rendering failure, wrong document or inventory absence. Inconclusive evidence does not justify repeating the collector. This diagnostic is accepted only when it narrows the next concrete provider investigation; it is never hotel-price acceptance. Existing all-four requirements remain unchanged.

Verify exact counters and relationships, no value/body/private getter reads, overflow and failure precedence, metadata-only/null legacy compatibility, invalid count/type/extra-field rejection, typecheck/build and a single live developer entry per provider after activation. Preserve unrelated tabs. Recovery is the prior matched Hotels bundle with unchanged device binding/shared runtime.

Critiques resolved: count private input types but never their values; drop searchCandidates and associated label reads; use existing traversal overflow rather than saturated counts; reject causal interpretations unsupported by counts. Both providers align r2; no unresolved design blocker.

Entry-layout r2 implementation checkpoint: all30 focused page/flow/protocol tests passed, with no skips; typecheck and diff checks passed. Parent inspected the five-file implementation and integrated it. Hotels0.1.17 is the matched deployment candidate; provider live layout reads remain pending. No pricing or authentication behavior changed.

Entry-layout r2 live checkpoint: Hotels0.1.17 activated without changing connection/binding/shared worker/helper. One ordinary developer entry per provider completed owned-tab cleanup. Marriott search entry remained unrecognized, with31 light-DOM elements, no native controls, one frame and no open-shadow hosts. Hyatt homepage returned826 light-DOM elements,23 native controls (six visible, one auth-excluded),26 open-shadow hosts and six frames, but no exported search controls. The new fields are live verified and narrow the next investigation to Hyatt component structure and Marriott entry-route behavior. They establish neither authentication nor price retrieval. No unchanged collector retry is justified.

### 3.5-provider-entry-r3.1 — aligned, implementation pending

**Objective/context.** The light-DOM collector returned no search controls from Hyatt despite open shadow roots. Marriott's standalone search entry returned no supported descriptors; the user reported the main website works and questioned standalone routes. Inspect exposed Hyatt components and start Marriott from its fixed official homepage. These are bounded discovery corrections, not account or pricing acceptance. Relevant code is `packages/browser-extension/src/hotel/discovery-page.ts`, `discovery-protocol.ts` and their focused tests; existing tab ownership/flow/transport is retained.

**Chosen behavior.** Change Marriott's fixed entry to `https://www.marriott.com/`, with no fallback loop or configurable URL. For Hyatt only, traverse standard open shadow roots alongside light DOM under one global24000-step budget, including node/root transitions, with at most32 nested roots. Do not enter closed roots or iframe contents. Do not enumerate assigned nodes: slotted nodes are already visited once through the light tree. A bound overflow returns site-changed with no evidence; this does not distinguish traversal exhaustion from other inspection failures and must not be described as confirmed document change.

Visibility and context use the composed parent: assignedSlot when present, otherwise parentElement, otherwise ShadowRoot.host at the root boundary. Both fail closed after64 ancestors. Depth failure must not increment authExcludedControls. Existing footer/auth exclusion classifications remain. Complete all bounded traversal and the two-pass auth classification before reading any labels. Password/email inputs mark their native form and immediate shadow-root host, including form=null; sensitive autocomplete tokens cc-*, current-password, new-password and one-time-code are excluded before labels and mark equivalent auth boundaries. Thus a private field inside a generic component excludes its sibling controls through the host. A combined auth/search host may be conservatively excluded; never relax it by name.

Use bounded custom-host tag names in both account-exclusion and search-context classification. This intentionally expands positive search context while preserving private types, auth ancestry, label filtering, visibility and caps. Label text walks remain bounded and use composed visibility, with no whole-subtree dump, values, textarea content, script bodies, cookies, storage, private application values, network requests or interactions. Memoizing visibility during the synchronous snapshot is allowed to avoid repeated style calculations; state must not survive an invocation.

**Output and constraints.** Retain the existing descriptor/layout schema. openShadowHosts counts encountered elements with an open shadowRoot, not inspected roots. Hyatt element/control counts now include visited shadow elements; Marriott remains light-DOM-only, so cross-provider counts are not directly comparable. Duplicate identifiers across roots are possible: a descriptor is evidence, not a sufficient locator for later execution. Establish native unambiguous control contracts separately before any search action. Existing origin/document pinning,45s deadline,8s controls allowance, byte/export bounds, one inactive owned tab, refusal handling and owned cleanup remain. No new grants, alternate browser/profile/mode, generic execution surface, account, price, booking or shared worker/helper change.

**Sequence/verification.** Implement only the collector, fixed entry and focused tests; run serialized-function page, flow/protocol/tab checks, `npm run check` and Hotels-only build. Test nested roots, hidden/auth outer hosts, generic private sibling components, form associations, slotted visibility/auth ancestry without duplicate traversal, symmetric custom-tag classification, sensitive autocomplete,64-ancestor/global/root-depth bounds, descriptor caps, no closed-root/frame reads, and unchanged Marriott light-DOM scope. Update developer documentation. Deploy matching Hotels bundle/harness and perform one changed-entry read per provider. If inconclusive, do not repeat unchanged; plan the next step from concrete evidence. A Marriott homepage overflow could remain inconclusive. Price acceptance still requires fresh ordinary-tool consumers and all-four comparison.

**Alternatives/risks/recovery.** A guessed component allowlist would hide the unknown search component, so structural privacy gates are preferred. Guessing iframe contents or dropping auth exclusions is rejected. Conservative privacy/depth caps may hide usable controls; do not treat that as no availability. Restore the previous matched Hotels bundle/checkout if needed while preserving connection, account bindings and shared runtime. Native search and account contracts remain unresolved and outside this diagnostic revision.

**Alignment.** Codex and Claude explicitly align r3.1 before source edits. Independent Codex audit confirmed composed ancestry, complete auth classification, private shadow siblings and symmetric tag checks. Critiques resolved: separate depth failures from auth counts, mark shadow auth hosts, retain the original openShadowHosts meaning, preserve the global budget with honest inconclusive outcomes, and treat cross-root descriptors as nonunique until proven. The all-four-source objective is unchanged.

IHG multiroom evidence checkpoint: newer public website source supersedes early no-handler observations. The Select component advances client state for the first room, but final multiroom selection calls the shopping cart create/update service before payment navigation; reservation/hold semantics remain unknown. The same source defines a separate availability multiRooms POST/GET client and aggregate totals mapper, but no caller, request builder, identifier provenance or live aggregate response is yet established. These are investigation leads, not permission to synthesize totals or assert read-only semantics. Keep the normal multiroom guard and the original all-four/multiroom goal.

Entry r3.1 implementation checkpoint:64 focused serialized-page, flow/protocol and tab tests passed, with no skips; typecheck passed. Parent inspected the implementation and Claude reviewed the exact source/test diff against r3.1, finding no blocking issue. Nonblocking limits include bounded repeated context classification, no shadow descent during label text collection, and unclassified traversal failures. These are unchanged evidence limits, not price claims. The combined Hilton-r7.3/entry-r3.1 Hotels0.1.18 candidate builds and typechecks; live acceptance remains pending.

### IHG enhancement-route source follow-up

Further public literal imports from the captured find-hotels application trace
`select-enhance-stay` through its store and view service into the singular
`getRoomWithUpsellAndAdditionalOffers` method, using the first room entry after
upstream criteria transformation. That transformation was not independently traced.
They do not establish a caller or path-ID provenance for the separate multiRooms
availability methods. The enhancement data-fetch error handler can call the same
`redirectToPay` path that creates or updates carts for multiple room items. Thus
entering that route is not established as a passive quote observation. Keep the
existing multiroom guard; no enhancement navigation or cart action was performed.
Public modules inspected: `chunk-USYMN5P6.js`, `chunk-O4MNRUUK.js`, and
`chunk-5XH3VNAH.js` from find-hotels version14.148.0. This closes that particular
static lead; it is not evidence that the provider lacks multiroom pricing.

Entry r3.1 live checkpoint: one changed-entry read per provider through installed
Hotels0.1.18 completed. Marriott's fixed homepage remained entry-unrecognized,
with31 light-DOM elements and no native controls or scripts. Hyatt completed the
open-shadow inspection (842 elements,26 open shadow hosts,24 native controls,
7 visible) but returned no supported search controls; it retained15 directory
links and the same public Bellhop0.35.0 asset. Neither observation establishes
account state, a login cause, rates or provider refusal. The changed collector
therefore did not resolve the entry contract. Do not repeat the unchanged probes;
Marriott/Hyatt pricing and the four-provider comparison remain unfinished.


## 3.5-provider-entry-r3.2 — agreed implementation plan

Status: jointly aligned; implementation and live acceptance pending. This supersedes r3.1 collector selection only; all-four provider search remains the objective.

# Provider entry candidates r3.2

Objective: expose actionable public Hyatt control/entry descriptors for the next native date/location/occupancy search implementation. Existing search relevance heuristics discard public native controls, do not support semantic role widgets, and let early brand links consume the entire link cap. This is an intermediate contract-discovery step; it neither completes provider pricing nor justifies repeated unchanged probes.

Keep the existing fixed entry, one inactive owned tab, origin/document pinning, ISOLATED execution, 45-second overall deadline, eight-second same-tab settle, global 24,000 traversal budget, complete auth-first two-pass classification, composed visibility, secret/value/body/storage exclusions, and owned cleanup. No new URLs, site requests, frame contents, closed roots, page configuration bodies, credential actions or shared native app updates.

Every control gains relevance:'search'|'unknown'. Preserve existing native input/button/select candidates and all upstream private/auth/type/visibility exclusions, but retain eligible descriptors when only the positive search heuristic fails. Search candidates sort before unknowns with stable DOM-order ties inside the existing total40 cap. Correct standalone 'Find hotels' plural matching. Early settle completion requires at least one search-relevant control; unknown controls alone retain the full existing allowance. The latest unknown descriptors may be returned afterwards; they do not establish a usable search form.

Hyatt only may additionally export tag:'element' for a non-native element whose explicit role is exactly button, searchbox or combobox. Require type:null and that finite role in page and protocol; never call .form/.labels/custom component getters on generic elements. Exclude script/style/template/noscript/textarea/iframe/input/button/select from the generic branch. Use only safe aria-label/placeholder/title attributes for generic labels, with no subtree text fallback, aria-labelledby resolution or new shadow-label descent. Apply the same sensitive autocomplete and private/hidden/password/email type checks to role candidates before reading labels; mark their containing native form and immediate shadow host as private when applicable, using bounded ordinary DOM ancestry rather than custom .form. They share the total40 cap and auth-first classification. The nativeControls, visibleNativeControls and authExcludedControls counters remain native INPUT/BUTTON/SELECT-only; generic candidates never increment any of these counters. Generic candidates are disabled for light-DOM-only Marriott because untraversed component roots cannot establish the same privacy boundary.

Label lookup may continue past literally empty or whitespace-only metadata. A nonempty private/oversized/rejected attribute is terminal and must not permit a fallback around its rejection. Preserve existing native label/text behavior otherwise.

Examine all eligible links under the existing traversal budget, retaining at most15 ranked candidates. Explicit search/find-hotels labels and search/find/room/rate path tokens rank ahead of generic brand/destination directory links; stable ties and duplicate handling. Existing origin/path/privacy exclusions remain. Do not raise output caps.

The 23KiB evidence budget must not discard the whole read just because new candidates fill the arrays. After bounded ranking, remove lowest-priority complete records until it fits: directory links, scripts, unknown controls, search links, then search controls, each from the end of its stable category. No string truncation, partial fields or clamped layout counts. These arrays were already bounded samples; document that records may also be omitted for byte budget and that absence never proves a missing UI. Always finish the complete bounded tree classification before exporting any evidence. Traversal/structure failures still fail closed as today.

Bump the discovery action/result to v2 and the extension version; keep the global hotel v11 hello and capability array byte-identical. Require matching v2 discovery support before live use. Keep authentication/price behavior unchanged. Document tag:'element' and relevance as evidence, not unique executable selectors. Native action implementation must separately prove uniqueness, control readiness, query matching and provider/account invariants.

Verification: serialized page tests cover native unknown retention, role candidates and nested private/form/autocomplete boundaries without custom getters, Marriott generic exclusion, empty versus private label fallback, standalone plural search label, search/link ranking under caps and mixed byte pressure. Flow tests ensure unknown controls do not short-circuit settle and late refusal still wins. Protocol tests reject malformed relevance, generic types and roles. Run affected tests, typecheck and Hotels-only build; review actual diff with Claude. Activate only Hotels preserving selected connection/bindings and shared helper/worker hashes. Make one changed Hyatt entry read. Use actual candidates to implement the next fixed native form/opener contract. If none appears, close this collector revision as inconclusive and use an independently justified source/access path. Do not repeat Marriott's unchanged tiny-document observation.

Remaining risks: generic widgets may have no safe attribute label; custom component internals and aria-labelledby remain unread. Descriptors can be nonunique across roots. Website pricing/account contracts and all-four fresh consumer comparison remain required. There is no new acceptance definition or claim that website search controls actually exist in the observed document.

## Compatibility amendment (aligned before implementation)

The installed shared worker embeds strict HotelHost v11 for Hilton recovery and does not call discovery. Changing its exact hello would break recovery. Keep that hello unchanged and truthfully retain the v1 developer discovery collector/flow/validators; this legacy copy supports older checkout developers, not the worker itself. Retire it only in a future coordinated global protocol transition. New v2 host discovery first uses an authenticated, socket-bound sideband version probe with a fresh request ID, exact version 2, and a three-second deadline. Unknown old messages are ignored: confirmed in the installed extension router before implementation. Timeout, wrong version or malformed matching response returns update-required before any provider command; disconnect returns update-required during negotiation. Abort remains cancelled; concurrent work remains busy. Account, price and recovery never initiate this probe. Reset support on disconnect. Do not probe during a pending operation. No helper/worker rebuild.

Codex and Claude Code aligned on r3.2 plus this amendment. Claude required checking the old router and rejecting nonconforming responses; both are incorporated. Legacy retention is a deliberate compatibility/advertisement cost, not a need to change native recovery. Tests must cover old extension rejection before provider commands, old exact hello with account/recovery, new discovery negotiation, and legacy v1 requests. Actual diff review precedes deployment.

### r3.2 implementation verification

Implemented discovery v2 with the unchanged global v11 hello and retained v1 route. Generic FORM candidates classify themselves before any child or associated-control label reads. Public anchors may contribute both a role descriptor and an eligible link; private-control exits exclude both. A direct serialized v1 regression preserves the old descriptor shape and exclusions.

Validation: 81 host/bundled-worker compatibility tests and 55 collector/flow/protocol tests passed, zero skips/failures. `npm run check`, `npm run build:hotel-browser-extension`, and `git diff --check` passed. Claude Code reviewed the actual base-to-change diff and final FORM/anchor/legacy-test delta with no blocking findings. Its apparent unbound test variable was a noncontiguous review-excerpt artifact; the complete test file and 55-test run confirm valid scope. Bounded traversal cost and depth-limit failures remain documented constraints. No live acceptance is inferred. Hotels 0.1.19 activation and the single changed Hyatt entry read are next; the shared native apps must remain unchanged.


### r3.2 live outcome — inconclusive

Hotels 0.1.19 was activated with the selected connection, bindings and shared native helper/worker unchanged. The single changed Hyatt root read completed and acknowledged owned-tab cleanup. It returned five unknown controls, no search controls, directory links and the already-known Bellhop asset. No actionable reservation control or new search asset was established. Close this collector revision as inconclusive; do not change filters/counters or repeat the root read. A current fresh ordinary IHG consumer also stopped at credential access denied, without prices. Earlier IHG successes remain historical; current IHG/Hilton automatic credential access and all-four acceptance remain unresolved.

## 3.5-provider-entry-r3.3 — agreed plan/spec

Status: Codex and Claude Code explicitly aligned before implementation. Scope is one independently documented Hyatt reservations entry, not another collector expansion. All-four hotel search remains the objective.

Evidence: Hyatt's indexed [reservations entry](https://www.hyatt.com/en-US/home?searchLang=en) describes destination, dates/guests, rooms, points and Find Hotels controls. An independent indexed loyalty page also describes those controls; neither proves their current DOM rendering. Use the originally indexed reservations URL exactly, allowing the existing same-origin document guards to handle ordinary redirects. No claim that a redirect target reproduces the indexed form.

Design: change only the fixed v2 Hyatt entry to `https://www.hyatt.com/en-US/home?searchLang=en`. Keep the r3.2 serialized collector byte-identical. Keep one inactive owned tab, the existing readiness/deadline/origin/document/privacy rules and cleanup. Legacy v1 flow passes an internal legacy-entry flag to use its frozen root map; no caller-supplied URL is added. Hilton account, recovery and prices remain unchanged. Negotiate discovery implementation revision 3 exactly (v2 action/result schema stays v2), so extension 0.1.19 cannot silently run the old root entry. Preserve global v11 hello/capabilities and shared native apps. Package Hotels 0.1.20.

Alternatives: changing labels, counts, shadow traversal or repeatedly enumerating entry URLs repeats the inconclusive collector path. Direct endpoints and request contracts lack evidence. Existing root/asset refusals do not justify altered headers or bypasses. Native booking actions, account verification and pricing require their own evidenced contracts.

Sequence and verification: implement fixed entry, legacy routing and revision negotiation; add regression coverage for exact new/legacy navigation and stale revision-2 rejection before a tab opens. Run host/worker compatibility and discovery/tab tests, `npm run check`, `npm run build:hotel-browser-extension`, and `git diff --check`; obtain Claude actual-diff review. Guarded Hotels-only activation must preserve native/connection hashes. Make one read of this documented entry. Actionable controls or a new safe same-origin search asset may justify the next separately planned contract. Metadata alone is not search/account/price acceptance. On no actionable evidence, close as inconclusive: another entry URL also counts as a collector variant and needs a genuinely different evidence source, not repeated address enumeration.

Critiques resolved: Claude's initial claim that authExcludedControls distinguishes loyalty taint from absence was withdrawn. Those counters cannot prove either; generic candidates and several excluded structures are outside their scope. Exact negotiated implementation revision addresses stale bundles while preserving the old worker's strict v11 handshake. Both providers align on this revision and stopping boundary. Risks remain unavailable/different page content, misleading indexed metadata, and unfinished account/price contracts. Recovery is restoring the prior Hotels extension only; no shared native rebuild is part of this change.


### r3.3 verification and live outcome — inconclusive

Implemented the entry/legacy routing and exact revision-3 handshake. All 160 affected host, bundled-worker, tab, collector and discovery tests passed with zero failures/skips. Typecheck, Hotels build and diff checks passed. Claude Code reviewed the actual diff and found no blockers; future cross-origin legacy routing and co-locating revision/map assertions were nonblocking maintenance notes, not current defects. The serialized collector is unchanged.

Hotels 0.1.20 activated with protected native apps, connection, binding and configuration hashes unchanged. Its owned reload tab closed, and the one new Hyatt read completed with owned cleanup. It returned the same five unknown controls, directory links and known Bellhop asset as r3.2, without a usable search control or new search asset. This entry avenue is therefore inconclusive and closed; no additional URL variants or collector changes are justified by this result. No account or price acceptance is claimed. The current browser UI connector exposes only an empty in-app browser, not the ordinary Chrome profile, so it cannot independently inspect that saved session without a different connection. No new browser/profile was launched.


## 3.5-resource-evidence-r3.4 — agreed plan/spec

Status: Codex and Claude explicitly aligned before implementation; Codex accepts the supplementary-source degradation correction below. The all-four search/account/price objective is unchanged.

Objective and evidence: prior DOM entry reads found one public Hyatt JavaScript entry but no search controls. DOM script elements do not enumerate every dynamically imported resource. The standard [Resource Timing API](https://developer.mozilla.org/en-US/docs/Web/API/Performance/getEntriesByType) is a different passive evidence source, not another control filter, layout count or entry-URL variant. Dynamic imports, query-bearing assets, cross-origin code and unrelated components remain competing explanations; none is assumed established. Marriott already had both search and homepage reads, so another entry variant there is also rejected.

Chosen scope: Hyatt only, unchanged r3.3 reservations entry and existing owned-tab/document/privacy/readiness flow. Once per normal bounded page inspection, read `performance.getEntriesByType('resource')`, maximum2048 entries. Read each resource's name only and pass it through the unchanged `publicUrl(name,true)` filter: same origin, bounded static .js path, no query/fragment, account paths or JWT-like values. Add deduplicated accepted URLs after DOM scripts under the existing combined24 cap and23KiB evidence budget. No timing, size, status, initiator, body, cookies, storage, frames, observer or fetch. An oversized/failed resource enumeration contributes nothing; retain valid DOM evidence and discard partial supplemental results. The resource timeline is optional supplementary evidence, unlike the complete auth-first DOM privacy pass. Legacy v1 and Marriott never read it. No new schema/validator field or general execution interface. Negotiate implementation revision4 and Hotels0.1.21, retaining v2 action/result and strict globalhello11/shared native apps.

Verification/sequence: tests cover safe additions absent from DOM, duplicate/order/cap behavior, hostile/credential-bearing URL rejection, no other resource property reads, API failure/oversize degradation without partial results, unchanged Marriott/v1, byte-budget retention and stale revision3 rejection. Run affected page/protocol/flow/host/bundled-worker tests, typecheck, Hotels build and diff checks; Claude actual-diff review before guarded Hotels-only activation. Make one changed ordinary developer entry call and require owned cleanup. New safe asset URLs can ground a separately reviewed static-code investigation. If none appears, close this asset avenue without more URL/filter/timing variations. A missing resource result proves neither asset absence nor successful enumeration: the buffer can omit/clear entries, cap/byte limits omit records, and ISOLATED-world coverage is unverified until observed.

Alternatives and critique resolution: the initially proposed Bellhop-only prefix would hide other potentially relevant code; reuse the existing public-static URL filter instead. Do not weaken query/privacy rules or strip query strings to invent cache keys. Claude initially suggested a Marriott entry variant from incomplete history; it withdrew that suggestion after the prior two routes were supplied. Codex accepted preserving DOM evidence when supplementary enumeration fails. Cache-only file reads, availability and ISOLATED-cache semantics remain unimplemented/unverified; the prior403 asset request is terminal. No new requests or native helper rebuild. Risks: no useful resources, unavailable cache, incidental unrelated components; none permits claiming account/search/price completion. Recovery restores only the prior Hotels extension. Fresh ordinary consumer prices for all four sources remain required.


### r3.4 implementation and live evidence

Implemented Hyatt-only resource-name supplementation and exact revision4 negotiation. The affected run covered142 tests with one initially under-sized byte-pressure fixture failing; after correcting that fixture, all38 page tests passed, while the other104 affected tests had passed unchanged. Typecheck, build and diff checks passed. Claude's actual-diff review found no blockers; the documentation cross-reference was corrected. Iteration after reaching the URL cap retains the deliberate complete-supplement-or-discard policy.

Hotels0.1.21 activated with protected connection/binding/configuration and shared native hashes unchanged. The single changed Hyatt read completed and acknowledged owned cleanup. It returned the known Bellhop entry plus four newly observed same-origin modules under `/hds/static/elements/0.35.0/bellhop/`: `p-ea042b0b.js`, `p-1ba9bbbd.js`, `p-d1242ae7.js`, and `p-b62a8650.js`. This proves the supplementary source yielded new static-code candidates on this read; it does not prove cache availability or relevance to hotel search. Six controls remained unknown (the additional one was Close), and no actionable search/account/price contract was obtained. A separately reviewed cache-only investigation of the four new modules is the next candidate; the previously denied entry file is excluded. Do not repeat Resource Timing or entry variants.

A bounded independent first-party Marriott documentation/code investigation found only a documented user workflow, an empty public developer API listing and historical availability URL parameters. None establishes a current native search/account/price contract; no availability request was replayed. That public-source avenue is inconclusive. Current normal-browser form visibility needs independent confirmation before another Marriott action.

## 3.5-hyatt-cache-r3.5 — agreed exploration plan/spec

Status: Codex and Claude Code explicitly aligned before implementation. This is a fixed development investigation of four newly observed static modules, not a new supported hotel accessor or ordinary search acceptance.

Objective: determine whether the four r3.4 modules expose a concrete native UI/search contract. Filenames suggest components but cannot establish relevance or irrelevance. The bounded resource list is not a census of page code. No further entry URLs, collector filters, counters or browser launch variants are part of this change.

Transport evidence: the currently running Chrome was independently identified as152.0.7977.77 from its mapped framework, distinct from the updated on-disk bundle. At [Chromium commit529d9a34](https://chromium.googlesource.com/chromium/src/+/529d9a34b491745086b59458f58a5aae8292adaa/third_party/blink/renderer/core/fetch/fetch_manager.cc#1175), native isolated-world Fetch sets skip-service-worker before dispatch. The [frame loader](https://chromium.googlesource.com/chromium/src/+/529d9a34b491745086b59458f58a5aae8292adaa/content/renderer/service_worker/service_worker_network_provider_for_frame.cc#131) rejects that service-worker path before controller lookup. [Cache-mode conversion](https://chromium.googlesource.com/chromium/src/+/529d9a34b491745086b59458f58a5aae8292adaa/third_party/blink/renderer/platform/exported/web_url_request.cc#440) sets ONLY_FROM_CACHE and SKIP_CACHE_VALIDATION; the [HTTP transaction](https://chromium.googlesource.com/chromium/src/+/529d9a34b491745086b59458f58a5aae8292adaa/net/http/http_network_transaction.cc#408) rejects a miss before network setup. Native ISOLATED execution and the exact literal URL/document-origin checks are required: extension privileges can affect access eligibility, so `mode:same-origin` alone is not an allowlist. This evidence covers only these Fetch/SW transport paths; normal entry navigation/page resources and unrelated browser activity still use the network. Reassess source evidence before running on another Chrome version. A sampled controller or zero/absent transferSize is not the preventive control.

Scope/design: a separate `dev-read-hyatt-static-cache-v1` action/result, source Hyatt and explicit profile only, with no caller URL/tab/script/selector/credential input. Compile the four exact HTTPS URLs under `/hds/static/elements/0.35.0/bellhop/`: p-ea042b0b.js, p-1ba9bbbd.js, p-d1242ae7.js and p-b62a8650.js. Exclude the previously denied bellhop.esm.js entry. Use one owned inactive page at the existing fixed Hyatt entry, existing connection/profile locking, readiness/refusal inspection and origin/document pinning. Only native ISOLATED Fetch with `cache:only-if-cached`, `mode:same-origin`, `credentials:omit`, `redirect:error`; no headers/body overrides, retries or network fallback. One sequential attempt per literal URL,8s each, streaming1MiB/file and4MiB total. Reject non200, wrong final URL, redirects, non-JavaScript MIME, private/no-store, invalidUTF8 and overflow. Cached reads may be unavailable because of cache partition/access/body retention; absence here does not prove an uncached asset. No code evaluation/import, account state, cookies, storage or credential-response reads.

Results/cleanup: strict separate result schema, finite per-file outcome, fixed ordered URLs, bounded canonical base64 and byte counts. Compute SHA256 host-side and write successful public .js files plus outcome/provenance metadata only to new owner-only diagnostic paths; stdout reports counts/path, not source. Discard bodies on navigation, refusal, cancellation, timeout or failed cleanup. The host's new6MiB frame cap supports4MiB raw base64; enforce the prior frame ceiling for every non-static result before normal dispatch. Existing result validators/limits remain intact. Exact developer implementation revision5, Hotels0.1.22; global hello11/capabilities and shared native apps remain unchanged. Ordinary hotel commands never invoke this investigation.

Sequence/verification: implement fixed protocol/page/flow and minimal host/router/script integration; serialize the real page function in regression tests, exercise cache options/hit/miss/MIME/status/URL/UTF8/stream bound/timeout and request/result rejection. Verify same-document isolated injection, refusal, cancellation, owned cleanup, oversized unrelated frames and stale revision4 in flow/loopback/bundled-worker tests without launching Chrome. Run typecheck, Hotels build and affected tests. Claude reviews the actual diff. Protect shared helper/worker/connection/binding/config hashes during one Hotels-only activation, verify actual running Chrome version, then perform one fixed developer invocation. Inspect returned public source for a specific UI/request contract. No useful code or an unavailable cache closes this retrieval mechanism without variations. Successful static retrieval does not satisfy the fresh ordinary-consumer hotel-price requirement.

Critique resolution/risks: Claude withdrew timing-postcheck, resource-census and filename-based no-contract claims after Codex challenged them. Both accept the version-specific preventive source chain and narrow per-fetch guarantee. Codex accepts early preservation of the old frame ceiling for all unrelated message kinds. Cache availability/relevance remain unknown. Restore only the previous Hotels extension if necessary; never rebuild or replace native credential apps. Full four-source search, recovery and comparison acceptance remain outstanding.

r3.5 review clarification before corrective edits: Claude found the implementation had accidentally required the originally requested URL after navigation, unlike existing discovery's same-origin redirect tolerance. Codex accepts its proposed correction: navigation still uses the single fixed entry, but the reader pins the settled HTTPS www.hyatt.com document and its URL before/after and during reading. It does not require the initial path/query to survive a normal same-origin redirect and never exports the settled URL. The four asset URLs, per-fetch origin equality, ISOLATED world and all refusal/cache/body/cleanup constraints stay exact. The historical indexed redirect is not claimed as a fresh runtime observation. This repairs an implementation constraint that could reject the intended entry; it does not add another navigation target or retrieval attempt. Tests must admit a settled same-origin URL and reject changes after pinning.

r3.5 verification checkpoint: initial flow/host/bundled-worker run passed99 tests; after the redirect correction the final7 flow tests passed, adding one case. The wrapper/connection suite passed35 and the final serialized-page/protocol suite passed19, all without failures/skips. Final typecheck, Hotels build and diff checks passed. Claude reviewed the actual implementation, found the redirect mismatch, then reviewed the affected correction and cleared it with no remaining blockers. Nonblocking notes remain:6MiB pre-dispatch JSON parsing, reuse of the developer discovery negotiation, intentionally accepted public no-cache entries, and whole-operation discard on a file timeout. Native apps and device state have not been changed by these tests. Live static retrieval remains pending and cannot count as hotel-price acceptance.

### r3.5 live result — retrieval passed; search-contract investigation inconclusive

Hotels0.1.22 was activated with all protected connection, binding, configuration and shared native hashes unchanged; the owned reload tab had already closed. A fresh subagent, given the documented developer task without implementation hints, ran the documented static-cache command exactly once. It exited0 with `ready`, four cached public modules and acknowledged owned-tab cleanup. No credential operation, permission change, alternate browser, extra provider request or script execution followed. This is live acceptance of the bounded developer retrieval path only.

The returned modules were63,16046,453 and3119 bytes in the fixed URL order. Independent inspection found a global initialization hook, generic Stencil/Bellhop runtime, asset-path configuration and brand/theme data. The runtime accepts external component metadata, registers element names supplied through that metadata and constructs a dynamic `.entry.js` import from a supplied bundle ID. These four files contain no concrete search-element registration/attributes/events or native hotel-search request contract. No missing bundle ID or endpoint was invented. The result does not establish what other scripts or controls exist on the page.

The four-file investigation is now closed as inconclusive for hotel search; do not expand it with URL, cache-mode, world or collector variants. A comparison with the normal Hyatt/Marriott booking forms in the connected Chrome profile is the pending independent input. Hyatt/Marriott account verification and dated price retrieval, current IHG/Hilton credential recovery, multiroom/payment coverage and a fresh four-source comparison remain unmet. Keychain reauthorization must not be repeated simply because the prior Always Allow did not persist.


## 3.6-hyatt-frame-evidence-r2 — agreed plan/spec

Status: Codex and Claude Code explicitly aligned before implementation. This advances investigation toward the unchanged four-provider hotel-search goal; frame metadata is not account, price or end-to-end acceptance.

New evidence: the user confirmed Marriott and Hyatt destination/date fields work manually, with and without login. One unchanged developer call per provider followed. Marriott now exposes Destination, date-picker, Find Hotels, Next markers and public script references. Its first anonymous observed build-manifest request returned403, so that source-reading avenue stopped; native form interaction is the next Marriott candidate. Hyatt still exposes no search controls, but reports844 elements,28 open-shadow hosts and6 iframe elements. The current traversal deliberately stops at iframe boundaries. This supports inspecting embedding declarations; it does not prove those frames contain the booking form. No more human form comparison is a prerequisite.

Design and scope: Hyatt-only optional `publicFrames` in the existing discovery evidence, capped at8 exact `{kind,path,id,title,visible}` entries. `kind` is `hyatt-src`, `srcdoc` or `blank`. For `hyatt-src`, resolve the declared src against the document; require HTTPS www.hyatt.com, no userinfo, bounded literal public path, and existing private/account plus checkout/receipt/payment exclusions. Return only pathname, never query/fragment/full URL. Detect srcdoc using presence only, never its body; absent/empty/about:blank src is blank. Both have null path and make no loaded-origin claim. The name hyatt-src follows Claude's accepted naming refinement to avoid claiming the loaded frame remains same-origin. Omit other declared origins while preserving unchanged aggregate layout.frames. Exclude private context before reading src/id/title. IDs/titles are nullable after existing bounded private/account checks. Visibility refers to the iframe element, not its content.

No contents, child-frame scripts, cookies/storage, accounts, control values, requests, clicks or arbitrary URL/script inputs are added. Existing controls, scripts, visibility/ancestor exclusions, search readiness, navigation and owned cleanup stay unchanged. Source attributes can be stale, scripted or sandboxed; metadata never authorizes content traversal. Frame descriptors are supplemental: existing ready/entry-unrecognized classification stays unchanged; layout-bearing entry-unrecognized may carry publicFrames. Drop whole supplemental entries as needed for the existing evidence byte bound.

Implementation: update serialized page and strict validator, negotiate developer revision6, package Hotels0.1.23, retain globalhello11 and shared native credential apps. Update developer documentation. Tests cover public declared paths, null-path kinds, privacy/order, malicious kinds/paths/fields/caps, no srcdoc/contentDocument/contentWindow or value reads, Marriott/legacy unchanged, byte bounds and rejection of revision5 before opening a tab. Run focused discovery/host/bundled-worker suites, typecheck and Hotels build; Claude reviews actual diff. Activate Hotels only with native/connection/binding/configuration hash guards; use one fresh documented developer read for live evidence and cleanup.

Acceptance and recovery: identify an actual public booking embedding declaration or report inconclusive; no search/frame-content claim based on a pathname. A subsequent traversal/action requires an evidenced scoped design. Restore the prior Hotels bundle if needed; no native helper/worker rebuild. Full ordinary dated prices, account verification/recovery, occupancy/payment coverage and fresh cross-provider comparison remain mandatory.

Alternatives and critique resolution: do not weaken hidden/footer/account filters based on an unproven hypothesis. Claude withdrew claims of reproduced defects and of URL parameter names alone establishing a request contract. The user-tested tabs were closed, so reading stale IDs would be invalid. General tab adoption and speculative frame execution are unnecessary for this bounded step. Risks: frames may be unrelated, cross-origin or blank; omissions and aggregate counts never prove absence of the working UI. The exact content boundary remains unresolved until evidence is obtained.

Implementation clarification for r2: preserve hidden-element exclusion for frame declarations. Only visible iframe elements are emitted (`visible:true`, required by the validator); aggregate counts still include hidden frames. Resolve relative declarations against document.baseURI before the exact Hyatt-origin check. Existing context classification necessarily reads bounded metadata including id; the promise concerns later src/title/exported-id reads after context and visibility pass, not absence of those existing classification reads. This narrows emitted evidence without allowing new actions or private data.


r3.6 frame verification: 66 collector/flow/protocol tests and94 host/bundled-worker compatibility tests passed with zero failures/skips; typecheck, Hotels build and diff check passed. Claude reviewed the actual diff with no blocking findings. The duplicated privacy expression remains intentional because the page function is serialized without module closure; sharing a module constant would break isolated injection. The stale developer-reference link was corrected. Native helper/worker and global hello11 remain unchanged. Live installation and the single changed developer read follow; these checks do not establish hotel pricing.

## 3.6-marriott-form-r3 — agreed plan/spec

Status: Codex and Claude Code explicitly aligned before implementation. Objective: turn the newly observed working Marriott public Destination input into an evidenced native search interaction, leading to the existing required dated/occupancy/payment price adapter. This bootstrap is not a price quote, account check or ordinary hotel E2E acceptance.

Evidence and scope: current Marriott discovery exposed input type=text/name=input-text-Destination/label=Destination/role=textbox, a date-picker input and a Find Hotels button. The user confirmed manual searches work with and without login. The first observed public script fetch returned403 and was stopped; no more asset-fetch variations. Implement a fixed destination-only developer action. Calendar and later search submission remain separate evidenced steps, not ruled out by missing destination ARIA.

Interface: HOTEL_DEV_OBSERVATION=1 node --import tsx scripts/hotel-observation/marriott-destination.mts --source marriott --profile PROFILE --connection-source hilton --connection-profile INSTALLED_PROFILE --destination Miami. Only these five explicit data flags; bounded nonempty destination (1..120 characters, no control characters, credentials, email/token/account-looking data). Fixed action dev-observe-marriott-destination-v1 and result kind hotel-marriott-destination-v1. Request contains exactly source/profile/action/destination; result contains source/profile/context=unverified-browser/observedAt/outcome/phase/evidence. Evidence contains relationship descriptors (owner input|combobox, attribute aria-controls|aria-owns|aria-activedescendant|list and bounded safe ID references) and at most12 safe public option ID/label pairs. Export no full URLs, HTML, values, account state or secrets. Strict validator, bounded arrays and24KiB message/evidence budget. Save sanitized diagnostic JSON in the existing owner-only temporary directory; stdout is concise and explicitly says this is not a quote.

Browser sequence: reuse the authenticated local Hotels connection and selected connection-profile lock, optional Marriott permission, unchanged global hello11 and shared native helper/worker. Use a separate exact operation-specific version1 negotiation with fresh authenticated socket-bound ID; reject absent/malformed/stale support before opening any provider tab, and preserve normal busy/cancel/disconnect rules. Never implicitly install, launch, authorize or request credentials. One owned inactive page at the existing fixed Marriott homepage. Ordinary same-origin initial redirects allowed; pin the settled HTTPS www.marriott.com document/URL before interaction and throughout reads. Existing refusal detection takes precedence. Locate exactly one visible enabled native text input with the observed name, outside private/auth/footer contexts. Use native HTMLInputElement.prototype value setter once with the caller destination, one DOM focus without tab/OS activation, and input/change events once. Never read pre-existing input values, React internals or hidden state.

Public relationship resolution: inspect the input's explicit aria-controls/aria-owns/aria-activedescendant/list attributes, and optionally the nearest ordinary role=combobox ancestor containing this input within at most8 ancestors, with no private context or password/email/sensitive controls. All attribute references must be bounded exact same-document IDs, unambiguous and resolve to at most one eligible catalog. For aria-controls/aria-owns require role=listbox; for list require datalist; for aria-activedescendant require role=option and a bounded nearest role=listbox parent. Do not scan arbitrary nearby content. The linked container independently passes full auth/private/footer checks. Exclude recent/history/saved/recently-viewed containers/options; no content values, IDs or labels from excluded contexts. Bounded traversal and bounded label text, standard DOM only, no custom component accessors. No suggestions are selected and no form submitted in this bootstrap.

Timing/outcomes: after one fill, poll at a bounded interval for at most10s until the linked catalog has visible safe public options; initial relationship resolution can precede async population and must not end polling. Refusal or navigation cancels immediately. At the deadline report no-catalog if an eligible relationship resolved but yielded no public options; unsupported-relationship if none resolved or the relationship is ambiguous/unsupported. Preserve distinct existing permission/connection/site-change/refusal/timeout/cancel/cleanup failures. No repeated fills, retries, fallback requests or extra pages. Keep a bounded overall operation deadline. Always close only the owned tab; discard evidence if cleanup fails.

Verification: tests exercise the real serialized page function against DOM fixtures, not mirrored implementation doubles. Cover real input/change listeners, async empty-to-populated catalogs, input and parent-combobox relationships, missing/ambiguous/duplicate IDs, private/footer/history exclusions, changed navigation/document, refusal precedence, no-catalog versus unsupported outcomes, caps and malformed requests/results, one fill, no clicks/submission, cleanup and stale/missing negotiation before tabs. Keep globalhello11 and native worker compatibility tests. Run npm run check, affected node --import tsx --test suites, npm run build:hotel-browser-extension and git diff --check. Claude reviews actual changes before activation. Install Hotels-only with protected native/connection/binding/config guards. One fresh subagent uses the documented command for Miami, with no implementation hints. Actual native catalog evidence supports the next native selection/calendar step; unsupported output closes this exact probe without parameter/URL guesses.

Decisions/risks/recovery: Claude accepted the already-authorized native form interaction and bounded parent-combobox relationship; Codex accepted destination-only scope and explicit relationship anchoring. Claude corrected its first-resolution sampling proposal after Codex identified async empty listboxes; both align on the10s public-option allowance. Public catalogs may lack supported semantics or contain only omitted history; this is a finite unresolved contract, not proof search is impossible. Restore only the prior Hotels extension if needed. No new native credential app or trust changes. Full selected-account verification, native dated price retrieval, all occupancy/payment modes and fresh four-provider ordinary comparison remain outstanding.


Local permission correction (revision3.6-local-access-r1): the fresh Hyatt consumer's default sandbox rejected writes to device profile directories before provider work, but the wrapper reported generic BROWSER_ERROR with advice to check Chrome. Preserve existing HotelError/host/bridge classifications; map raw OS EPERM/EACCES in the hotel connection wrapper to HOTEL_LOCAL_ACCESS_DENIED with actionable local command permission/terminal guidance and no raw path or secret. Do not conflate it with provider or Keychain access denial, or automatically broaden permissions. Verify that a denied Sessions operation exits before host creation and preserves other known errors. The same documented live command through normal scoped approval is the acceptance retry. This corrects failure reporting; no browser/credential behavior is added.


### r3.6 frame live outcome and entry parity plan (3.6-hyatt-entry-parity-r1)

Frame read completed through a fresh consumer using the documented command with normal local command approval: ready/completed,840 elements,26 open-shadow hosts,24 native controls,7 visible,1 auth-excluded and6 frames; publicFrames absent. The initial default-sandbox call returned a misleading BROWSER_ERROR before provider access; the local error correction above addresses that usability failure. No eligible embedding declaration was found, so frame contents are not an evidenced next step. This is an inconclusive discovery outcome, not hotel-price acceptance.

Concrete parity mismatch: the manual page opener navigated to https://www.hyatt.com/, which the user reports working, while v2 discovery currently navigates to /en-US/home?searchLang=en. Codex and Claude explicitly align on changing only the current fixed v2 Hyatt entry to the exact tested homepage, keeping the current collector, visibility/privacy/refusal rules, background behavior and owned cleanup. Increment developer revision to7 in the combined Hotels0.1.24 release; globalhello11 and shared native apps stay unchanged. Update literal-entry and version-negotiation tests and developer docs; run affected suites/check/build and actual Claude diff review, then one changed fresh consumer read. No further URL variants if no controls appear. No new visibility field or frame traversal.

Rationale/limits: frozen legacy v1 root observations used a different collector. Similar aggregate counts do not prove the same document, and a later changed result cannot isolate URL causality from time/site/session variation. Claude's suggestion that counters answer document identity and success proves causality is not accepted. Active-versus-background rendering and collector omissions remain unproven hypotheses if parity still fails. This correction is needed to compare against the user's report, not a claim that it will resolve the missing native booking UI. All four ordinary hotel searches remain required.


### r3.6 combined verification and live outcome

Hotels0.1.24 passed298 combined regressions,56 final validation/wrapper/CLI tests and10 production-built serialized DOM tests, with zero failures/skips. Typecheck, Hotels build and diff checks passed. Claude reviewed the actual changes, requested correcting a fixture that injected a serialization helper, and cleared the corrected built-function tests with no remaining blockers. These reviews cover the described uncommitted implementation; no PR review is claimed.

The Hotels-only install/activation preserved shared native helper/worker bytes and saved connection/account/configuration hashes. A fresh subagent used only the documented developer commands. The first sandboxed Marriott invocation exited before provider access with the new actionable HOTEL_LOCAL_ACCESS_DENIED. Its approved normal invocation returned site-changed at destination with no evidence; no destination options were retrieved. One Hyatt invocation at the exact manually tested root returned general metadata, five unknown controls, six frames and no publicFrames. No destination/date controls or prices were established. Both operations finished without a cleanup-failed result; Hyatt ready/completed acknowledges documented cleanup. No credential operation followed.

The user-confirmed working manual forms remain valid evidence. These tool failures do not establish a provider refusal or require another login. Code comparison reproduced a Marriott classification mismatch: a public search input under a numeric ancestor ID or Marriott Bonvoy class is discoverable by the passive collector but rejected before filling by the destination action. This is a deterministic implementation discrepancy, not a proven cause of the live failure. Exact failure diagnostics and a coherent Hyatt booking-entry diagnosis are under discussion; all four-source price-search acceptance requirements remain unchanged and unmet.


## 3.7-native-booking-diagnosis-r2 — agreed plan/spec

Objective: advance native Marriott/Hyatt search after the user confirmed both manual forms work and fresh normal developer calls failed to expose usable booking controls. All four-source dated prices, occupancy/payment coverage, selected-account recovery and fresh consumer comparison requirements remain unchanged. This correction is not price acceptance.

Evidence:0.1.24 Marriott returned site-changed/destination/null. The same compiled page functions reproduce a concrete classifier discrepancy: passive discovery sees Destination under a numeric component ID and Marriott Bonvoy CSS class; the destination action rejects it before filling. Hyatt root inspection yields five generic controls, six frames and no publicFrames. Neither establishes refusal or need for login.

Marriott: distinguish internal context-semantic tests from exported-string privacy checks, correcting numeric ancestor IDs and brand-only Bonvoy/worldofhyatt taint across context metadata while preserving real account/auth/footer/history/saved/form exclusions. Oversized CSS class strings skip the optional class heuristic instead of becoming private context; explicit account markers in other metadata and native sensitive/form checks remain. Brand names remain in exported-string redaction. Retain strict export validation and no pre-existing value reads. Add finite diagnostic stage/reason to the existing action/result for document guards, input readiness, fill/events, catalog, final pin/validation failures. No raw exception, metadata, values or URLs. Preserve full document+href pin, one fill,45s deadline and owned cleanup. Operation negotiation increments to2 before provider access; no new command.

Hyatt: one optional bounded diagnostics object in current entry evidence. Control omission counts distinguish hidden/private-type/auth-context/label-excluded. At most32 visible public custom-host tag names, openShadow boolean and native/generic descendant counts, obtained through the existing bounded ordinary/open-shadow walk. Exported tag names independently pass bounded clean/account redaction even after public context passes. No custom properties, attributes, values or text. At most8 frame diagnostics with finite reasons hidden/private-context/foreign-origin/path-rejected/public; hidden/private frames have no origin; other permitted declarations may expose only validated HTTPS origin, never path/query/fragment/content. Existing publicFrames remains unchanged. Fixed entry, existing exclusions, no new navigation/actions/credentials,23KiB evidence bound remain. Version8,Hotels0.1.25; globalhello11/shared native unchanged.

Sequence: persist agreed spec; separate writer assignments for Marriott and Hyatt collector/protocol/tests; root compatibility/version/docs integration; check/build and focused production-serialized DOM/protocol/flow/host/wrapper regressions; actual Claude diff review; guarded Hotels-only activation preserving installed native and all account/connection/config hashes; fresh consumer makes one documented call per provider with local permissions. Record exact results and cleanup. Use results for an evidenced native-search step; inconclusive diagnostics are not acceptance or authority for speculative URLs/endpoints.

Risks/recovery: live hydration or URL changes may independently cause Marriott failure; frames may be unrelated; custom hosts may expose no usable interface. Returned metadata doesn't authorize private/frame-body access. Restore only prior Hotels bundle if needed. No Keychain repair/re-enrollment or native rebuild.

Status/alignment: Claude explicitly aligned on r3.7-revision2 subject to brand-only context exclusion applying beyond CSS classes, skipping oversized optional class heuristics, independent tag-name redaction and comments distinguishing context tests from strict export validators. Codex accepts those refinements and aligns on this same revision before implementation. Context semantics and output redaction are different purposes; validator privacy expressions must not be weakened merely to match context checks. Claude withdrew an inaccurate origin-only discovery description: discovery pins each individual read but can re-pin a settled document between polls, while destination pins once for the operation. The reproduced classifier flaw is not yet the live root cause. Local session IDs/raw outputs remain outside Git.


r3.7 verification:76 Hyatt collector/protocol/flow tests,28 Marriott production-serialized DOM/protocol/flow/CLI tests,114 host/bundled-worker compatibility tests and one focused wrapper diagnostic test passed with no failures/skips. Typecheck, Hotels build and diff checks passed. Claude reviewed the actual correction and returned no blockers. Remaining nonblocking observations concern conservative metadata/depth bounds and coarse diagnostic categories; they do not establish the live cause. The review covers this frozen implementation, not a future PR or full price acceptance.

Hotels0.1.25 was installed and activated with protected shared helper/worker, account, connection and configuration hashes unchanged. Its owned update tab self-closed. A fresh documented developer consumer is testing each provider once; live result pending. No credentials or authorization were requested during this correction.


r3.7 live result: a fresh consumer ran exactly one documented Marriott destination invocation, then one Hyatt entry invocation. Marriott exited1 with site-changed/destination and diagnostic catalog-read/input-detached. It reached the single fill/event sequence, then the original input was disconnected in the still-pinned document; no replacement or accepted destination is established by that result. No options were returned. A read-only replacement-field lifecycle correction is the next evidenced candidate, under joint discussion. Do not refill or retry the failed request automatically.

Hyatt exited0 ready/completed but still exposed only five unknown controls. Diagnostics recorded13 hidden,7 private-type,1 context-excluded and1 label-excluded control; all six frames were hidden. The visible public custom-host sample contained next-route-announcer with no controls and hy-chat with one native control. No public booking-frame declaration was found; frame-origin inspection is closed. Inactive rendering, UI state and missing route/control recognition remain hypotheses. No new URL/launcher or credential attempt followed. Owned cleanup returned without failure, with Hyatt completion acknowledging its contract; neither call established booking or price acceptance.

## 3.8-marriott-remount-r2 — agreed plan/spec

Status: Codex and Claude explicitly aligned before implementation, including a fresh scan after any focus-time replacement and the no-refocus interpretation limit. This is a lifecycle correction toward the unchanged four-provider goal. The original input was disconnected by catalog inspection in the025 live call; its exact detachment time and accepted query are unknown. Focus itself can synchronously replace it before the current setter call. This is a code-supported candidate, not a proven live cause or relative likelihood claim.

Behavior: preserve one DOM focus and one native setter on a connected eligible input. If focus detaches the first input, freshly scan the same pinned document and reacquire exactly one public, visible, enabled native text input with the observed Destination name before the first setter. Use the original eight-second readiness deadline without resetting it or focusing again. Fresh scans reset all IDs/context/visibility caches. Preserve the single input/change event pair on the filled element; never redirect events to a replacement. A detached node can still receive direct listeners, so no change-undelivered claim is permitted.

During the existing ten-second catalog period, a detached input can be reacquired repeatedly for read-only relationship inspection. Never repeat focus, setter or events. Check pin and refusal using the current scan, discard old-element evidence, and keep all existing public-context/type/enabled/visibility checks. Wait for absent/hidden/disabled replacement fields within the unchanged deadline; reject ambiguity/private/malformed replacement with finite reasons. Add pre-fill-reacquisition and input-reacquisition diagnostic stages. The full URL/document pin,45-second hard deadline, no-value-read rule, explicit relationship catalog scope and owned cleanup remain unchanged. No new command, provider navigation, credential operation or arbitrary selector is added. Marriott operation negotiation becomes3; Hotels0.1.26, discovery8 and globalhello11 remain otherwise unchanged.

Verification: production-serialized DOM regressions for synchronous focus replacement before the first fill, input/change replacement, delayed and repeated remounts, permanent disappearance, hidden/disabled/ambiguous/private candidates, refusal and document changes, fresh-cache behavior, one focus and one connected setter with no replay. Protocol/flow/wrapper/host tests cover finite diagnostics and rejecting old operation versions before tabs. Run typecheck/build/diff checks, actual Claude review, guard native/account/connection/config hashes during Hotels-only activation and have a fresh consumer use the same documented command once.

Acceptance and limits: real public catalog structure after one fill is a useful development milestone, not proof that suggestions match Miami or that prices work. A replacement filled without refocus may leave a focus-triggered listbox closed; no-catalog does not establish that the site lacks a catalog. Existing unknown query-acceptance and full four-provider price/account requirements remain unmet. Restore only the prior Hotels bundle if needed. Keep Hyatt rendering comparison as separate work so it does not block this evidenced correction.


### r3.8 verification and live outcome

Production-serialized DOM plus protocol/flow tests passed35/35; focused host/worker tests20/20 and wrapper1/1 passed. Typecheck, Hotels-only build and diff checks passed. Claude reviewed the actual frozen correction with no blockers. Hotels0.1.26 was installed and activated with protected native helper/worker, account, connection and configuration hashes unchanged; the owned reload tab self-closed.

A fresh consumer made exactly one documented Miami destination call. It returned unsupported-relationship at destination, empty relationship/option arrays, null diagnostic and exit1. No cleanup failure occurred. The detached-input error was not observed in this run, but no supported suggestion relationship or accepted Miami query was established. No retry, login, credential read, manual interaction or price request followed. The ARIA-only bootstrap is now closed as inconclusive; the next native form step needs evidence of the site's actual visible search structure. All four ordinary provider-price and comparison requirements remain incomplete.

## 3.9-hyatt-active-comparison-r2 — agreed temporary diagnostic plan/spec

Status: Codex and Claude explicitly aligned before implementation. Claude's conditional cleanup-budget refinement is adopted: three seconds for outstanding activation settlement, three seconds for restoration settlement, and at least four seconds for owned-tab removal within an independent ten-second cleanup budget. This is a temporary developer comparison, not a permanent active-tab search default or hotel-price acceptance.

Context/objective: the user reports working manual Marriott and Hyatt pages with or without login. Hyatt's inactive homepage observation still misses booking controls. Compare one owned page before and after selecting its tab to guide the next native booking implementation. Visibility, hydration, UI state and collector omissions remain hypotheses; another login is not a prerequisite. The ordinary discovery route and collector algorithm stay unchanged. No new browser launch, window focus, account/credential read, site permission, navigation variant, form action, frame-body access or asset request.

Interface: add Hyatt-only optional developer flag `--active-tab-check` to `scripts/hotel-observation/entry.mts`, mapped to the existing v2 action with finite step `entry-activation-check`. Discovery implementation revision9 / Hotels0.1.27; globalhello11 and native apps unchanged. Other sources reject the flag before connection/provider access. The existing connection profile lock and authenticated version negotiation remain.

Flow: dispatch the new step to a separate comparison flow. Open one inactive owned tab at the existing fixed Hyatt homepage. Use the current eight-second readiness policy before and after activation, ending a period early for sanitized search controls. The chosen before sample must return its actual full href/documentId pin, collector result and an ISOLATED document.visibilityState read under that pin, with before/after guards; do not independently re-pin older evidence. Initial settling polls can use a newly settled document, but after choosing the before sample every read uses the same pin, including URL query/fragment. Require valid layout in both comparison samples. Refusal/challenge or invalid before evidence prevents activation.

Identify one active unowned tab in the owned tab's original window. If unavailable, return activation-unavailable without calling update. Select only the owned tab via tabs.update(active:true); never call windows.update. Track the raw activation promise separately from creation promises, because existing close waits on its creation-promise set before removal. No new active-tab default, alternate page or navigation retry. Collect the after sample through the unchanged collector and pinned visibility reader. Overall operation deadline remains45 seconds.

Result: ordinary results omit comparison. New-step failures contain comparison:null and evidence:null. Successful ready or entry-unrecognized results with evidence require comparison:{before:{visibility,searchControls,unknownControls,layout},afterVisibility,restoration}. Visibility is visible|hidden; before counts describe sanitized sampled controls, each0..40 and sum<=40; layout uses its existing strict validator. Existing evidence is the after sample, so no duplicate after counts/layout. Restoration is restored|user-switched|prior-tab-unavailable. Enforce comparison-key presence iff the new request step, Hyatt-only; whole result<=24KiB, comparison<=1KiB and after evidence<=23KiB in this mode only. Reject oversized/malformed results rather than evicting primary evidence for diagnostics. No raw text beyond the existing sanitized after evidence, no values/HTML/account payloads.

Cleanup: run independently of an aborted operation signal on every path after activation was requested, including an update rejection that might follow a side effect. Await actual activation settlement within its three-second allowance before considering restoration. Re-check both tabs remain in the original window and that the owned tab remains active. If the user selected another tab, do not restore; if the prior tab is missing/moved, do not choose a substitute. Issue at most one restoration update and await its actual settlement within three seconds; restored means that update fulfilled, not a lasting verified UI state. Use the remaining at least four seconds to close only owned tabs/descendants. Unresolved activation skips restoration and still attempts owned cleanup; any unsettled/failed restoration or cleanup returns cleanup-failed with no evidence. Never schedule a deferred restoration callback after returning. Chrome API promises cannot be cancelled: a late activation just before removal can still affect Chrome's own selection heuristic, and a hung restoration has residual late-action risk; failures must not claim successful restoration. Browser removal remains bounded.

Verification: new deterministic flow/tab fixtures cover no window-focus calls, zero activation when unavailable, one activation, correct same-window restoration, user tab switches, closed/moved tabs, cancellation/rejection/late update ordering, unresolved update with owned removal, no unrelated-tab closure, full href/document pin changes, refusal, schema/caps and invalid CLI combinations. Preserve ordinary discovery fixtures and stale revision rejection before opening tabs. Run affected tests, typecheck, Hotels-only build and diff check; obtain actual Claude review. Guard native/account/connection/config hashes during Hotels-only activation. A fresh consumer performs exactly one documented Hyatt active-tab comparison, without implementation hints or retries.

Interpretation/stopping rule: hidden after activation is inconclusive about rendering. Visible with new controls supports state-dependent availability with time/hydration confounding; visible with unchanged samples only establishes that this activation did not expose the form in this window. None proves or rules out a cause. If no usable form appears, close this comparison without repeated variants. Full four-provider dated prices, occupancy/payment/filter/recovery coverage and ordinary fresh comparison remain required. Recovery restores only the previous Hotels extension. Remove or supersede this diagnostic once native booking works.

Critique resolution: Codex rejected claims that awaiting a timeout race settles the underlying API, late activation is harmless, and unchanged samples rule out rendering; Claude withdrew them. Codex accepted a single before summary, explicit activation-unavailable, strict whole-message rejection and independent cleanup budgets. Actual raw-promise tracking is separate from creation tracking so a hung activation cannot prevent the attempt to remove its owned tab.

## 3.10-marriott-native-booking-evidence-r2 — implementation and verification

Objective/context: expose the actual public booking form to support subsequent destination selection and calendar work. The026 consumer returned no exportable option list; code inspection shows that absent, rejected and ambiguous relationships collapse to the same result and one bad attribute can erase good relationships. Empty output does not establish absent DOM relationships. The observed native controls are Destination (`input-text-Destination`), date-picker, Find Hotels, and an Accordion button of unknown purpose. Marketing links such as Miami Hotels also exist, so a matching place label alone is not a suggestion. All four-provider price/account/comparison acceptance remains unchanged.

Status: both Codex and Claude align on this revision, including Claude's exact catalogCount0..35 refinement and scope/outcome invariants. Implementation follows the completed, committed027 Hyatt release. Marriott operation version4 / next Hotels release, same developer CLI and fixed homepage; globalhello/native apps unchanged. No guessed IDs, URLs, endpoints, private app state, credentials, frame contents or browser focus.

Interaction correction: allow a second DOM focus only when the first focus remounts the Destination input. Reacquire one eligible connected input under fresh guards inside the original eight-second readiness allowance, then focus it once; a second detach fails at refocus/input-detached before any setter. Preserve one native setter and dispatch one input event, with no synthetic change event. Later remounts remain read-only. The older one-focus rule could fill an unfocused replacement; it was a self-imposed bound, not a user requirement. Immediate synthetic change treated editing as a commit without evidence. These corrections follow normal public text-entry semantics; neither is claimed as the live cause. [HTML input events](https://html.spec.whatwg.org/multipage/input.html#common-input-element-events) and [React input documentation](https://react.dev/reference/react-dom/components/input) support the distinction, not Marriott's actual handler or library version.

Scope: use the nearest ordinary public ancestor within eight levels containing the unique eligible Destination input and one visible enabled native button with normalized label Find Hotels. Native form association alone is insufficient. Exclude body/html and reject scopes with over400 elements or24 native controls. Date-picker is an optional observed descriptor, not a locating prerequisite; its night-count name and generated ID are not stable selectors. Search descendants only. Explicit declared relationships may reach independently public catalogs outside that scope; never derive catalog IDs from naming patterns. Preserve existing hidden/private/auth/history/saved/footer exclusions and local bounded label extraction. No whole-container text, values, href export, clicks, selection or submission.

Evidence schema: retain relationships and options; add scopeStatus, catalogCount, formControls and candidates. At most8 relationship rows, one per present owner/attribute, status malformed|unresolved|excluded|mismatched|resolved. Missing attributes create no row. IDs are independently safe and capped at8 per row; malformed/excluded rows carry[]; existing single-ref arity for list/activedescendant remains for resolved rows. No bad row erases another. catalogCount is the exact integer0..35; multiple catalogs are ambiguity, not evidence-erasing failure. Options are capped at12, visible/public with unique safe IDs and labels, and may exist only when exactly one resolved catalog exists. The existing bounded catalog walk still fails on traversal overflow.

scopeStatus is captured|unresolved|too-large|excluded|ambiguous. formControls contains at most one destination/date-opener/submit descriptor each, with finite actual tag/role and safe nullable ID/label; never arbitrate multiple matches. candidates contains at most12 safe descriptors with tag/role/nullable ID/label, affordance option|button|link, relation aria-target|scope-descendant and appeared boolean. IDs are optional; no unsafe string is exported. For a noncaptured scope, formControls is[] and every candidate must be aria-target. Scope failure must not erase independent public relationship/catalog evidence. Capture a bounded before set and compare descriptors during the existing ten-second observation; appeared is association only and scope remounts or lazy marketing content confound it. Accordion and marketing links remain generic candidates, never automatically suggestions. Exclude the known Destination, date-opener and Find Hotels controls from candidate rows; retain them separately as formControls. This restores an agreed r2 detail omitted from the initial persisted text, rather than relaxing behavior to fit duplicate output.

Outcomes: catalog requires exactly one catalog, at least one option and completed phase. structure also uses completed phase and can contain empty collections with finite scopeStatus. Retire no-catalog and unsupported-relationship under the negotiated operation version. The CLI must report scope status, relationship/candidate/option counts, and that no query, selection, calendar, account or price is proved; exit0 means developer evidence captured, not hotel-search success. Preserve23KiB evidence and24KiB full-result caps, document/URL pinning,45-second hard deadline and owned cleanup.

Verification/sequence: implement page/protocol/flow and documented consumer output, preserving Hyatt source and native apps. Regression tests use actual production-serialized DOM for focus remount/no second text entry, input-only events, mixed good/bad references, high catalog counts without truncation, missing/oversized/ambiguous scopes, private/history exclusions, public candidates without IDs, marketing controls, before/after changes, document/refusal/deadline guards, schema/caps and version rejection. Run affected suites, typecheck/build/diff check and actual Claude review. Guard device/native hashes during Hotels-only activation. One fresh consumer uses the same documented Miami command; metadata is only a development milestone. Its descriptors guide fresh unique re-resolution/selection and independent date-opener inspection; absent suggestions must not block all calendar exploration. Restore the prior Hotels extension if needed; no Keychain repair or native rebuild.

### r3.9 verification and live outcome

Tests passed:124 protocol/host/worker/CLI,68 activation/ordinary discovery/tab lifecycle, and2 wrapper tests; no failures or skips in the final runs. Typecheck, Hotels-only build and diff check passed. Claude reviewed the frozen source with no blockers. Nonblocking diagnostic limitations remain: after-sample failures can report inspection without distinguishing pre/post activation; a raw mid-sample scripting rejection maps to network-error; a restoration promise assignment is currently unused. None is a successful-comparison or restoration claim after failure.

Hotels0.1.27 installation and activation preserved protected native helper/worker and saved account/connection/configuration hashes; its owned update tab self-closed. One fresh consumer executed the documented active-tab comparison exactly once. It returned ready/completed, exit0, empty stderr, hidden-to-hidden visibility, zero-to-zero search controls and five-to-five unknown controls with unchanged layout. Restoration returned restored and owned cleanup succeeded under the completed contract. No booking controls appeared. This closes the planned comparison as inconclusive about rendering; no further variant or login attempt followed. No hotel-price or account acceptance is established.

### r3.10 implementation verification

The final production-serialized DOM/protocol/flow suite passed46/46 and focused host/worker/wrapper/CLI integration passed28/28, with zero failures/skips. Typecheck, Hotels-only build and diff checks passed. Claude reviewed the actual frozen source and final tests with no blockers. Its accepted correction separates the known booking controls from scope-descendant candidates. Remaining nonblocking limits are the shared12-candidate budget with ARIA rows first, bounded per-poll inspection cost, catalog-read attribution for baseline failures and omission of unfamiliar control roles. These are evidence limits, not claims that the native booking workflow works.

Hotels0.1.28 was installed and activated with protected account/connection/configuration and native helper/worker hashes unchanged. The owned reload tab self-closed. A fresh consumer ran the same documented Miami destination command exactly once. It exited1 with site-changed at destination, diagnostic input-readiness/input-missing and null evidence. This run did not reach the form-evidence changes: the observed-name input was not found within the eight-second readiness period. No cleanup-failed outcome was returned, although the CLI exposes no separate cleanup field. No additional login, credential operation or provider variant followed. The manual working-page evidence remains valid; this failure does not establish a cause, current DOM structure or account problem. Live developer-path acceptance failed, and full hotel-price acceptance remains unmet.

## 3.11-marriott-same-document-failure-context-r3 — live context captured; booking unresolved

Status: Codex and Claude Code explicitly align on this exact revision before implementation. The shared evidence validator rejects pageText on Hyatt results; this follows the agreed Marriott-only behavior. Public text/frame availability is unknown until the same-document capture runs.

Objective/context: make the ordinary existing Marriott destination developer command report what its own failed page exposes, so a missing field does not require a separate navigation and another guessed fix. The028 destination call ended at input-readiness/input-missing. One subsequent unchanged passive read saw a complete31-element document with one iframe, no native controls and no exported booking metadata. Its identity/cause remain unknown. These are different documents; earlier successful manual pages and1500-element form captures remain valid evidence. No login failure, provider refusal or hydration cause has been established. The four-provider dated price, session recovery and comparison goal is unchanged and unmet.

Scope: extend the existing Marriott command and shared discovery collector, with no new developer command, URL, navigation, focus, browser launch, login, credential access, iframe content or arbitrary script/selector input. Keep the changed behavior Marriott-only; Hyatt text/frame behavior and its closed active-tab comparison stay unchanged. New Marriott operation5, discovery implementation10 and Hotels0.1.29; globalhello11/native credential apps unchanged. No automatic retry or human-login advice from an unknown page.

Capture trigger: only a terminal destination result at input-readiness with one of input-missing, input-hidden, input-disabled, input-changed, input-ambiguous, context-account, context-history, context-footer, context-auth-form, context-sensitive-control or context-oversized, before focus/setter. ancestor-limit is excluded because it can also originate from an internal visibility exception. Pin failures, internal script/DOM-limit failures and already recognized refusals do not trigger it. Perform at most one supplemental ISOLATED execution of the existing discovery collector in the original tab under its original documentId and full href, inside the remaining45-second operation budget. Guard the full pin before and after. A changed/closed document is not re-pinned. Capture happens before existing independent owned cleanup; never open a replacement tab or repeat form entry.

Public evidence: add optional pageText to HotelEntryEvidence, at most12 deduplicated exact {kind:title|heading|status|leaf,text} rows, each safe text1..160characters, combined UTF8 JSON<=2KiB. Deduplicate by kind/text; stop adding complete rows before either the byte or row cap, rather than discarding the whole array or truncating a text block. Title is explicitly nonvisible metadata, from the document's title element; other rows must be visible. Use only elements with no element children: title, h1-h3, role=alert/status, and p/div/span leaves. Do not concatenate body/container text. Apply existing private/auth/history/footer context and safe-text exclusions before export, never field values, hidden text, HTML, scripts, cookies/storage or account state. Nodes without exportable text simply contribute no row. Text is public context, never automatic query/account/price proof or an inferred challenge. Existing recognized refusal outcomes stay authoritative; new text does not expand refusal vocabulary or trigger bypass behavior.

Frame evidence: reuse diagnostics.frames for Marriott, cap4, with the existing finite reason and declared origin fields. Preserve Hyatt's8-frame cap, its publicFrames descriptors, and custom-host behavior. Marriott never gains publicFrames id/title/path export or custom-host descriptors. Classify visibility/private context before reading declarations; origin excludes userinfo, query, fragment, path and nonHTTPS schemes. It describes the src declaration, not a loaded origin. Blank/srcdoc remain a public null-origin declaration; hidden/private frames expose no origin. Never read frame contents or infer a challenge from a frame, origin or small page. Generalize source-origin validation correctly, rather than leaving Hyatt's origin hardcoded. Marriott omitted-control counters may use the existing collector rules; their counts do not prove missing DOM content.

Destination result: add mandatory failureContext, null exactly when the trigger did not fire; an eligible final failure must carry one of the finite capture statuses. The internal pre-capture Marriott page result remains unchanged and is validated separately from this final wire requirement. A triggered context has exact {status,page}; status is captured|pin-changed|timeout|read-failed|omitted-size. captured carries HotelEntryPageResult checked by a new exported strict validator: exact state/evidence keys, finite state, ready with valid non-null discovery evidence and non-ready states with null evidence. All other context statuses carry null. A collector site-changed result maps to read-failed, because that result can mean a DOM bound or internal exception as well as an origin mismatch; pin-changed is reserved for actual full-href/document pin failures. Empty arrays in a captured page distinguish a successful empty read from capture failure, without an ambiguous empty status that ignores other useful controls/layout. The existing primary outcome/phase/diagnostic remains unchanged even when the supplemental read recognizes a refusal; the CLI can describe that exact supplemental state separately. Preserve23KiB primary evidence/24KiB whole result caps and bound the complete failureContext to23KiB as well; drop the entire supplement as omitted-size if either supplement or whole-result cap would be exceeded, retaining the primary failure. There is no arbitrary8KiB reduction: the observed earlier public entry evidence is5897UTF8JSON bytes, and overflow frequency is unknown. Triggered primary evidence remains null, leaving the budget available for useful context. Cleanup failure drops all evidence/context. No snapshot error replaces the primary failure. The CLI reports primary error, context status and concise safe public text/control/frame information with declared-origin wording, plus the normal sanitized artifact. It must not imply that context captured means search success.

Sequence/verification: after final joint alignment, persist status then implement protocol/collector, pinned fallback orchestration, CLI/docs and focused fixtures in separate ownership areas as useful. Reuse existing serialization and schema tests; cover public error prose outside headings, structurally leaf-only extraction, title provenance, duplicate/oversized/private/hidden text, iframe reasons/privacy/caps and unchanged Hyatt fixtures. Orchestration tests must prove one same-document read, no navigation/focus/setter, trigger/nontrigger matrix, full URL/document changes, deadline and scripting failures preserving the primary error, size omission and cleanup discard. Test operation5/discovery10 rejection before tabs. Run affected node --import tsx --test suites, npm run check, npm run build:hotel-browser-extension and git diff --check. Claude reviews actual source; guard installed native/account/connection/configuration hashes during Hotels-only deployment. One fresh consumer makes the same documented Miami command once and reports actual context or real catalog evidence. A recovered page may leave the failure path unexercised; record that limitation. Neither diagnostic capture nor catalog evidence completes hotel-price acceptance.

Alternatives/critique resolution: both providers reject a separate frame-only release and repeated passive navigation, guessed selectors/routes, speculative wait extension or another login. Codex accepts Claude's all-selected-pre-focus-failures trigger, reuse of the existing collector/schema and structural leaf rule; rejects reducing Hyatt's existing cap, and adds read-failed/omitted-size statuses rather than conflating exceptions with timeout or treating empty arrays as failed capture. Marriott discovery, like the current destination reader, does not cross shadow roots; an earlier claimed traversal mismatch was withdrawn. The strict diagnostics shape always includes customHosts:[] for Marriott. Leaf-only capture omits compound headings, while the existing refusal detector still handles its established heading/status vocabulary. A runtime shell can still remain unrecognized after this change; report the actual missing information rather than widening one heuristic per retry. Recovery restores the prior Hotels bundle only. Main integration and the full ordinary four-provider workflow remain separate outstanding work.


### r3.11 implementation verification

Frozen collector/protocol tests passed85/85; Marriott serialized-page/protocol/flow tests passed56/56, with25 final focused tests covering per-read and outer deadlines. Root integration passed39 checks and the documented CLI passed2 tests. Typecheck, Hotels-only build and diff checks passed. Claude reviewed the actual implementation and final collector corrections with no blockers. Retained diagnostic limits: oversized malformed supplements report omitted-size; cancellation reports read-failed; a crossed deadline discards even a just-completed snapshot; a generic public control can also contribute a leaf row. These do not imply native booking success.

Hotels0.1.29 installation preserved protected native-helper/worker and account/connection/configuration hashes. Its owned reload tab self-closed. A fresh consumer is running the unchanged documented Miami destination command exactly once. No login, credential access or extra provider navigation is required by this update. Live result and full price-search acceptance remain pending.

Fresh-consumer discovery correction: the hotel skill did not link to its developer-tool documentation, and its Marriott status still implied another login after the user had verified manual access. Add one scoped developer-reference link and correct that status before retrying discovery from the skill. This does not change the ordinary price tool or expand developer actions. The first consumer made no provider call before its agent service reported capacity failure; rerun the same assignment after the documentation correction.

The replacement fresh consumer followed the corrected skill and made exactly one documented Marriott Miami call. Exit1, empty stderr: site-changed/destination with input-readiness/input-missing. The new same-document context was captured successfully: ready/complete,31 elements, zero native/exported/omitted controls, one hidden iframe with no exported origin, empty public text/links/static assets and no Next root/data marker. The read did not establish the page cause or a refusal. No destination choices or prices were obtained. Retained context and absence of cleanup-failed are consistent with the owned-cleanup contract; the CLI has no separate cleanup field. No repeated provider call, login, credential read, browser launch or native rebuild occurred. The diagnostic behavior was exercised; automated booking and all-four ordinary price acceptance remain unresolved.


## 3.12-marriott-existing-entry-r2 — agreed plan/spec

Objective/context: inspect the currently selected Marriott document without another new-page load, to compare the existing bounded collector with the user's successful manual experience. Hotels0.1.29 captured31 light-DOM elements, no native controls or public prose, and one hidden frame on its failed destination page. This establishes neither cause nor refusal. Complete readyState does not rule out deferred rendering. The previously identified user tab remains on the Marriott HTTPS host but is no longer the earlier exact entry URL; its current form/content is unverified. All-four ordinary dated prices, account recovery, occupancy/payment/filter support and fresh cross-provider comparison remain required.

Scope and interface: add optional --tab-id to scripts/hotel-observation/entry.mts, Marriott-only and mutually exclusive with --active-tab-check. Existing explicit source/profile/connection arguments and developer opt-in remain. Tab id is a positive integer<=2147483647, supplied per invocation, never a personal default. Existing request action/kind remain; add step existing-entry with tabId required exactly for that step. Discovery implementation revision11 and Hotels0.1.30; globalhello11 and native apps unchanged. Reject malformed inputs before device I/O and old capability before tab access. No new command, URL, navigation, frame-content read, credentials, setup, browser launch or permission grant.

Protocol provenance: result has optional inspection:'existing-tab', present exactly for an existing-entry request, including finite failures. No null variant is needed because the marker describes the requested mode, not evidence success. Marriott-only; comparison and inspection cannot coexist. Host/wrapper matching rejects a missing, extra or mismatched mode; authenticated request IDs retain request correlation without echoing tabId in the saved result. Existing owned discovery and Hyatt activation semantics remain unchanged. No href/path/title field added.

Read-only flow: dispatch before construction of HotelTabs into a separate function that constructs no HotelTabs transitively, registers no ownership/popup listeners, and never calls create/update/remove/query/windows APIs. Check existing Marriott host permission first, then tabs.get for only the explicit id. Require matching returned id, settled/no pendingUrl, exact HTTPS www.marriott.com origin, no URL userinfo. Keep its full href in memory only. Use the existing fixed hotelEntryDocument function to pin its original documentId, confirm href still matches, execute hotelDiscoveryPage('marriott') exactly once in ISOLATED against that documentId, then recheck original documentId/readiness and full href. No substitute tab, repin, navigation or wait/retry loop. Existing source-based privacy/visibility filtering and23KiB collector/24KiB result bounds remain unchanged. Strictly validate the collector result; collector site-changed and explicit mismatches discard evidence. Use existing ready/entry-unrecognized/refusal/failure outcomes and appropriate initialization/entry-document/inspection/completed phases (permission rejection remains initialization). No account/search/price-success claim.

Deadline/failures: overall15seconds including permission and guards, abort-aware from entry. Bound permissions/tabs.get to2s, each document probe2.5s, collector4s, every call further capped by remaining overall time. The sum of individual maxima can exceed15s; no claim that all slow calls will succeed—remaining-time bounds enforce a finite timeout. Generic scripting/API failure stays network-error, invalid/unavailable/changed settled document is site-changed, pending stays a finite failure without polling. Deadline/cancel/permission/error/invalid or oversized result drops all evidence. Return cleanupComplete:true because no owned resources were created; never close or alter the user tab on any exit. Caller/browser/site changes may still happen independently, so CLI must say the tool did not navigate, activate or close the selected tab rather than guarantee the tab's state is unchanged.

CLI/docs: discoverHotelEntry takes optional existingTabId and builds the exact request. The CLI's positive-integer parser rejects duplicates, noncanonical/noninteger/out-of-range ids, wrong source and incompatible modes. Print read-only existing-tab provenance and a concise safe summary of current public controls/layout/pageText/frame declarations, with the existing sanitized artifact and failure exit status. site-changed guidance says the selected document was unavailable or changed and no replacement was opened. The skill links the existing developer README; ordinary hotel questions retain the ordinary search tool. This reader neither adopts the tab for interactions nor establishes the still-open page is the earlier successful form.

Sequence/verification: joint alignment and tracked plan before code; implement protocol/wrapper/CLI and separate read-only flow with bounded exact-call fixtures. Tests make every mutation, window API, tab query and ownership subscription throw; assert zero use and one collector call only under the original document target. Cover missing/pending/wrong-origin/userinfo/changed URL or document, returned-id mismatch, permission rejection before tabs, abort/deadline/hung read, malformed and oversized evidence, result provenance confusion, old revision rejection, unchanged ordinary/Hyatt paths. Run affected node --import tsx --test suites, npm run check, npm run build:hotel-browser-extension, git diff --check; actual Claude review. Guarded Hotels-only installation preserves native/account/connection/configuration hashes. One fresh consumer follows the skill/README using the explicitly identified local tab id once, without implementation hints. It may fail if the user changed/closed the page; record that fact rather than scanning or retrying.

Decision rule/limits: public search controls may support the next adapter/entry design, but do not authorize interacting with this user tab. They show only that this reader can resolve a form in the current browser; identifying an entry to load remains a separate evidence-based decision, never inferred from this result. Missing controls with openShadowHosts>0 support investigating excluded traversal, not proof the fields are inside those roots; do not change traversal in this revision. Missing controls without open roots remains inconclusive regardless of tree size; close this read-mode experiment rather than widen it or repeat. Any next action requires concrete returned evidence or a meaningful additional user observation, not a guessed route, longer wait, login or foreground variant. No automatic human step. Recovery restores only the prior Hotels extension. Independent website/user activity and opaque closed roots remain limitations.

Critique resolution: accepted separate structurally read-only flow, value-free provenance marker, no pathname/URL argument and explicit per-call deadline bounds. Tab IDs are operational identifiers, not equivalent to secret URLs; omitting their echo simplifies output, while source/profile/mode/request-id matching preserves correlation. Existing-tab provenance does not prove it is the user's previously working document. Codex and Claude Code explicitly align on this revision, including initialization for pre-tab failures and the distinction between readable controls and an identified entry target, before implementation.


### r3.12 implementation and live result

The separate existing-tab flow and interface passed251 focused flow/protocol/host/worker/wrapper/CLI tests, with zero failures, skips or cancellations. Typecheck, Hotels-only build and diff checks passed. Claude Code reviewed the actual implementation against r3.12-r2 and found no blockers. Retained limitations: a defensive oversized result is site-changed; individual API timeouts may occur before the full15-second budget; request-mode provenance is enforced at the request/result boundary. This is source and fixture verification, not live price acceptance.

Hotels0.1.30 was installed and activated with protected native-helper/worker and account/connection/configuration hashes unchanged. The owned reload tab self-closed. A fresh consumer followed the skill and documentation for exactly one explicit-tab read. It exited1 with network-error at entry-document, inspection existing-tab and null evidence; no controls or prices were observed. It performed no retries, login, credentials or tab mutation. A subsequent read-only metadata check found that the previously identified user tab was absent; this does not prove exactly when it disappeared or which API failed. No substitute tab was scanned, selected or opened. Live diagnostic acceptance remains unverified for an available working document, and all-four ordinary price acceptance is still incomplete. The user is asked only whether a working page remains open, not to repeat authentication.

The branch was subsequently rebased onto current main while preserving the hotel
implementation and the newer flight/native credential paths. See
[hotel main integration revision1](hotel-main-integration.md) for the reviewed
conflict resolution and passing offline regression evidence. The existing-tab CLI
now explains a browser read failure and asks only that the same page remain open;
it does not infer a login failure or open a replacement. The unavailable-tab live
result and all-four price acceptance remain unchanged.

### r3.12 current-document acceptance and destination follow-up

A fresh consumer subsequently read a newly opened official Marriott homepage in
the existing ordinary Chrome connection. The first invocation stopped at local
sandbox access before browser work; the same documented command through normal
scoped permissions exited0 with `ready`/`completed`, empty stderr and
`inspection: existing-tab`. It returned seven public controls, including
Destination, date-picker and Find Hotels, from2433 elements with49 native
controls, eight visible controls and no open shadow roots. This passes passive
public-control visibility for that document. It does not establish account
identity, date/query acceptance or prices. Another login was not requested.

The same fresh consumer then made one distinct documented Miami destination
observation through the normal owned inactive-tab flow. It exited0 with
`structure`/`completed`: the destination field was located and filled, but its
scope remained unresolved and the result contained no form controls, catalogs,
candidates or options. The combobox's `aria-controls` relationship was reported
as mismatched. No failure-context capture or login was required. Native
suggestion selection and dated hotel retrieval remain unverified.

The earlier31-element document's cause remains unknown. Current evidence does
not establish a frame, shadow-root, account or permission defect in that read.
Only the two manual test tabs created for this follow-up were closed afterward;
the destination tool separately cleaned up its owned tab. All-four ordinary
hotel-price acceptance remains incomplete.

The current fresh Hyatt passive-entry check also completed through the documented
interface: five navigation controls, all marked unknown, with no exported
search controls. Its layout had841 elements,24 native controls,seven visible,
26 open-shadow hosts and six hidden frames. This remains diagnostic capture,
not search readiness or a reason to request another login.

The next Marriott investigation is tracked in
[marriott-cached-application.md](marriott-cached-application.md), revision
3.13-marriott-cached-application-r2. Its implementation passed232 focused offline
checks and Claude review. The installed fresh consumer retrieved zero of22 code
files; all were rejected by undifferentiated response checks. No usable-code or
price acceptance resulted. Continue from the actual readable native booking
form and this explicitly failed cache outcome, without guessing login failure.


### Current IHG regression check after Marriott038

A fresh skill-only consumer requested one Holiday Inn in Miami, November23–26,2026,
one room/two adults, cash and points, with a forced live ordinary search. After
normal scoped execution permissions, the command exited1 after about25seconds:
CREDENTIAL_ACCESS_DENIED at the installed macOS helper. No prices or fees were
established. The consumer stopped without another auth command. Prior successful
IHG quote examples remain historical evidence; current saved-session/recovery
acceptance did not pass. Because Always Allow was previously selected, another
authorization loop is not the next action. Marriott038 separately verified city
selection but still failed before acknowledged search submission; see the native
search spec r8. The four-provider goal is incomplete.

The corresponding fresh Hilton ordinary one-room/two-adult Miami request for the
same dates also exited1 with CREDENTIAL_ACCESS_DENIED before returning prices. It
used one request and no extra authorization/retry. Neither result proves the
stored password was rejected; macOS denied its read. These failures do not require
credentials for Marriott or Hyatt public-page investigation and do not establish
why the existing sessions could not finish the ordinary searches.

Hotels203 diagnostic addendum: Marriott failure-context capture also accepts `input-readonly` and `input-aria-disabled`; all input states still stop before fill.

2026-10-04 developer cache update: Hyatt uses `dev-read-hyatt-static-cache-v2` with four exact public Account Overview scripts observed by bootstrap v11. Cache-only reads and existing size, MIME, privacy and origin checks are unchanged; this is investigation, not authenticated-search acceptance.
