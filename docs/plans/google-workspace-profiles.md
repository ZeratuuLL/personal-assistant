# GWP-5.1: official Google libraries with source/profile isolation

Revision: GWP-5.1, implemented on 2026-09-14; authenticated Gmail and Calendar reads, saved-login reuse, live creation and conditional editing verified; Claude review and final acceptance record complete. This plan also serves as the reference spec. It replaces GWP-4's gws credential/execution design at the user's explicit request for official Google auth and API client libraries. Historical reviews and prior fallback evidence remain in [GWP-4 history](google-workspace-profiles-gwp4-history.md).

## Objective, scope, constraints

Provide Gmail search/read/thread with date, literal keyword, from/to and label filters, and Calendar enumeration/list/get/conditional edit. A source/profile alias remains bound immutably to a verified primary email. Add typed label listing, free/busy and event creation to preserve existing scheduling capabilities while removing gws. No Gmail writes, delete, attachment downloads, recurrence restructuring, automation, browser scraping, ADC/default accounts or plaintext token files. All account operations require --source google --profile NAME. Ordinary operations use locked Python and official Google libraries; external Chrome/default browser is needed only for explicit OAuth consent.

## Dependencies and API architecture

Pin google-api-python-client 2.200.0, google-auth 2.58.0, google-auth-oauthlib 1.4.1 and keyring 25.7.0 in pyproject/uv.lock, locking transitives. Use static bundled Gmail v1 / Calendar v3 discovery with cache_discovery=False, static_discovery=True and no network discovery or developer key.

Session exposes generated gmail and calendar resource objects and an executor. Domain code constructs actual generated requests, e.g. gmail.users().messages().list(userId='me',...) and calendar.events().patch(...). Executor calls HttpRequest.execute(http=bounded_transport,num_retries=0), then validates dict result. No extracting URI and bypassing execute. Generated SDK owns request construction/serialization and deserialization; existing fixed-host HTTPS transport owns deadlines, TLS, DNS, response bounds and safe error mapping. Build without refreshable credentials or AuthorizedHttp. A token-only google.oauth2.credentials.Credentials.apply(headers) applies the frozen token inside the transport. No refresh or replay after API dispatch.

Permit fixed Google API hosts gmail.googleapis.com and www.googleapis.com, and fixed oauth2.googleapis.com OAuth endpoints. No arbitrary endpoints, redirects, batch or media. Retain 120-second operation budget, 1100-request bound, 8MiB decoded API response cap, 128KiB OAuth cap and bounded input bodies/URLs. Accept the SDK's documented/observed long-GET transformation into POST with x-http-method-override: GET only for a logically read operation on its validated generated URI; validate URL, logical operation, override body and host before applying any bearer credential; validate form-body bounds and absence of credential selectors. This preserves long and Unicode literal filters. The executor classifies writes by the approved logical operation, not HTTP verb alone.

412 maps CONFLICT. Network ambiguity after write dispatch, 5xx, oversized or malformed successful write response maps WRITE_OUTCOME_UNKNOWN. One attempted mutation and at most one domain reconciliation GET within remaining deadline; never replay or auto-login. SDK exceptions, URLs, provider bodies and credentials never appear in output. Definite rejection uses safe auth/scope/access/API-disabled codes.

## OAuth and credential lifecycle

Use InstalledAppFlow.from_client_config(...,autogenerate_code_verifier=True), authorization_url and fetch_token for OAuth/PKCE/state. Inject a bounded requests-compatible transport into the OAuth session token exchange and a bounded google.auth.transport.Request into explicit Credentials.refresh. The injected auth transport permits exactly one token-endpoint request per explicit refresh or consent exchange and rejects a second request safely, preventing SDK-internal refresh retries. Validate fixed auth/token endpoints, disable redirects and ambient netrc/credential/default-account behavior. Reject existing dangerous token/ADC/client/config/keyring/log overrides rather than silently changing identity. Do not mutate global environment or oauthlib secure-transport settings. The callback code is supplied to fetch_token with the existing redirect_uri and state already validated; no insecure global override.

