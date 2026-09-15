# Personal Assistant credential helper (native side, revision K2)

A small signed macOS helper that owns the user's enrolled sign-in in the
login Keychain and hands it, once per recovery, to a separately packaged browser
worker over a private pipe. The assistant and the checkout never see the
credential. There is no get-password operation.

Status: K2 split packaging verified on September 7; 279 native checks pass.
Real dummy-item acceptance passed twice: the same native helper read after a
worker update, invalid workers were refused, and a changed native build was denied.
Cleanup verified the dummy items were absent. Initial installation and repeat
repository setup passed; the installed native bundle was byte-for-byte unchanged
on repeat setup. Both installed signatures and recovery preflight passed.
Alaska enrollment for lifeng_wei completed in the native dialog. A consumer
subagent verified noninteractive access, recover returning authenticated, and a
fresh auth check afterward without prompts. Actual password submission and
native-upgrade reauthorization remain unverified.

## Why two bundles

securityd assigns code signed with a non-Apple-anchored certificate a Keychain
partition of `cdhash:<build hash>`, and an item's partition list is set at
creation to its creator's partition. Any rebuild of the process that reads the
item, including a change to sealed resources, therefore needs a new OS
approval. K1 sealed the worker inside the native app, so every worker update
re-triggered that approval. K2 keeps the native app immutable during routine
setup and moves everything that changes into a sibling signed bundle that the
native app validates before any credential access.

```
~/Library/Application Support/Personal Assistant/
  PersonalAssistantHelper.app      com.personal-assistant.credential-helper
    Contents/MacOS/PersonalAssistantHelper
    Contents/Info.plist             static; PAHelperProtocolVersion = 1
  PersonalAssistantWorker.app      com.personal-assistant.credential-worker
    Contents/MacOS/node             the worker's own sealed Node binary
    Contents/Info.plist             CFBundleExecutable=node, PAWorkerSources,
                                    PAWorkerProtocolMinimum/Maximum
    Contents/Resources/worker/      entry.js and dependencies
```

Both bundles are signed with the same device-local certificate. The native
helper contains no source-specific logic: the worker declares its sources, so
adding a source changes only the worker bundle.

## Public protocol

```
PersonalAssistantHelper enroll SOURCE PROFILE
PersonalAssistantHelper status SOURCE PROFILE [--verify-access]
PersonalAssistantHelper recover SOURCE PROFILE
PersonalAssistantHelper authorize SOURCE PROFILE
```

stdout carries, for `recover` only, an optional single constant progress line
`verification-ready`, then for every command exactly one final status line.
Short notes go to stderr, for example why a worker bundle was refused. Nothing
else is ever printed.

| Status | Exit | Meaning |
| --- | --- | --- |
| `enrolled` | 0 | Credential stored (enroll), present (status), or readable (authorize) |
| `authenticated` | 0 | Worker verified a signed-in session after recovery |
| `failed` | 1 | Unclassified failure, including worker launch, timeout, malformed or oversized worker output |
| `invalid-input` | 2 | Malformed name, missing or unbound profile, symlink in a sensitive path |
| `not-enrolled` | 3 | No Keychain item for this source/profile |
| `vault-locked` | 4 | Keychain locked and interaction disabled |
| `access-denied` | 5 | Keychain ACL did not admit this binary non-interactively (or the user declined) |
| `unsupported` | 6 | Well-formed source the installed worker does not declare |
| `profile-busy` | 7 | Another process holds the profile lock |
| `verification-required` | 8 | Worker: site requires human verification it could not wait for |
| `credential-rejected` | 9 | Worker: site rejected the stored credential |
| `unknown-page` | 10 | Worker: unrecognized page |
| `network-error` | 11 | Worker: transport failure |
| `helper-invalid` | 12 | Helper or worker bundle unsigned, ad-hoc, tampered, wrong identifier, different signer, incompatible protocol, or unsafe Node path |
| `cancelled` | 13 | Enrollment dialog cancelled, or helper received SIGINT/SIGTERM |

Exit code 0 is reserved for `enrolled` and `authenticated`. Every other status has
a distinct non-zero code; a caller must map the status text and must never treat
a non-zero exit as success.

### authorize: deliberate native maintenance

A successful native `authorize` means one interactive read succeeded. Hotel
callers now wait for that process to exit, then run a fresh `status --verify-access`
before reporting successful background authorization. If that check is denied,
report incomplete authorization rather than automatically repeating the prompt.
This verification does not itself repair an existing permission rule.

After a native helper upgrade (`--upgrade-helper`), macOS treats the new build as
a different partition and non-interactive reads return `access-denied`.
`authorize SOURCE PROFILE` runs the same bundle validation and profile lock as
recovery, then reads the item with the OS's normal Keychain authorization prompt
permitted once. It prints only `enrolled` or a failure status; no value is
exposed. The user controls any OS authorization; the helper does not edit ACLs or
partition lists. Prompt-free access after native-upgrade authorization must be
verified separately. The flight wrapper `npm run flight -- auth authorize --source
SOURCE --profile NAME` performs that separate `status --verify-access` process
automatically and reports background authorization only if both calls succeed.
Production `recover` stays non-interactive.

