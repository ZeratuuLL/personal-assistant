# Device-local saved state

Revision: D3. Status: corrections implemented and regression/live reuse acceptance
passed; independent review of the corrected PR is pending. Earlier D1/D2 evidence
is historical and does not establish acceptance of the corrected implementation.

## Objective and scope

The user wants saved credentials, authenticated browser profiles, and reusable
private tool data to belong to the OS user/device, independently of a clone or
worktree. Defaults should do this automatically; setup may migrate old data.
Deleting a worktree must not delete a connection. No new user configuration is
required for an ordinary installation on this Mac.

### Intended user experience

- An agent using an updated checkout, linked worktree or new clone on the same
  device can reuse the user's saved connection without copying private files or
  repeating account enrollment because the checkout changed.
- Switching or deleting checkouts does not remove the active saved connection.
  Concurrent agents cannot corrupt shared state or replace a newer valid token
  with an old checkout's copy.
- Existing authorization is preserved during migration. Ambiguous accounts,
  interrupted writes, busy state and unavailable storage produce useful errors
  while keeping recoverable originals. Missing setup or actual provider-expired
  consent remains distinct from a change of checkout.
- Ordinary tools read and update device-owned state. Old inactive browser profiles
  may remain in worktrees: their mere presence is not a failure. They must not
  become a silent fallback or the active source of credentials/session state.
- Status clearly separates saved configuration from verified live access. No
  promise is made that providers will keep a session signed in indefinitely.

D2 incorporates the user's explicit clarification that retained old profiles
are acceptable when current code uses device storage. D1's selected archival
implementation and completed cleanup remain valid; removal of every historical
copy in other development worktrees is not a completion requirement. This is a
clarification of the desired outcome, not a change to implementation or permission
to mutate other active worktrees.

At the baseline, Slack is the exception: `packages/slack/client.py` derives its config,
tokens and connection lock from `.data/slack` in the invoking checkout. Flights,
the browser bridge, the native credential helper, Maps and Google Workspace
already have device-local defaults. Flight migration deliberately preserves old
profiles; selected dormant originals and cleanup backups can be archived outside
checkouts without changing live sessions.

Change Slack's location, migration, locking and documentation. Add a small
maintenance interface and setup integration. Guard the Google Workspace config
override against checkout-local storage, and relocate the development flight
capture default. Preserve existing provider APIs, credential formats, scope and
consent. Do not modify other active worktrees, provider sessions, the native
helper, Maps Keychain code, or already-correct live profile locations.

Build outputs, dependencies, synthetic fixtures and task-selected output
artifacts are not reusable authentication state and may remain checkout-local.
Multiple independently selected Slack accounts are outside this change; conflicts
must be explicit rather than silently selecting another account.

## Storage policy and inventory

- macOS application data: `~/Library/Application Support/Personal Assistant/`.
  Slack settings, OAuth tokens and locks use its `slack/` child; private retained
  originals use its `archives/` child. Linux/Windows Slack defaults follow the
  existing browser bridge's XDG/LocalAppData conventions.
- Slack keeps its existing JSON token format, owner-only directories (0700) and
  files (0600). This is an explicit exception to the README's general Keychain
  recommendation, preserving the existing Slack contract for this location-only
  request. Keychain can store structured data; inability to do so is not the
  reason for this choice. No new plaintext exposure is introduced.
- Flight browser profiles/caches, browser bridge state and native signing/helper
  state remain in their existing application-data locations. Airline passwords
  and the Maps API key remain in their existing Keychain namespaces.
- Google Workspace retains its provider-managed user credential store and format.
  Reject a configured storage override inside any Git checkout before launching
  the provider or importing a client. Do not merely guard client import.
- New state and archive paths must be absolute, outside project Git checkouts (including
  linked worktrees and resolved symlink targets), owned by the OS user, and real
  directories. Reject symlinks in the managed subtree, foreign ownership and
  unexpected file types. Missing private directories are created safely.
  A Git repository managing the user's home/dotfiles does not disqualify device
  stores: for paths under the resolved home, stop the ancestor check before home.
  Nested project checkouts remain rejected; outside home use the full ancestor
  check. Apply the same rule to the Google Workspace provider directory.