A thin callback listener binds 127.0.0.1, ephemeral port, exact path, one absolute 20-minute window. Print URL and expiration promptly. Best-effort launch external Google Chrome on macOS using the known application name (without shell interpolation), with standard default browser fallback; printed URL always remains usable. No extension/CUA dependency. Wrong path, favicon, malformed/incomplete/wrong-state requests do not consume consent or extend deadline. Matching denial terminates; accept exactly one matching authorization code. Bound request parsing, protect against slow local clients, and close server on all terminal paths. Browser confirmation says callback received while verification is pending, never claims saved authorization prematurely. Accept a valid callback within the 20-minute listener window, then close the listener and give token exchange, scope/identity verification and promotion a separate 120-second budget. This prevents a valid late callback from losing its verification allowance. Non-macOS uses the standard external default browser without a Chrome-specific launch attempt.

Explicitly instantiate known secure keyring backends: macOS Keychain, Windows Credential Locker, Linux Secret Service. Never auto-discover a configurable, chained, file/plaintext or unknown backend; fail actionably if secure storage is unavailable/locked. Use service personal-assistant.google.PROFILE and username random-generation. Store bounded authorized-user refresh material only (refresh token, Desktop client ID/secret, actual authorized scopes and supported required reauth fields), excluding access token, expiry, email and binding digest. Disk contains private client JSON and salted binding metadata only. Never log credential payloads.

Under device-wide lock, read selected Keychain generation once, construct explicit Credentials, refresh before identity/data, verify actual granted scopes from fresh token response or bounded POST tokeninfo using Authorization: Bearer in the header and an empty form body (never token URL/log), matching Google's official Node auth library getTokenInfo. Request Gmail readonly, Calendar readonly and Calendar events scopes. Accepted capability equivalents: Gmail read = gmail.readonly, gmail.modify or https://mail.google.com/; Calendar enumeration/read/freebusy = calendar.readonly or calendar; event edit/create = calendar.events or calendar (Google scope names use https://www.googleapis.com/auth/ prefix unless fully qualified). Requested scopes and saved scope claims are not grant proof. Verify Gmail users.getProfile primary email matches immutable salted digest; only then run domain callback with that frozen token. If refresh rotates refresh token, verify and promote a new generation atomically rather than mutate the selected secret.

Promotion order: consent and scope/identity verification in memory, write candidate Keychain generation, atomically select v2 manifest. Failure preserves selected generation and old files; remove only the owned unselected candidate/secret. Keep previous generations. No broad credential cleanup. Python cannot promise memory zeroization.

## Profile v2 and migration

Preserve profile alias syntax, immutable salted identity, path/permission checks, shared lock, atomic generation selection and private storage outside Git across branches. Read v1 pending and established bindings without modifying their existing identity. Pending profile stays pending until explicit setup/login establishes v2. Established v1 returns REAUTHORIZATION_REQUIRED; never decrypt/export/import gws tokens. Explicit login reuses validated Desktop client JSON if available but verifies same identity before v2 promotion; failed login preserves v1 manifest and gws files. Adopt is retired with precise auth-login migration guidance, no binding changes.

profile list/auth status inspect metadata only, never open Keychain or trigger consent: report status, saved_reference and live_status=not_checked (live_verified=null), distinguishing v1 reauthorization. Do not imply secret existence from a saved reference. auth check reads Keychain, refreshes, verifies scopes and identity but never starts consent. Missing secret returns LOGIN_REQUIRED. Current selected user's profile remains reserved; keep their private primary email out of tracked docs.

## User-facing behavior and compatibility

Preserve GWP-4 Gmail normalization, exact date bounds, AND literal/from/to/label query semantics, local internalDate filtering, MIME decoding and attachment disclosure, pagination/query/profile binding, useful coverage and JSON/plain-text envelopes. Preserve Calendar time/recurrence validation, overlap semantics, calendar access checks, patch If-Match, explicit --scope and --send-updates, dry-run, attendee/RSVP preservation, all-day conversion and reconciliation.

Add typed gmail labels. Add calendar freebusy with repeatable --calendar and bounded --after/--before/--timezone. Add calendar create --calendar --title --start --end [--timezone] [--description] [--location] [--attendee repeatable] --send-updates all|externalOnly|none [--google-meet] [--event-id] [--dry-run]. Reject invalid inputs before auth. Normal creation supports ordinary nonrecurring events, complete time pairs and deliberate notification mode. Generate valid stable event ID before dispatch if absent; Google Meet uses stable conference request ID and conferenceDataVersion=1. One INSERT and at most one reconciliation GET; uncertain response exposes the stable event ID for safe lookup, no replay. Creation and freebusy preserve per-calendar errors and coverage; no false full availability on partial provider errors.

