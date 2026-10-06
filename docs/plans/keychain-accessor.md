# Keychain Accessor and credential namespace migration

Revision: `keychain-accessor-r1`. Status: implemented, verified, installed, and
migrated on the development device; post-PR review remains pending.
This is the reference plan and specification for renaming the native
credential application and replacing the legacy flight-specific Keychain schema.

## Objective and expected behavior

One signed macOS application, **Personal Assistant Keychain Accessor**, owns all
Personal Assistant credentials. The application stores one generic-password item
per source/profile under one service:

| Field | Value |
| --- | --- |
| App bundle | `PersonalAssistantKeychainAccessor.app` |
| Executable | `PersonalAssistantKeychainAccessor` |
| Display name | `Personal Assistant Keychain Accessor` |
| Bundle identifier | `com.personal-assistant.keychain-accessor` |
| Native protocol | 3 |
| Keychain service | `personal-assistant.credential` |
| Keychain account | `<source>/<profile>` |

For example, Hilton profile `lifeng_wei` uses service
`personal-assistant.credential` and account `hilton/lifeng_wei`. A single
aggregate vault item is rejected: separate items keep provider/profile isolation,
independent updates and removal, and a smaller credential-read scope.

Source and profile retain the native closed validation: each is 1–32 bytes of
lowercase ASCII letters, digits, `_`, or `-`, and source must also be declared by
the validated signed worker. Neither can contain `/`; the account contains
exactly one `/`, is reversible and collision-free, and is at most 65 bytes.

## Existing state and constraints

Legacy items use service `personal-assistant.flight.<source>`, account `<profile>`,
and the unchanged bounded JSON credential payload. They are file-based,
non-synchronizable login-keychain generic passwords with application ACLs. The
installed helper is certificate signed; its designated requirement contains the
legacy bundle identifier and a certificate leaf. It does not use the data
protection Keychain.

Existing credentials must not be exposed, silently overwritten or lost. No
secret or secret-derived digest may enter stdout, logs, arguments, environment,
diagnostics, JavaScript, repository files, or parent/child IPC. Do not broaden
ACLs, edit partition lists, allow all applications, or fall back to a legacy item
during ordinary recovery. Routine worker updates must preserve the installed
accessor byte-for-byte.

## Native design

Rename the native package and all public product references from helper to
accessor. The repository package becomes `packages/credential-accessor`; callers
use `callCredentialAccessor` and accessor paths. The separately signed
`PersonalAssistantWorker.app` remains the replaceable provider worker.

Protocol 3 enrollment and recovery use only the new service/account. The
accessor validates the source/profile, profile binding, its own bundle and the
worker before credential access, as today. A protocol-2 installation is reported
as `accessor-update-required`; a protocol-3 caller never invokes the legacy
executable or reads the legacy service during ordinary recovery.

Add an explicit `migrate SOURCE PROFILE` operation. It is the only code allowed
to construct the legacy service name:

1. Take the existing source/profile lock and validate both signed bundles.
2. Call `SecKeychainSetUserInteractionAllowed(false)`, then inspect legacy and
   new item attributes without requesting secret data. Attribute-only `status`
   reports dual presence as `migration-incomplete`; it cannot claim `conflict`
   or `cleanup-pending` without the explicit migration reading both payloads.
3. If only the legacy item exists, first try a noninteractive read. If its ACL
   denies the accessor, allow exactly one normal macOS authorization prompt as
   part of this explicit migration by enabling interaction for that one read.
   Cancellation or denial changes nothing; no second prompt is attempted.
4. Add the byte-identical payload under the new service/account. Never update a
   pre-existing new item before comparison. If both items exist, read and compare
   them entirely inside the accessor. Different payloads are `conflict`; neither
   item is changed or deleted.
5. After an add, re-read the new item in the parent and byte-compare it with the
   legacy payload. A mismatch is terminal. `errSecDuplicateItem` caused by a race
   enters the same compare path; it never overwrites the new item.