- The development flight response capture uses an owner-only, unique device-local
  diagnostic file; it must not write new raw responses into `.data`.

## Slack discovery, transaction and locking

1. One stable device `slack/connection.lock` serializes migration, configuration,
   status, token reads/writes and each authenticated operation, including refresh.
   A stdio server holds it per operation, not for its entire lifetime. Preserve
   the existing injected-directory interface for isolated tests.
2. Discover the invoking checkout and the verified primary checkout from bounded
   Git common-directory/worktree metadata; support conventional, separate-git-dir
   and bare-backed worktrees. Discovery is complete with a primary, complete with
   no primary for a bare repository, or unavailable. Validate the primary's .git
   directory/file target against the real common directory, so another linked
   worker is never selected as primary. Explicit old roots are validated and may
   resolve unavailable maintenance scope. Missing/old Git, timeout, nonzero output
   and unsafe derived metadata report unavailable; invalid explicit paths fail.
   Never scan arbitrary device directories or mutate unrelated worktrees.
   Empirical D3 clarification, explicitly aligned with Claude: some separate Git
   directories do not record their non-bare primary's location. Their primary
   resolves when invoked directly; a linked worker reports incomplete discovery
   unless a verified primary entry or absolute `core.worktree` supplies that path.
   Existing device reuse still works and explicit `--from` supplies maintenance
   scope. A non-bare entry equal to the common Git directory is never treated as
   a checkout or mistaken for a bare primary. No filesystem search is performed.
3. Under the device lock, acquire every discovered legacy `connection.lock` in
   stable sorted order before reading/classifying candidate contents. Keep these
   legacy lock files and their inodes in place. Busy locks return an actionable
   error; no stale-lock eviction.
4. Validate all candidates and device config/token bindings before mutation.
   Different app/callback settings or different nonempty token records are a hard
   migration conflict, even for the same Slack app. Do not choose main, newest
   timestamp, or first writer. Identical candidates may be consolidated; a
   config-only source may accompany an otherwise matching connection. A saved
   token must belong to its config's client ID. Malformed/partial ambiguous state
   stops safely rather than requesting new consent.
5. Archive original private files outside the checkout, verify the copied bytes,
   then install the device config/token. A private journal is written *before*
   modifying device files and records the source, archive, expected hashes, and
   allowed target state. Every ordinary operation recovers/validates a pending
   transaction before using credentials. A per-file rename without a journal is
   insufficient: a crash between config and token publication must be recoverable.
6. After destination verification, persist a receipt of the original source
   hashes, then remove only unchanged, verified source files. Retain unrelated
   files unless separately archived; private argument/request files may be
   archived as well. Leave a nonsecret migration notice and the stable legacy
   lock. Never delete a changed source or overwrite unexpected device contents.
7. Receipts let cleanup resume after a later legitimate token rotation: compare
   stale source files with recorded migration hashes, not the current device
   token. Never import those stale files again. Partial source deletion and
   interrupted destination installation must be retryable; conflicts preserve
   originals/archives and produce a safe error.
8. No unlocked config-exists shortcut may bypass pending transaction recovery or
   explicit legacy conflict checks. Only static Git common-directory/root path
   resolution may be cached within a process. Pending-journal recovery and legacy
   credential content classification are re-evaluated under the device lock on every
   operation, including every request in a long-lived `bin/slack serve` process.

D3 refinements from independent review:

- Device credential files and archive files require owner-only permissions. Only
  non-credential files read from a legacy source may have ordinary permissions
  such as0644. They must still be owned, regular, bounded files. Extras never
  influence account selection. Errors name the affected path and remedy without
  contents; an unsupported first-migration extra can be moved aside before retry.
