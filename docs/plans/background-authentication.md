# Background authentication

Revision K3-F — jointly aligned by Codex and Claude, September 7, 2026; implementation in progress. This extends K2 in [authentication design](../authentication-design.md) and supersedes R2's pause on Delta credential-form work. It is the reference specification for this increment.

## Objective and constraints

An ordinary `auth login` with explicit source/profile reuses or renews a saved session, then recovers confirmed sign-out using locally enrolled Keychain credentials. Routine browser activity stays headless, with no visible fallback. Initial native enrollment/OS approval remains a human setup step initiated by the agent. Credentials never enter chat, arguments, environment, diagnostics, raw browser dumps or screenshots. Preserve existing sessions, restored tabs, source/profile binding and the device-local profile lock; never sign out or erase a profile to manufacture acceptance. No booking, account changes, challenge bypass, silent guest fallback or provider substitution.

## Evidence and alternatives

R2 experiments tested configurations sequentially on Chrome 152.0.7977.77. An experimental hidden target worked once but failed on reopen with a remote-debugging readiness error. A hidden headed Chrome passed the local lifecycle/cookie fixture but became visible when loading Delta and therefore failed the user requirement. True headless Chrome loaded Delta's login form twice without visible windows or focus. The existing Playwright headless launcher also reached that login form, so the new CDP launcher/package/engine proposed in K3-E is unnecessary and is dropped. This does not prove that Delta's booking page works: the earlier HTTP 444 was on a different URL and with different profile state. United still fails headless navigation with an HTTP2 error; this is not signed-out evidence.

Anonymous Alaska data requests returned HTTP 200 and 45 parsed outbound offers without browser cookies. Price/order/representative-return differences remain under investigation. This is an independent public-fares experiment, not account-recovery acceptance or a change to production search. Extensions and commercial APIs remain secondary candidates; no claim that they are impossible or uniquely necessary.

## Chosen design and relevant code

- Preserve the immutable installed native helper and protocol 1. Update only the separately signed worker, whose sealed manifest allows Alaska and Delta. Source/profile Keychain isolation is unchanged. Native maintenance is outside scope.
- `credential-worker/src/recovery.ts` uses explicit per-source pinned origins, known forms, submit semantics and positive authenticated evidence. Delta uses the observed login URL, userId-input and password-input, same-origin action and Log In submit. Reject ambiguous forms, foreign actions and targets. One identifier and one password submission maximum per run; no retry on rejection, challenge, unknown layout or transport failure.
- `credential-worker/src/entry.ts` uses the existing persistent Playwright Chrome options in headless mode for both sources, restores sessions, opens/closes only owned working tabs and closes the browser before finishing. Verification returns promptly; it does not bring a page forward or wait indefinitely for a human.
- Extract the generic semantic session inspector to a pure module usable by the signed worker. Require positive Sign out evidence; a name/greeting alone is insufficient. If authentication succeeds on an unfamiliar layout, improve inspection without resubmitting credentials.
- `providers/delta.ts` checks the observed login URL headlessly and enables Keychain recovery. United checks are headless but recovery/search remain unsupported. Alaska search behavior remains unchanged.
- `providers/airline-session.ts` never launches a headed fallback during ordinary login. Explicit `--interactive` means deliberately manual login and skips automatic Keychain submission entirely. It must not silently retry a password/MFA attempt. Successful renewal or recovery is followed by a separate browser reopen/check before reporting success.
- Worker writes `.recovery-outcome.json` atomically with mode 0600 under the native-held profile lock. Exact bounded schema: version, helper PID, start timestamp, final result and allowlisted enum events. No account data, URLs, credentials or tokens. Do not delete prior evidence outside the lock. Caller accepts only an owned, regular, nonsymlink, bounded file with matching child PID, fresh start time and matching helper result. Missing/invalid evidence gives no method claim; it never changes an error into success.
- Safe events distinguish worker start, page load, form recognition, identifier/password submission, verification, site error, rejection, unknown page and authenticated evidence. CLI states that credentials were submitted only from validated evidence, and only reports authenticated after the independent check passes. A submitted password followed by MFA is verification pending, not proof of incorrect credentials.

## Implementation and verification

