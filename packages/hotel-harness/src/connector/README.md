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

`LocalHotelState` uses short target-then-transport transactions. Hilton acquires
its single shared target/transport lock once. Route selection happens under the
target lock; all state is reread under both locks. No transaction accepts a browser
or asynchronous work callback. Snapshots include the connection, route, discovery
and the common attempt record (`.hotel-auth-attempt.json`, `hotel-state/src/auth-attempt.ts`);
account-binding and retired suppression files are never read or imported.
Admission, human waits, accessor invocation and provider work run outside the locks,
followed by revalidation. Device tokens, snapshots, resume proofs and retained
references are private; never add them to a result, log or checkout. State paths
inside checkouts, including symlinked paths, fail before profile creation.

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
context is never credential eligibility and enters the human layer directly. Every
live command, including `auth login`, uses the same bounded human fallback after an
unavailable or failed saved branch, and only a fresh proof after it decides. Cancellation, deadline,
ownership and cleanup failures stay terminal. Account-resource cleanup must succeed
before original work and before publishing. Retrieval and final-proof errors cannot
reopen recovery. Historical cache results are never session observations. The client
never sends `consent.request` (it fails locally with `update-required`).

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

Integration points:

- **Credential channel:** `CredentialRecovery.prepare` resolves the owned credential
  document (and the connector run checks the signed worker) before the reservation;
  `invoke` uses the unchanged native accessor ABI and the reserved lane of the same
  exclusive operation, and delivers only the ticket whose ID this operation reserved.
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

Run the synthetic policy, locking, deadline and receipt tests with:

```bash
node --import tsx --test packages/hotel-harness/test/connector-operation.test.ts packages/hotel-harness/test/connector-recovery.test.ts
```

Fixtures use isolated private temporary state and synthetic browser/accessor
boundaries, including real OS profile locks. Signed-worker ABI execution, packaged
Chrome lifecycle and live provider acceptance belong to later nodes.
