# Personal Assistant Keychain Accessor

`PersonalAssistantKeychainAccessor.app` is the single signed macOS application
that owns Personal Assistant credential access. It supports every declared
provider. Credentials remain separate generic-password records in the login
Keychain:

```text
service: personal-assistant.credential
account: SOURCE/PROFILE
```

For example, Hilton profile `lifeng_wei` uses account
`hilton/lifeng_wei`, while Alaska uses `alaska/lifeng_wei`. One accessor app can
therefore read both records without combining their secrets or letting one
provider implicitly use another provider's credential.

The checkout stores no password. The accessor passes one validated credential
over a private pipe to the separately signed `PersonalAssistantWorker.app` only
during an authorized recovery attempt. There is no command that prints a
password.

## Commands

```text
PersonalAssistantKeychainAccessor enroll SOURCE PROFILE
PersonalAssistantKeychainAccessor status SOURCE PROFILE [--verify-access]
PersonalAssistantKeychainAccessor migrate SOURCE PROFILE
PersonalAssistantKeychainAccessor recover SOURCE PROFILE
PersonalAssistantKeychainAccessor recover hyatt PROFILE [--hyatt-account bootstrap]
```

`--hyatt-account bootstrap` is internal and selected only by the Hyatt connector
for a first-time, positively signed-out profile. Without it Hyatt recovery is
bound and refuses a missing binding. The capability is declared by
`PAHyattBootstrapRecoveryVersion` and requires a worker manifest with
`hotelHyattRecovery: ordinary-extension-v3`; see `docs/authentication-design.md`.
The worker manifest's separate `hotelHyattExtension` marker is enforced only by
the credential client and harness; the accessor neither reads nor needs it.

Each command prints one allowlisted final status. `recover` may first print the
constant progress token `verification-ready`. Exit code 0 is reserved for
`enrolled` and `authenticated`.

Ordinary `status`, `recover`, and verification reads disable Keychain UI. They
never create an unexpected macOS prompt. `enroll` is the explicit credential
entry flow. `migrate` is the only command that may permit one macOS Keychain
prompt while reading an existing legacy record.

## Legacy migration

Older releases stored records as service `personal-assistant.flight.SOURCE`,
account `PROFILE`. `status` detects those records using attributes only and
returns `migration-required`; it never reads their secret data.

`migrate SOURCE PROFILE`:

1. when only the shared-service record exists after a deliberate native
   accessor upgrade, permits one interactive read to authorize the replacement
   accessor, then requires a fresh prompt-free accessor process to verify it;
   the record is never rewritten;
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

## Statuses added for migration

| Status | Meaning |
| --- | --- |
| `migration-required` | Only the legacy record exists |
| `migration-incomplete` | Both legacy and shared records exist |
| `interaction-required` | The explicit migration could not read the legacy item |
| `conflict` | Legacy and shared payloads differ; both remain |
| `cleanup-pending` | Shared record verified but legacy deletion did not complete |
| `invalid-payload` | A stored record is not a valid bounded credential payload |
| `authorization-incomplete` | A fresh accessor process could not read the new record |

Other statuses retain the existing meanings: `not-enrolled`, `vault-locked`,
`access-denied`, `unsupported`, `profile-busy`, `verification-required`,
`credential-rejected`, `unknown-page`, `network-error`, `accessor-invalid`,
`cancelled`, and `failed`.

## Packaging

The native accessor remains unchanged during routine worker updates so its
Keychain identity stays stable. Both bundles use the same device-local signing
certificate. The accessor validates its own signature and the sibling worker's
signature, identifier, signer, protocol range, declared sources, owned paths,
and sealed resources before any credential recovery.

```text
~/Library/Application Support/Personal Assistant/
  signing/signing-identity.json
  PersonalAssistantKeychainAccessor.app
    Contents/MacOS/PersonalAssistantKeychainAccessor
  PersonalAssistantWorker.app
```

Run `npm run setup:credentials` for device setup. It builds the worker, runs the
real dummy-item Keychain acceptance test, and installs the signed bundles.
Account enrollment and provider login remain separate explicit operations.

Lower-level development commands:

```bash
packages/credential-accessor/scripts/build-install.sh \
  --worker dist/credential-worker --identity SHA1 --node PATH --install

packages/credential-accessor/scripts/build-install.sh \
  --worker dist/credential-worker --dev --output DIR

packages/credential-accessor/scripts/run-native-tests.sh
```

The acceptance script uses a unique `personal-assistant.acceptance.TOKEN` item
plus unique disposable records shaped like the legacy and shared namespaces. It
removes those exact records with their creator builds. It never reads or changes
configured provider credentials. Ordinary repository tests do not access the
real Keychain.

See [`docs/plans/keychain-accessor.md`](../../docs/plans/keychain-accessor.md)
for the migration invariants, acceptance criteria, and joint design record.