Keep bin/gws as a Python compatibility shim for only documented labels.list, freebusy.query, events.insert (original params/body JSON format and raw successful JSON shape), plus help/version, auth status/check/login delegation only, and local schema. Auth export/logout remain rejected. Route through same validation/session/SDK executor and write handling. Compatibility insert requires explicit sendUpdates. Insert accepts a bounded allowlisted normal-event payload including attendees, recurrence and conferenceData fields formerly documented; perform time/calendar/write validation and stable ID handling, reject unsupported/special types and unsafe fields before auth. Do not expose a generic public API dispatcher. Unsupported legacy commands fail before auth with GWS_REPLACED and typed replacement guidance. Remove Node gws dependency/harness from runtime and update package scripts.

bin/google schema SERVICE.RESOURCE.METHOD or SERVICE.Schema [--resolve-refs] reads any Gmail/Calendar definition from pinned static discovery locally without auth, including calendar.events.list, calendar.events.insert, calendar.freebusy.query and calendar.EventDateTime. Bound/cycle-safe ref expansion. Preserve --help/version access. Update Gmail/Calendar/scheduling skills and setup docs together so ordinary callers use typed commands.

## Implementation, verification and risks

1. Save agreed GWP-5 tracked plan/spec and historical GWP-4 review separately; record provider alignment and critique resolution.
2. Add pinned dependencies and bounded SDK executor. Convert generated requests without changing domain algorithms. Build secure storage, official consent/refresh, v2 migration and session identity. Keep ownership of writer files disjoint or use separate worker worktree.
3. Add typed compatibility capabilities, wrappers/schema, skill/docs updates.
4. Run focused regressions and required repository checks. Tests use real SDK request construction with injected transport and fake keyring/OAuth for deterministic regression, never claim that as live acceptance.
5. Request independent Claude code review, inspect evidence, fix findings and re-review affected final commit/spec.
6. Fresh consumer subagent uses skills/normal commands for realistic Gmail and Calendar tasks. Login-required is fallback only; explicit human consent then repeat exact reads. Concrete authorized event required for live dry-run/edit/create; prepare reviewable action before final permission when needed. Second real account isolation remains unverified until another authorized account exists. Record precise evidence/limits, never claim completion of untested authenticated behavior.

Regression coverage: actual SDK URI/query/body/If-Match and long read override, one write on401/500/network/invalid2xx with no refresh/retry, Gmail/Calendar domain invariants, secure backend rejection, no secret status lookup, keychain missing/locked, v1pending/v1established and failure preservation, wrong account/grants, rotation, atomic promotion, listener stray requests/state/PKCE/timeout/cancel/cleanup, no secret logs, exact compatibility shapes and auth-free schema. Run npm run test:google, npm run check, skill validation and full npm test where applicable, then git diff --check. Live acceptance uses real provider responses only.

Risks: larger locked dependencies; SDK public transport interface and method-override validated against exact pinned source; explicitly selected secure backends may be unavailable on some hosts; Google consent still requires human action and Desktop client setup. No silent legacy-token migration. Rollback code can preserve all old metadata/files; never downgrade/overwrite v2 state as v1.

## Expected files

Rewrite bridge/session/profile credential handling and introduce official OAuth/Keychain modules. Replace transport API dispatch with SDK executor; Gmail and Calendar domain call sites change, but date/MIME/normalization/recurrence algorithms remain bounded and preserved. Extend CLI and ancillary operations/schema/compatibility modules; replace bin/gws runtime, update Google package scripts/dependencies, three Google skills and setup docs. Port infrastructure/domain regressions and add SDK/OAuth/interface cases. No unrelated provider changes.

## Preserved detailed domain contracts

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


## Joint planning record

Codex and Claude Code explicitly aligned GWP-5 after exchanging proposals and two critique rounds on 2026-09-14. The final agreed design draft SHA-256 was `4e9d5731c84e46f5a99241d65eb2f0b781c41c4e6419753fbf426ad81dc7f23d`; this tracked file adds status, the unchanged detailed domain contracts and this record. Session metadata and raw outputs remain in ignored local scratch, not Git.