- First migration archives existing extras once. After a receipt exists, ordinary
  calls inspect credential files only and leave unrelated extras alone. Explicit
  `device-state migrate-slack` additionally archives such post-migration extras.
  New/changed extras never become a false account conflict; new/changed config or
  tokens still do. The original credential archive and receipt remain immutable
  across extras maintenance. Each additional archive uses a new private directory.
- Resolve a pending credential journal before receipt cleanup or extras work.
  Changed/new extras do not invalidate credential publication. Original extras
  are removed only when still equal to their verified archived bytes; other extras
  survive for explicit maintenance. Additional extras need no journal: archive,
  verify, reread/byte-match each source file, then unlink. A file outside that
  snapshot is never in the deletion set. A non-cooperating writer rewriting the
  same filename between the final check and unlink is an accepted narrow race;
  this is not an atomic compare-and-delete guarantee.
- Resolve static paths outside the device lock. Successful static resolution may
  be cached, but discovery failures and credential contents are not cached.
  Unavailable discovery does not block existing device state, configuration,
  status, manifest or tools. Known current/explicit credentials can migrate; an
  empty device/current checkout remains unconfigured with normal setup guidance.
  Both status outputs include `legacy_discovery`; authenticated operations warn
  on stderr when discovery is incomplete. Unavailable discovery cannot silently
  initiate automatic new consent; explicit login remains possible with a warning,
  or repair discovery/select the old checkout explicitly. Pending journals and
  known roots remain validated under shared locks on every operation.

All source-derived errors are sanitized. Never print tokens, OAuth parameters,
raw JSON exceptions, account contents, or secret hashes. Status distinguishes
saved configuration from live access and reports the device location.

## Maintenance, setup and legacy browser archives

Provide `bin/device-state status`, `migrate-slack [--from OLD_CHECKOUT]`, and
`archive-legacy [--from OLD_CHECKOUT]`. Help and output are short, stable and
actionable. Default roots are current+main as above; the archive action is
separate so an ordinary Slack operation never relocates browser profiles.

`npm run setup` calls Slack preparation after independent dependencies/build/install
steps finish. It surfaces safe structured connection errors. Busy state reports
installation complete with connection checking deferred and a retry instruction;
real conflict/storage errors still fail the overall result, identifying that the
installation completed but the connection remains unresolved.
Ordinary Slack operations also prepare their device store, so running setup is
not a prerequisite for the default. A missing connection retains the existing
setup guidance; migration reuses existing consent.

Archive only known legacy `.data/browser-profiles`, `.data/browser-profile-backups`,
`.data/cleanup-backups` and `.data/flight-captures` private data under selected roots. Move individual
stopped source/profile directories while holding their existing profile flocks;
leave stable `.locks` files in place. Refuse active flock owners, Chrome
`SingletonLock`, unversioned `.harness-lock`, unsafe links, or ambiguous types.
Preflight retained backups for those same live-state hazards before relocation.
Preserve original bytes under unique private external archive paths. Never
import them over live device profiles or delete existing device data. Report
busy/unhandled items explicitly; partial progress must be resumable and cannot
be reported as complete. Cross-filesystem moves need verified private staging
before deleting a source; a same-filesystem rename is preferred.

Archival refuses unavailable implicit discovery instead of claiming complete;
explicit `--from` supplies a bounded maintenance scope. A resolved bare primary
has no main checkout and permits ordinary archival. Old Git lacking porcelain
NUL output degrades to unavailable with the same explicit maintenance remedy.

The device-wide lock deliberately returns busy immediately, including while
another operation awaits consent (up to300s). This is a latency policy; bounded
asynchronous waiting is possible but outside this change. Wrapper commands retain
the caller's working directory and prepend the repository to child PYTHONPATH,
preserving relative argument-file inputs. Local input errors must not suggest
repairing provider consent. Both developer capture entry points use unique private
device directories for raw responses and metadata; repeat captures intentionally
preserve separate outputs.

This task includes safe relocation of the previously preserved cleanup backup
and dormant main-checkout originals after fixture verification, using the new
maintenance interface. Read file metadata or process/lock state as needed, never
print private file contents. Main remains unmodified source-wise; older code
must not be used to create a second Slack login after the one-way migration.

