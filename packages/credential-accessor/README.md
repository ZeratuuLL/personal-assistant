# Personal Assistant Keychain Accessor

`PersonalAssistantKeychainAccessor.app` is the single signed macOS application
that owns Personal Assistant credential access. It supports every declared
provider. Credentials remain separate generic-password records in the login
Keychain:

```text
service: personal-assistant.credential
account: SOURCE/PROFILE
```

For example, Hilton profile `travel` uses account
`hilton/travel`, while Alaska uses `alaska/travel`. One accessor app can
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
```

The native credential schema retains compatibility with existing saved records.
Supported hotel execution is limited to IHG, Hilton and Marriott; see the
[hotel component guide](../hotel-harness/README.md). A retained credential record
does not enable an unsupported provider.

Each command prints one allowlisted final status. `recover` may first print the
constant progress token `verification-ready`. Exit code 0 is reserved for
`enrolled` and `authenticated`. These are native accessor exit codes; callers
such as the hotel CLI translate statuses into their own command results.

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

Plain `status` reads attributes only. `status --verify-access` reads and validates
the credential, then discards it without returning its contents.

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
real dummy-item Keychain acceptance test, and initially installs both signed
bundles. Routine installation updates only the worker, preserving the existing
native accessor bytes and Keychain identity.
Account enrollment and provider login remain separate explicit operations.

Lower-level development commands:

```bash
packages/credential-accessor/scripts/build-install.sh \
  --worker dist/credential-worker --identity SHA1 --node PATH --install

packages/credential-accessor/scripts/build-install.sh \
  --worker dist/credential-worker --dev --output DIR

packages/credential-accessor/scripts/run-native-tests.sh
```

A deliberate native upgrade adds `--upgrade-accessor` to the signed `--install`
command above. It replaces the accessor and may require fresh macOS authorization;
use it only when a native update is required, not for routine worker changes.

The acceptance script uses a unique `personal-assistant.acceptance.TOKEN` item
plus unique disposable records shaped like the legacy and shared namespaces. It
removes those exact records with their creator builds. It never reads or changes
configured provider credentials. Ordinary repository tests do not access the
real Keychain.
