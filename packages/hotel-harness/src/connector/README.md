# Local Hotels operation framework

Audience: developers implementing the Hotels 1.0 CLI nodes. These modules are
integration surfaces. The public commands (`search`, `compare`, `auth attach|setup|check|login`)
run through them via `H/src/providers/connector-run.ts`; `auth reauthorize` and
`browser activate` are gone. No module here installs, repairs, activates or replaces the
connector: that is `npm run hotel-connector`.

`LocalHotelOperation.open` reads the selected account's explicit route using the
existing codecs, negotiates required methods/capabilities, and uses N1's typed
client. Different CLI logic versions share the same connector release/build.
The absolute deadline includes admission and survives explicit reconnect. Calls
are never replayed. A cancelled admission keeps its listener until N1 returns the
bounded admission result, then cancels that exact owner; missing responses remain
uncertain until the connector settles its operation. Always close the operation
in a `finally` block. An unconfirmed cleanup is a failure, not a released lease.

`LocalHotelState` uses short target-then-transport transactions. Hilton acquires
its single shared target/transport lock once. Route selection happens under the
target lock; all state is reread under both locks. No transaction accepts a browser
or asynchronous work callback. Snapshots include the connection, route, binding
and exact suppression marker bytes. Admission, human waits, accessor invocation
and provider work run outside the locks, followed by revalidation. Device tokens,
snapshots, resume proofs and retained references are private; never add them to a
result, log or checkout. Existing JSON filenames, versions and binding calculations
remain unchanged. State paths inside checkouts, including symlinked paths, fail
before profile creation. Suppression is flushed to disk before dispatch.

`HotelRecoveryPolicy.run` checks fresh evidence first, tries saved credentials only
for a validated signed-out outcome when suppression is absent (for Marriott, D1
`page-login` is one), arming the attempt's own marker before dispatch, and otherwise
uses the owned human sign-in tab. There is no submission opt-in flag. Explicit `manual` mode never invokes credentials.
Suppressed requests accept fresh matching-account
proof or a verified human completion, then execute their original work once.
Suppression blocks saved credentials, not verification: an unbound suppressed
Marriott profile whose fresh proof is authenticated goes straight to the binding
consent; otherwise it uses the owned human sign-in first. Only
`LocalHotelState.verified()` clears markers. Every new provider binding requires nonce-bound consent and a second
matching proof. Existing bindings never silently change. Account-resource cleanup
must succeed before binding publication or suppression clearance. Retrieval and
final-proof errors cannot reopen recovery. Historical cache results are never
account observations and cannot clear suppression.

Human observation uses one operation-wide 15-minute window, shared with consent
and retained across reconnect. The CLI waits on an owned tab handle, not a fill
pin or recognized form. Loading/unknown readiness and login reloads must remain
human-usable in the N3/N5 implementation; completion still requires fresh proof.
For Marriott only (Hilton/IHG keep a refused presentation terminal), when the connector refuses to present a sign-in tab that already left its sign-in
page (before or during presentation, e.g. a signed-in browser's redirect), the
policy proves afresh: an authenticated proof continues, anything else is
`SESSION_UNKNOWN`, never `unauthorized-action` or `SIGNED_OUT`. A Marriott wait can also
complete because the tab redirected while being presented, so a negative Marriott
proof after a completed wait is `SESSION_UNKNOWN` too.
Provider DOM observation and automatic submission mechanics remain the
N3/N5/provider nodes' responsibility. Unbound Hilton/IHG profiles use human sign-in
before consent because their preserved state formats have no bootstrap marker.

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

- **N5:** implement `CredentialRecovery.invoke` using the unchanged native accessor
  ABI and N1's reserved-lane authorization for the same exclusive operation.
  Tickets contain correlation only. Preserve the marker already armed by N4;
  never clear it based on worker outcome. Implement `ReceiptAccess.take` as an
  atomic durable single consumption and `verify` against authoritative pinned
  endpoint identities. N4 validates exact operation/action/ticket/provider, pins,
  timestamp, status and signature before using mechanics. All receipt failures
  preserve suppression. Even `not-submitted` cannot authorize a second attempt.
- **N6–N8:** implement `AccountDriver.prove` from N3's newly captured atomic
  observations, preserving all provider identity/equality checks. Return missing
  sessions only from validated provider results; throw fixed errors for malformed,
  denied, mismatched or transport failures. Implement owned `humanTab` and confirmed
  `settle`. IHG must supply the operation's one `installationId` (Ruling 6): the stored
  64-hex `hotelInstallationIdV1`; there is no separate 32-hex namespace.
- **N9:** supply authenticated discovery and preserve existing provider installation
  identity. This framework neither migrates bindings nor invents an identity mapping.
- **N10:** wire public session/account/search commands through this context, use
  `purpose: 'binding'` for new accounts and exclusive authentication operations
  for recovery, and remove the legacy `reauthorize*` command/provider surfaces.
  Route explicit sign-in commands through the policy's `manual` mode.
  Replace legacy provider recovery loops rather than nesting them. Historical
  unsuppressed cache reuse may remain a separate path; suppressed requests must
  pass this policy first. Original work and final proof run once. Supply all
  required methods up front so incompatibility fails before browser admission.

Run the synthetic policy, locking, deadline and receipt tests with:

```bash
node --import tsx --test packages/hotel-harness/test/connector-operation.test.ts packages/hotel-harness/test/connector-recovery.test.ts
```

Fixtures use isolated private temporary state and synthetic browser/accessor
boundaries, including real OS profile locks. Signed-worker ABI execution, packaged
Chrome lifecycle and live provider acceptance belong to later nodes.