6. The migration process launches the installed accessor executable as a fresh
   child using the credential-free `status SOURCE PROFILE --verify-access` mode,
   with closed stdin and a minimal environment. Before any Keychain call the child
   calls `SecKeychainSetUserInteractionAllowed(false)`, reads and validates the new
   item, discards and clears the payload, and returns one allowlisted accessor
   status. The parent accepts only `enrolled`, `authorization-incomplete`,
   `access-denied`, `not-enrolled`, `invalid-payload`, `vault-locked`,
   `profile-busy`, or `failed`, with a matching exit code, and rejects every other
   output. No digest crosses the process boundary.
7. Only after that fresh process returns `enrolled` may the parent delete the exact
   legacy item, preferably by its persistent reference obtained during inspection.
   If deletion fails, retain both and report
   `cleanup-pending`; rerunning migration is idempotent and can finish cleanup.
8. Recheck attributes and finish only with the new item present and the legacy
   item absent.

If the new item exists without a legacy item, a fresh prompt-free verification
establishes readiness. If neither exists, enrollment creates only the new item.
Protocol-3 ordinary reads call `SecKeychainSetUserInteractionAllowed(false)`
before Keychain access, return the closed `authorization-incomplete` result on
`errSecInteractionNotAllowed`, and never prompt. Attribute-only status and the
parent's first legacy attempt use the same interaction-disabled default.

Malformed payload, lock failure, changed binding, inaccessible new item, unequal
dual items, unexpected child output, or verification failure is terminal and
never authorizes deletion or human-browser fallback.

The migration child reuses the public, credential-free verification mode. It
accepts only validated source/profile names, returns one allowlisted status line,
and has no credential-bearing input. Parent and child clear payload buffers.

## Setup and installation

This is a deliberate native migration. Setup stages and validates the new
certificate-signed accessor and protocol-3 worker beside the legacy app, installs
them atomically with rollback backups, and never treats this as a routine worker
update. The new bundle identifier makes the product identity match its role; one
macOS authorization per legacy item may be required.

For each explicitly configured source/profile, setup derives one of these states
from attribute inspection plus a fresh verification when applicable:

- `absent`: neither item exists; offer enrollment.
- `legacy`: migration required.
- `authorization-required`: the explicit legacy read needs macOS approval.
- `migration-incomplete`: both records exist; explicit migration must inspect
  them before setup can distinguish equal cleanup from a conflict.
- `conflict`: explicit migration found different payloads; stop without choosing.
- `authorization-incomplete`: new item exists but a fresh process cannot read it.
- `invalid`: a present new item has a malformed payload; authorization cannot
  repair it.
- `cleanup-pending`: equal, verified new item exists but legacy deletion failed.
- `ready`: new item is prompt-free readable and legacy is absent.

Setup is complete only in `ready`. It may prompt once during explicit migration,
then must prove access from a fresh noninteractive accessor process. It must not
repeat a failed authorization loop. Ordinary hotel and flight operations never
show a Keychain authorization prompt.

After every configured credential is ready, remove the active legacy bundle path.
Keep the installer's rollback backup until the migration command completes. A
failure before legacy deletion can roll back by removing the new item and new
bundle while the old item/app remain unchanged. After verified legacy deletion,
the new accessor is authoritative; reverse migration is outside scope.

## Implementation sequence

1. Add native schema/state primitives and exhaustive adapter tests without using
   the real Keychain.
2. Rename the bundle, executable, identifier, package, client symbols, installer,
   acceptance tooling, CLI text and documentation; bump native/worker protocol to
   3 and make old-path invocation impossible from protocol-3 callers.
3. Implement the native transactional migration and credential-free fresh-child
   verification. Keep legacy construction isolated in the migration module.
4. Integrate setup state reporting, enrollment and explicit migration. Update
   flight and hotel recovery to new-only reads.
