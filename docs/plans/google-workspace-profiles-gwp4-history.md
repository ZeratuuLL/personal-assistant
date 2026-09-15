# Google Workspace profiles, Gmail reading, and Calendar editing

Revision: GWP-4 (implemented and code-reviewed; live validation pending).
This file serves as both implementation plan and reference spec.

## Objective and context

Support Gmail search/read by date, keyword, sender and recipient, and Calendar
read/edit through the personal assistant's existing source/profile concept.
A profile is a source-scoped alias (for example `google/lifeng_wei`) bound to one
verified Google account, analogous to airline and hotel profiles. It is not a
performance profile or an automatic personal/work account taxonomy.

Existing code: `tools/google-workspace/harness.mjs`, `bin/gws`, `bin/google-auth`,
`skills/gmail-reading`, `skills/meeting-scheduling`, and
`packages/flight-harness/src/profile.ts`. The current Google wrapper has one
implicit provider-managed credential store. The pinned gws 0.22.5 removed its
multi-account flags and does not expose custom headers for conditional edits.

## Scope and constraints

- Add `bin/google`, a typed local command requiring `--source google` and an explicit
  `--profile NAME` on every account operation (as in airline tools). Accept only the existing alias
  syntax: lowercase letters, digits, underscore and hyphen, length 1–32.
- Gmail search, message read and full thread read; calendar enumeration, bounded
  event search/list, event get, and partial update of an existing event.
- Do not add Gmail writes, event deletion, recurring-series restructuring,
  attachment downloads, scheduling automation, or browser scraping. Existing
  raw gws creation remains available through a profile-aware wrapper; ordinary
  read/edit skills use the typed tool.
- Reuse gws consent and encrypted credential storage; do not implement a new
  OAuth consent server. Keep authentication data, tokens and private results
  outside Git. No email or event body logging/cache by default.
- Normal commands must either return useful results or concise actionable errors;
  no agent-side MIME decoding, credential orchestration or raw API construction.

## Profile and credential design

Store source/profile metadata and dedicated gws directories under device-local
`Personal Assistant/google-workspace/`, preserving availability across branches/worktrees.
On macOS use `~/Library/Application Support/Personal Assistant/google-workspace/`; on Linux
use XDG data home and on Windows use LocalAppData. Reject storage inside nested
Git checkouts, symlinked owned directories, unsafe permissions and malformed state.

`profile list --source google` lists aliases and setup status without login.
`profile setup --source google --profile NAME --account EMAIL [--client-json PATH]`
reserves an immutable expected identity (salted digest, as with airline bindings),
reuses an established matching generation for this alias, or starts one explicit
bounded consent. Only explicit adopt may bind the legacy store. Setup/adoption/login verify
the actual token grant includes Gmail readonly, Calendar readonly and Calendar
event editing (or documented broader equivalents) before establishment. Missing
grants return SCOPE_REQUIRED with profile reauthorization guidance. Read-only
auth status reports saved state separately from verified live permissions. Metadata states
are pending versus established; missing consent is never labeled authenticated.
`auth status|check|login --source google --profile NAME` select that alias.
New setup and reauthorization use a private candidate config directory, import
only the Desktop client configuration (provided or reused from the existing
store), obtain consent, verify Gmail `users.getProfile`, and promote the candidate
atomically only on matching identity. Failure/wrong account removes only this
attempt's candidate; an established active generation and binding stay intact.
Promotion uses an atomic manifest selecting an immutable credential generation,
so interruption leaves either the old or the new selection valid. Never promote
an unverified candidate. Never delete or reset existing active credentials.

`profile adopt --source google --profile NAME --account EMAIL` verifies and
references existing `~/.config/gws` in place. It never copies/moves account
credentials. Missing/revoked auth cannot establish adoption. The fixed legacy
store can belong to only one alias, with idempotent adoption of that same alias.
Reauthorization of an adopted profile promotes a verified isolated candidate;
it does not replace the user's legacy store. Different email requires another
alias. Compare primary email case-insensitively without dot/plus/alias expansion.

Serialize profile metadata changes and credential use using an OS-held device
lock, including adoption and legacy-store use. A global Google registry lock may
serialize operations initially; source/profile isolation does not require parallel
execution. All repository wrappers use that lock. Stable lock files are not stale
lock evidence and are not removed on release. Preserve old files on conflicts.

