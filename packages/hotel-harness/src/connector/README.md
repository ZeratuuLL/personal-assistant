# Local Hotels operation framework

These modules are integration surfaces. The public commands
(`search`, `open`, `rooms`, `points`), each signing in by itself,
run through them via `H/src/providers/connector-run.ts`; `auth reauthorize` and
`browser activate` are gone. No module here installs, repairs, activates or replaces the
connector: that is `npm run hotel-connector`.

`LocalHotelOperation.open` reads the profile name's neutral connection
(`hotels/<profile>/.hotel-browser-bridge`) using the shared codec, negotiates required methods/capabilities, and uses N1's typed
client. Different CLI logic versions share the same connector release/build.
The absolute deadline includes admission and survives explicit reconnect. Calls
are never replayed. A cancelled admission keeps its listener until N1 returns the
bounded admission result, then cancels that exact owner; missing responses remain
uncertain until the connector settles its operation. Always close the operation
in a `finally` block. An unconfirmed cleanup is a failure, not a released lease.
A refused call throws `ConnectorError` with the fixed code. On the incumbent
Hotels 1.0 installation, an IHG results-read `document-changed` refusal may also
carry that connector's closed `diagnostic`. `client.ts` revalidates it on receipt
against the closed schema in `core-contract.ts`. It is value-free evidence for the
IHG step suffix only, never a reason to retry or continue.

Every hotel run opens its operation on the `primitive` method alone
(`providers/connector-run.ts`), which requires `browser-primitives.v1`; an
installation without it is refused as update-required. At admission `open` opens
one grant on the source's lane for the operation, bounded by the operation
deadline. Providers reach Chrome only through that grant (`operation.primitive`,
`operation.primitives()`); the extension holds no provider knowledge.

`LocalHotelState` uses short transactions that lock only their own `(source, profile)`.
Every provider reserves attempts under its target lock and reads the neutral connection,
its settings, ancestors and discovery without the shared lock; every private-file,
ownership, discovery and snapshot check still applies, and drift is `PROFILE_MISMATCH` at
the next revalidation. Target locks are fail-fast (`PROFILE_BUSY`), and no provider's
transaction takes the shared lock. No transaction
accepts a browser or asynchronous work callback. Snapshots include the connection,
discovery and the common attempt record (`.hotel-auth-attempt.json`, `hotel-state/src/auth-attempt.ts`);
account-binding and retired suppression files are never read or imported.
Admission, human waits, accessor invocation and provider work run outside the locks,
followed by revalidation. Device tokens, snapshots, resume proofs and retained
references are private; never add them to a result, log or checkout. State paths
inside checkouts, including symlinked paths, fail before profile creation.