5. Run native, TypeScript, installer and synthetic Keychain acceptance tests.
   Build a concrete migration artifact for review. Do not touch production
   credentials yet.
6. Review the finished diff with a separate Claude reviewer when a PR exists.
   After approval, run the explicit live migration once, respond to the normal
   macOS prompt if required, verify from a fresh process, and confirm the legacy
   item and active legacy bundle are absent.

## Acceptance criteria

- Account encoding round-trips and rejects empty, unknown, uppercase,
  delimiter-containing and over-length components.
- New enrollment, verify and recovery construct only
  `personal-assistant.credential` plus `<source>/<profile>`.
- Only the migration module can construct `personal-assistant.flight.<source>`;
  structural tests prevent legacy fallback in normal readers.
- Protocol-3 clients refuse a protocol-2/old-path installation before credential
  access.
- Synthetic tests cover absent, legacy, denial/cancellation, equal and unequal
  dual items, crash/retry after add, fresh-child failure, deletion failure,
  idempotent completion, locked Keychain and malformed payload.
- No test output or diagnostic contains credentials or payload digests.
- Installer tests prove explicit migration is rollback safe and routine updates
  leave the accessor digest unchanged.
- Real disposable-item acceptance proves one explicit migration followed by a
  separate prompt-free verification and confirms cleanup.
- A negative real acceptance item created outside the accessor and excluding it
  returns `authorization-incomplete` from the fresh child without displaying a
  dialog. This proves verification cannot pass through user interaction.
- Live production migration is deferred until the implementation and review are
  concrete; it preserves every credential or leaves its legacy item untouched.

## Non-goals and recovery

No payload-format change, aggregate vault, iCloud synchronization, Touch ID,
partition-list editing, broad ACL, new provider, browser behavior change, or
reverse migration. On any uncertain state, retain the legacy item, stop, and
report the exact non-secret state. Restore the signed bundle backup only before a
verified legacy deletion; never delete a credential to make a test pass.

## Joint planning record

Claude Fable/xhigh aligned on the one-service/separate-item model, closed account
encoding, explicit two-phase legacy authorization, protocol bump, conflict state,
fresh-process verification before deletion, and the new bundle identifier. Codex
accepted those points after confirming the existing item is a certificate-signed,
file-based login-keychain generic password and the current source/profile syntax.
Codex removed Claude's proposed cross-process payload digest: equality stays
inside the accessor and the fresh child returns only a closed fixed verification
status. Claude required and Codex incorporated explicit interaction disabling,
the closed child enum, parent read-back after add, attribute-only dual-item status,
and noninteractive ordinary reads. Claude stated these additions complete its
alignment with `keychain-accessor-r1`; Codex also aligns. No material disagreement
remains.

## Implementation and rollout record

On 2026-09-20, the native suite passed 402 tests with no failures or skips;
the focused credential/setup suite passed 59 tests; TypeScript checking and the
credential-worker build passed. Signed disposable Keychain acceptance covered
routine worker replacement, changed-accessor denial, successful and idempotent
legacy migration, fresh-process negative verification, conflict preservation,
and exact cleanup.

Claude Code Fable/xhigh reviewed the actual implementation in the continuing
planning session and found no remaining correctness or safety blocker to a
deliberate installation and live migration. Its two nonblocking findings were
resolved before rollout: legacy signing metadata is copied only after certificate
validation, with explicit conflict/missing/mismatch categories, and the negative
child result is documented as `authorization-incomplete`.

Device setup then passed disposable acceptance and installed protocol 3. Every
configured legacy credential migrated into the shared service and returned both
attribute state `enrolled` and fresh-process access `enrolled`. One item required
the designed idempotent `cleanup-pending` retry; the equal shared and legacy items
were preserved until that retry completed. The obsolete helper bundle was moved
out of the active application directory into an owner-only device archive, and
all migrated credentials remained prompt-free readable afterward. No credential
value or derived digest was logged or copied into the repository.