Run gws using its selected config directory and a controlled environment/cwd;
reject token/credential/config/client/keyring/account/ADC overrides and prevent
`.env` loading from changing identity or logging secrets. An owned temporary cwd
with an empty `.env` prevents ancestor dotenv discovery; use an allowlisted child
environment and preserve legitimate network proxy/certificate settings. Do not change global environment/config.
Only encrypted OAuth authorized-user credentials are supported by the typed tool.
`bin/gws --source google --profile NAME ...` verifies identity and pins that same
access token into the raw subprocess environment (never arguments). This makes
raw creation account-safe even for an adopted profile. Raw auth commands delegate
to typed auth; unmasked export is internal-only. Profileless help/schema/version
remain available, but profileless data/auth commands now return migration guidance.
`bin/google-auth` becomes a compatibility shim requiring source/profile. Raw gws
operations retain their upstream response format and are not the typed edit path.

The internal adapter captures `gws auth export --unmasked` into a bounded private
pipe (never terminal/log/disk), validates its known credential fields, and obtains
an access token once per operation from Google's fixed token endpoint. Access
tokens remain in memory for that operation. Refresh invalid_grant produces
LOGIN_REQUIRED; Keychain, network, disabled API and denied scope are distinct
errors and do not trigger repeated consent. Never treat access-token expiry alone
as revocation. Verify Gmail account identity before any user-data operation.

## Transport and result contracts

Use a small internal HTTPS JSON adapter for official Gmail and Calendar endpoints.
It owns authentication, timeouts, response bounds, errors, and no write replay.
URLs are constructed internally, identifiers encoded, redirects refused and
credentials never attached to arbitrary URLs. No production test endpoint flag.
Inject transports in unit tests only. Error output uses stable codes and safe
hints, never raw credential, provider response, URL, or command dumps.

Default concise plain text; `--json` returns the same normalized structure with
source, profile, verified account, fetched timestamp and coverage metadata.
List commands have explicit limits (default 20, max 100), follow provider pages
within a bound, return an opaque continuation token when incomplete, and never
present estimates as exact totals or partial results as exhaustive. Continuations
must bind to operation, profile/account and normalized query to prevent accidental
cross-account/query reuse. No private message bodies in continuation tokens.

## Gmail behavior

Commands: `gmail search`, `gmail read --message ID`, `gmail thread --thread ID`.
Search accepts `--after`, `--before`, `--keyword`, `--from`, `--to`,
`--timezone`, repeatable `--label` (Gmail label ID), `--limit`, and
`--page-token`. Structured filters and labels combine with AND.
Advanced Gmail query syntax is deferred; this revision takes literal inputs.
Sender/recipient filters take an explicit email address; keyword is a literal
phrase. Expose the effective query and effective date range in result metadata.

Dates are inclusive start/exclusive end. Accept `YYYY-MM-DD` with a required IANA `--timezone`, or RFC3339 timestamps
with explicit offsets. Resolve each local day boundary independently, including
DST. Reject invalid dates, offsetless times, nonexistent local dates, conflicting
zone/offset combinations and reversed ranges before authentication.
Use epoch seconds for provider date search and local `internalDate` checks for
exact boundaries; widen provider boundaries where needed to preserve inclusion.
Do not silently use Gmail's Pacific-midnight interpretation of bare dates.

Search returns useful message headers/snippets with message/thread IDs;
read/thread return decoded text. Recursively handle multipart MIME, base64url,
charsets, encoded headers, plain-text preference and HTML fallback with scripts
and markup removed. Preserve Unicode. Explicitly list attachments without
fetching them; report unavailable or truncated body text, never silently equate
it to an empty message. Reading never marks mail read. Treat content as untrusted.

## Calendar behavior

Commands: `calendar calendars`, `calendar list --calendar ID --after ... --before
... [--query TEXT]`, `calendar get --calendar ID --event ID`, and `calendar edit`.
Require an explicit target calendar (`primary` is a deliberate accepted value).
Lists use an explicit bounded interval, expand recurring instances, preserve
all-day exclusive end dates, cancelled state and recurrence IDs, and return
readable start/end, timezone, summary, organizer, attendees, edit permission hints,
link and etag. List interval is event overlap, following Google's timeMin/timeMax
semantics. Reject subsecond Calendar bounds because the provider ignores them. Expose pagination and returned calendar timezone.

