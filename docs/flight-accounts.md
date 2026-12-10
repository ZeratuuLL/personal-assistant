# Keychain setup and recovery

The commands here use native development tools. Personal-assistant tasks use the
registered domain tools and expose no enrollment or login operation.

## Airline and chain credentials

Each username/password source/profile pair has an independent credential entry
under the shared
service `personal-assistant.credential`; its account is `SOURCE/PROFILE`. The
provider username/password are stored in that record's protected payload.
Another source or alias never implicitly uses those credentials.

The native Keychain Accessor enrolls `alaska`, `delta`, `united`, `marriott`, `hilton` and
`ihg`. Storage does not prove that a password works or that an accessor exists.
The flight CLI accepts the airline sources; hotel enrollment uses the installed
accessor's [package instructions](../packages/credential-accessor/README.md).

Device setup uses `npm run setup:credentials`. It preserves the
installed native accessor identity during routine worker updates. Users complete
only native secure enrollment or genuine macOS/provider verification, never
terminal commands or passwords in chat. For airline enrollment:

```text
npm run flight -- auth enroll --source SOURCE --profile NAME
```

Keep the command active until completion. Enrolling updates only that source/profile
entry and does not log into the website. Reuse already enrolled credentials.
For all three airlines, `auth setup` combines enrollment if missing with account
verification. Ordinary search does not open credential enrollment.

When status reports a legacy record or access needs migration, use the normal
maintenance command for the affected source/profile:

```text
npm run flight -- auth migrate --source SOURCE --profile NAME
```

The accessor permits one normal macOS authorization dialog when necessary, then
verifies access in a separate noninteractive process. If the OS offers Always Allow, the user
can select it for future background access. A one-time approval may fail the
second check; relay that failure rather than claiming setup is complete or
re-enrolling. A successful command verifies credential access, not provider login.
Keep the command active until it exits. No credential value is printed.

A normal login request verifies a reusable session, then attempts saved credentials
once if recovery is needed, followed by a separate account check. All three
airlines use the extension in ordinary Chrome. The tool still validates a profile's
previously verified identity when its saved binding was established through
Firefox or Alaska's former managed browser; those saved proofs are read without
opening the old browser. Delta also permits this
one attempt from its recognized homepage login entry when the existing session
cannot be verified. Generic unknown pages and network failures are not sign-out.
Only the verified provider identity can establish or match the selected alias.

Recognized airline verification, login errors and stalled login forms may
show the same owned page for human completion, then verify the account and resume.
Closing the tab cancels; the human step allows 10 minutes from its first prompt.
For `LOGIN_TIMEOUT`, follow the [flight skill](../skills/flight-search/SKILL.md#profiles-and-session-checks).
Relay the actual readiness
message while the existing command remains active. Do not start another login or ask for a code
in chat. Before-password fallback requires a previously verified account binding.
`auth login --source SOURCE --profile NAME --interactive` uses manual login;
Delta and United require a Chrome account binding. Alaska accepts its Chrome
binding or retained managed-browser proof. An interactive login verifies the
account against that proof and writes no binding; credential login creates the
Chrome binding. A missing binding needs secure initial setup.

- `KEYCHAIN_LOCKED`: the request stops. Unlock Keychain or approve the macOS
  prompt, then run the command again. An explicitly requested `--interactive`
  login does not read Keychain.
- `KEYCHAIN_ACCESS_DENIED`: resolve the reported access problem, never weaken
  permissions or retry repeatedly. Worker updates preserve the native accessor.
- `CREDENTIAL_REJECTED`: the attempt stopped. Update the entry through native
  enrollment; do not try alternate passwords.
- `NETWORK_ERROR`, `PAGE_DATA_UNAVAILABLE` or `SOURCE_CONTRACT_UNOBSERVED`: inspect
  the safe diagnostic; these do not establish bad credentials or an expired session.
- Method evidence matters: session reuse does not prove password acceptance, and a
  password form action does not prove a network submission or successful login.

Successful credential access and verified sign-in do not establish successful
flight retrieval. Follow each source's current scope and limitations in
[SKILL.md](../skills/flight-search/SKILL.md). Multi-account switching remains unverified live.

## Expedia profiles

Expedia access uses contact verification, with no API key or Expedia password
entered during configuration.

Expedia uses a separate bearer-token credential adapter shared by flight and
hotel searches. Its per-profile macOS Keychain service is
`personal-assistant.expedia`; it does not use the signed username/password
accessor. Read the [Expedia component guide](../packages/expedia/README.md) when
working on its storage or recovery.

The device owner configures the intended contact for an explicit profile.
Ordinary searches do not create profiles or replace their contacts. They first
verify saved access for the selected profile, recover only when eligible, and
request necessary verification within the pending search. Successful recovery
verifies and saves replacement access before resuming that search. Codes and
tokens never belong in assistant chat.

List the existing aliases first:

```text
npm run flight -- profiles --source expedia
```

For initial configuration, only the device owner runs:

```text
npm run flight -- profile add --source expedia --profile NAME
npm run flight -- auth enroll --source expedia --profile NAME
```

Enrollment opens a private email-entry dialog and saves the intended contact;
it makes no Expedia request. Re-enrolling the same contact preserves saved
access. Hotel and flight searches share this profile.

The normal search owns provider verification. If recovery is needed, it sends
one verification email per invocation. It first tries to retrieve the code
privately through an existing [Google connection](google-workspace.md) whose
verified Gmail mailbox matches the configured contact. This does not create a
Google connection or select an account by a similarly named profile. Codes stay
inside the backend.

Automatic retrieval polls for up to 45 seconds within the same ten-minute
verification window, which starts when Expedia accepts the code request. If the mailbox or
message is unavailable, unreadable or ambiguous, the search requests the private
code dialog through its readiness event, using the remaining window. Successful
verification checks the returned tenant identity, saves access and resumes that
search. Valid saved access does not read email or request another code.

The provider's code-expiry rules still apply. Cancellation or timeout ends the
attempt; a later attempt needing human verification requires renewed human
availability. A failed or uncertain helper shutdown ends the attempt rather
than continuing verification.
