# Local Hotels operation framework

Audience: developers implementing the Hotels 1.0 CLI nodes. These modules are
integration surfaces. The public commands (`search`, `compare`, `auth attach|setup|check|login`)
run through them via `H/src/providers/connector-run.ts`; `auth reauthorize` and
`browser activate` are gone. No module here installs, repairs, activates or replaces the
connector: that is `npm run hotel-connector`.

`LocalHotelOperation.open` reads the selected profile's explicit route using the
existing codecs, negotiates required methods/capabilities, and uses N1's typed
client. Different CLI logic versions share the same connector release/build.
The absolute deadline includes admission and survives explicit reconnect. Calls
are never replayed. A cancelled admission keeps its listener until N1 returns the
bounded admission result, then cancels that exact owner; missing responses remain
uncertain until the connector settles its operation. Always close the operation
in a `finally` block. An unconfirmed cleanup is a failure, not a released lease.
A refused call throws `ConnectorError` with the fixed code. An IHG results-read
`document-changed` refusal may also carry the connector's closed `diagnostic`, which
`client.ts` revalidates on receipt (see the connector README). It is value-free
evidence for the IHG step suffix only, never a reason to retry or continue.

`LocalHotelState` uses short transactions that lock only their own `(source, profile)`.
Hilton's target is its transport. IHG/Marriott select and reread their route and reserve
attempts under their target lock, and read the selected Hilton transport's settings,
connection and discovery without its lock; every private-file, digest, discovery and
snapshot check still applies, and drift is `PROFILE_MISMATCH` at the next revalidation.
IHG/Marriott target locks stay fail-fast (`PROFILE_BUSY`); the Hilton lock is the shared
transport lock and is waited for (below). No transaction
accepts a browser or asynchronous work callback. Snapshots include the connection, route,
discovery and the common attempt record (`.hotel-auth-attempt.json`, `hotel-state/src/auth-attempt.ts`);
account-binding and retired suppression files are never read or imported.
Admission, human waits, accessor invocation and provider work run outside the locks,
followed by revalidation. Device tokens, snapshots, resume proofs and retained
references are private; never add them to a result, log or checkout. State paths
inside checkouts, including symlinked paths, fail before profile creation.

The credential lane (`credential-lane.ts`) runs one native credential delivery at a time in
this process (`LocalHotelOperation.admitCredential`, before the saved slot, ticket,
reservation and dispatch), and a Hilton transaction in this process waits for it. Release
follows the accessor promise, which the credential client settles on the child's close, never
the operation's race, deadline or abort. The unchanged accessor holds its target lock and, for
IHG/Marriott, the Hilton transport lock for the worker's lifetime, and hotel sources run in
separate processes that the in-process lane cannot see. Meeting the shared Hilton lock is
therefore ordinary cross-source contention, never `PROFILE_BUSY` at once: a Hilton transaction
that finds it held, and a native `profile-busy` (reported only from the accessor's lock
acquisition, before any Keychain read or worker start, so the same dispatch's accessor is
re-run), poll for it (`sharedLock`, 250 ms) for at most 60 s within the caller's deadline. Only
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
the credential document and signed worker are prepared, then
`LocalHotelOperation.reserveAttempt` atomically writes the record with the ticket ID
and flushes it before dispatch. The record is never cleared, refunded or extended:
not by success, cache hits, `--refresh`, setup or enrollment. Unknown or changed
context is never credential eligibility; it sets the saved veto and, once completed, enters the
human layer directly. Every
live command, including `auth login`, uses the same bounded human fallback after an
unavailable or failed saved branch, and only a fresh proof after it decides. Cancellation, deadline,
ownership and cleanup failures stay terminal. Account-resource cleanup must succeed
before original work and before publishing. Retrieval and final-proof errors cannot
reopen recovery. Historical cache results are never session observations. The client
has no account-confirmation command.