1. Implement source configuration, pure inspector and audit; wire Delta into the signed worker and harness. Add default background/explicit manual CLI behavior and documentation.
2. Run TypeScript check/build and targeted fixtures for pinned forms, one submission, challenges/rejection, audit freshness/ownership/schema, CLI flags and no automatic manual fallback. Run the existing real headless session-cookie restore fixture for the launcher actually used. No new CDP lifecycle fixture is needed.
3. Build and install only the signed worker. Verify the complete native helper digest is unchanged. Existing K2 native acceptance remains applicable; rerun relevant signing acceptance if installation changes.
4. Initiate Delta native enrollment for lifeng_wei after the installed manifest supports it. Enrollment does not establish an airline login. The native field may retain Alaska-oriented placeholder wording; instructions should explain Delta email/SkyMiles ID without rebuilding the native helper just for copy.
5. A fresh consumer subagent receives only a realistic task and public skill. It must authenticate Delta in the background, then separately check the same source/profile. Record duration, human involvement, validated password-submitted then session-authenticated events, clean reopen and absence of visible windows/focus by nonvisual metadata. No resetting the working Alaska session. Fixture/reachability success is not a live credential pass.

Commands: `npm run check`, `npm run build`, `FLIGHT_BROWSER_TEST=1 npm test` (or the affected test files), `npm run build:credential-worker`; signed worker installation follows the existing credential-helper maintenance instructions.

## Risks, recovery and unresolved work

Provider challenges, MFA, HTTP2/444 failures and changed signed-in layouts may still prevent unattended acceptance. Return actionable distinct errors and safe local logs; do not repeatedly submit credentials or reveal a browser. Preserve profiles and installed native helper on failure. Revert only the replaceable worker if necessary. Delta/United flight-search adapters, browser-free fare integration and extension work are outside this authentication increment and remain incomplete.

## Joint review

Codex proposed K3-F and explicitly aligned; Claude explicitly aligned with no material disagreement. K3-E's new launcher and port-file risks were removed after the unchanged launcher reached Delta's login page. Claude's URL/profile-state clarification is incorporated above. Both retained deliberate manual mode skipping Keychain, positive evidence, fresh-process verification and honest incomplete MFA outcomes. Technical agreement does not introduce a new user approval gate.

## Implementation evidence (September 7)

K3-F implementation and instructions are present. TypeScript check/build passed.
Fourteen targeted tests passed, including real disposable headless Chrome session
cookie restoration, preserved user tabs, Delta one-submission form behavior,
background/manual separation and audit rejection. The full ordinary test run had
48 passes, 18 browser fixtures skipped, zero failures. After review, a regression
for document replacement immediately after password submission passed along with
all four credential-worker tests. Skill validation passed in uv with PyYAML.

Claude's implementation review found no blocker and recommended handling transient
navigation context loss. The worker now retries only that read condition within
the original deadline, retaining submission guards and resetting stable counts.
The stale visible-verification message was removed; verified submission followed
by MFA gets a verification-pending message. A follow-up Claude review approved
these fixes with no blocker. Raw session records remain outside Git.

The signed worker was installed with Alaska and Delta in its manifest. A complete
recursive digest of the installed native helper, including file modes and symlink
targets, matched before and after installation. Native helper protocol/signature
remained unchanged. Delta credential status was not-enrolled. Fresh consumer E2E failed: Delta login and independent auth check did not reach
the form (about 12 seconds each). A metadata monitor observed only headless Chrome
processes, zero visible windows and zero focus changes. Main document was 200, but
first-party data requests returned 444. A separate disposable profile also failed;
no profile replacement or new enrollment was attempted.

The tool now distinguishes an unrecognized page with blocked first-party data as
PAGE_DATA_UNAVAILABLE after its normal hydration interval (exit 34). A follow-up
consumer check returned that error in 12.86 seconds, with no human interaction or
fallback. A controlled hydration/error fixture and TypeScript check passed. The
Delta combined-form guard also passed its browser fixture; the worker was updated
again and the complete native helper remained unchanged. Actual password acceptance
is still blocked and is not covered by fixture success.

A separate fresh Alaska consumer passed two normal headless auth checks in 41
seconds total, with no human help, recovery or profile changes. This is continued
session-reuse evidence only. The next transport experiment is isolated G1-B in
[browser-extension-probe.md](browser-extension-probe.md), outside this production
recovery increment.