Resolved critiques: generated resource methods plus real SDK execute instead of a path-string adapter; support safe long-GET override after actual pinned-SDK reproduction; typed scheduling capabilities with a narrow compatibility shim and all local Gmail/Calendar schemas; Chrome preference with portable fallback; status reads metadata only; secure backend selection and filtered refresh material; preserved v1 bindings with explicit reauthorization; fresh scope proof and verified refresh rotation; one token-endpoint request gate; 20-minute callback window followed by separate 120-second verification; explicit legacy sendUpdates and restricted auth delegation. Google official Node auth source confirmed the existing Bearer-header/empty-body POST tokeninfo shape.

Prior GWP-4 code-review verdicts apply only to their recorded commits; they do not cover the new OAuth/SDK implementation. GWP-5 review and consumer results are recorded below. Second-account live isolation remains unverified; subsequent live mutation acceptance is recorded below.

## GWP-5 implementation and validation progress

The official SDK, OAuth/Keychain, and typed interface implementations are integrated
on the local feature branch. The legacy Node gws runtime has been removed. Root
review reproduced non-finite JSON acceptance by the SDK; strict bounded JSON
validation now rejects it before SDK deserialization. Ancillary operations use one
canonical implementation. Existing CLI recovery/rendering regressions were ported
to the new compatibility interface rather than discarded.

Verification on 2026-09-14: `npm run test:google` passed all 94 Python tests,
including real generated SDK requests with synthetic HTTP, real loopback callback
requests, scope/identity and generation-failure checks, single-attempt writes,
response bounds, and restored CLI contracts. `npm run check` passed; `npm test`
passed 311 tests with 89 optional tests skipped (the unrelated TypeScript code was
unchanged by the migration). All three Google skills passed frontmatter validation.
`git diff --check` passed. These regressions do not establish real provider access.

A fresh consumer read the Gmail/Calendar/scheduling skills and used only the ordinary
interface. The Gmail search for literal `hotel reservation`, September 1 inclusive
to September 14 exclusive in `America/Los_Angeles`, limit 20, returned
`LOGIN_REQUIRED` with the selected profile's exact `auth login` command. The
independent primary-calendar list for September 14 inclusive to September 21
exclusive, same timezone and limit, returned the same actionable fallback. Both
commands first needed device execution permission after sandbox uv-cache denial;
the identical permitted retries reached the real tool response. No consent, message
body, event retrieval or mutation occurred in this initial consumer run.

Human consent subsequently completed through external Chrome. The callback,
official token exchange, scope and account verification, Keychain save, and v2
promotion succeeded at code head `4a9d5d9b2494722d26b0f8cab5bbc8a1c9065d23`.
The normal login command exited 0 with established/verified status. The fresh
consumer repeated both exact read commands: Gmail exited 0 with zero matching
messages and complete coverage; Calendar exited 0 with 11 events and complete
coverage, including timed, all-day, and recurring-instance results. Concurrent
calls correctly returned actionable `BUSY`; the identical sequential retry passed.

To cover the empty-search gap, the same consumer searched the same Gmail interval
without a keyword and with limit 1. It returned one message and disclosed partial
coverage with continuation. Ordinary `gmail read` and `gmail thread` calls using
the returned identifiers both exited 0 with readable decoded non-Latin text; the
thread contained one message and disclosed complete coverage and whole-thread
scope. Private contents and identifiers are omitted from this tracked record.
At that checkpoint, live edits/creation and second-account isolation remained unverified.

Additional fresh-consumer reads also passed at the same code head: label discovery
returned 23 labels with complete coverage; primary-calendar free/busy for
September 14, 09:00–17:00 in `America/Los_Angeles` returned three busy intervals
with complete coverage and no calendar errors. A search combining a known
message's sender, the verified recipient, a literal phrase and the original date
interval returned that message with complete coverage. The ordinary creation
dry-run produced a concrete five-minute past test-event preview and explicitly
reported that no event was created. Actual create/edit approval was pending at that checkpoint; a
preview is not evidence of a successful mutation.

Independent Claude Code reviewed head
`4a9d5d9b2494722d26b0f8cab5bbc8a1c9065d23` against GWP-5. One finding remained at that head:
synchronous native Keychain calls can exceed the operation deadline while an OS
credential prompt waits. No other blocking findings were reported. The proposed
spec carve-out and daemon-thread workaround were rejected in joint discussion;
a bounded helper preserves the existing contract and avoids an abandoned native
write. This affected design was jointly aligned as GWP-5.1 before implementation.
The final review must cover the corrected commit and spec. No PR has been created.

## GWP-5.1: bounded native credential operations

