# Expedia source

The flight and hotel harnesses share this direct TypeScript client. Task agents
use the registered `flight` and `hotel` tools and follow their respective
[flight](../../skills/flight-search/SKILL.md) and
[hotel](../../skills/hotel-search/SKILL.md) skills.

The client is adapted from Expedia Group's Apache-2.0
[connector source](https://github.com/ExpediaGroup/expedia-openclaw/tree/b1ce841e98e31f058c5c8372ec1a2cb10d417e46).
It does not install or run OpenClaw. Expedia's remote service supplies access
verification, cash searches and booking links; this package does not book travel.
Remote service use is subject to Expedia's
[published terms](https://www.expedia.com/product/expedia-openclaw/).

## HTTP client

`src/client.ts` exports `ExpediaClient` and the fixed service URL, user agent and
default timeout constants. The client provides `signup`, `verify`, `tenant`,
`searchStays` and `searchFlights`. Each call makes one attempt; it neither logs
payloads nor coerces prices. Harness adapters own capability validation and
mapping the returned facts into their existing result formats.

## Result contracts

The existing domain tools define the public output. The hotel tool keeps its
JSON sections, hotel search rows, coverage and per-source failures; Expedia is
search-only and must not suggest unsupported deeper views. The flight tool
keeps numbered options, segment schedules, fares, indicators and warnings.
Expedia's complete trip offers need accurate labels within that layout.

Supplied booking links are the Expedia addition. Additional upstream fields
do not automatically become new result fields or sections. Use existing price
units, scope and indicators to preserve the facts being returned. Access and
recovery diagnostics belong in private traces and established events, not new
user-facing result sections.

## Credentials and recovery

Each explicit Expedia profile selects its own configured contact and saved
access. Both harnesses use the same profile rather than separate flight and
hotel credentials. Ordinary searches do not enroll a profile or replace its
contact. Initial configuration belongs to the device owner's setup workflow;
see [credential setup](../../docs/flight-accounts.md).

Credentials use one macOS Keychain item per profile under
`personal-assistant.expedia`. A fixed Python helper reads through the explicit
macOS keyring backend. It uses Security.framework `SecItemAdd` for initial
enrollment and `SecItemUpdate` for an existing item, preserving the old item if
an update fails. It never deletes and re-adds the record or replays a failed
write. There is no plaintext credential fallback. The signed username/password
accessor is independent and unchanged.

A persistent helper owns the per-profile lock and credential reads/writes for
the transaction, including access verification and recovery. If that helper
exits unexpectedly, the transaction fails; a surviving client cannot save a late result.
Credential updates recheck the contact and generation before saving.
Saved bearer access must pass provider identity verification before use. Eligible
recovery belongs to the pending search and completes there before the original
search resumes; the only person step it can need is a Google sign-in. Cancellation or failed identity proof
must prevent later verification, persistence or content dispatch.

Never put contacts, codes or tokens in command arguments, ordinary results,
repository files or diagnostic output. Follow
[device storage](../../docs/device-local-state.md) for shared state boundaries.

`src/credential-store.ts` exports
`withExpediaProfile(profile, work, { signal }?)`; `work(tx)` receives the
transaction's `signal`, `read`, `enroll` and `saveAccess` operations. The fixed
`_keychain_helper.py` runs through the repository's `.venv/bin/python`.
Credentials stay in Keychain; the lock is
`browser-profiles/.locks/expedia/<alias>.lock` under the shared application
directory. A transaction lease lasts at most 15 minutes, each store operation
30 seconds, and shutdown has a five-second grace period. These are helper
bounds, not the provider token's lifetime.

Overlapping calls for one profile share one verification. Next to the lock,
`<alias>.attempt` holds only the last attempt's start, window end, outcome
(`pending`, `verified`, `failed`, `cancelled` or `unconfirmed`) and end time;
only the lock holder writes it, whole, before its mailbox check and when the
attempt ends (on cancellation, in the same tick as the fence). The window is
four minutes from that write. A call that finds the profile busy waits 30
seconds, or to the end of a pending attempt's window, never beyond the window
plus 30 seconds, so it keeps waiting while the holder's Google sign-in runs. Once it holds the lock, a call whose
wait overlapped the recorded attempt requests no code: after `verified` it
proves the saved access and continues; any other outcome is
`verification-failed`. Giving up while that attempt is still pending is
`verification-pending`. The record and its times never reach a result,
message or trace.

`src/prompt.ts` supplies `askEmail` for owner setup only. It takes
`{profile, signal, deadlineMs}`, with an absolute ten-minute deadline. The
entered value uses a private pipe. Cancellation or timeout kills and reaps the
owned dialog process group and ignores late answers. No search asks a person to
type a verification code. The access coordinator owns readiness events.

### Automatic email verification

Valid verified access does not read a mailbox. Recovery runs in this order, inside
one absolute four-minute window that starts at the attempt record:

1. `proveMailbox` checks the one Google connection the configured contact selects.
   It runs before any Expedia request, so a mailbox the tool cannot read never
   causes an Expedia email.
2. If that connection's saved Google login has expired (`login-required`), the
   search sends its readiness notice (`mailboxSignInLine`) and `renewMailbox`
   runs the connection's own Google sign-in, as an ordinary Gmail call does. The
   person has two minutes. The signed-in account must be the connected one.
3. The freshness boundary is captured, and the single signup request is sent.
4. Once Expedia accepts it, polling has 45 seconds, with five-second abortable
   pauses only while mail is not yet available.
5. A found code is submitted once.

`src/mail-code.ts` provides `proveMailbox`, `renewMailbox`, `describeCodeMail` and `findCode`
through a private Python helper. The configured contact must select exactly one
existing Google binding, and the existing Google session callback proves the
mailbox identity before reading mail. The helper uses the existing read-only
Gmail grant. It accepts only complete, unambiguous messages from
`expedia@eg.expedia.com` with the matching recipient and request freshness,
and extracts the observed unique six-digit code from the decoded body.
`findCode` performs one lookup; the recovery coordinator owns bounded polling.
`describeCodeMail` reports structural facts for maintenance without returning
message content or codes.

Each helper call is bounded by 20 seconds, or 120 seconds for `renew`, and the
remaining caller deadline. Only `renew` signs in to Google again. It never
creates a binding or switches accounts.

The Google consent page opens as an ordinary Gmail renewal opens it: `open -a
"Google Chrome"`, then the default browser. Unlike `auth login` in a terminal,
the helper shows no consent address if both fail, because its output goes
nowhere. The address is not added to the person's notice either. A readiness
notice carries only the definition's fixed sentence, and the line that
triggers it stays in the call's captured output, so the address would pass
through a stored channel. If no page opens, the sign-in ends after two minutes
as `mail-sign-in-unfinished`.
Input and replies use private pipes; contact, code, body and token never enter
model-facing tool results, diagnostics or command arguments. Cooperative shutdown
has a five-second grace period, then TERM has another five seconds before
KILL and reaping. Escalation or unconfirmed cleanup is terminal.

When no code can be read, the search ends with a plain error and never asks a
person to type the code:

- `mailbox-required`: no single connected Google account receives the contact's
  email. The check found no binding for the address, several bindings, or a
  connection signed in to a different account. No code was requested.
- `mailbox-unreadable`: the mailbox check could not run (Google unavailable,
  timeout or helper failure). No code was requested.
- `mail-sign-in-unfinished`: the Google sign-in timed out, failed, or signed in
  to another account. No code was requested.
- `code-email-missing`: after the code request, the mailbox was read and the
  email was not there within the 45 seconds.
- `code-email-unread`: after the code request, a look could not read the
  mailbox, or the message was ambiguous or unreadable. The code was not read.
  Only a look that read the mailbox and found no email counts as not found.

Any code rejection, even one with attempts remaining, is `verification-failed`;
it never causes another signup or mail polling loop. Request cancellation,
provider expiry, locking, refusal, quotas, network failure and uncertain cleanup
remain terminal.

## Source boundaries

Preserve the service's currencies, price basis, fee coverage, missing fields and
supplied links. A hotel's full-stay price requires a positive inclusive stay
total; another amount cannot substitute for it. The harnesses reject unsupported
operations and restrictions before credential access.

Access failures, service refusal, quotas, network failures and invalid responses
remain distinct. A failure must not become an invented successful result or an
automatic retry loop. A read-only connection check must not initiate recovery.

## Validation

From the repository root:

```text
npm run check
node --import tsx --test packages/expedia/test/*.test.ts
```

The protocol checks do not contact Expedia or establish working access. Real
acceptance uses a selected real profile through the normal assistant and verifies
login recovery, saved-access reuse and actual search results. A blocked or
refused search remains unverified.

Private fidelity checks compare raw source fields in memory with the normalized
`SearchHotel[]` or `FlightOption[]` after filtering. `startRecord` supplies closed
auth stages and `stays`/`flights` comparisons; `finish` saves only metadata,
stages and match/mismatch/unavailable counts under protected `runs/expedia/`.
It does not save a second source-response copy. These are source-to-normalized
checks. The final rendered tool output and assistant answer are checked
separately through ordinary traces and renderer checks.