### Progress line for human verification

When Keychain recovery is actually needed, the worker runs headed (semantic
operation only, no screenshots), fills and submits once, and if the site asks for
human verification it keeps that same browser open and prints `verification-ready`
exactly once. The helper forwards only that constant token, then waits without a
deadline for the worker's final line. Before the progress line a 90 s hard
deadline applies. Duplicate progress, progress after the final line, extra lines,
unknown tokens, non-ASCII or padded lines, oversized output (over 512 bytes), and
`authenticated` with a non-zero exit are all `failed`, and a misbehaving worker is
terminated. Cancellation stays effective throughout.

### Cancellation

SIGINT or SIGTERM during `recover` stops the worker (SIGTERM, 5 s grace, SIGKILL),
keeps the profile lock until the child has exited, then reports `cancelled`. With
no worker running, for example in the enrollment dialog, the helper exits promptly.

## Validation before any credential use

1. Source syntax (`invalid-input`), then membership in the sibling worker's
   declared sources (`unsupported`), then profile syntax and the profile
   directory with its `.harness-profile.json` binding.
2. The helper's own bundle: `SecStaticCodeCheckValidity` (strict, all
   architectures, sealed resources), fixed identifier, certificate-backed
   signature. Its leaf certificate DER is captured.
3. The sibling worker bundle at the fixed path next to the helper, never
   caller-selected: valid strict signature and sealed resources, fixed worker
   identifier, byte-identical leaf certificate DER, declared protocol range
   containing this helper's version, `CFBundleExecutable` equal to `node`, and
   `Contents/MacOS/node`, `Contents/Resources/worker` and `entry.js` as real,
   owned, non-symlinked files. The validated manifest is authoritative for
   membership. Any failure is `helper-invalid` with a stderr note.
4. Profile lock (`profile-busy`), Keychain read, worker launch with
   `Contents/MacOS/node entry.js SOURCE PROFILE`, cwd = the worker directory,
   private stdin pipe, 512-byte stdout cap, stderr to `/dev/null`, environment
   exactly `PATH`, `HOME`, `LANG`, `TMPDIR`.

`status` without `--verify-access` reads attributes only and needs no lock or
bundle. `status --verify-access` decrypts under the profile lock and prints
only `enrolled`; it deliberately needs no valid bundle so a differently signed
copy can demonstrate the real Keychain ACL.

## Storage rules

- Keychain: generic password, service `personal-assistant.flight.SOURCE`,
  account `PROFILE`, non-synchronizable, file-based login keychain. Data is one
  JSON object with exactly `username` (1–1024 UTF-16 units) and `password`
  (1–4096), at most 32768 encoded bytes.
- ACL: whatever `SecItemAdd` grants the creating application by default. No
  all-applications entry, no interpreter entries, no iCloud, no partition edits,
  no trust changes. Updates use `SecItemUpdate`; the helper never deletes.
- Lock: `browser-profiles/.locks/SOURCE/PROFILE.lock`, `flock(LOCK_EX|LOCK_NB)`,
  owner-only, never unlinked; the same primitive on the same file the harness
  uses. Held across enrollment, `authorize`, `status --verify-access`, and
  recovery until the worker has exited.
- HOME comes from the passwd database. Symlinks are refused throughout.

## Build and install

Use `npm run setup:credentials` from the repository root for the verified complete
setup flow: npm/uv dependencies, signing identity, worker build, mandatory real
dummy-item acceptance, then installation. The agent runs it; the user supplies
any necessary macOS approval in the native dialog. Enrollment is separate.

The lower-level installer interface is:

```
scripts/build-install.sh --worker DIR --identity SHA1 --node PATH --install
scripts/build-install.sh --worker DIR --identity SHA1 --node PATH --install --upgrade-helper
scripts/build-install.sh --worker DIR --dev --output DIR
```

- **Initial install** (no helper installed): builds and signs both bundles and
  installs them.
- **Routine update** (helper installed, default): inspects the installed helper
  (strict signature, identifier, certificate leaf, `PAHelperProtocolVersion`)
  and leaves its bytes untouched; builds and signs only the worker; requires the
  same certificate leaf and a protocol range that contains the installed
  helper; installs the worker atomically with a timestamped backup and rollback.
- Backups are retained at the device root after updates and can accumulate. Review
  them during maintenance; setup does not automatically delete rollback bundles.
- **Deliberate native upgrade** (`--upgrade-helper`): rebuilds and replaces
  both; prints that `authorize` is required per enrolled source/profile. Never
  done implicitly.
