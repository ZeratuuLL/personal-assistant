# Personal Assistant Keychain Accessor

Task agents follow the relevant skill; hotel developers start from the
[hotel component guide](../hotel-harness/README.md).

`PersonalAssistantKeychainAccessor.app` is the single signed macOS application
that owns Personal Assistant credential access. Credentials remain separate
generic-password records in the login Keychain:

```text
service: personal-assistant.credential
account: SOURCE/PROFILE
```

For example, Hilton profile `travel` uses account `hilton/travel`, while Alaska
uses `alaska/travel`. One accessor can therefore read both records without
combining their secrets or letting one provider implicitly use another
provider's credential.

The checkout stores no password. The accessor passes one validated credential
over a private pipe to the separately signed `PersonalAssistantWorker.app` only
during a recovery attempt. There is no command that prints a password.

The macOS Keychain grants each record to the accessor build that created or was
last authorized for it. Rebuilding or re-signing the accessor can therefore
require the user to authorize it again. The accessor is kept stable for that
reason: sign-in design lives in the replaceable worker, harness, connector and
state codecs. No further native upgrade is planned for supported Hilton, IHG or
Marriott sign-in-policy changes that preserve the contract below. Future native
security, OS, signing or contract changes remain separately reviewed exceptions,
and macOS may still request authorization again for reasons outside this
repository.

## Stable contract

The additive joint-recovery source supports only an explicit recovery selector
`--installation joint --extension-id ID` for Alaska, Delta, United, IHG, Hilton
and Marriott. No-flag calls and the credential record key remain unchanged.
The pair cannot select paths or endpoints and is not accepted by enrollment,
migration, status or Hyatt recovery. Native validation checks the fixed joint
connection before any Keychain read, requires the verified sibling worker's
`jointRecovery: 1` capability, and checks the same connection again before
private-pipe delivery. Hotel recovery also checks the separate same-profile
joint hotel connection the same way, under the route's profile locks (below).

The joint selector may add `--credential prepared` to pin the
browser-primitives credential route for that invocation. After the earlier
bundle validation and the `jointRecovery: 1` check (a worker without that
capability is refused there as `accessor-invalid`), the accessor requires the
worker's `preparedRecovery: 1` capability before any lock or Keychain read. A
worker that lacks only that capability gets `accessor-update-required`, which
this route first uses, and never a legacy delivery
(`A/Sources/Core/Operations.swift:195–198`;
`A/Sources/Core/BundleCheck.swift:195–217`). It takes the prepared lock scope
(below) and passes the pair to the worker in its arguments. Neither side infers
the route from files. As on every route, the accessor reads the Keychain before
it launches the worker and writes the credential to the worker's private stdin
only after the process has started (`A/Sources/Core/Worker.swift:257–293`). On
this route the worker reads stdin only after it has claimed the harness's
non-secret dispatch, checked its pairing pin and the dispatch policy, and
verified the pinned extension's live signed key offer for that exact ticket; a
missing dispatch fails closed before stdin is read
(`packages/credential-worker/src/prepared-recovery/recovery.ts:40–55`). The
worker delivers through the hotel connector's source-reserved credential
listener, or for airlines through the harness's one-entry loopback TCP relay
(one-use token, bounded lifetime), which carries only signed and sealed frames.
On a site switched to the [password extension](../password-extension/README.md) it
delivers there instead, through the same kind of relay and with that extension's own
pairing; the accessor's part is the same.
Otherwise the route requires the joint worker/connector pairing. The production harness
preflight checks it before it publishes a dispatch or invokes the accessor, and
refuses an installation without it (flight-only) with `pairing-required`; it
enrolls nothing, and a dispatch's installation ID can only select an existing
pairing (`packages/credential-worker/src/prepared-recovery/channel.ts:48–76,87–92`).

Connection validation is not account or completion proof. The invoking adapter
and signed worker separately require the completed protected installation and
matching independent airline association or hotel public pin before browser
credential delivery; missing or replaced state refuses without legacy fallback,
enrollment or repair. Building or deploying this additive contract is a separate
operator action; its source presence does not establish installed support.