Revision GWP-5.1, agreed on 2026-09-14. All GWP-5 behavior remains unchanged except the following implementation refinement. It resolves the confirmed native-Keychain deadline gap without weakening the 120-second operation budget. Both Codex and Claude explicitly aligned this identified addendum before implementation.

CredentialStore production read/write/delete use a small repository-owned Python helper running the same pinned keyring and locked Python runtime. The helper performs exactly one validated operation with the explicitly selected secure OS backend and exits. This introduces no external CLI/product and does not replace Google auth/API libraries. Status/list never spawn it. Tests may inject fake backend/runner; no production helper/backend override flag.

The parent supplies source-scoped profile and random generation plus the operation through bounded private stdin JSON; write payloads carry only validated refresh material. Read payloads return through bounded private stdout JSON. No secret or token appears in argv, environment, disk, logs, tracebacks or user errors. The helper validates the protocol and known application service namespace again; callers cannot select arbitrary Keychain services. Use an isolated interpreter/import path and controlled environment without PYTHONPATH/PYTHONHOME, keyring/backend, ADC/token or auth-debug overrides. Preserve only OS runtime and secure-store connection settings needed by the approved backend. Do not use keyring discovery or a plaintext fallback.

All helper startup, I/O, wait and cleanup share the caller's existing Deadline. Each native operation also has a maximum of 30 seconds (or the smaller remaining budget), reserving time inside that allowance for termination/reaping. Bound both stdout and stderr while draining concurrently. A blocked call, oversized/malformed output, child failure or cancellation kills and reaps only the owned helper/process group using platform-appropriate mechanisms, with bounded teardown and no inherited-pipe hang. Never use a daemon thread to leave a native write running after reporting failure. Report a safe actionable Keychain error/timeout; no automatic Google consent or operation replay.

A native write can commit near a timeout or interruption; process termination is not a rollback guarantee. On any unconfirmed native write, never promote that generation. Preserve the previously selected credentials and binding. Retain the owned candidate's nonsecret metadata if its exact secret cleanup cannot be confirmed within the remaining budget. Never start an unbounded cleanup after expiry and never delete potentially selected or unidentified entries. Only a positively confirmed candidate write followed by the existing verified-identity atomic manifest selection establishes authorization. A post-selection filesystem error must preserve the selected secret. No new global cleanup command or automatic broad recovery is added.

Read selected generation exactly once, then official refresh/scope/identity verification and frozen-token data dispatch stay unchanged. Rotation still uses a new verified generation. Returning control within the process deadline is distinct from proving a native OS dialog was dismissed; do not claim dialog cleanup without live evidence. Existing completed consent/profile data uses the same v2 format and Keychain names—no second migration or reauthorization is required by this helper refinement.

Regression acceptance: a synthetic blocking helper returns within a reduced test deadline and is reaped; child/descendant-held pipes cannot hang the caller; oversized stdout/stderr are bounded/redacted; timeout/cancellation and a simulated write-before-timeout never promote or delete the old selection; unconfirmed candidate cleanup retains metadata; one read/no retry and A/B identity checks remain; helper rejects arbitrary service/backend/protocol selectors; argv/env/logs contain no secret. Keep the real SDK/OAuth/domain/interface regressions. Fresh ordinary-tool consumer acceptance remains required, and after human consent repeat the same selected Gmail/Calendar reads. Live OS-prompt dismissal is a separate unverified condition until observed.

Joint-discussion clarifications: the helper is a process isolation and timeout boundary, not an OS sandbox. Use a fixed versioned protocol, an empty private working directory, and closed inherited descriptors. Deletion must distinguish confirmed deleted/missing from unconfirmed failure. Once a secret write starts, promotion owns candidate cleanup; the outer login handler must not remove a candidate retained after uncertain cleanup. Repeated failed operations may leave unused candidate secrets/metadata; automatic recovery or later-login deletion is deferred, preserving the addendum's no-broad-cleanup scope. Parent-controlled cancellation/timeout kills and reaps the helper within the reserved allowance. An abrupt parent crash can leave a one-shot native call running until it returns; it cannot promote a selector or modify the selected generation. No portable supervisor/job-object guarantee is claimed for that crash case.