- `--dev` builds ad-hoc bundles for synthetic tests; `--install` rejects ad-hoc.

The worker directory may carry a sealed `manifest.json` with enrollment `sources`,
a separate `recovery` capability list, and a
`helperProtocol` range; defaults are `["alaska"]` and `1..1`. The Node binary is
copied into the worker bundle as its main executable and sealed with it. Its
system and Homebrew shared-library dependencies remain prerequisites; nothing
is downloaded. Designated requirements are read from codesign's combined stdout
and stderr without grep in a pipeline. The script never touches the Keychain,
trust settings, or signing identities.

## Keychain acceptance (explicit setup, real Keychain, test item only)

`Tests/KeychainAcceptance/main.swift` is packaged by `scripts/keychain-acceptance.sh`
as `AcceptanceHelper.app` next to a real worker-shaped bundle and applies the
production gate before reading. It works only on service
`personal-assistant.acceptance.TOKEN` and holds the package's only delete.

```
scripts/keychain-acceptance.sh --identity SHA1 [--node PATH] [--keep-outputs]
```

Sequence: A seeds and reads; the worker is rebuilt and re-signed independently
and A still reads with an unchanged cdhash; an unsealed edit, an ad-hoc worker,
and a wrong worker identifier are refused as `helper-invalid` before any read;
build B (same identity, same path) is `access-denied` without a prompt and is
not reauthorized; the original creator A cleans up from an EXIT trap even after
a failure, restoring the complete original signed bundle without re-signing it.
Removal is verified; failed cleanup retains creator A for recovery. Outputs are
unique per run. It never locks or reconfigures the keychain and involves no
production credential. Explicit credential setup runs this test before install;
ordinary repository tests do not access Keychain.

## Tests

`scripts/run-native-tests.sh` lints both plist templates, link-checks the helper
and the acceptance tool, and runs the test binary (no Keychain, UI, or browser).
Synthetic pairs are a helper app around the test binary plus a sibling worker
whose `node` is a sealed copy of `/bin/sh`, ad-hoc signed. Covered: names and
dynamic membership, parser including `authorize`, status/exit invariants,
Keychain classification, layout and lock, credential limits, worker protocol and
runner (backpressure, progress, cancellation), signer comparison by leaf DER,
helper bundle verdicts, worker bundle refusals (wrong identifier, tampered
entry, symlinked node or entry, `CFBundleExecutable` mismatch, protocol range,
malformed or empty sources), operation preflight ordering for all four commands
including `authorize`, sibling-declared membership and a newly declared source
reaching the lock without a native change, and end-to-end recovery through the
sealed worker bundle with cancellation holding the lock.

## Limits

- Real airline password recovery and native-upgrade OS reauthorization are pending.
  The completed dummy-item tests prove packaging and access, not airline login.
- Same-user code execution is outside the promise.
- The secret transits helper memory (zeroed where the buffer is ours) and the
  worker process. Swift `String` values from the dialog are not zeroed.
- Legacy `SecKeychain*` calls remain for interaction control and lock-state
  detection; they are required for the file-based keychain ACL model.

Additional September 7 acceptance: the real-item test also refused an ad-hoc native
copy and an incompatible worker protocol, then restored creator A and verified
dummy-item removal. Claude’s scoped K2 integration review found no correctness
blocker. Its error-mapping finding was fixed: invalid helper/worker installation
now returns KEYCHAIN_SETUP_REQUIRED, while actual vault denial remains distinct.
TypeScript check/build and six affected tests passed after that fix.

## Advance credential enrollment

The signed enrollment-source declaration now includes Alaska (`alaska`), Delta
(`delta`), United (`united`), Marriott (`marriott`), Hilton (`hilton`) and IHG (`ihg`).
This permits storage and existence checks through the existing native dialog; it
does not add browser recovery or search adapters. The recover worker gates its executable paths separately from enrollment. IHG now
has an account-bound background recovery adapter alongside the flight adapters;
its live acceptance is tracked in `docs/plans/ihg-background-search.md` revision5.1.
Native helper and Keychain ACLs are unchanged.

The agent uses the installed `PersonalAssistantHelper.app/Contents/MacOS/PersonalAssistantHelper`
under `~/Library/Application Support/Personal Assistant` with `status SOURCE PROFILE`
or `enroll SOURCE PROFILE`. First ensure the same private source/profile directory
and `.harness-profile.json` binding described above exist; never replace mismatched
metadata. Check status first and skip existing enrollment unless an update was
requested. Retain the process handle while the user enters the native fields;
confirm only the returned status. Never ask users to run these commands or put
credentials in chat. Website verification can happen later.

For compatibility, hotel entries also use the existing `personal-assistant.flight.SOURCE`
service and local profile alias as the Keychain account. Future hotel adapters
must use those same keys; do not copy secrets into another storage system.