## Implementation sequence

1. Agree D1 between Codex and Claude and persist this reference before source edits.
2. Implement private paths, Slack storage/migration and shared locking; update the
   ordinary CLI and focused regression tests.
3. Add the separate maintenance/archive action and setup integration, provider
   path guard, diagnostic location, and user/developer docs.
4. Run focused failure/recovery tests and repository checks. Independently review
   the actual diff against this spec with Claude; resolve/review corrections.
5. Perform controlled device migration and fresh-agent ordinary-interface
   acceptance. Keep actual credentials and raw logs outside Git. Record outcomes
   and any remaining limits here before declaring completion.

## Acceptance and verification

- Two linked worktrees find the same device connection, including first migration
  from main; deleting either disposable checkout leaves saved state usable.
- A fresh unrelated clone reuses the populated device connection without copying
  private files or asking for consent again.
- Shared locking prevents simultaneous migration/configuration/refresh; legacy
  lock inodes survive, busy profiles/clients remain untouched.
- Migration is idempotent. Test interruption before/after every publication and
  cleanup phase, malformed/partial files, write failures, symlinks, permissions,
  distinct apps and same-app/different-token candidates.
- After migration/receipt, rotate the device token then resume cleanup of an
  unchanged old source: preserve the rotated token. Unexpected source changes
  or destination changes fail without loss.
- Archives and diagnostics are outside checkout and private; source removal only
  follows verification. Active live profile contents remain unchanged.
- Google Workspace rejects in-checkout overrides, including symlink targets,
  before subprocess launch; its existing readiness and replay behavior still pass.
- Fresh subagent uses the documented Slack skill and ordinary CLI for a realistic
  read-only task with real provider data. Separate fixture tests establish failure
  recovery; simulated credentials do not count as live acceptance. A clear actual
  login-required fallback is reported as such, not as successful saved-login reuse.
- Fresh subagent uses the documented maintenance status/action interface to verify
  the migration outcome without implementation hints or private file reads.

Commands: `uv run --frozen python -m unittest discover -s packages/slack -p 'test_*.py'`,
`uv run --frozen python -m unittest packages.device_state.test_archive packages.device_state.test_discovery`,
`node --test tools/google-workspace/harness.test.mjs`,
`npm run check`, `npm run build:browser-extension`, `npm test`. No provider writes,
messages, new consent, sign-outs or profile resets for tests.

## Alternatives, risks and recovery

Rejected: keeping legacy secret copies inside worktrees; default-only migration
that misses main from a new worktree; first-writer/newest-token selection; per-file
publication without recovery; changing the already-working Maps/native vault.
Existing private Slack JSON was chosen over a new Keychain backend to keep this
request focused on device ownership and preserve the provider's working format.

An older checkout still runs older code. Real promotion removes its local config;
use the updated code after migration. Archives preserve recovery data, but do not
restore an old refresh token after a provider has rotated it. Busy or conflicting
state is an actionable limitation, never permission to delete or reset it. No
automatic browser authentication or session-lifetime guarantee is part of this fix.

## Joint review record

- D3: the independent Claude PR reviewer identified blockers in legacy extras and
  Git discovery; safe fixtures reproduced all three. Codex and Claude exchanged
  two correction rounds and explicitly aligned on this revision before edits.
  Accepted the reviewer's recommendation to leave post-migration extras alone on
  ordinary calls, immutable credential archives/receipts, tri-state discovery,
  home-dotfiles boundary, typed setup busy result and expanded regression cases.
  Review of the final implemented head remains required; design alignment is not
  implementation approval.

The D1 alignment below records the original design discussion. D2 preserves that
implementation design and adds the user's clarified acceptance criterion above.
The independent PR review must assess these intended outcomes and the whole tool
surface, rather than assume the existing implementation inventory is exhaustive.

- Codex: explicitly supports D1 as written. Investigated current code and metadata;
  identified main-discovery, stale-token, legacy-copy and lock-inode failures.