Alignment record: both original planning participants explicitly aligned the exact clarification-appended GWP-5.1 draft (SHA-256 `0fd67bf1746ba59f0cb5ed5fa70cdbe0a8f60d5d90200337ce036119e408ab7f`). Codex identified the unconfirmed-deletion and outer-login double-cleanup defects; Claude traced and agreed with that evidence. The helper preserves the original operation budget rather than weakening the spec, and treats uncertain writes conservatively. Automatic orphan cleanup is deferred. Raw outputs and provider session identifiers stay outside Git. Implementation sequence: add the private one-shot helper and bounded parent, pass shared deadlines and correct cleanup ownership, run focused regressions, integrate, repeat ordinary-tool live reads using the existing saved login, and obtain independent Claude review of the final code/spec.

## GWP-5.1 integration evidence

The bounded helper and cleanup correction were integrated at code commit
`563fcfae82ca2c3a415f87725de42b8c2581713a`. Production secure-store accesses use
the fixed one-operation protocol and preserve existing v2 storage names. Native
timeout/cancellation never promotes an uncertain candidate; cancelled writes start
no further native cleanup. Corrupt saved material still returns `LOGIN_REQUIRED`
with auth-login guidance; malformed helper envelopes return safe Keychain errors.

All 109 Google tests passed on the integrated tree, including 15 new helper and
cleanup tests. Synthetic child processes exercise blocking calls and stdin, output
bounds, malformed responses, cancellation, descendant-held pipes, and a simulated
write before timeout. Existing real-SDK/OAuth/domain/interface regressions remain.
`npm run check` and `git diff --check` passed. The earlier full repository run
passed 311 tests with 89 optional skips; no TypeScript code changed afterward.
These are regression results, not live OS-prompt or provider-write acceptance.

Windows process termination and anonymous-pipe branches are implemented but have
not been live-tested on Windows. Native OS dialog dismissal remains unverified.
The agreed abrupt-parent-crash and retained-orphan limitations still apply.

A fresh consumer then repeated the ordinary Gmail/Calendar commands using the
existing saved login and no implementation inspection. All five calls exited 0:
the exact literal search returned zero matches with complete coverage; the
primary-calendar list returned 11 events with complete coverage; the newest-mail
search returned one message and disclosed continuation; message reading returned
decoded text without warnings/truncation; and thread reading returned one complete
message. No new consent was required. Initial sandbox uv-cache restrictions were
resolved through normal execution permissions. No private content or provider
identifiers are stored in this record.

Claude Code reviewed head `a62ce7b4038085e3da96f3ddfd21703e3329671b` against
GWP-5.1 and found no blocking issues. Two comments were clarified: Python stream
redirection does not suppress native fd writes, which the parent bounds and never
echoes; and candidate-deletion confirmation also defends against injected stores.
Native fd redirection remains a non-blocking suggestion, with no observed live
failure. The [final review record](../reviews/google-workspace-gwp5.1.md) records Claude's no-blocking-findings verdict for exact head `3dc414a317934e48a62fecb5e08353cf1194ee1d`, the accepted comment dispositions, test evidence, successful fresh saved-login acceptance, and remaining live-write/platform limits.

An additional independent consumer acceptance task exercised a real existing-event
edit preview after goal resumption. Calendar list, `calendar get`, and
`calendar edit --dry-run` all exited 0 with the observed ID/current etag and
explicit event scope. Only the proposed title changed; dates and attendees were
preserved, and the result explicitly identified the preview. This validates the
read/validation/preview path with real provider data. Actual create/edit was still pending at that checkpoint; no mutation is claimed
for that preview task.

## Final authorized live-write acceptance

A subsequent concrete user scheduling request supplied authorization for a real
calendar event, replacing the earlier synthetic test proposal. The independent
consumer checked duplicates/availability, created the requested nonrecurring
event, used its current etag and explicit event scope to add the requested
location and concise context via conditional edit, then read the event again.
All commands exited 0. The create/edit results were confirmed; the edit changed
only description/location and advanced the etag; final retrieval matched the
new etag, requested title, start/end, timezone, location and description. No
attendees/Meet were requested; sendUpdates was explicitly none. No mutation was
retried and no uncertain outcome occurred. Private event details and booking
references are intentionally excluded from tracked artifacts.

The previously missing live create/edit acceptance is now complete. Source code
remains exactly as reviewed by Claude at `3dc414a317934e48a62fecb5e08353cf1194ee1d`;
subsequent commits only update documentation/evidence. The local branch is ready
with the documented second-account/platform limits, no pending required inputs,
and no PR/push/merge. See the [final review record](../reviews/google-workspace-gwp5.1.md).
