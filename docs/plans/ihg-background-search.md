# IHG session and shared credential recovery

Revision 5.1 — September 12. Implemented and live acceptance completed for the observed scope. Codex and Claude explicitly aligned on the design and final refinement; validation limits are recorded below.
This file is the reference spec and plan. Revision 4 evidence is retained below.

## Current objective and changed requirement

One ordinary hotel request owns saved-session reuse, a single normal Keychain
recovery when necessary, verified account selection, and a clear human fallback.
The user lifted the prior pause after flight utilities merged. Reuse the existing
native helper and its IHG enrollment; never create another vault or expose secrets.
The merged device-local storage principle supersedes revision 4 checkout-local
storage for new operations. Preserve old browser data with an explicit selected
migration; do not delete it or overwrite an existing destination browser.

## Design and sequence

A. Extract the existing helper process/protocol client for shared use. Preserve
flight wrappers, error codes, locking and native protocol. Add a thin IHG adapter.
Use the helper's fixed device-local browser-profiles/ihg/PROFILE directory and
.harness-profile.json binding. Use the same OS-held source/profile lock. Import
the explicitly selected legacy browser into a missing destination browser only,
with source and destination guards, stopped-browser checks, symlink refusal and
atomic staging. A binding-only destination created for enrollment is allowed.
Leave legacy source intact. Clear only the previously authorized dedicated saved
tabs in one local headless/offline cleanup and record clean proof after shutdown.

B. Observe the normal IHG login form through the existing quiet browser without
submitting credentials. Capture selectors/semantic metadata only. Observe a
protected account identity contract before claiming authenticated account binding.
Unknown forms stop before password action; implicit recognition, cookies and
personalized names are insufficient identity proof.

C. Reuse the existing salted account-binding scheme with IHG added to its type.
A legacy browser is initially unbound. The worker may reuse it only after matching
a protected full identifier to the enrolled identifier through an observed
contract. Otherwise preserve it and use one fresh candidate for verified login.
The initial binding requires a password submission or explicit human login in a
fresh candidate. Any alternate binding proof requires joint agreement first.
Later live operations verify identity against that binding. Cache keys include
binding provenance; old unbound caches cannot satisfy a request.

D. Add a sealed IHG credential-worker adapter using only root-independent browser
lifecycle and authentication modules. No repo-path discovery in installed worker
imports. Use ordinary hidden Chrome and owned background pages; never the abandoned
hidden-target experiments, UA overrides or a retry after access denial. Pin the
main frame and recognized credential form; absent HTML action resolves to the
current pinned origin. Observe and constrain the SDK submission endpoint separately; enter a password at most
once. Preserve the same owned browser for final human verification when possible,
with an explicit handoff and cancellation handling. Unknown/network/denied pages
are distinct failures, not instructions to retry credentials.

E. Ordinary search/check handles session state and releases its browser and lock
before the native helper acquires that same lock. One recovery may resume search
once; no unbounded or silent visible fallback. Missing enrollment leads to native
setup or an actionable setup response. Setup never replaces an enrolled secret
without request. Capability metadata distinguishes an older installed worker from
a recovery failure; do not mislabel generic failed as unsupported. Update only the
signed worker in routine installation, preserving native helper bytes and ACLs.

F. Run shared regression tests and fresh-consumer live acceptance. Background
becomes the ordinary mode only after successful quiet live retrieval; until then
it remains explicitly experimental. Do not call storage support password acceptance.

## Revision 5.1: points availability and ordinary defaults

Codex and Claude explicitly align on this refinement after live observation.
Cash-mode hotel offers already carry reward offers when present; the observed
Points button changes a client-side view without another availability request.
For Miami Beach–Oceanfront November23–25 the payload had no reward offers and the
pressed Points view said exactly: “Pay with points is not available for the selected
dates.” Do not invent a second network capture or infer unavailable from empty data.

Keep strict points extraction from the single verified payload. Existing reward
quotes remain usable without a click. When none exist, select the semantic Points
button, require pressed=true, then require that exact visible unavailable message
while pressed remains true to mark pointsChecked=true. Otherwise retain verified
cash with pointsChecked=false and a finite pointsError. Do not call an unverified
read zero/unavailable. Verify the account before and after each property's reads.
Invalidate older room caches with version4 plus query-key version5 and require a
boolean pointsChecked on cache hits. Fixtures cover existing points/no-click,
confirmed absence, stale or unknown messages, and missing controls. Live consumer
must use the ordinary documented tool. No cross-payload merge or new endpoint.

