# Keychain setup and recovery

The commands here use native development tools. Personal-assistant tasks use the
registered domain tools and expose no enrollment or login operation.

Airline browser work runs on the Personal Assistant extension recorded on this
Mac ([device setup](setup.md#the-personal-assistant-extension)). A signed-in
airline search needs the completed installation and an account association for
this profile and that extension. Only a flight search or the operator command
below may create a missing association. No call enrolls an account, repairs a
connection or changes credentials; missing or changed evidence refuses the
account check.

There is no first sign-up yet for a new Delta or United profile. Such a profile
has no saved account proof, so it cannot be associated: its searches run signed
out and say so with the signed-out note, until a later change adds sign-up.
Existing profiles keep their association. A search that names no profile uses the
airline's one saved profile, and stops to ask when several are saved; the profile
`@visitor` searches signed out. A profile with an earlier account
binding from the older extension can still be associated from it, and Alaska's
managed-browser identity still proves its association.

With the installation complete, the operator can establish an airline
association from that saved proof with:

```text
npm run flight -- auth associate --source SOURCE --profile NAME
```

This observes an existing signed-in session and compares the same sealed identity
handle with the profile's independent saved account proof, including Alaska's
managed proof when present. It performs no login or credential recovery. Missing
or conflicting proof refuses the action. After confirmed browser cleanup, it
creates only an absent association for the recorded extension under the profile
lock. It never copies or replaces the earlier binding and prints only a
completion status. This operator action is unavailable to registered task calls.

For Alaska, Delta and United, an operator can prepare a session and then
establish the association with:

```text
npm run flight -- auth associate --source SOURCE --profile NAME --interactive
```

This option requires the same independent account proof and an absent joint
association. Chrome can show an owned sign-in tab for the operator. After the
session is verified and the owned browser work is cleaned up, a fresh
association check verifies the account again before writing the binding. Alaska
must match both independent account proofs when a managed proof is present.
A refused, timed-out or unconfirmed handoff stops the command. This operation
does not enroll credentials or access the Keychain.

A joint flight search also associates automatically, once per call. This happens
only when admission refuses solely because this source/profile has no joint
association. The search is eligible only when all of these hold:

- the joint installation is complete;
- its connection names the selected extension ID;
- the joint association is absent (a present or unreadable one is not eligible);
- the same source/profile has its own saved proof: its earlier binding from the
  older extension or, for Alaska alone, its managed-browser identity.

The search then runs the credential-free interactive association above within the
same call, with the ordinary sign-in notice, and reads admission again before
continuing. A different signed-in account fails as `IDENTITY_MISMATCH` and writes
nothing. An unfinished sign-in fails as `LOGIN_TIMEOUT`, and a closed tab as
`LOGIN_CANCELLED`. A failed association, or an admission still refused afterwards,
ends the call without a second attempt. Account checks and recovery never
associate. The request trace records the step as `sign-in/search-association`
under the search's call ID (`packages/flight-harness/src/joint-association.ts`).

Ordinary opt-in recovery requires that association already to exist. The invoking
adapter and signed worker each revalidate the completed installation, connection
and account proof; a changed snapshot refuses further browser dispatch while
preserving cleanup. Recovery does not establish a missing joint association or
enroll missing credentials.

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
Ordinary search does not open credential enrollment.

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

A search's sign-in verifies a reusable session, then attempts saved credentials
once if recovery is needed, followed by a separate account check. All three
airlines use the [Personal Assistant extension](setup.md#the-personal-assistant-extension) in ordinary Chrome.
Delta and United check their saved Chrome identities.
Alaska also checks any retained account proof from its former managed
browser without opening it. Generic unknown pages and network failures are not sign-out.
When the sign-in state cannot be confirmed, a recognized login entry or full
sign-in form gets the one saved attempt if enough time remains for it. A
password-only form gets the saved password only when it follows the saved username
the tool just entered. United is the exception: its remembered-account page gets the
saved password once, although it masks the account number, unless the page shows
another account's number in full or no verified account is saved to check it
against. The account is checked after the sign-in; when it is
not the saved one, no signed-in prices are returned and the result says so.
A password is entered only when the browser itself could not send it in a web address:
the form uses POST, or the page's own submit handler is attached. The tool waits for that
handler for at most 10 seconds and otherwise enters nothing. Because an attached handler
may still not cancel the browser's own send, the tool then makes such a form a POST form
before it enters anything, the username step included. Right before the secret is released
it checks the form actually prepared: the button belongs to the field's own form and would
send it by POST. Otherwise it enters nothing, asks the person to sign in and keeps the saved
login usable. The extension compares both again after the fill and before the click. An installed
extension that cannot change the form yet leaves only the first check, and one that does not
report the button's own method is judged by the form's. A page script that puts a password in
an address itself, or changes the form during the click, is not covered.
On any other password-only form or other page reached during sign-in, the
person is asked if the account has a verified binding. A network failure or a site
block ends the call with its own error.
Only the verified provider identity can establish or match the selected alias.

Recognized airline verification, login errors and stalled login forms may
show the same owned page for human completion, then verify the account and resume.
The tool opens an inactive tab in an existing normal, non-incognito Chrome
window, or in an unfocused window of its own when none exists. Opening a tab never
focuses a window. When the person must act, for sign-in or verification, the tool
presents the owned tab once: it selects the tab and focuses its window. Later
waits leave selection to the user. Delta can also show its tab for a few seconds
when nobody has to act: to submit the saved password, and while requested fare
cells stay empty. Each showing takes a
[front-tab turn](device-local-state.md#front-tab-turns) (`packages/browser-extension/src/primitives/executor.ts`
`tab.present`, `packages/flight-harness/src/account/flow.ts`). Owned login tabs close after verified proof
is captured; search tabs close when the requested results are captured or the
operation fails or is cancelled. User tabs remain open.
Closing the tab ends the wait at once. The person has two minutes once
the tab has been shown, and at most three minutes from the handoff when the tab
waits for the front. A search whose sign-in ends either way continues as a visitor
who is not signed in and says so in its result. After a sign-in that worked, a
search that fails reports its own error and does not run again as a visitor;
only one whose account could no longer be confirmed does (`session_lost`).
For `LOGIN_TIMEOUT`, follow the [flight skill](../skills/flight-search/SKILL.md#profiles-and-session-checks).
Relay the actual readiness
message while the existing command remains active. Do not start another login or ask for a code
in chat. Handing the sign-in to the person requires a previously verified account
binding: Delta and United need their Chrome account binding; Alaska accepts its
Chrome binding or retained managed-browser proof. A profile without one searches
signed out, as described at the top of this guide.

- `KEYCHAIN_LOCKED`: the request stops. Unlock Keychain or approve the macOS
  prompt, then run the command again.
- `KEYCHAIN_ACCESS_DENIED`: resolve the reported access problem, never weaken
  permissions or retry repeatedly. Worker updates preserve the native accessor.
- `CREDENTIAL_REJECTED`: the site refused the saved login, and it is not sent
  again. Save it again as described [below](#after-a-refused-or-unanswered-saved-login);
  do not try alternate passwords.
- `NETWORK_ERROR`, `PAGE_DATA_UNAVAILABLE` or `SOURCE_CONTRACT_UNOBSERVED`: inspect
  the safe diagnostic; these do not establish bad credentials or an expired session.
- Method evidence matters: session reuse does not prove password acceptance, and a
  password form action does not prove a network submission or successful login.

### After a refused or unanswered saved login

Repeating a refused password on every search could lock the account. A search
therefore writes a hold, `.saved-login-hold.json` in the profile's directory,
before it sends the saved password. While a hold is there, no search sends that
password: the person is asked to sign in, and without them the search continues
as a visitor.

| Hold | Meaning | Cleared by |
| --- | --- | --- |
| `unclear` | The password was sent and the answer is unknown | Any later check or sign-in that proves the saved account, or saving the login again |
| `rejected` | The site said the login is wrong or the account is locked | Only saving the login again |

A site error, such as "try again later", and a site block, such as "Access Denied",
are not refusals. After the password was sent they leave `unclear`. So does a
locked-account message from Alaska, whose wording the tool does not recognize yet.

While `rejected` stands, every live result says so, also when the person then
signed in, and names this command:

```text
npm run flight -- auth enroll --source SOURCE --profile NAME
```

Check the login by signing in on the site first. Do not delete the hold to retry.
The code is `packages/flight-harness/src/account/saved-login.ts`; the
[hotels](../packages/hotel-harness/README.md#after-a-refused-saved-login) use it too.

### Finding out why a sign-in failed

A sign-in that did not succeed leaves readable evidence beside the request trace,
in `runs/trace/<call-id>.sign-in.jsonl`: what the page said, its headings and
buttons, its address and the steps before it. Read that file first, then the
trace `<call-id>.jsonl`. [Device storage](device-local-state.md#sign-in-evidence)
says what it holds and leaves out.

### What a sign-in does not prove

Successful credential access and verified sign-in do not establish successful
flight retrieval. Follow each source's current scope and limitations in
[SKILL.md](../skills/flight-search/SKILL.md). A Delta fare panel that cannot be
read costs only its own cell, which the result labels as not read; the trace steps
`delta-fares-unread` and `delta-fare-card-unread` say what it showed
(`packages/flight-harness/src/providers/delta/fare-panels.ts`). A United fare
column that this search does not support (Premium Plus Basic, or a new one) is
labelled the same way when the search includes First, and `united-fares-unread`
names it. United's First Base fares are read like the others; if their panel
opens but shows something else, First is labelled not read, that column is not
opened again in the search, and `united-panel-unread` names the fare codes seen
(`packages/flight-harness/src/page-policy/united-fares.ts`). Multi-account switching remains unverified live.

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
one verification email per invocation. It reads the code privately through the
existing [Google connection](google-workspace.md) whose verified Gmail mailbox
matches the configured contact. No one types the code. Recovery never creates a
Google connection or selects an account by a similarly named profile. Codes stay
inside the backend.

The search checks that mailbox before it asks Expedia for a code. If the
connection's saved Google login has expired, the search reports a readiness
notice and opens that connection's own Google sign-in. The person has two
minutes, and must sign in to the connected account. Then the search requests the
code, polls the mailbox for up to 45 seconds, and continues. The whole
verification has four minutes. Successful verification checks the returned
tenant identity, saves access and resumes that search. Valid saved access does
not read email or request another code.

When no code can be read, the search ends with an error naming what is needed:

- No single connected Google account receives the contact's email. Connect it
  with the [Google profile setup](google-workspace.md#profile-setup-and-migration),
  keep only one matching connection, or sign a connection that is signed in to
  another account in again to the right one. No Expedia email is sent.
- The Google sign-in was not finished in time, was cancelled or failed. No
  Expedia email is sent.
- The connected Google mailbox could not be read. Check that Google connection.
  No Expedia email is sent.
- After Expedia sent its email, the mailbox was read and the code email was not
  there within 45 seconds. Nothing is saved; search again later.
- After Expedia sent its email, the mailbox or that message could not be read,
  so the code was not read. Check that Google connection.

The provider's code-expiry rules still apply. A rejected code, cancellation or a
failed or uncertain helper shutdown ends the attempt rather than continuing
verification.
