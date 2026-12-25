# TODO

Future work that is agreed but not scheduled.

## Development workflow

- **Launch every development role as an independent session.** The
  orchestrator, planner, reviewer, implementers and fresh E2E worker should
  each run as their own top-level session that can be resumed by its own ID,
  on both Claude and Codex, with no parent-child nesting. Today Codex has no
  `--agent` selector, so a role is loaded by asking a parent session to
  delegate to it, and Claude subagents can only be continued through their
  hosting session. During unified-chrome, the Codex Astra reviewer could not be
  resumed by a new Claude orchestrator, because Codex resumes a sub-agent only
  through its whole parent chain. Update the launch, resume and registration
  procedures in [agent sessions](docs/development/agent-sessions.md), and check
  them against the real CLIs.

## iPhone app

- **Add a bottom bar with Chats, Profiles and Restore.** Restore lists deleted
  chats and can recover them for 7 days, after which they are permanently
  removed. Today a deleted chat's files stay in the server's `trash` folder
  until someone removes them by hand, and the app cannot bring a chat back.
  What Profiles shows is still to be defined with the user.

## Hotel and flight search

Mostly left over from the unified Chrome extension (#62).

### Results

- **List IHG rooms that can only be booked with points.** Rooms are read from
  the cash page, so points-only rooms are missing. Today the result only says
  so when points were asked for.
- **Show sold-out hotels clearly on Hilton and IHG,** as Marriott already does.
- **Include fare conditions in flight results,** such as change and refund
  rules.

### Booking

- **Explore the Duffel MCP as the backbone for bookings.** Today the tools only
  search. Find out what it can book, whether the airlines and hotel chains we
  search are covered, how its prices compare with signed-in member prices,
  whether loyalty numbers and points work, how changes and refunds are handled,
  and what it costs. A booking must always need the person's explicit
  confirmation.

### Accounts

- **Add new airline accounts.** The old setup commands went with the old
  extension, so a new account searches signed out. This waits for the owner's
  design for family members' accounts.

### Reliability and speed

- **Free a site soon after a search crashes.** An ordinary stop frees it at
  once, but a crash can hold that one site for 10 to 13 minutes. The extension
  should wait briefly for a reconnect, then free the site. Needs a new
  extension release.
- **Read hotel pages without bringing their tab to the front.** Start only from
  the working visible path, and compare against it before switching.
  - Consider [Faster Mac Use](https://github.com/lifan-builds/faster-mac-use)
    for this path. It says it drives signed-in Chrome in the background through
    its own extension. First check that IHG's full hotel list and Marriott's
    rooms and points load there while the tab is not visible, since those pages
    only draw when shown. Also check what its extension can access, how it would
    fit with our saved-login rules, and its AGPL-3.0 license.

### Cleanup

- **Remove the old airline code from the password helper's source.** About
  2,900 lines are unused at run time, along with the second lane route in the
  flight harness that exists only for them. Keep everything that builds and
  installs the helper and fills in saved logins. Check a build and install of
  the smaller helper, including one real saved login.
- **Make the extension thinner.** Remove its unused flight tab scope, lease
  transfer, session presentation and flight suppression code. Needs a new
  extension release.
- **Let Marriott use the shared browser commands directly,** without
  translating them back into old-style calls, and merge the separate Hilton and
  IHG tab wrappers. Needs a live run.
- **Finish the small cleanups** listed under "Not in this PR" in #62.

### Not yet tried live

- A complete first install on a new Mac.
- Falling back to signed-out search after a failed saved login, a closed
  sign-in tab, or the two-minute wait.
- Expedia renewing its Google sign-in and reading a fresh email code.
- Marriott using the saved login after its first account check is redirected.
