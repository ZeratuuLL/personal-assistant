# Hotels sealed credential channel

Audience: connector, worker and installer integrators. The frozen N0 schemas and
security registry govern this implementation. Production entry-point composition
and deliberate installation belong to N10 and N9 respectively; this module does
not install or activate an extension.

`bootstrap.ts` is a trusted installer API. Create the worker's private
`Personal Assistant/hotel-credential-worker/` directory deliberately (0700), then
invoke the verified signed worker directly with `--hotel-pairing`. Do not invoke
the native accessor for pairing. The bounded line protocol accepts `begin`
(authenticated installation mode, installation authorization and bootstrap ID), `sign` (connector public offer),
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
An authenticated first install deletes a valid different-installation worker
identity and its pin, fsyncs the private directory, and then generates the new
identity. It creates no backup. Before deleting either file, the worker validates
the public identity digest, both private-key correspondences, and every present
pin's roles, installation IDs, public digests and local identity. Malformed or
inconsistent state is left byte-for-byte untouched. A valid identity for the
same installation is kept so an interrupted first install can resume. A
crash-released OS advisory lock on the private worker directory serializes the
whole pairing process across all profile roots. The worker holds that Darwin
kernel lock directly on its directory descriptor; it creates no lock file and
requires no external lock helper or runtime.
Upgrade never replaces the worker identity; a mismatch is returned as the fixed
`identity-mismatch` code.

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

## Installation-only pairing ingress (Ruling 5 Q1/Q11)

The installer reaches `bootstrap.ts` inside the extension only through this
ingress. It has four parts:

- `installation-ingress.ts`: the connector side, inside the service worker.
- `../release/pairing-ingress.ts`: the installer's temporary listener, Node only.
- `installation-page.ts` with `install.html`: a relay page.
- `installation-wire.ts`: the shared frames and authentication.

**Per-installation files.** `openPairingIngress` listens on an ephemeral
`127.0.0.1` port, generates a fresh 256-bit single-use capability, and returns
the contents of two per-installation files, `files`:

- `installation-listener.json` holds the port, and is the only file the page reads.
- `installation-capability.json` holds the capability, transaction, phase, mode,
  intent, target artifact, transition marker and a 60-second expiry. Only the
  connector reads it.

Both files follow the `config.js` treatment. They are excluded from the artifact
digest, are never in the release, and only the deliberate installer writes,
re-protects and removes or rotates them. Never print `files`.

**Sender.** The driver opens `chrome-extension://<id>/install.html`, with no URL
parameters. The page connects the fixed runtime port `hotels-installation-v1`.
The connector accepts that port only from the exact page URL, the extension's ID
and origin, and the top frame of a tab.

**Consumption.** The connector reads the capability file and refuses it if it is
expired or more than 60 seconds out. It then durably records the capability's
digest, with the capability's expiry, in `hotelsInstallationIngressConsumedV1`.
This happens before any effect, so replay and worker restart cannot resurrect a
capability. Every unexpired tombstone is kept, and only expired tombstones are
evicted. With 64 unexpired tombstones present, new consumption is refused with
`rate-limited`. A malformed record fails closed and is not repaired.

**Handshake.** The connector and the listener run a mutual HMAC challenge-response
keyed by the capability. It is domain-separated per role and frame, and it binds:

- the extension ID;
- the exact listener host, port and path;
- the transaction, phase, mode and intent;
- the connector's embedded build;
- the target artifact and transition marker;
- both nonces.

The listener refuses any build other than the one it expects before proving back.

**Frames.** Later frames are MAC'd with direction and sequence, so they are
ordered and replay-protected. The fixed bodies carry only public pairing
material: begin, offer, peer, signature, finish and complete. `installationId`
leaves the connector only inside its authenticated offer (Q11). Upgrade mode
refuses a missing or malformed identity. First-install initializes it once,
through `readInstallationId`'s single module-level chain. The page bundle cannot
import that chain.

**Pins.** A pin is replaced only when the installer opened the ingress with
`re-pair` intent, which the authenticated capability carries. There is no
settlement hook or option: plain `pair` never replaces a pin, and `re-pair` is
the installer's explicit deliberate intent. Only the `pairing` phase with `pair`
or `re-pair` intent exists. Any maintenance capability (`maintenance-*`) or
control frame is refused as unknown.

**Lifetime.** The listener accepts one connection. A second upgrade or a second
page port aborts the exchange. Every exchange ends on completion, failure,
disconnect, 60 seconds or worker restart.

**Cancellation.** Each exchange owns a guard: a cancelled flag plus an absolute
deadline. The guard wraps the storage and identity store passed to consumption,
`readInstallationId`, `beginPairing` and `finishPairing`, and re-checks before
every write. An aborted or expired exchange therefore cannot create an identity
or write a pin, even from an operation already in flight. The ingress slot stays
occupied until the aborted exchange's effect chain settles, so a new exchange
never overlaps it. A stalled storage call keeps the slot occupied, which fails
closed until the worker restarts.

**Agreement.** The driver must check `pinsAgree(connectorAcceptance,
workerAcceptance)` before publishing discovery. No recovery is enabled until
both pins agree. Ordinary and credential lanes do not import any of these
modules, and no contract method reaches them.

**Composition (N10b).** Call `registerInstallationIngress(chrome, {build, storage:
chrome.storage.local})` synchronously at
worker start. N9b packages `install.js`, built from `installation-page.ts`, and
`install.html`. No manifest change is needed: the page stays out of
`web_accessible_resources`.