Edits use `--calendar`, `--event`, caller's observed `--etag`, and deliberate
`--send-updates all|externalOnly|none`. Use explicit flags: `--title`,
`--description`, `--location`, `--clear-description`, `--clear-location`, paired
`--start`/`--end`, optional `--timezone`, and repeatable `--add-attendee` and
`--remove-attendee`. Reject unknown/conflicting flags before authentication.
No raw patch file is needed for an ordinary edit. Always require explicit
`--scope event|instance|series`; target scope must match returned recurrence data.
Instances use exact returned IDs; series edits require the parent ID. Reject
whole-series time edits and malformed orphan instance metadata. Exclude special
event types, cancelled events, inaccessible private placeholders and read-only
calendars. Attendee changes require complete attendees (reject attendeesOmitted),
preserve existing objects/RSVP state, and cannot remove the organizer.

Read latest event, verify etag, validate resulting interval and type, then send a
partial PATCH with `If-Match` so concurrent changes fail atomically. Preserve all
fields not requested. Time edits require both endpoints. Timed inputs need offsets;
validate IANA timezone/offset consistency (preserve existing zone when unchanged).
All-day values use real dates and exclusive end. All-day/timed conversion sends
explicit null for the superseded date/dateTime fields so PATCH cannot leave both.
A `--dry-run` does the same read/validation and returns a concrete before/after
preview without writing. It does not prove a live update.

One PATCH attempt only. A 412 returns CONFLICT with re-read guidance. Timeouts,
connection failures after dispatch, 5xx and malformed successful write responses
return WRITE_OUTCOME_UNKNOWN with calendar/event identity and reconciliation
instructions; never retry or start login automatically. Automatically attempt one
read-only reconciliation GET when authorization/network permit, observing
intended/unchanged/conflicting values,
but matching values do not prove this attempt caused the change or sent emails. Return the verified
updated event/etag/link and requested notification mode on confirmed success;
requesting notifications does not prove delivery or attendee acceptance.

## Alternatives and rationale

- Native gws account flags: unavailable in pinned 0.22.5.
- One shared mutable default account: violates source/profile isolation.
- Copy legacy encrypted files: unnecessary migration/keychain complexity; explicit
  verified adoption retains the store in place.
- gws-only event patch: lacks If-Match; a read-before-write check alone still races.
- Full replacement of Google OAuth: unnecessary; use existing consent/storage and
  a narrowly scoped in-memory refresh/API adapter for conditional requests.
- Browser automation: more fragile and slower than the existing API consent.

## Implementation organization

Implement in `packages/google_workspace/` with the locked Python runtime and
`bin/google` launcher following `bin/route-plan`. Reuse
`packages/device_state/files.py` for device roots, bounded private reads, atomic
writes and OS locks. Use Python's email/HTML parsing and zoneinfo/date libraries
for MIME and date handling; no new third-party dependencies are required.
`tools/google-workspace/` retains the pinned gws binary and dependency setup.
The Node legacy launcher may delegate to the Python profile-aware entry point.
Use the bounded socket/DNS/deadline and response-stream patterns from
`packages/route_planning/client.py` for the Google API adapter, adapted to fixed
OAuth/Gmail/Calendar hosts and this feature's request limits. Avoid coupling to
Maps endpoints or altering route-planning behavior. Fail closed on redirects;
use verified TLS with the fixed original hostname.

## Implementation sequence

1. Agree this spec with Codex and Claude Code and record critique resolutions.
2. Build typed CLI, profile storage/locking, credential bridge and API adapter.
3. Add Gmail filters/read normalization and Calendar read/conditional edits.
4. Ship raw gws/google-auth profile selection, both existing Google skills,
   new Calendar skill, and docs in one atomic change. Preserve unread-inbox
   requests via typed --label INBOX --label UNREAD (label IDs combine with AND).
5. Run focused regressions, repository checks, and fresh consumer acceptance.

## Acceptance criteria and verification

- A/B raw-wrapper tests verify the respective verified tokens are privately injected,
  caller token overrides are rejected, output/logs contain no tokens, and a
  synthetic raw write selects the requested identity.
- Account selection is explicit; different profiles cannot read or edit each
  other's data. Wrong-account and ambient-override paths fail before user data.
