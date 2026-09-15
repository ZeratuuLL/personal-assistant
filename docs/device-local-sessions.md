# Device-local browser sessions

Status: implemented in the flight-login branch. Airline acceptance and session
lifetime are separate from the local persistence tests.

## Objective and storage

Minimize human intervention after one device setup. Reuse the provider's session
and device-trust state before considering automatic password submission. Do not
replace this objective with an assumed acceptable manual-login frequency.

Flight browser profiles and their caches live at:

    ~/Library/Application Support/Personal Assistant/browser-profiles/SOURCE/PROFILE

Every checkout using this implementation resolves the same source/profile alias.
Directories are owner-only; Chrome retains native OS credential protection.
The repository contains code and nonsecret configuration, not new browser sessions.
Do not copy authenticated profiles between devices.

## Migration

The agent runs profile migrate with an explicit source, alias, and absolute old
browser-profiles root. Stop the old harness and Chrome first. Migration acquires
both profile locks, blocks legacy launchers during copying, refuses a Chrome
SingletonLock, and refuses any existing destination. It copies into a private
staging directory, then renames the completed copy into place.

Original profiles are preserved until the new binding and source auth check are
verified. Existing backup profiles must also be preserved. Do not merge profiles,
reset after errors, delete an original on a failed check, or run an old checkout's
legacy copy after migrating. An old checkout must receive this code before it
can use the device-local path. Remove or relocate redundant originals only after
verification; their temporary presence in ignored legacy storage is migration debt.
After verification, `bin/device-state archive-legacy` relocates stopped originals
and preserved backups to private device archives while leaving stable lock files
in place. See [device storage](device-local-state.md).

The agent handles a PROFILE_MIGRATION_REQUIRED result instead of creating an empty
replacement. An unversioned legacy lock has no reliable owner metadata: inspect
and stop its owning old process, never blindly remove it.

## Browser lifecycle and locking

Chrome launches with --restore-last-session. A persistent directory alone did not
preserve session-only cookies in our regression; the restore flag does in both
Chrome launch modes. Each operation creates its own tab, cleans up that tab and
its popups, then closes the browser. Restored user tabs are not navigated or removed.
No browser daemon or extension is required for this behavior.

The lock uses the OS's advisory flock via the repo's existing uv Python environment.
A small child holds it while the calling Node process keeps a pipe open. The kernel
releases the lock after exit or SIGKILL; closing the parent pipe also releases it.
The stable private lock file records the owner PID but its presence is not a busy
flag, and it must not be deleted to reclaim a lock. This avoids races in PID-based
unlink/recreate recovery. Active owners still get PROFILE_BUSY. Chrome also has
its own native process lock.

United currently uses visible Chrome because headless produced HTTP2 transport
errors. That observation does not prove bot detection or expired authentication.
A hidden headed tab is a separate possible improvement, not yet flight-tested.

## Setup and verification

The agent starts auth login, which checks the saved profile first. A valid session
finishes without manual setup. Alaska has an implemented Keychain recovery layer
on confirmed sign-out. Installation and worker-update Keychain acceptance passed;
real airline password recovery remains unverified. Only ask for human help when
needed for enrollment or verification. In the current manual setup path, the user
signs in and completes verification in the browser. The tool polls only the owned login page and its popups, requires stable
positive source evidence, then reopens the saved profile and checks again. There
is no terminal prompt or setup time limit; closing the login tab cancels.
Checks allow a bounded hydration interval before declaring the page signed out.
Account-menu inspection leaves already-open menus open while their contents load.

Login prints a private temporary diagnostic path before launching Chrome and
checkpoints safe stages throughout the operation. An interrupted process can leave
a running checkpoint; that is not proof the process is still alive. United
identifier/password-step generic errors log their stage without entered values.
Manual polling keeps waiting so the user can correct an error; automated recovery
stops after its failed attempt. Browser PID metadata helps correlate native crash reports; no
raw browser exceptions, account text, request bodies or credentials are logged.

Remember me is the provider's option intended for longer reuse. Explain it and
let the user choose it; do not silently reverse their preference. Its precise
United lifetime and necessity have not been measured. Restore-last-session does
not extend a cookie's explicit expiration or override server-side revocation.

## Measurement and acceptance

Explicit auth checks and login attempts append timestamped outcomes to
browser-profiles/.auth-observations.jsonl. These are historical observations,
not authorization: every live operation checks the current session. Transport
errors remain transport errors, never evidence to submit a password.
No daily scheduler has been installed.

Required evidence:
- Session-only and expiring cookies survive clean Chrome restarts in fixtures.
- A migrated fixture remains usable and worktree removal cannot remove it.
- SIGKILL releases the harness lock; another live owner remains protected.
- Setup waits beyond five minutes; unrelated tabs cannot falsely verify it.
- Each real provider recognizes the same profile after reopening.
- Observe actual reuse over days/weeks and across a device restart before claiming
  a duration. A passing fixture or immediate reopen cannot prove long-term reuse.

Finish acceptance of the [automatic re-login fallback](authentication-design.md)
without waiting for weeks of expiry measurement. Network access failures
must be resolved in the browser connector independently of any credential store.