Quiet live recovery/reuse and room cash quotes passed with no visible windows,
focus or crashes. macOS background reads are now the default (explicit flags still
work). Match hotel names including their brand, order by IHG distance before limits,
and show that distance so cheap outlying properties do not displace nearby matches.
The final default-mode consumer passed, including an independent repeat and points-state checks; current numerical reward pricing was not available for the tested rooms.

## Acceptance and verification

- Existing flight helper/protocol tests pass unchanged; typecheck/build succeed.
- Migration preserves old data, refuses symlinks/active owners/populated targets,
  accepts a binding-only target, and serializes with the native helper's lock.
- Browser regression covers startup proof, owned tabs, independent relaunches and
  cleanup/cancellation without affecting regular Chrome or another profile.
- Unknown/cross-origin forms cannot receive a password; one submission maximum;
  credential rejection, verification, cancellation and identity mismatch are typed.
- A bound account is required for cached results and verified for live results;
  wrong account or failed post-recovery verification cannot produce quotes.
- A fresh subagent uses the documented hotel skill and ordinary interface for a
  realistic Miami Holiday Inn weekday November 23–25, 2026 request, one adult,
  room-only refundable/non-refundable cash, points and fees. No private script or
  implementation hints. A login-required response proves fallback only; repeat
  after human completion. Independently repeat a successful call to prove reuse.
- Report live result, human intervention, password-submission evidence, windows,
  crashes and limits separately. Never claim synthetic fixtures establish IHG login.

Commands: npm run check; npm run build; npm test (after
npm run build:browser-extension); HOTEL_BACKGROUND_TEST=1 node --import tsx --test
packages/hotel-harness/test/background-browser.test.ts
packages/hotel-harness/test/quiet-session.test.ts. Use the normal hotel command for
live acceptance, not synthetic provider data.

## Risks, recovery, and boundaries

Only IHG, one room, no children, room-only cash/points/fee interpretation already
implemented. No booking, profile deletion, cross-account credentials or flight
behavior changes. Preserve migration source and installer rollback. Actual IHG
identity and human handoff behavior remain validation gates. Routine Chrome popup
behavior is not universally invisible; stop and diagnose any observed surprise.
Session IDs, absolute device paths and raw review/diagnostic outputs stay ignored.

## Joint review and evidence

Codex and Claude aligned on phase A, including reuse of exact-profile process checks before migration, and on E/F. Claude retracted stale claims of an open login window and compatible old storage. The saved-profile B1 observation was already completed before Claude suggested a disposable profile; it was required to test the user-requested reuse first and changed no credentials. Claude aligned on C/D with the following resolved refinements: retain manifest.json inside sealed worker resources (the installer previously removed it); use a separate AccountSource union rather than adding hotels to the flight catalog; absent form action resolves to the current origin, while the SDK endpoint is a separate observed contract. Same-browser human handoff uses existing page activation and must be verified; if unavailable return verification-required rather than claim a visible window. B2 live identity evidence remains required before authentication success. Old worker capability metadata must yield an update-required error. Native helper protocol stays unchanged; capability checks belong in the caller, not a rebuilt helper.
Rebase onto PR4 completed. Typecheck passes. Combined regressions: 315 pass,
96 skipped and two setup failures caused by missing built extension; after build,
all six auth-setup tests pass. Native attribute-only status confirms IHG enrolled.
A bounded saved-profile observation loaded SSO data, received HTTP200, followed
Sign In once and reached a password form. No password entered; no on-screen/focus
samples, new Chrome crash reports or leftover browser/lock/port. Observed form:
form#gigya-login-form, input[name=username][type=text],
input[name=password][type=password], one input[type=submit]; autocomplete off,
no explicit form action or target. Dynamic numeric element IDs must not be pinned.
Protected identity contract has not yet been observed.

## September 12 implementation and current acceptance