- Date/from/to/keyword combination, exact range bounds, MIME alternatives,
  pagination, empty results and partial/truncated data behave as documented.
- Event edits preserve unspecified data, reject invalid time/recurrence targets,
  carry the exact If-Match etag and deliberate sendUpdates, and never replay.
- Setup is idempotent and has one bounded human-login path; credentials persist
  outside checkouts, including after worktree changes.
- Automated tests use injected synthetic provider data only as regressions.
- A fresh agent reads the documented skill and performs a realistic ordinary
  Gmail search/read and Calendar list/get with a selected real profile. No
  implementation hints or improvised workarounds. A clear login-required result
  establishes only fallback behavior; after human login repeat the same calls.
- For edit acceptance prepare a dry-run of a concrete test event first; actual
  mutation needs user authorization for that event. Record any untested live
  behavior as a gap rather than passing it based on mocks/dry-run.
- Commands: `uv run --frozen python -m unittest discover -s packages/google_workspace -p "test_*.py"`,
  `node --test tools/google-workspace/*.test.mjs`, `npm run check`,
  `npm test`, and skill frontmatter validation for changed skills.

## Risks, recovery and status

Google can revoke consent; requesting a profile does not guarantee live access.
Preserve credentials on auth errors. Never overwrite binding metadata to cure a
mismatch. The runtime cannot guarantee memory zeroization, so never persist private-pipe
contents and retain them only for the operation. API quotas, unavailable Gmail
for an account, and disabled Calendar/Gmail APIs remain explicit access errors.
Rollback is selecting the previous branch; new device profile data remains intact.

Joint alignment: Codex and Claude Code explicitly aligned on GWP-4 with no
blocking changes on 2026-09-14. Raw sessions are kept in local scratch.

Codex first review accepted the in-memory credential bridge and conditional API
adapter. GWP-2 resolves its main critiques: source is explicit; date-only inputs
require timezone; bindings use salted identities; consent uses verified candidate
promotion; raw wrappers require a profile and pin the verified token; attendees
use add/remove flags preserving objects; recurrence scope is always explicit.
The root chose immediate cleanup of newly failed candidates (existing generations
are preserved), 20/default and 100/max page results, query-bound continuation,
and no advanced query/typed creation in this revision.
Codex second review had no architectural objection. GWP-3 clarifies reuse versus
adoption, makes one reconciliation read deterministic, uses Gmail IDs instead of
unverified account-sensitive browser links, and adds raw-wrapper token isolation
acceptance.
Claude first review agreed with the architecture and raised six points. GWP-4
adds grant verification during adoption/setup, atomic wrapper+skill rollout, and
typed label IDs preserving unread/inbox search. Implementation uses Python and
reuses generic device_state.files directly. Its fixed-host HTTPS client follows
the reviewed route-planning deadline/response-bound pattern; route behavior and
private Maps-specific implementation need not be changed.

The shared-key concern is resolved by pinned upstream source evidence:
credential_store.rs get_or_create_key uses the stable gws-cli service plus OS
username, and resolve_key reuses a valid existing key on macOS/Windows. A shared
OS-user encryption key does not merge credential files or authenticated accounts.
Distinct directories/generations plus a fixed verified token provide account
isolation. No claim of separate per-profile Keychain keys is made. The global
Google lock prevents concurrent key initialization through repository wrappers.
Add A/B/A ciphertext-store/account-selection regressions; live second-account
consent remains unverified until exercised with two authorized accounts. Do not
run secret-dumping Keychain commands or synthetic live logins to manufacture proof.
Codex confirmed exact GWP-4 after reading Claude’s critique; Claude then
confirmed exact GWP-4 after reading Codex’s design and the recorded resolutions.
Reconciliation never starts consent or retries a mutation. Losing the shared
provider Keychain key can affect all profiles; separate keys are not promised.
Live acceptance evidence: a fresh consumer used the documented Gmail and Calendar
skills and ordinary `bin/google` commands on 2026-09-14. The synthetic user task
was to search `google/lifeng_wei` for the phrase `hotel reservation` during
September 1–13, and list the primary calendar during September 14–20, all in
America/Los_Angeles. It used the exclusive bounds September 14 and September 21.
After granting the documented execution permissions, both calls returned
PROFILE_NOT_FOUND. The first attempt exposed missing setup guidance. After fixing
the error response, the same fresh consumer repeated both exact calls and
confirmed they now supply the complete profile setup command and explain the
required primary Google email. Missing-profile fallback usability passes; this is
not a live retrieval pass. No profile was created and no login or Google mutation
was attempted. The same consumer repeated both commands against committed
implementation `ce75fb0` and confirmed the same actionable fallback. A selected
primary Google email and consent are still required.