This section is the authoritative contract of the frozen protocol-4 accessor.
Here `A` is `packages/credential-accessor`.

### Boundary

The accessor keeps, natively:

- Keychain read, enrollment, migration and status for
  `personal-assistant.credential` / `SOURCE/PROFILE`, with OS access control and
  one record per source/profile;
- legacy migration and fresh-process verification ([below](#migration));
- noninteractive ordinary `status`, `recover` and verification reads
  (`SecKeychainSetUserInteractionAllowed(false)`); only `enroll` shows its
  credential form and only `migrate` may permit one macOS prompt;
- before credential delivery: validation of its own signature and identifier,
  then of the fixed sibling worker's signature, identifier, matching leaf
  certificate, sealed resources, owned non-symlink executable paths, declared
  sources and protocol range (`A/Sources/Core/BundleCheck.swift:118–126,200–227`;
  `A/Sources/Core/Operations.swift:89–96`);
- canonical paths from the passwd home, name and profile validation, payload
  bounds, private-stdin-only delivery, a sanitized worker environment,
  allowlisted value-free output, progress/status/exit semantics, cancellation
  and deadlines;
- on both routes, the target profile lock for the worker's whole lifetime, so
  one source and profile never recovers twice at once, with the shared hotel
  profile and private connection validated before the Keychain read for every
  hotel source (Hilton, IHG, Marriott and Hyatt). Only legacy hotel recovery
  also takes the shared same-name `hotels/PROFILE` lock:
  - legacy route: the shared hotels lock is taken after the target lock, the
    connection is validated under both, and both are held for the worker's
    whole lifetime, because every legacy hotel delivery uses the connection's
    one shared credential slot;
  - prepared route (`--credential prepared`): no shared hotels lock is taken,
    so a holder of it for another source never refuses this one. The worker
    delivers through its own source's lane. The accessor validates the joint
    connection bytes (and, for hotels, the joint hotel connection bytes) before
    the Keychain read and compares them again after it, before the worker
    launches; any change refuses with `invalid-input` and no worker
  (`A/Sources/Core/Operations.swift:199–232,249–255`; `A/Sources/Core/HotelBridge.swift`).

The signature checks cover the accessor itself and the credential recipient.
The invoking CLI is not identity-checked and never receives a secret. Do not add
parent-process authentication, and do not move the recipient checks solely into
the recipient.

Profile, installation, document and ticket identity are distinct from
member-account identity. For Hilton, IHG and Marriott the native path holds no
member-account binding, identity matching, attempt budget, cooldown or
layer-selection policy. Their shared-connection validation is a
credential-delivery safeguard: the credential stays target-owned and is
delivered only through the idle provider-neutral connection of the same profile
name. No source is privileged and no route selects the connection.

Session classification, account selection, invocation budgets, layer choice and
human fallback belong to the hotel harness, connector and worker. That includes
one saved attempt and one human fallback per provider/profile/top-level
invocation, the durable exact-ticket reservation in `.hotel-auth-attempt.json`,
the worker's exact-ticket gate
(`packages/credential-worker/src/hotel-credential-channel/native-recovery.ts:20–21`),
sealed delivery, one submission and receipt/fresh-proof semantics. The accessor
never reads `.hotel-auth-attempt.json`.

The accessor also enforces provider policies outside the three supported hotel
paths.

- Hyatt: the same shared connection as the other hotel sources, bound recovery
  requiring `.hyatt-account-binding.json` that names that connection
  (`transport` `{source: "hotels", profile, extensionId}`) and its current
  extension, explicit `--hyatt-account bootstrap` requiring the binding path to
  be absent, the worker's `hotelHyattRecovery` capability
  `ordinary-extension-v3`, `PAHyattBootstrapRecoveryVersion` 1, and the
  `lastName` credential field and enrollment field
  (`A/Sources/Core/HyattAccount.swift`; `BundleCheck.swift:177–190`;
  `Operations.swift:225–231`). Hyatt is absent from the worker's declared
  sources (`packages/credential-worker/build.mjs:13`), so its recovery is
  `unsupported` with the current worker.
- Delta and United use the `--browser chrome --human-policy
  allow|after-password` route pair
  (`A/Sources/Core/RecoveryRoute.swift`).

### Commands

```text
PersonalAssistantKeychainAccessor enroll SOURCE PROFILE
PersonalAssistantKeychainAccessor status SOURCE PROFILE [--verify-access]
PersonalAssistantKeychainAccessor migrate SOURCE PROFILE
PersonalAssistantKeychainAccessor recover SOURCE PROFILE
PersonalAssistantKeychainAccessor recover delta|united PROFILE --browser chrome --human-policy POLICY
PersonalAssistantKeychainAccessor recover hyatt PROFILE [--hyatt-account bootstrap]
```

The parser is shape-only (`A/Sources/Core/CommandParser.swift`). Any other
argument shape is `invalid-input` with usage on stderr. The route flags are
accepted only as one complete pair set, in either order.

- `status` without `--verify-access` reads Keychain attributes only. It takes no
  lock and performs no bundle check. It reports `enrolled`, `not-enrolled`,
  `migration-required`, `migration-incomplete` or a Keychain failure status.
- `status --verify-access` takes the profile lock, reads and validates the
  credential, then zeroes it. It performs no bundle check, so it also shows
  whether a differently signed copy is denied. An access denial is reported as
  `authorization-incomplete`.
- `recover` validates names, the accessor and the worker, takes its locks,
  validates the shared hotel connection, reads the credential and runs the worker.
- `enroll` and `migrate` validate the accessor and worker first, so a record is
  never created for an identity that would later prompt.

### Source and profile selection

Sources remain 1–32 bytes of `a-z`, `0-9`, `_` or `-`. Profiles use the same
characters and length limit, with single internal dots also allowed, as in
`lifeng.wei`. Leading, trailing or consecutive dots and trailing controls are
invalid; parsing consumes the complete name (`A/Sources/Core/Naming.swift`).
A malformed name is `invalid-input`. A
well-formed source that the sibling worker's `PAWorkerSources` does not declare
is `unsupported`. The early decision uses the unvalidated declaration, and
recovery uses the validated manifest, so adding a source never requires a native
rebuild.

The profile directory is
`~/Library/Application Support/Personal Assistant/browser-profiles/SOURCE/PROFILE`,
derived from the passwd home, never from `HOME`. The browser-profiles root, the
source directory and the profile directory must be real directories owned by the
user. `.harness-profile.json` must be a regular, user-owned, non-symlink file of
at most 4096 bytes whose JSON has `version` 1 and matching `source` and `profile`.
Other keys are tolerated, and permission bits are not checked
(`A/Sources/Core/Naming.swift:129–141`).

### Credentials

A stored record and the worker's stdin line are compact JSON with sorted keys
and unescaped slashes (`A/Sources/Core/Credential.swift`):

| Source | Exact keys | Limits (UTF-16 units) |
| --- | --- | --- |
| Hyatt | `lastName`, `password`, `username` | username and lastName 1–1024, password 1–4096 |
| Every other source | `password`, `username` | username 1–1024, password 1–4096 |

The encoded payload is at most 32768 bytes. Delivery appends one `\n` and writes
it only to the worker's private stdin pipe. The worker reads at most 32768
bytes (`packages/credential-worker/src/entry.ts:41–46`). No credential value
appears in arguments, environment, stdout, stderr or files.

### Worker launch

The accessor runs `Contents/MacOS/node` from the sibling
`PersonalAssistantWorker.app` with `Contents/Resources/worker/entry.js`, then
`SOURCE PROFILE`, then the Delta/United route pair or the Hyatt bootstrap pair
when given, then the joint selector (`--installation joint --extension-id ID`)
and, on the prepared route, the `--credential prepared` pair when given. The
working directory is the worker directory, and the worker's stderr is discarded
(`A/Sources/Core/Worker.swift:256–267`; `Operations.swift:256–262`;
`A/Sources/Core/RecoveryRoute.swift`).

The environment is exactly `PATH=/usr/bin:/bin:/usr/sbin:/sbin`, the
canonical `HOME`, `LANG` (`en_US.UTF-8`, or the caller's value when it is at
most 64 safe characters) and `TMPDIR` (the user's Darwin temporary directory).
No `DEBUG`, `NODE_OPTIONS`, `DYLD_*` or tracing variable reaches the worker
(`A/Sources/Core/Worker.swift:195–217`).

The worker writes optional `verification-ready` and then exactly one final line,
which must be `authenticated`, `verification-required`, `credential-rejected`,
`unknown-page`, `network-error` or `failed`. Output is at most 512 bytes of
printable ASCII lines. A repeated, late or unknown line, oversized output, or
`authenticated` with a nonzero exit becomes `failed`
(`A/Sources/Core/Worker.swift:55–133`; `Status.swift:58–61`).

### Progress, status and exit codes

Each command prints one allowlisted final status on stdout. `recover` may first
print the constant progress token `verification-ready`. Short value-free notes
go to stderr. Exit code 0 is reserved for `enrolled` and `authenticated`. These
are native accessor exit codes; callers such as the hotel CLI translate them
into their own results.

| Status | Exit code |
| --- | --- |
| `enrolled`, `authenticated` | 0 |
| `failed` | 1 |
| `invalid-input` | 2 |
| `not-enrolled` | 3 |
| `vault-locked` | 4 |
| `access-denied` | 5 |
| `unsupported` | 6 |
| `profile-busy` | 7 |
| `verification-required` | 8 |
| `credential-rejected` | 9 |
| `unknown-page` | 10 |
| `network-error` | 11 |
| `accessor-invalid` | 12 |
| `cancelled` | 13 |
| `migration-required` | 14 |
| `migration-incomplete` | 15 |
| `interaction-required` | 16 |
| `conflict` | 17 |
| `cleanup-pending` | 18 |
| `invalid-payload` | 19 |
| `accessor-update-required` | 20 |
| `authorization-incomplete` | 21 |

| Status | Meaning |
| --- | --- |
| `migration-required` | Only the legacy record exists |
| `migration-incomplete` | Both legacy and shared records exist |
| `interaction-required` | The explicit migration could not read the item |
| `conflict` | Legacy and shared payloads differ; both remain |
| `cleanup-pending` | Shared record verified but legacy deletion did not complete |
| `invalid-payload` | A stored record is not a valid bounded credential payload |
| `authorization-incomplete` | This accessor build cannot read the record without a prompt |

### Timeout and cancellation

Recovery waits up to 100 s for the worker's progress token or exit, then
indefinitely after `verification-ready`. On a deadline, malformed output,
`SIGINT` or `SIGTERM` the accessor sends the worker `SIGTERM`, waits 5 s, then
sends `SIGKILL`. It keeps the profile locks until the worker has exited. A
signal reports `cancelled`, and a deadline reports `failed`. Without a running
worker, for example in the enrollment form, a signal exits promptly with
`cancelled` (`A/Sources/Core/Worker.swift:240–379`; `A/Sources/App/main.swift:29–41`;
`Operations.swift:29–35`). The hotel worker caps its own run at 88 s
(`packages/credential-worker/src/entry.ts:38`).

### Locks

Every lock is `browser-profiles/.locks/SOURCE/PROFILE.lock`. The accessor
creates `.locks` and `.locks/SOURCE` with mode 0700. It opens the stable lock
file with `O_NOFOLLOW`, requires a regular user-owned file, sets mode 0600 and
takes `flock(LOCK_EX | LOCK_NB)`. A held lock is `profile-busy`. The file is never
unlinked. While it holds the lock, the accessor writes
`{"version":1,"ownerPid":PID}`. That record is diagnostic metadata in the same
format as `packages/flight-harness/scripts/profile_lock.py:14–29`, not the lock
authority, and the accessor never parses it (`A/Sources/Core/Lock.swift`).

- `status --verify-access` holds the target lock around its read.
- `recover` takes the target lock after bundle validation on both routes and
  holds it until the worker exits. On the legacy route it then takes, for every
  hotel source, the shared `.locks/hotels/PROFILE.lock`, validates the shared
  profile and connection under both locks, fails closed on any invalid state
  and holds both locks until the worker exits. On the prepared route
  (`--credential prepared`) it takes no shared hotels lock: it validates the
  shared profile and the joint connection bytes under the target lock before
  the Keychain read and compares the bytes again before the worker launches.
  The hotel harness installer and setup take the same shared lock; provider
  transactions take only their own.
- `enroll` and `migrate` hold the target lock. They release it only while a
  fresh accessor process verifies the record, then reacquire it and revalidate
  the profile.

### Native-consumed device state

The frozen accessor reads these device-local formats. Their TypeScript writers
must keep them compatible. All JSON files are parsed by the accessor itself;
"private" means a regular user-owned non-symlink file with no group or other
permission bits.

| File | Accessor reader and checks | Writer |
| --- | --- | --- |
| target and shared `.harness-profile.json` v1 | owned regular file, at most 4096 bytes, `version` 1, matching `source` (`hotels` for the shared profile) and `profile`, other keys tolerated (`Naming.swift:129–141`) | `packages/hotel-harness/src/session.ts:41–48`; `packages/flight-harness/src/profile.ts:50–51` |
| shared `hotels/PROFILE/.hotel-browser-bridge/connection.json` v2 | owned bridge directory; private file, at most 32768 bytes, exact keys `version/token/port/publicKey/extensionId/extensionDirectory`, `version` 2, `extensionId` `^[a-p]{32}$`, `token` `^[a-f0-9]{64}$`, an integer non-boolean `port` in 1024–65535 (`HotelBridge.swift:26–52`) | `packages/browser-extension/src/install.ts` (`Connection`, line 14), mirrored by `packages/browser-extension/src/hotel/connector/release/native.ts` |
| shared `hotels/PROFILE/.hotel-browser-bridge/hotel.json` v2 | private, at most 4096 bytes, exact keys `version/source/profile`, `version` 2, `source` `hotels`, the shared `profile` (`HotelBridge.swift:26–52`) | `packages/hotel-state/src/bridge.ts` via `packages/hotel-harness/src/browser-connection.ts` (`browser setup`) |
| Hyatt target `.hyatt-account-binding.json` v1 | private, at most 4096 bytes, exact keys, `transport` naming the shared connection and its current extension (`HyattAccount.swift`) | no current writer (Hyatt is unsupported) |
| `browser-profiles/.locks/SOURCE/PROFILE.lock` | see [Locks](#locks); written, never parsed | `packages/flight-harness/scripts/profile_lock.py` |

The TypeScript reader `packages/hotel-state/src/bridge.ts` applies the same
ancestor, profile-marker and private-file checks read-only before every harness
and worker use. Nothing reads the earlier Hilton-owned connection location or any
route file; relocation is manual (see
[device-local state](../../docs/device-local-state.md#hotel-state-contract)).

Routine valid value updates of these files and compatible codec changes require
no accessor reinstall. Changing a consumed path, version, exact key set, digest
encoding or the lock contract incompatibly makes recovery fail before the
Keychain read and requires a separately reviewed native upgrade. Preserve these
interfaces when changing sign-in policy. `.hotel-auth-attempt.json`, the
dispatch, ticket and receipt files are worker state, not native inputs.

### Signed bundles and protocol negotiation

Both bundles are signed by the same device-local certificate created by
`A/create-identity.mjs` and imported by `A/ImportSigningIdentity.swift`.

- Accessor: identifier `com.personal-assistant.keychain-accessor`, static
  `Contents/Info.plist` copied from `A/Info.plist.template` with
  `PAAccessorProtocolVersion` 4. It contains no worker files, so worker updates
  never change its code directory hash.
- Worker: identifier `com.personal-assistant.credential-worker`,
  `CFBundleExecutable` `node`, `PAWorkerSources` (1–32 valid names), and
  `PAWorkerAccessorProtocolMinimum`/`Maximum`, which must contain 4. The
  installer writes these from the worker's `manifest.json`
  (`A/scripts/build-install.sh:132–150,200–227`); the template and
  `packages/credential-worker/build.mjs:13` both declare 4..4, and the hotel
  harness requires that range before invoking the accessor
  (`packages/hotel-harness/src/connector-install.ts:293`).
- `AccessorProtocol.version` 4 (`A/Sources/Core/BundleCheck.swift:5–7`),
  `ACCESSOR_PROTOCOL=4` (`A/scripts/build-install.sh:50`) and the client's
  plist check (`packages/credential-client/src/client.ts:49–51`) agree. The
  client refuses an accessor plist without protocol 4 as
  `KEYCHAIN_ACCESSOR_UPDATE_REQUIRED` before running it, and routine
  `--install` refuses an installed accessor outside the worker's range.

### Versioning and changes

Runtime protocol 4 is the only runtime compatibility number. An incompatible
change to a native command, credential, state-file or delivery contract updates
`AccessorProtocol.version`, `PAAccessorProtocolVersion`, the installer's
expectation, the client pin and the worker range together, and ships through a
deliberate `--upgrade-accessor`.

The source-freeze manifest below records which reviewed source revision the
protected native, plist, signing and installer files match. It is independent of
the runtime protocol. Any protected change needs a separately agreed plan
amendment recording its justification, compatibility and re-authorization
impact, the new source revision, inventory and digests, and the runtime-version
decision. Refreshing a revision or checksum alone does not authorize a native
change. Edits to this README and tests, and compatible worker changes, need
neither a protocol change nor an accessor reinstall.

No automated test compares the protected files with this manifest. When a
protected file changes, check its digest, the protocol declarations (native
constant, accessor plist, installer constant, client pin, worker plist
minimum/maximum and the build manifest's worker range) and the manifest revision
by independent review.

Protected files are `A/Sources/**/*.swift`, both plist templates,
`A/scripts/build-install.sh`, and the signing identity tools
`A/create-identity.mjs` and `A/ImportSigningIdentity.swift`. A regenerated
signing identity changes the designated requirement, so it re-triggers
authorization without touching `A/Sources`. `scripts/setup.mjs` is not frozen.
It only calls these tools and the routine `--install`, and must never pass
`--upgrade-accessor`. Tests, acceptance and native-test
scripts, and the worker are outside the freeze.

<!-- accessor-source-freeze:begin -->
```json
{
  "sourceRevision": "b315f999eec43964afb44729a98813adbcac31e4",
  "protocol": 4,
  "justification": "Support saved-credential recovery for the separate joint Chrome extension. An explicit joint selector chooses its connection, which the accessor validates again before sealed delivery. The accessor also verifies that the worker manifest declares jointRecovery version 1. RecoveryRoute.swift, BundleCheck.swift and Operations.swift: the joint selector's optional --credential prepared pair pins the browser-primitives credential route; the accessor requires the worker's preparedRecovery version 1 capability before any lock or Keychain read, passes the pair to the worker, and on that route takes no shared hotels lock (the joint hotel connection is a validated byte snapshot, compared again before delivery), so hotel and airline recovery for different sources run concurrently while the target profile lock still serializes one source and profile; a test-only Context hook, never set by the production entry point, runs between the Keychain read and the second connection check. Required by plan .dev/unified-chrome/mentors/plan-6-final.md section 4 DAG row K, approved by the user, and the K4 and K5 changes of .dev/unified-chrome/k-r6-review-merged.md, signed off by both mentors. Calls without the pair keep the legacy locks.",
  "compatibility": "Protocol 4 and worker range 4..4 are retained because calls without the optional selector keep their existing routing and sealed delivery format. Older accessors reject the joint selector, so protocol 4 alone cannot establish support for it. Credential storage, migration and signing inputs are unchanged. Routine setup preserves the installed accessor. A separately authorized native replacement can require macOS reauthorization, migration and access verification. The prepared route keeps protocol 4: an older accessor rejects the --credential pair as invalid input and never makes a legacy delivery for it, an older worker without preparedRecovery is refused with accessor-update-required before the Keychain read, and calls without the pair are unchanged. This changes source only; the installed accessor stays frozen until the confirmed cutover.",
  "files": [
    {"path": "ImportSigningIdentity.swift", "sha256": "f763b6a612b449460ab32bc360d2a3a4a295500c77bcb02c51504d77849fcd91"},
    {"path": "Info.plist.template", "sha256": "d65a6ff10db95f23b4fe7cbde02f8ed42b1a1998d0ceb8cf2277d0aad101614f"},
    {"path": "Sources/App/EnrollUI.swift", "sha256": "c3ce3e17772bbb64ae763dc68ad285387d93319e0f4b14237b340e91af6e8feb"},
    {"path": "Sources/App/main.swift", "sha256": "642b1f0782266935aadc734c28357e447261e81d5cbf0e01b0b40f125faaba08"},
    {"path": "Sources/Core/BundleCheck.swift", "sha256": "df80a0d8726c24ec52ab6750caa1d1ea801a31ed13a08610dd20bf36b91652ae"},
    {"path": "Sources/Core/CommandParser.swift", "sha256": "9c4b8f3a2e832542761d15e9aed8c3aae8fd30426e230558d10c49c93d6e7903"},
    {"path": "Sources/Core/Credential.swift", "sha256": "e6f97ed76a7f6b727cb4715d6a4415d7bdf54a0d3e6dda061b0ae376db4f4436"},
    {"path": "Sources/Core/CredentialNamespace.swift", "sha256": "913bc53901a844761f36540b26ecf5aeb7fa57c908a1627fe13e29424b169121"},
    {"path": "Sources/Core/HotelBridge.swift", "sha256": "6a0ba0c38c8e6f29c8af3f799c3d34ab507cc187bc2dd5ae286a5aefced737a8"},
    {"path": "Sources/Core/HyattAccount.swift", "sha256": "3367da07d5d922201208ab8683557c47d00679c23de5db71fc3ab7660cece1b6"},
    {"path": "Sources/Core/Keychain.swift", "sha256": "ca104c4ec4b6e58e883dc3c364cb44b674427a08405db54b4e2d17e0615ee92b"},
    {"path": "Sources/Core/Lock.swift", "sha256": "a1c5deb5ad4ba1454f34c6d1c3e44d826423af43d895de440797fbbb2fa949e7"},
    {"path": "Sources/Core/Migration.swift", "sha256": "3b08aba44e72e890a27cc150a8fda82dad62ed266a7a7a2d73d08d1ee5e73d14"},
    {"path": "Sources/Core/Naming.swift", "sha256": "bb3319a865f37266ed819876c6d7c9acc8a8604268d93be742f292699b5b964a"},
    {"path": "Sources/Core/Operations.swift", "sha256": "779b8abcd1cd8849e77a270751c3e05fbec2d6c6fec28af70825404117ed9e32"},
    {"path": "Sources/Core/RecoveryRoute.swift", "sha256": "b715bf2179648a85c0a93824b1c61121455da31c192931130e079a47ad4483ec"},
    {"path": "Sources/Core/Status.swift", "sha256": "62c813f45d3a65cd760029641391afbad9924638d6f589ec9aa2f4e0cd0633ca"},
    {"path": "Sources/Core/Worker.swift", "sha256": "035a3815c05900d4dc75284fd03bb0e2381888bdc22b82801344a923f8930e43"},
    {"path": "Worker-Info.plist.template", "sha256": "10b2ddc0ea921a4044b0f8bfbda70f6b382bca3b0264fa66eb73002319ca3146"},
    {"path": "create-identity.mjs", "sha256": "00737c7beb55d7c40f3ad96f5851258f02bc6f40e4575c8aad6dfc976dac302a"},
    {"path": "scripts/build-install.sh", "sha256": "45b1ae550f6e789ff5776a343276ff853f96fca4f0a33b6ca85531413aeeba18"}
  ]
}
```
<!-- accessor-source-freeze:end -->

## Migration

Older releases stored records as service `personal-assistant.flight.SOURCE`,
account `PROFILE`. `status` detects those records using attributes only and
returns `migration-required`; it never reads their secret data.

`migrate SOURCE PROFILE`:

1. when only the shared-service record exists, for example after a deliberate
   native accessor upgrade, reads it noninteractively and, only if that is
   denied, permits one interactive read to authorize the replacement accessor.
   A fresh prompt-free accessor process then verifies it. The record is never
   rewritten.
2. otherwise, for a legacy record, performs the transaction below.

Legacy migration:

1. reads the exact legacy record, permitting one normal macOS prompt only when
   a noninteractive read is denied;
2. creates the shared-service record without overwriting an existing one;
3. reads it back and compares the bytes in the native process;
4. asks a fresh accessor process to verify prompt-free access;
5. reacquires the profile lock, verifies the record again, and only then removes
   the legacy record.

Conflicting records are preserved as `conflict`. Failed deletion is
`cleanup-pending`. Failed fresh-process access is `authorization-incomplete`.
The operation is safe to retry.

## Packaging and installation

```text
~/Library/Application Support/Personal Assistant/
  signing/signing-identity.json
  PersonalAssistantKeychainAccessor.app
    Contents/MacOS/PersonalAssistantKeychainAccessor
  PersonalAssistantWorker.app
```

Run `npm run setup:credentials` for device setup. It configures the signing
identity, builds the worker, runs the real dummy-item Keychain acceptance test,
and then runs the routine or initial `--install`. Account enrollment and
provider login remain separate explicit operations.

`A/scripts/build-install.sh --install` without `--upgrade-accessor` performs
the initial install of both bundles only when no accessor is installed.
Otherwise it runs routine mode. Routine mode inspects the installed accessor's
certificate signature, leaf and declared protocol without rebuilding or touching
its bytes. It builds and signs only the worker, requires the worker signer to
match the installed accessor's leaf, and replaces only the worker bundle.
The installer resolves the device root from the passwd home, so routine
installation has no scratch-root mode. Tests lay out
bundles themselves and do not run it.

Before accessor compilation or either signing path, the installer checks the
exact staged Node executable in an empty environment with a bounded timeout.
Choose a self-contained runtime with `--node PATH`; a shared-library runtime
that works in its original installation may fail after copying. The current
worker's verified self-contained runtime can be reused without changing the
host Node installation. A failed preflight leaves installed bundles untouched.
The installer retains ownership of the probe and terminates and reaps it on
cancellation before removing the staging directory.

Lower-level development commands:

```bash
packages/credential-accessor/scripts/build-install.sh \
  --worker dist/credential-worker --identity SHA1 --node PATH --install

packages/credential-accessor/scripts/build-install.sh \
  --worker dist/credential-worker --node PATH --dev --output DIR

packages/credential-accessor/scripts/run-native-tests.sh
```

### Deliberate native upgrade

A deliberate native upgrade adds `--upgrade-accessor` to the signed `--install`
command. It replaces the accessor and may require fresh macOS authorization.
Use it only for a separately approved native change, never for routine worker
changes.

After any accessor upgrade:

1. run `migrate SOURCE PROFILE` for every enrolled source/profile and choose
   **Always Allow** in the macOS prompt;
2. then run `status SOURCE PROFILE --verify-access` for every enrolled
   source/profile. Only `enrolled` confirms that the new accessor can read the
   record without a prompt. For `authorization-incomplete`, repeat `migrate` for
   that profile and choose **Always Allow**.

Plain `status` is attribute-only and still reports `enrolled` when the new
accessor cannot read the record. Recovery stays noninteractive, so an
unauthorized record makes recovery return `authorization-incomplete` before
any worker starts.

## Verification

- `A/scripts/run-native-tests.sh` compiles the unchanged sources into scratch
  binaries and runs the pure parser and decision checks. It does not access the
  Keychain, show UI or open browsers.
- No test passes a credential through the real packaged hotel worker end to
  end; the earlier one used the removed Hotels 1.0 channel.
- `A/scripts/keychain-acceptance.sh`, run by `npm run setup:credentials`, is the
  real-Keychain acceptance check. A packaged acceptance helper and disposable
  `personal-assistant.acceptance.TOKEN` records show that the same native
  binary, with an unchanged cdhash, still reads after independently signed
  worker updates. Unsealed, ad-hoc and wrong-identifier workers and an
  incompatible protocol are refused, and a changed native build is denied
  without a prompt. It removes its records with their creator build, never
  touches configured provider credentials, and does not exercise the routine
  installer. Ordinary repository tests do not access the real Keychain.
