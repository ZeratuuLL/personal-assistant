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