Page steps (contract 4b, `page-budget.ts`). Every automated page step of the account path runs
under one shared `PageGuard`: initial, final and post-human proofs; credential preparation
(worker and document preparation, nested human-tab preparation, delivery admission and its final
validation, all before reservation); post-submit settlement plus its fresh proof, starting at
authenticated receipt consumption immediately before `submitted()`; and human-tab preparation after
the human slot is taken. The step's one fixed end is the earliest of origin + 20,000 ms, the original
operation end and a genuine enclosing end, checked on a wall and a monotonic clock; 10,000 ms is only
a diagnostic target. Nested helpers reuse the current guard (`inPage`); nothing renews it. Every
provider call passes the guard's seam (`PageGuard.call`, or `bind` for a whole operation view): it
checks cancellation, operation expiry and the end before dispatch and after the reply, sends the end
as the request deadline, rejects a late result (a delivered capture still gets its release attempt)
and sets the saved veto when an evidence read is rejected, or when a timely result carries a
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
context change, a failed required evidence read, an authenticated sample contradicting a signed-out
one, a counted (authenticated) candidate's lost continuity or a credential-ineligible negative sets
it, and no later proof, handoff or stay clears it. Two signed-out samples that differ, or a
signed-out page that reloads, redirects or re-renders between samples, set no veto: the pair
restarts and a later clean signed-out pair stays saved-eligible. The saved layer requires a fresh positive stable signed-out outcome, no veto, an open slot and
successful credential preparation; slot and veto are rechecked immediately before reservation. A
completed nonauthenticated outcome without saved authority may take the one human slot; a page
timeout, pending observation or uncompleted challenge never does. Credential preparation may also
end in a typed `PreparedOutcome` (a fresh authenticated proof, which skips delivery, or a completed
human-required outcome). Marriott's positively observed non-presentable sign-in route
(`HumanTabUnavailable`, 4c) goes straight to the fresh proof without presentation.

Human observation uses one operation-wide 15-minute window, retained across
reconnect. The CLI waits on an owned tab handle, not a fill pin or recognized form.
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

`RetainedReference` carries N2's opaque IHG anchor reference, installation and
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

The connector refunds a command's bytes when it settles (only a fixed replay record stays) and
keeps no raw offers body after projection, so a whole IHG catalog fits one operation: the planned
rotation interval (`ihgOffersPerOperation`, `providers/ihg/connector-search.ts`) equals the
catalog maximum and never fires. An IHG search rotates its operation only for a hotel whose own
offers read reported `buffer-exhausted` (retried once there).
Offers reads are sequential, each received capture is released before the next, and the harness
sends the minimal offers request and asks for at most 2 MiB for its body while the protocol
still accepts a 4 MiB body. Offer eligibility (availability, plan resolution, Reward Nights as
points) is decided by `providers/ihg/connector-offers.ts`; the connector only hides the totals
of confidential-amount rate plans.
At each operation boundary the driver explicitly closes the lent owned results tab, clears its
saved anchor only after that close confirms, and `connector-run.ts` requires ordinary confirmed
operation cleanup before opening the next operation. The replacement creates one fresh tab
directly at the registered results URL and re-acquires its document read-only; destination,
redirect and catalog requests do not repeat. A second `buffer-exhausted` records only that hotel
failed and rotates the possibly poisoned operation before a later hotel. A release or operation
cleanup failure opens no receiver and remains a cleanup failure.
`HotelRecoveryPolicy.follow` makes the final proof run in the last operation, on its tab. After a
search has lent the tab, successful final settlement closes it instead of retaining it again;
account-only flows retain their anchor as before.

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
- **Commands:** `connector-run.ts` routes search/compare and `auth check|setup|attach|login`
  through the same three-layer policy. Supply all
  required methods up front so incompatibility fails before browser admission. The
  Hilton historical cache is read only inside authenticated work and retains its original capture time.

Run the synthetic policy, locking, deadline, page-step and receipt tests with:

```bash
node --import tsx --test packages/hotel-harness/test/connector-operation.test.ts packages/hotel-harness/test/connector-recovery.test.ts packages/hotel-harness/test/connector-credential-admission.test.ts packages/hotel-harness/test/connector-page-budget.test.ts packages/hotel-harness/test/connector-page-authentication.test.ts packages/hotel-harness/test/connector-page-review.test.ts packages/hotel-harness/test/connector-page-review-2.test.ts
```

Fixtures use isolated private temporary state and synthetic browser/accessor
boundaries, including real OS profile locks and admission endpoints held by independent processes. Signed-worker ABI execution, packaged
Chrome lifecycle and live provider acceptance belong to later nodes.