Phases A–E are implemented, with final human verification returned as an explicit
VERIFICATION_REQUIRED fallback; no automatic activation or open-window claim is
made. Manual login is explicit and verifies a fresh candidate before first binding.
The native helper was byte-for-byte unchanged after ordinary setup installed the
updated worker. Existing IHG enrollment was reused. Shared dummy-item Keychain
acceptance passed. Legacy browser was copied to the device profile, original
preserved; copied session-file timestamps required offline quiet-state repair.

The observed SDK is gigya.accounts.getAccountInfo, contacting
https://identity.ihg.com/accounts.getAccountInfo. It returned errorCode0 and UID
while still implicitly recognized and showing a password form, so SDK success alone
is explicitly insufficient. Production requires fully signed-in controls before
and after the UID read. The SDK method contract is documented in
[SAP's basic tutorial](https://help.sap.com/docs/SAP_CUSTOMER_DATA_CLOUD/8b8d6fffe113457094a17701f63e3d6a/414407a270b21014bbc5a10ce4041860.html).
Only schema keys were recorded during observation, never account values.

The form regression caught the submit button being mistaken for a Sign In entry
control. Entry clicks now require an element outside every form. The corrected
fixture submits exactly once and refuses an unsafe action before filling anything.

Verification: 13 shared-client/profile/migration checks pass; six native quiet
lifecycle checks pass; corrected real-Chrome form/recovery fixture passes. The
combined suite passed321 tests and skipped97 with one old test expecting even a
never-used directory to need proof. Its setup was corrected to represent a used
profile; that test and five related checks now pass. A separate first-use regression
proves empty candidates are accepted and used profiles without proof are refused.
Typecheck/build pass. Claude's pre-live review found the manifest-packaging issue
(fixed) and later retracted a stale-code fresh-directory finding after checking the
actual guard and added regression. No remaining pre-live blocker was reported.
The first consumer stopped before password action because a fresh IHG form has two
Sign In entry links and also a Join Now submit. The recognizer now permits equivalent
entry links and selects the Sign In submit by semantic name. The real browser
regression reproduces both, submits once, and rejects an unsafe form action. Claude
reviewed the fix and the bound-profile saved-tab repair and found no blockers.

A second fresh consumer triggered one successful native password submission,
full-session identity verification and account binding without human help. Its
subsequent invocation reused that account without another password action. Three
IHG browser processes across 8667 OS samples stayed off-screen and never took focus;
no new Chrome crash reports. The native helper remains byte-for-byte unchanged.
The consumer exposed an outdated destination example (IHG now suggests Miami, FL,
United States) and a search-parameter validation failure after the site search.
The destination example, normalized suggestion comparison, navigation timing and
brand-inclusive name filter were corrected with reproducing regressions. Live
cash retrieval then passed, and background mode became the ordinary macOS default.

Final fresh-consumer acceptance used the documented ordinary search with no browser
flag or separate auth check, then repeated it independently. It returned 46 live
hotels and compared the three nearest Holiday Inn matches, three rooms each.
The repeated capture on September 13 at 05:33 UTC returned these two-night member
cash totals including returned taxes/fees: Miami Airport East USD 319.90/271.60,
Miami–International Airport USD 282.33/239.39, and Miami Beach–Oceanfront USD 440.16/370.84
(refundable/nonrefundable). Oceanfront’s USD 95.76 stay fee was explicitly already
included. No human sign-in, setup or second native password recovery was needed.

The first default consumer exposed Points controls rendering after the availability
response. Claude independently found that race. A bounded visibility wait and a
delayed-render fixture fixed it; the repeated consumer verified points availability
for all three hotels, with no reward-night offers returned for the displayed rooms.
No current numerical reward quote or reward-fee applicability is claimed. This
absence is limited to the returned inventory, not every hotel or date.

Four IHG browser processes across 14,097 OS samples during the final two default
runs had no on-screen windows, focus changes or new Chrome crash reports. Shared
helper bytes remained unchanged through the final worker installation. The saved
successful recovery outcome remained unchanged across later invocations, verifying
that those runs reused the established session instead of resubmitting credentials.

Final verification: full suite 330 passed / 99 skipped / 0 failed;17 focused hotel tests, including browser fixtures, passed. After the final render-wait fix, typecheck and all 3 points checks
(including the delayed-render regression) passed again. Build and diff checks pass.

Precommit review record: Claude Code reviewed revision 5.1 against the actual shared
credential and hotel changes. Its one final render-timing finding is fixed and
re-reviewed; final verdict: no remaining blockers. No PR has been created for this
work, so the required separate post-PR review remains applicable when one is opened.
Raw transcripts, session identifiers and device-specific artifacts remain ignored.

---

## Historical revision 4 (superseded only where revision 5 changes requirements)

# IHG background search completion

Revision 4 — agreed by Codex and Claude, including the session-lifetime and
independent-invocation acceptance additions below. Implementation and live
acceptance remain in progress. Do not change the default mode until acceptance.

User-directed pause: finish and validate the existing flight branch's native
Keychain path before extending credentials to IHG. Reuse that helper as a shared
credential option across integrations rather than build a separate hotel vault.
Keep entries isolated by source/profile and retain the recovery order: saved
session, configured credential recovery, then human interaction. The meaning of
shared is independent of the agent harness; it does not authorize moving existing
hotel profile storage or sharing credentials across sources. Preserve the current
hotel implementation while that dependency completes. IHG authenticated search
acceptance and durable human-login window handling remain unfinished.

## Objective and evidence

Provide a reusable personal-assistant tool: sign in during setup, then let later
independent invocations reuse saved authentication without manual checks or browser
management, within IHG's own session lifetime. Use remember-me where the sign-in
form offers it. Check actual authorization during live work and distinguish missing
setup, browser-session repair, and service-required reauthentication. Shared code
and skills work independently of the agent harness; personal state stays private
inside the repository.

Fallback order: try the saved session, then an explicitly configured credential
source through normal site login, then human interaction if credentials are
unavailable or user verification is required. No password provider is currently
integrated. Browser cleanup must not be mistaken for a need to reauthenticate.

Reuse a dedicated, authenticated IHG profile for hotel search without showing a
Chrome window or taking focus during the supported search flow. Manual sign-in
remains visible. Preserve normal Chrome and other profiles.

The headless path receives IHG access denial. An earlier hidden-target experiment
crashed Chrome and was reverted. The replacement uses macOS LaunchServices to
start ordinary Chrome hidden, then creates background pages over localhost CDP.
Three synthetic restarts preserve session cookies, complete form interactions,
close owned tabs, and show no observed windows or focus changes.

An initial real-profile run surfaced Chrome. A bounded diagnostic isolated this
to first-page creation, before IHG navigation. Claude traced deferred restoration
through SessionService::WindowOpened and RestoreIfNecessary. Keeping
`--restore-last-session` retains session cookies, but old saved windows must be
closed before using this launcher. Native site-created popups can still surface
Chrome; the implementation does not promise invisibility for arbitrary websites.

## Design and scope

- `packages/hotel-harness/src/background-browser.ts` launches Chrome through
  LaunchServices with no startup window and normal session restoration. It waits
  for hidden application state, verifies the exact profile process, creates pages
  using CDP background targets, and shuts down the owned browser process.
- `packages/hotel-harness/src/quiet-session.ts` records session-file metadata only
  after a connected browser has zero pages and exits cleanly. A missing or changed
  snapshot requires visible setup before any background launch. This is a window
  restoration prerequisite, not an authentication health marker.
- `packages/hotel-harness/src/session.ts` owns working tabs and descendant popups.
  Visible login reuses a startup blank when possible. Explicit setup cleanup can
  close accumulated tabs in the selected dedicated profile while retaining login
  data. Ordinary operations close only their own tabs. Profile locking prevents
  two harness operations from sharing the same active profile.
- For ordinary Playwright launches from a verified clean or fresh profile, own
  the sole startup page by identity rather than its still-loading URL. Login can
  reuse it; all other operations close it before recording clean shutdown. This
  prevents a headless/headed override from needlessly requiring setup again.
  A fresh profile has no Default directory and nothing to restore. For preexisting
  profiles without valid proof, startup tabs may be restored; ownership remains
  conservative and clearing them remains explicit.
- `packages/hotel-harness/src/search.ts` checks actual IHG authentication for live
  search and captures hotel summaries and selected room offers in separate browser
  sessions. Existing caching, room-only cash, points, and fee behavior remains.
- After live acceptance, background becomes the default for supported macOS
  searches and auth checks, with explicit headed/headless overrides. No automatic
  visible fallback or repeated launch attempts.

No hidden CDP targets, extensions, undocumented Playwright flags, user-agent
spoofing, challenge bypass, booking, or credential export. Profile state remains
private in ignored repository storage. Chrome's localhost debugging port and Dock
icon are present while the background browser runs.

## Sequence and verification

1. Review lifecycle, target ownership, and clean-session bookkeeping with Claude.
   Fix startup-page ownership, distinguish a session dirtied during search from
   first-time setup, and do not record clean-session proof after forced shutdown.
   Test ordinary persistent-context shutdown followed by a background launch with
   the same synthetic session cookie. Count page targets as well as observing UI.
2. Finish the authorized visible setup for the selected profile, clearing its old
   tabs and retaining login data. Keep login open until the user finishes.
   During validation observe only IHG cookie names, session flags, and expiry
   metadata, never values. Check for remember-me when inspecting the sign-in form.
   Retained Chrome cookies do not guarantee continued server authorization; a
   later signed-out result needs separate diagnosis from window-session repair.
3. Run one instrumented, refreshed IHG search for a weekday Miami stay. Verify
   authentication, hotel summaries, room-only cash/points/fees, and both browser
   restarts. Observe owned-process window visibility and focus, new crash-report
   filenames, leftover tabs/processes, profile lock, and debugging port file.
   Confirm hidden application state before each first page, exactly one created
   page target per launch, and a valid clean-session proof after both exits. The
   required outcome includes reuse of authentication in subsequent independent
   invocations without user intervention: follow the one live search with a
   separate CLI `auth check --background` some minutes later, using the same
   visibility, proof, and leftover checks. This check is not a retry of a failure.
4. If acceptance passes, change the default and update skill/help/test coverage.
   If it fails, keep the default unchanged and diagnose the bounded evidence.
5. Run focused checks, inspect the diff, and retain changes on the hotel branch.

Commands:

```sh
npm run check
npm run build
npm test
HOTEL_BACKGROUND_TEST=1 node --import tsx --test packages/hotel-harness/test/background-browser.test.ts packages/hotel-harness/test/quiet-session.test.ts
git diff --check
```

The native regression uses temporary synthetic profiles and intercepted pages;
real account acceptance is separate and requires the user's selected profile.
Local session IDs, absolute paths, prompts, process handles, and raw results are
kept in ignored development notes, not this plan.

## Risks and recovery

Chrome or IHG changes may invalidate behavior. Missing clean-session proof stops
before Chrome starts and guides visible setup. Access denial stops retries.
Authentication expiry asks for manual sign-in. Native popups remain a known
visibility limitation. Startup/shutdown failure must release owned resources
without touching regular Chrome or other profile sessions.

Open questions: real IHG authentication persistence and windowless search after
clean setup; final lifecycle review. Do not claim these are verified by synthetic
tests alone.

Current implementation: revision 4 startup ownership and shutdown/error fixes are
in place. Six focused tests pass, including three ordinary-to-background cycles
with retained session cookies, clean proof, exact page-target counts, and no
observed windows/focus changes. Type checking and build pass. The real-account
sign-in and independent-invocation acceptance remain pending; background is still
opt-in. Private acceptance instrumentation is prepared, with syntax checks passed.

A user-authorized saved-session retry subsequently loaded the existing IHG SSO
cookie in both ordinary and background Chrome. Local headless cleanup restored
background readiness without a new sign-in. The monitored background request
returned HTTP 200, showed signed-out controls, and normal Sign In continuation
opened a password form. Neither browser appeared or took focus; no new crashes or
remaining process/lock/port file were observed. This validates reuse mechanics but
does not establish the cause of lost full authorization or complete live account
acceptance. Human fallback is now appropriate because no separate credential
source is configured for this tool.

## Alignment and handoff

Codex and Claude agree with revision 4. Claude aligned with revision 3's design conditionally
on fixing startup-page ownership and strengthening persistence/target/proof tests.
Revision 4 incorporates those requirements and rejects clean proof after a forced
shutdown. Claude explicitly aligned with revision 4 with two additions now
incorporated: observe session-expiry metadata and check a later independent CLI
invocation. Codex accepts those additions. Claude contributed the LaunchServices
approach and deferred-restoration diagnosis.
The review exchange corrected earlier claims about port-file ownership and
Playwright user gestures. Neither was the cause of the pre-navigation restore.
