# Keychain setup and recovery

Each source/profile pair has an independent credential entry: service
`personal-assistant.flight.SOURCE`, account `PROFILE`. The account field is the
local alias; the provider username/password are stored in its protected payload.
Another source or alias never implicitly uses those credentials.

The native helper enrolls `alaska`, `delta`, `united`, `marriott`, `hilton` and
`ihg`. Storage does not prove that a password works or that an accessor exists.
The flight CLI accepts the airline sources; hotel enrollment uses the installed
helper’s [package instructions](../../../packages/credential-helper/README.md).

The agent handles device setup with `npm run setup:credentials`. It preserves the
installed native helper identity during routine worker updates. Users complete
only native secure enrollment or genuine macOS/provider verification, never
terminal commands or passwords in chat. For airline enrollment:

```bash
npm run flight -- auth enroll --source SOURCE --profile NAME
```

Keep the process handle until completion. Enrolling updates only that source/profile
entry and does not log into the website. Reuse already enrolled credentials.
For all three airlines, `auth setup` combines enrollment if missing with account
verification. Ordinary search does not open credential enrollment.

After a deliberate native-helper upgrade or a reported `KEYCHAIN_ACCESS_DENIED`,
use the normal maintenance command for the affected source/profile:

```bash
npm run flight -- auth authorize --source SOURCE --profile NAME
```

The tool permits the normal macOS authorization dialog, then verifies access in a
separate noninteractive helper process. If the OS offers Always Allow, the user
can select it for future background access. A one-time approval may fail the
second check; relay that failure rather than claiming setup is complete or
re-enrolling. A successful command verifies credential access, not provider login.
Keep the process handle until it exits. No credential value is printed.

A normal login request verifies a reusable session, then attempts saved credentials
once if recovery is needed, followed by a separate account check. Alaska uses its
managed browser; Delta uses Firefox with Chrome fallback and United uses Chrome.
Delta also permits this
one attempt from its recognized homepage login entry when the existing session
cannot be verified. Generic unknown pages and network failures are not sign-out.
Only the verified provider identity can establish or match the selected alias.

Delta/United recognized verification, login errors and stalled login forms may
show the same owned page for human completion, then verify the account and resume.
Closing the tab cancels; the human step allows 15 minutes. Relay the actual readiness
message and poll the existing process. Do not start another login or ask for a code
in chat. Before-password fallback requires a previously verified account binding.
`auth login --source SOURCE --profile NAME --interactive` uses manual login;
Delta/United require an existing binding. A missing binding needs secure initial setup.

- `KEYCHAIN_LOCKED`: an already-bound Delta/United profile can use a fresh manual
  page inside the same request. This preserves a browser session; it does not store
  the password typed into the website. Secure enrollment remains separate.
- `KEYCHAIN_ACCESS_DENIED`: resolve the reported access problem, never weaken
  permissions or retry repeatedly. Worker updates preserve the native helper.
- `CREDENTIAL_REJECTED`: the attempt stopped. Update the entry through native
  enrollment; do not try alternate passwords.
- `NETWORK_ERROR`, `PAGE_DATA_UNAVAILABLE` or `SOURCE_CONTRACT_UNOBSERVED`: inspect
  the safe diagnostic; these do not establish bad credentials or an expired session.
- Method evidence matters: session reuse does not prove password acceptance, and a
  password form action does not prove a network submission or successful login.

Live flight retrieval and human-login continuation have passed for all three
airlines in earlier runs. Session lifetimes remain limited; renewed route and
credential-recovery acceptance is tracked in the source descriptions in
[SKILL.md](../SKILL.md). Multi-account switching remains unverified live.