- Claude: independent investigation and three review rounds completed. Explicitly
  aligned on D1 with one requested wording correction limiting caching to static
  root resolution. That correction is incorporated in item 8 above. Agreed the
  location-only Slack format, bounded main discovery, external archives, explicit
  conflicts, stable locks, receipts and per-operation recovery/classification.
- Resolution: same-app/different-token state is a hard conflict; no human decision
  is required to choose that preservation policy. Config-exists shortcuts cannot
  skip migration recovery/conflict checks. Journal precedes device publication.
- Implementation, test, fresh-consumer and final review results: recorded below.

## Implementation verification

Initial implementation is complete; independent code review and live acceptance
are pending. Slack/storage regression tests: 29 passed. Browser archive tests:
6 passed. Google Workspace launcher tests: 11 passed. TypeScript check passed.
After building the browser extension, repository tests passed: 300 passed,
89 optional browser/live fixtures skipped, zero failures. The first restricted
repository-test run could not open localhost test servers; rerunning with local
server permissions passed. No real saved state has been migrated at this point.

Additional recovery coverage: a different clone can complete a recorded pending
migration even if the initiating checkout was subsequently deleted. Recovery
follows only the private transaction journal's validated source and archive,
reacquires source locks when present, and never searches arbitrary directories.

### Initial implementation review and corrections

Claude reviewed source commit `41e25c41efb34da646c81870a8da0e8ab4db43ad`
against D1 and found one blocker: an arguments-only legacy directory was wrongly
treated as a conflicting connection. It is now archived without contributing a
connection choice; tokens without config still conflict. New tests cover both an
arguments-only source beside a real main connection and an otherwise unconfigured
device. An unrelated file named `MIGRATED` is also archived before replacing it
with the tool's notice, rather than silently overwritten.

Metadata inspection before live migration found rebuildable Playwright downloads
inside the preserved cleanup backup, including native-framework symlinks. These
downloads are within D1's existing dependency/cache exclusion. Archival and status
now skip only the known `cleanup-backups/*/flight-login-local-data/playwright-browsers`
subtree; private profile symlink checks remain strict. A fixture verifies the
download links stay untouched while private backup state moves and status becomes
clear. No private state or browser sessions have been touched during these checks.

Slack/storage regressions now pass 33 tests; archive regressions pass 6. Other
previous checks remain applicable because only Python migration/archive code and
documentation changed. Claude's requested follow-up review is pending. Setup
intentionally stops on a genuine connection conflict. Resumed archival may create
another external archive for remaining items; manifests preserve the source map.

### D1 final code review (historical)