Live gaps: search/read/thread and event list/get, real second-account isolation,
and an authorized test-event edit remain untested. After consent, repeat the same
read calls, then read a returned message/thread and event. For the authorized edit,
exercise preview followed by a single conditional update; inspect retained RSVP
state and text containing whitespace/Unicode. A message near a requested date
boundary should also verify the provider's epoch-second search behavior. These
provider behaviors cannot be established by injected regression fixtures.

Code review: Claude Code inspected the domain commands, wrappers, skills and docs
against GWP-4. It found one blocking malformed-HTML case that could omit trailing
text without warning. The decoder now reports incomplete HTML when hidden sections
are unclosed or mismatched, with a regression preserving the visible prefix.
The optional auth usage wording and missing-etag response test were also corrected.
Claude Code then reviewed the completed infrastructure and follow-up fixes at
commit `ce75fb0bf541837ed0d7385241a6ad577cbb4691` against GWP-4 on 2026-09-14.
Verdict: approved, no blocking issues; no file/tool access was blocked. The prior
HTML finding is resolved. Final review confirmed account verification, lock
discipline, private credential handling, conditional update headers, pinned
transport dependencies, and consent URL streaming. No PR has been created.

The initial review made two non-blocking suggestions: keep the raw auth-command guard aligned with
the pinned gws service parser if upstream global flags change, and add an explicit
depth bound to the transport's provider-error reason walker. The pinned 0.22.5
parser was checked and rejects the hypothetical bypass; no current bypass was
found. Neither suggestion was classified as a blocker. Review approval applies
to the recorded implementation commit and spec revision; this later documentation
update records evidence without changing implementation behavior.

Goal continuation on 2026-09-14: address those two suggestions without changing
the account, consent, or edit design. Raw commands will reject unsupported flags
before the service name; only the pinned `--api-version` prefix and public help/
version forms are accepted there. This makes the authentication boundary explicit
if upstream parsing later changes. Provider-error reason parsing will stop after
20 nested levels and retain a safe status-based error for deeper payloads. Add
focused regressions and ask the same Claude reviewer to review the follow-up
commit. Existing approval continues to apply only to `ce75fb0` until that review.
The follow-up regressions passed: 60 Python tests and 3 Node wrapper tests via
`npm run test:google`; `git diff --check` passed. The ordinary profile-list command
also returned a successful empty inventory. No Google account is configured yet.
Claude Code approved follow-up head `1ebc00aaf6eb355554aec5af3cf920ae25fa09e4`
against GWP-4, confirming both suggestions resolved with no new issues and no
blocked access. Fresh raw-tool acceptance retrieved `calendar.events.insert` and
`calendar.EventDateTime` schemas successfully without account access. It also
found that `schema --help` was treated as a schema path by upstream and returned
an error. Add local schema help, including method/type syntax and `--resolve-refs`,
then repeat those ordinary commands. This is public schema inspection only;
account read/edit acceptance remains pending.

The schema-help fix was committed at
`aa0688bd75297fc076d7a7037a64f15e61b4b6df`. Claude Code approved this head against
GWP-4 with no new issues or guard bypass and no blocked access. The current Google
suite passes 61 Python tests and 3 Node wrapper tests; `git diff --check` passes.
The fresh consumer repeated `bin/gws schema calendar.events.insert`,
`bin/gws schema --help`, and `bin/gws schema calendar.events.insert --resolve-refs`.
All exited successfully. Help now exposes method/type syntax and expansion; the
expanded schema includes the event time structure. The large expanded response
may be truncated by an agent's tool-output display, but the inspected start/end
details were visible. No authentication or Google account operation occurred.