The credential lane (`credential-lane.ts`) runs one native credential delivery at a time in
this process (`LocalHotelOperation.admitCredential`, before the saved slot, ticket,
reservation and dispatch). Release follows the accessor promise, which the credential client
settles on the child's close, never the operation's race, deadline or abort. The accessor holds
its target lock and then the shared `hotels/<profile>` lock for the worker's lifetime, and hotel
sources run in separate processes that the in-process lane cannot see. Meeting the shared lock
is therefore ordinary cross-source contention, never `PROFILE_BUSY` at once: a native
`profile-busy` (reported only from the accessor's lock acquisition, before any Keychain read or
worker start, so the same dispatch's accessor is re-run) polls for it (`sharedLock`, 250 ms) for
at most 60 s within the caller's deadline. Only
a lock still held after that is a terminal `PROFILE_BUSY`, never a receipt problem or human
fallback.

`HotelRecoveryPolicy.run` is the profile-session policy. A fresh proof says only that
the profile's Chrome state is signed in; drivers return `{status, owner, capturedAt}`
and no provider member, digest or candidate. Any authenticated session is usable,
and the final proof may describe a different member than the first. A shared
`search` operation that cannot positively authenticate throws `InitialRecovery`; `connector-run.ts` closes it with
confirmed cleanup and reopens the command once as an exclusive `authentication`
operation within the original deadline (an unconfirmed cleanup is terminal). Under
authentication, positive signed-out evidence (for Marriott, D1 `page-login` is one)
permits one saved-password attempt for the invocation:
the credential document and signed worker are prepared (`submit-guard.ts` refuses a form that is
neither POST nor seen with the page's submit handler, makes one that is not POST a POST form where
the installed extension can, and refuses again unless the form actually prepared holds field and
button together and would be sent by POST; after a refusal the person signs in instead), then
`LocalHotelOperation.reserveAttempt` atomically writes the record with the ticket ID
and flushes it before dispatch. The record is never cleared, refunded or extended:
not by success, cache hits, `--refresh`, setup or enrollment. A separate file stops a refused
password: when the site says the saved login is wrong or the account is locked,
`.saved-login-hold.json` is written in the provider's profile directory, and later commands skip
the saved attempt and ask the person. A site block such as "Access Denied" writes none. Only
`npm run hotel -- auth enroll --source <hotel> --profile <name>` lifts it. Unknown or changed
context is never credential eligibility; it sets the saved veto (except the ending session
below) and, once completed, enters the human layer directly. Every
live command uses the same bounded human fallback after an
unavailable or failed saved branch. Only a fresh proof permits continuation; Marriott checks
before requesting human input as well as after the wait. Cancellation, deadline,
ownership and cleanup failures stay terminal. Account-resource cleanup must succeed
before original work and before publishing. Retrieval and final-proof errors cannot
reopen recovery. Historical cache results are never session observations. The client
has no account-confirmation command.

Page steps (contract 4b, `page-budget.ts`). Every automated page step of the account path runs
under one shared `PageGuard`: initial, final and post-human proofs; credential preparation
(worker and document preparation, nested human-tab preparation, delivery admission and its final
validation, all before reservation); post-submit settlement plus its fresh proof, starting at
authenticated receipt consumption immediately before `submitted()`; and human-tab preparation after
the human slot is taken, including Marriott's fresh proof before notification or presentation.
That proof shares the preparation guard and skips the wait when authenticated; a completed wait
still requires the post-human proof. The step's one fixed end is the earliest of origin + 20,000 ms, the original
operation end and a genuine enclosing end, checked on a wall and a monotonic clock; 10,000 ms is only
a diagnostic target. Nested helpers reuse the current guard (`inPage`); nothing renews it. Every
provider call passes the guard's seam (`PageGuard.call`, or `bind` for a whole operation view): it
checks cancellation, operation expiry and the end before dispatch and after the reply, sends the end
as the request deadline, rejects a late result (a delivered capture still gets its release attempt)
and sets the saved veto when an evidence read is rejected (except the marked read of an ending
session below), or when a timely result carries a
restrictive page fact (a challenge or refusal, including Hilton's restrictive `login.shape` and
Marriott's challenge/denial/lock/rate-limit notice), at that member's own boundary, before any
sibling is joined or a provider catch runs. Providers still classify such a fact as a stop, never as
absence. The seam enforces four further rules so no provider path can relax them. A required read
(an evidence read, `tab.state` or `tab.wait`) refused for a terminal reason (network, authority,
ownership, access, effect uncertainty, cleanup, cancellation or the operation's own end) forbids
completing the step: it stops with that failure, never a completed unknown or a human-selection
authority (Marriott's `fetch` also throws `NETWORK_ERROR` and, for an origin refusal of a required
account read, `SITE_CHANGED` itself: that refusal is the connector's authority check failing, not a 4c
landing fact; the seam keeps `unauthorized-origin` out of its terminal list only because IHG's
accepted results settling treats a page-pin origin refusal during navigation as a narrower
already-authorized inconclusive read). A counted candidate is declared
with `counted(document, work)` (IHG's authenticated account read; a signed-out reading or a ready
sign-in form is never counted, since a signed-out page legitimately reloads, redirects or re-renders
between samples: its pair simply restarts): while `work` runs,
every tab observation must show that document at interactive-or-better readiness and no read may be
refused for a changed context, or the saved veto is set at the seam, whatever the provider's own
polling or classification later makes of the sample. Cleanup methods keep their own bounds, but a
cleanup call that fails through the seam is recorded on the guard and the step awaits the attempts
it started, so a swallowed release failure still blocks publication. The step's outer work retires
at the fixed end or on a stop whatever it awaits (`withPage` runs it under `retire`): its guarded
calls are halted, it is given a macrotask to unwind to its mandatory releases, those are awaited,
and the guard's first cause is reported; a continuation held elsewhere settles inertly. Other
asynchronous operation methods (for example IHG anchor adoption) run on the bound view after guard
admission (`bind`), so their own calls pass the seam too, and `LocalHotelOperation.call` checks the
end again at its dispatch point, after the pre-call revalidation: nothing dispatches after the end.
The policy's own pre-call state revalidation runs inside the step, and credential admission's
post-permit validation is bounded by the preparation end (`admitCredential(end)`). Credential
preparation ends with a final prepared-context validation under the admitted permit
(`CredentialRecovery.validate`: the prepared document is still the tab's current exact document)
before reservation. The provider completes the step explicitly (`complete()`) after its evidence
and before its mandatory capture release; a return without completion is not accepted, and a
recorded release failure supersedes the result. At the end unresolved work is `HOTEL_PAGE_TIMEOUT`
with step `page-<kind>-<phase>-timeout` (`load`, `usable` or `evidence`), which selects neither
recovery layer; a stop the provider classified from results received before the end stays the
reported cause (`classified`). Automated account waits use interactive-or-better documents and never request
Chrome `complete`; providers keep their own stability gaps, exact-document and continuity checks.
Closed, value-free page records (kind, outcome, durations, target miss, replacements) are kept in
memory for the failure diagnostic only. Native dispatch, receipt handling, the human window and
cleanup are not page loading.

Path records (`path-records.ts`) say why each provider's sign-in took its path, in closed classes
only: every proof's verdict and reason class, the first saved-veto cause (a page restriction class
or a proof outcome) with its page kind, the saved layer's outcome or skip reason (with the signed
submission stage), and the code the human layer was entered with. They are kept in memory, written
to the failure diagnostic as `paths` and printed as one `hotel-auth-path <provider>:` stderr line.

`InvocationAuth.savedVeto` is monotone for the invocation: a challenge, a completed unknown or
context change, a failed required evidence read, unresolved mixed identity evidence,
a counted (authenticated) candidate's lost continuity or a credential-ineligible negative sets
it, and no later proof, handoff or stay clears it. One completed unknown sets none: an ending
Marriott session. In an initial proof, identity 1 and identity 2 after a positive identity 1 are
marked reads (`sessionEndProbe`); one refused with a redirect (`PageGuard.sessionEnded`), on the
same home document, with no other restriction in that step and the saved layer still open, leaves
the proof unknown and submits nothing. Only a later complete signed-out proof can then use the one
saved attempt. For Marriott, a nonconfirming then positive
identity pair can authenticate through one additional positive read across the usual full gap
and document continuity; this never clears an existing veto. Two signed-out samples that differ, or a
signed-out page that reloads, redirects or re-renders between samples, set no veto: the pair
restarts and a later clean signed-out pair stays saved-eligible. The saved layer requires a fresh positive stable signed-out outcome, no veto, an open slot and
successful credential preparation; slot and veto are rechecked immediately before reservation. A
completed nonauthenticated outcome without saved authority may take the one human slot; a page
timeout, pending observation or uncompleted challenge never does. Credential preparation may also
end in a typed `PreparedOutcome` (a fresh authenticated proof, which skips delivery, or a completed
human-required outcome). Marriott's positively observed non-presentable sign-in route
(`HumanTabUnavailable`, 4c) goes straight to the fresh proof without presentation.

The harness supplies one 10-minute human-login window per provider and profile,
starting at the first human prompt and retained across reconnect. Human time does
not consume the operation's working-time budget. The extension's supported maxima
are unchanged and allow the requested window in full. The CLI waits on an owned
tab handle, not a fill pin or recognized form.
Loading/unknown readiness and login reloads must remain human-usable; completion
still requires fresh proof.
For Marriott only (Hilton/IHG keep a refused presentation terminal), when the connector refuses to present a sign-in tab that already left its sign-in
page (before or during presentation, e.g. a signed-in browser's redirect), the
policy proves afresh: an authenticated proof continues, anything else is
`SESSION_UNKNOWN`, never `unauthorized-action` or `SIGNED_OUT`. A Marriott wait can also
complete because the tab redirected while being presented, so a negative Marriott
proof after a completed wait is `SESSION_UNKNOWN` too.
Provider DOM observation and automatic submission mechanics remain the provider
drivers' and credential channel's responsibility.

On the incumbent installation, `RetainedReference` carries N2's opaque IHG anchor reference, installation and
epoch. Adoption consults the connector ledger; the transport epoch is not the ledger
epoch and decides nothing locally. A locally invalid reference or an uncertain
adoption result blocks creation in this context. A definitive ledger answer, a
refusal (`retained-resource-unresolved`) or no such anchor (`ownership-mismatch`),
permits one ordinary `tab.create`, which the ledger decides: after an epoch change it
retires an anchor it could not prove by document and creates a fresh one, and in the
current epoch an unresolved anchor still refuses. The IHG driver therefore succeeds in
the same command after either recovery or fallback, never creates a tab because an
adopted tab failed to navigate, clears the stale reference after acquisition and
writes the new one on authenticated settlement. The connector remains authoritative
across process restarts.

The connector refunds a command's bytes when it settles (only a fixed replay record stays).
`HotelRecoveryPolicy.follow` makes the final proof run in the last operation, on its tab. After a
search has lent the tab, successful final settlement closes it instead of retaining it again.
Every command lends it, so no command retains a new anchor; one retained earlier is adopted, then closed.

Integration points:

- **Credential channel:** `CredentialRecovery.prepare` resolves the owned credential
  document (and the connector run checks the signed worker) before the reservation;
  `invoke` uses the unchanged native accessor ABI and the reserved lane of the same
  exclusive operation under its credential admission (`nativeDelivery`), and delivers only
  the ticket whose ID this operation reserved.
  The signed worker independently requires the common record to name that ticket and
  only reads it. Tickets contain correlation only. Implement `ReceiptAccess.take` as an
  atomic durable single consumption and `verify` against authoritative pinned endpoint
  identities. Receipts validate exact operation/action/ticket/provider, pins, timestamp,
  status and signature before mechanics are used. No receipt outcome, including
  `not-submitted`, authenticates or permits a second attempt.
- **Provider drivers:** implement `AccountDriver.prove` from newly captured atomic
  observations, reading identity shapes only (never digests) and keeping each
  observation's own integrity checks. Return missing sessions only from validated
  provider results; throw fixed errors for malformed, denied or transport failures.
  Release captures at their last consumer. Implement owned `humanTab` and confirmed
  `settle`.
- **Commands:** `connector-run.ts` routes `search`/`open`/`rooms`/`points` through the same
  three-layer policy; there is no separate sign-in command. Supply all
  required methods up front so incompatibility fails before browser admission. A saved
  result (`layers/cache.ts`) answers without any operation.

No automated test runs the locks, deadlines, page steps or receipts; live runs
cover them.
