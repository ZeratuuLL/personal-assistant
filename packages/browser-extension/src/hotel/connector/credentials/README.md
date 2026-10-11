# Hotels sealed credential channel

Audience: connector, worker and installer integrators. The frozen N0 schemas and
security registry govern this implementation. Production entry-point composition
and deliberate installation belong to N10 and N9 respectively; this module does
not install or activate an extension.

`bootstrap.ts` is a trusted installer API. Create the worker's private
`Personal Assistant/hotel-credential-worker/` directory deliberately (0700), then
invoke the verified signed worker directly with `--hotel-pairing`. Do not invoke
the native accessor for pairing. The bounded line protocol accepts `begin`
(installation authorization and bootstrap ID), `sign` (connector public offer),
and `finish` (both signatures and explicit `replacePin`). Each process handles
one 60-second exchange. The installer authenticates which endpoints it is pairing;
self-signed offers alone do not establish trust. No ordinary wire method or
recovery path calls bootstrap. Changed pins require deliberate re-pairing.

The connector uses `connectorIdentityStore(chrome.storage.local)`; the signed
worker uses `fileIdentityStore(workerIdentityDirectory())`. Identity and pin
records persist separately from discovery and the unchanged v2 connection.
`identity.json` holds worker private keys, `pin.json` the authoritative public pin;
both are atomic owner-only files. The CLI reads only the public pin. Recovery
never generates keys, writes pins or falls back to the legacy plaintext channel.
The suite requires WebCrypto Ed25519 and X25519; unavailable crypto fails closed.

N10 composes `HotelCredentialChannel` into its `PrimitiveExecutor`, supplies
`HotelFixedSubmission(api, primitives)`, and passes
`(peer, value) => channel.handle(sessions, peer, value)` as the fourth argument to
`ConnectorTransport`. Compose `settle` with the existing lifecycle/primitives
cleanup. Only the reserved lane reaches this callback. A signed worker hello
binds the full ticket, document, endpoint pins and fresh nonce. The connector
checks the existing exclusive operation and document before issuing its signed
per-ticket ephemeral key. The worker verifies that offer and supplies a second
ephemeral key. HKDF and AES-GCM bind the entire offer and routing metadata;
Ed25519 authenticates the envelope against the persistent worker pin. All network
credential payloads are sealed. Each operation accepts one hello and one envelope;
reconnect or worker reload never renews that authority.

`HotelFixedSubmission` uses N3's existing document binding and per-tab queue.
Hilton retains combined-form fill, bounded handler readiness, one guarded native
click and fixed login observation. IHG retains its validated native Gigya form or
the fixed `gigya.accounts.login` alternative when no visible form exists.
Marriott reuses the existing same-button enable wait and one absolute 3500ms
submission expiry. Each secret is discarded after use. Pending Chrome injections
are awaited, including after cancellation, so N1 cannot release the site lease
while a delayed page action remains possible. Page guards enforce expiry before
writes/clicks. Mechanical results never authenticate an account.

N4 constructs `connectorCredentials` with the current `LocalHotelOperation`, its
private profile directory and a callback obtaining the owned sign-in document.
N4 arms its existing suppression marker before invocation and releases CLI file
locks. The adapter writes only a one-use correlation rendezvous, then invokes the
unchanged `recover SOURCE PROFILE` ABI. The native accessor retains signature
validation and private stdin delivery. Its hotel worker always emits `failed` and
never starts human interaction or writes account bindings/suppression. Missing
pins, tickets, acknowledgments, or receipts do not enable another submission.

The worker writes an atomic, signed, operation/action/ticket-bound receipt after
verifying the connector's mechanical acknowledgment. Receipt publication and
consumption use fsync and exclusive durable claims. N4's `ReceiptConsumer` reads
through `receiptAccess`, which checks the current public pins and records
consumption before returning bytes, including on malformed or missing evidence.
Ticket and receipt claim files remain as replay tombstones; ordinary recovery
does not garbage-collect or reinterpret them. N4 then performs fresh proof and
retains its human-confirmation and final-proof policies.

Synthetic gates are in `hotel-sealed-channel`, `hotel-credential-transport`,
`hotel-native-abi`, `hotel-credential-submission`, and `connector-sealed-recovery`
tests. The native fixture compiles unchanged accessor Core and uses ad-hoc signed
temporary bundles with synthetic stdin data. It does not read Keychain, validate
a production signing identity, install anything or establish live hotel acceptance.