Current handoff: local implementation, regression tests, public-schema acceptance,
and code review are complete. The goal remains active for live Gmail/Calendar
validation. The user selected profile `lifeng_wei` and supplied its exact primary
email privately on 2026-09-14. The ordinary profile setup command started one
consent flow and displayed its URL while waiting for the callback; Google's
sign-in page opened successfully. Consent was not completed. The live timeout
exposed an npm-launcher child that survived termination and kept capture pipes
open, preventing the command from returning. After targeted cleanup of that
attempt, setup returned LOGIN_TIMEOUT and the normal profile inventory confirmed
pending state with no saved credentials or verified access. After verified setup
succeeds, have a fresh consumer repeat the account
read tests. An actual edit requires a concrete authorized test event. Do not
label these untested account operations as passed or infer successful consent.

Timeout correction: root Codex and the same Claude Code reviewer inspected the
pinned launcher's inherited stdio and agreed to terminate its process tree. The
bridge now creates an isolated POSIX session and kills that process group on a
deadline; Windows uses the stock taskkill tree operation and a bounded fallback.
Both captured auth commands and ordinary raw commands use this cleanup. Reader
cleanup cannot block forever on an inherited pipe. LOGIN_TIMEOUT now omits the
expired link and returns the selected profile's complete login command. A local
launcher/grandchild regression verifies deadline return and child lock release in
both output modes; it is a subprocess regression, not Google consent acceptance.
`npm run test:google` passes 63 Python tests and 3 Node tests; `npm run check`
and `git diff --check` pass. Windows cleanup is not live-tested on this macOS host.
Claude Code approved corrected head
`b2f53a9e84d652bfbd3d50e41b630fb53448a699` against GWP-4, with no blocking
findings and no blocked tool access. Review checked process-tree cleanup, bounded
private capture, retained raw behavior and the child-lifetime regression. A fresh
consumer then repeated the original Gmail search and primary-calendar list using
only the documented skills and normal tools. Both returned LOGIN_REQUIRED with
the complete selected-profile login command. The consumer started that command
once; the consent URL appeared immediately and root opened it for user consent.
Consent was not completed. Login returned automatically with exit 1 and
LOGIN_TIMEOUT, explicitly expiring the link and providing the complete retry
command. No manual termination or login restart was needed. Summed tool-reported
wait time was 240.115 seconds, a lower bound rather than exact elapsed time.
The ordinary profile inventory then returned `lifeng_wei` pending,
`saved_credentials=false`, `live_verified=false`. Both exact read calls were
repeated once and returned LOGIN_REQUIRED (Gmail 0.429 seconds, Calendar 0.366
seconds). This fresh acceptance passes the login/timeout fallback only; mailbox
and event retrieval remain unverified. Wait for the user to be ready for secure
consent before starting another login. The later actual edit still needs a
concrete authorized event/change.
Root's process-name check confirmed no native gws process remained from this
feature worktree. The fresh consumer also noticed the inventory heading printed
`profile: None`; the renderer now uses its existing `(profiles)` label when no
single profile is selected. The same fresh consumer repeated normal inventory
and both original read commands at `df9fd7b`: the heading was corrected, inventory
exited 0, and both reads returned the correct actionable LOGIN_REQUIRED. It did
not start login again. Claude Code approved `df9fd7b` against GWP-4, with no
blocking findings and no permission denials. This latest implementation review
covers the heading correction and saved live evidence; subsequent documentation
only records these results. No PR has been created. Current next action is human
readiness for a fresh consent link, then repetition of the same account reads.

Automated verification on 2026-09-14: `npm run test:google` passed 58 Python tests
and 3 Node wrapper tests. `npm run check` passed. After building the browser
extension test prerequisite, `npm test` passed 311 tests with 89 optional browser
tests skipped. Earlier runs without local socket permission and without the
extension build were environment/setup failures, corrected before this result.
Changed/new skills passed frontmatter validation. `git diff --check` passed.
Regression fixtures cover source/profile token selection, credentials and path
boundaries, consent URL display before process completion, MIME and date handling,
conditional updates, and no mutation replay. They do not substitute for the live
gaps above.

## Supporting references

- [Pinned gws source](https://github.com/googleworkspace/cli/tree/v0.22.5).
- [Gmail filtering](https://developers.google.com/workspace/gmail/api/guides/filtering).
- [Calendar conditional writes](https://developers.google.com/workspace/calendar/api/guides/version-resources).
- [Calendar PATCH](https://developers.google.com/workspace/calendar/api/v3/reference/events/patch).
- [Calendar list overlap semantics](https://developers.google.com/workspace/calendar/api/v3/reference/events/list).
