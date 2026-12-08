# Expedia source

The flight and hotel harnesses share this direct TypeScript client. Task agents
use the registered `flight` and `hotel` tools and follow their respective
[flight](../../skills/flight-search/SKILL.md) and
[hotel](../../skills/hotel-search/SKILL.md) skills.

The client is adapted from Expedia Group's Apache-2.0
[connector source](https://github.com/ExpediaGroup/expedia-openclaw/tree/b1ce841e98e31f058c5c8372ec1a2cb10d417e46).
It does not install or run OpenClaw. Expedia's remote service supplies access
verification, cash searches and booking links; this package does not book travel.

## Credentials and recovery

Each explicit Expedia profile selects its own configured contact and saved
access. Both harnesses use the same profile rather than separate flight and
hotel credentials. Ordinary searches do not enroll a profile or replace its
contact. Initial configuration belongs to the device owner's setup workflow;
see [credential setup](../../docs/flight-accounts.md).

Credentials use one macOS Keychain item per profile under
`personal-assistant.expedia`. A fixed Python helper selects
`keyring.backends.macOS.Keyring` explicitly; there is no plaintext credential
fallback. The signed username/password accessor is independent and unchanged.

A per-profile transaction holds its lock across access verification and
recovery. Credential updates recheck the contact and generation before saving.
Saved bearer access must pass provider identity verification before use. Eligible
recovery belongs to the pending search; necessary human verification completes
there before the original search resumes. Cancellation or failed identity proof
must prevent later verification, persistence or content dispatch.

Never put contacts, codes or tokens in command arguments, ordinary results,
repository files or diagnostic output. Follow
[device storage](../../docs/device-local-state.md) for shared state boundaries.

## Source boundaries

Preserve the service's currencies, price basis, fee coverage, missing fields and
supplied links. A hotel's full-stay price requires a positive inclusive stay
total; another amount cannot substitute for it. The harnesses reject unsupported
operations and restrictions before credential access.

Access failures, service refusal, quotas, network failures and invalid responses
remain distinct. A failure must not become an invented successful result or an
automatic retry loop. A read-only connection check must not initiate recovery.