Claude reviewed corrected source commit
`9338ca3903bf466a4c1d813d79a2127ce1a82eeb` against D1 and explicitly approved
with no blockers. The reviewer inspected the actual code and regression tests,
verified the prior blocker was fixed, and traced the affected archive/transaction
paths; tests were run by the implementing agent, not by the reviewer. No source
changes followed that reviewed commit until the independent PR review prompted
the D3 corrections. Its approval does not cover those later changes.
Independent post-PR review:
[PR #7](https://github.com/ZeratuuLL/personal-assistant/pull/7). The PR description
records the reviewed head, spec revision, Claude verdict, findings/disposition and
remaining blockers. Earlier approval is historical evidence and does not replace
that new review. Review transcripts and session metadata remain local, outside Git.

One non-blocking suggestion remains: the read-only status scan excludes any file
named `MIGRATED`, so it could under-report an unrelated lone file with that name.
The actual migration checks the marker's bytes and archives unrelated content
correctly. This case does not occur in the device's inspected legacy data.

### Device migration and fresh-consumer results

The ordinary `./bin/device-state migrate-slack` command completed successfully,
reusing the existing configured connection and preserving its 42 original private
files outside the checkout. The old Slack directory now contains only the stable
connection lock and the nonsecret migration notice. No new consent was started.

The ordinary `./bin/device-state archive-legacy` command completed successfully
and created two private external archives for old browser profiles and preserved
cleanup/profile backups. Existing live device profiles were left in place.
Rebuildable downloaded-browser files and stable old lock trees remain as designed.
Metadata verification found all inspected archive/state directories owner-only
(0700), all regular files owner-only (0600), current-user ownership, and no links
or unexpected types. No credentials or session contents were printed.

A fresh maintenance consumer read the documented guide and used only
`./bin/device-state status` before and after migration. It first observed three
legacy categories and no configured device Slack store; afterward it observed
`slack_configured: true` and `legacy_locations: []`. Both ordinary calls passed
after normal execution permission approval for the existing runtime cache. This
verifies the current/main checkout maintenance scope, not unrelated old clones
or live provider access. Fixture tests separately cover linked-worktree discovery,
checkout deletion and reuse from an unrelated clone.

A separate fresh Slack consumer read the documented skill without implementation
hints and attempted normal CLI help and `./bin/slack tools`. Restricted execution
could not access the existing runtime cache. Automatic approval review rejected
the consumer's escalation, including a retry with the acceptance requirement
explained, stating that the user had authorized code investigation but not this
Slack provider operation. No workaround, new consent, provider content change or
authentication reset was attempted. The parent initially received approval for
help only, which did not establish live access. Live acceptance was correctly
recorded as blocked until the user explicitly authorized the connection check.

After that authorization, the same fresh Slack consumer ran the documented
`./bin/slack tools` command from the worktree with standard execution permission
approval. It exited 0 and returned authenticated tool names and schemas, including
channel search, channel/thread reading, canvas reading and file reading. No
login-required response, fresh consent, provider error or new sign-in occurred.
This **passes live saved-connection reuse and tool discovery**. Transparent token
refresh, if any, was not distinguished from unchanged-token reuse. The consumer
did not inspect implementation or credential/session files, invoke content tools,
send messages or change provider content. Catalog display truncation prevented a
complete tool count, which is not part of the acceptance claim. No live content
retrieval or write behavior is claimed as tested by this storage-location change.

Final applicable checks: Slack/storage 33 passed; archive 6 passed; Google
Workspace 11 passed; TypeScript check and extension build passed; repository
tests 300 passed, 89 optional fixtures skipped, zero failures. Main source remains
unchanged. Use this updated branch for Slack until the change is merged, because
older code still looks for the removed checkout-local connection files.

### D3 corrections and renewed verification

The independent PR review found three blockers: ordinary-permission legacy
arguments prevented reuse, new post-migration extras created false account
conflicts, and unsupported/unavailable Git discovery gated a working device
connection. D3 implements the jointly agreed corrections above. Adjacent fixes
cover home-dotfiles storage, both capture entry points, setup sequencing and
typed failures, caller-relative argument paths, and actionable local errors.
Immediate busy remains a documented policy, not a promise of automatic waiting.

Slack/storage: 44 tests passed. Maintenance/archive/discovery: 15 passed, including
real disposable Git repositories for bare and separate metadata layouts. Google
Workspace: 12 passed. TypeScript check and extension build passed. Full repository
suite: 311 passed, 89 optional fixtures skipped, zero failures. Setup fixtures use
actual subprocess stderr/exit codes for busy and error handling. An initial full
test attempt overlapped dependency reinstallation and failed module resolution;
the suite passed after setup finished. No failure scenario touched live credentials.

A fresh consumer, given only a realistic setup-and-connection request and the
documentation, completed ordinary repository setup and Slack status/tool discovery.
Setup reported installation complete and saved state prepared; status identified
the device store and complete legacy discovery; live tool discovery exited0 with
tool schemas. Normal runtime-cache execution permissions were required. No new
login, consent, credential inspection or provider content/write operation occurred.
This establishes current-checkout setup and live saved-connection reuse, not future
session validity, password recovery or all-provider access. Exact commands and
raw output remain in local scratch. The PR description is the durable final
review record for the corrected head and D3, including finding dispositions and
any remaining blockers; prior approval does not cover this correction.
