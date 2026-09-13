---
name: hotel-search
description: Search hotel rates and fees and reuse or recover selected IHG, Hilton, or Marriott accounts through shared Keychain setup. Check provider verification status; does not book rooms.
---

# Hotels

Use `npm run hotel --` from this skill's repository root. Require explicit source
`ihg`, `hilton`, or `marriott` and profile; ask if unspecified. Never infer a personal default. Use the
user's dates and destination. The tool owns account checks and bounded recovery;
do not perform a separate authentication check before every search.

```bash
npm run hotel -- search --source ihg --profile NAME \
  --destination 'Miami, FL, United States' \
  --check-in 2026-11-23 --check-out 2026-11-25 \
  --adults 1 --name 'Holiday Inn' --limit 3
```

Run `npm run hotel -- sources` to check the capabilities installed in this checkout.
IHG has implemented rate retrieval. Hilton and Marriott support account setup, but
dated hotel and room-rate parsing is unfinished; do not offer them as working rate sources. See validation status below. Hotel reads use
background Chrome by default on macOS. Manual login is visible. Do not retry access
denial by switching modes.

## Session and setup

Private browser profiles use the shared device-local Personal Assistant storage,
independent of checkout and assistant product. Credentials use the existing native
macOS Keychain helper, isolated by source/profile. Neither the assistant nor this
checkout receives passwords. Never request credentials in chat or shell arguments.

Normal search tries its verified saved account, then at most one credential
recovery and one resumed search. Cached results require the same account binding;
new live work verifies the actual account again. An implicit remembered account or
a stored cookie is not proof of full sign-in. Keychain enrollment is separate from
proof that a password was accepted by the selected provider.

The agent handles missing dependencies/setup, using the exact actionable error:

- Install locked dependencies with `npm run setup` when needed.
- If shared credential support is missing or too old, run `npm run setup:credentials`.
  This updates the signed worker while preserving the native helper on routine
  updates. Users complete only genuine macOS approval in the native dialog.
- For `PROFILE_MIGRATION_REQUIRED`, import the selected old browser with
  `hotel profile migrate --source SOURCE --profile NAME`. This copies into a missing
  destination browser and preserves the original; it refuses existing targets.
- For account setup, use `hotel auth setup --source SOURCE --profile NAME`. It checks
  enrollment, opens the native enrollment dialog only if missing, and checks or
  recovers the account. Retain the running process while the user completes a dialog.
- `hotel auth status --source SOURCE --profile NAME` checks enrollment only.
  `auth enroll` explicitly adds/updates credentials; do not update existing entries
  without a user request. `auth authorize` requests normal OS access after a native
  helper upgrade; it does not change Keychain permissions itself.
- If actual site verification is required, explain that step and use the final
  visible `hotel auth login --source SOURCE --profile NAME` flow. Start it in a retained interactive terminal (`tty: true` for an exec tool).
  Keep the process handle. After the user says website sign-in is complete, send
  one newline/Enter to that same process; it checks once and saves only verified
  identity after clean closure. It makes no authentication requests while the user
  types. A failed check leaves the page open and needs another explicit user
  completion before another Enter. Closing the tab cancels. Missing/closed stdin
  returns `LOGIN_INPUT_UNAVAILABLE`; reopen with a retained TTY rather than using
  `auth check` as a completion signal. Do not claim a window is open based on an
  old handle. Repeat the ordinary request after successful completion.

A browser lock, missing quiet-session proof, wrong account, network failure or
unknown page is not evidence of an expired credential. Do not retry passwords on
those failures. `CREDENTIAL_REJECTED` requires updating the enrolled credential;
`CREDENTIAL_LOCKED`/`CREDENTIAL_ACCESS_DENIED` require the stated OS action.

Background launch needs an empty saved-window session. For
`BACKGROUND_SETUP_REQUIRED` or `BACKGROUND_SESSION_DIRTY`, close saved tabs only
in the explicitly authorized dedicated profile with:

```bash
npm run hotel -- auth prepare --source SOURCE --profile NAME --clear-saved-tabs
```

This is offline cleanup, preserving login data. Obtain approval for clearing
unknown saved tabs; the established task may already authorize it. Ordinary work
closes only its owned tab/popups. Never clear normal Chrome or another session's
tabs. No hidden-target experiments, fingerprint changes or verification bypasses.

## Results

The common query supports one room, no children and 1–4 adults (default one).
Provider navigation must confirm the requested occupancy and dates. Use exact
provider autocomplete destinations or verified unambiguous shorthand; ambiguous
names fail rather than select a different city. `--name`, `--brand`, `--limit`
and `--room-limit` filter output. Name matching includes the brand; matches are
ordered by returned distance from the searched destination before applying the limit when available. Limits accept1–10, default3. `--refresh` forces
live reads; `--json` returns structured results with the same display limits.
`totalHotelsReturned` and each hotel’s `totalRoomTypesReturned` record the complete
returned counts before display limits. Report capture time and coverage.

Compare the lowest room-only refundable and non-refundable cash offers per room,
plus points-only nights when returned. Paid breakfast and other packages are
excluded. Missing choices mean none returned, not proof they never exist.
Cancellation deadlines use hotel local time and remain subject to returned terms.

IHG cash totals include returned taxes and hotel fees. Other quotes may expose
only a displayed nightly rate or incomplete total: report tax/fee inclusion and
unknown amounts explicitly. Add a mandatory fee only when its amount, basis and
exclusion from the quoted total are established. Never add included fees twice. These are captured quotes, not guaranteed final
checkout totals. Points show total stay and average per night. Never expose
confidential cash amounts embedded in reward offers as guest cash prices.
Additional reward-night cash fees remain unverified; return property fee rules
and links so the assistant can explain or calculate a labeled estimate. Do not
assume cash-rate fees apply to reward nights or that unverified fees are zero.

Hotel summaries and room quotes cache for15minutes per query and account binding.
Initial lists are not exhaustive inventory; zero local matches do not establish
no availability. No booking, payment or account mutation is supported.

## Validation status

Current multi-provider requirements and evidence are in
`docs/plans/multi-hotel-search.md` revision3.3. IHG details remain in
`docs/plans/ihg-background-search.md` revision5.1. For IHG, shared credential storage, migration, live password recovery, account binding,
and subsequent login reuse are verified. A fresh consumer retrieved live room-only
refundable and nonrefundable cash quotes without human interaction; monitored IHG
browsers had no visible windows, focus changes or new crashes. An earlier
ordinary repeat checked three nearby Miami hotels without returned reward offers.
A September 13 consumer subsequently retrieved numerical reward points for Miami
Airport East. Availability varies by capture; reward-night cash fees remain
unverified.
`pointsChecked=false` with `pointsError` means unverified, not unavailable.
Never present unreturned points offers or unverified fees as zero.

Hilton: the user reports successful manual login in plain Chrome. The same saved
profile was preserved and prepared successfully, but an automated background
reopen received HTTP 403 before account verification. Automated reuse and plain
Chrome completion detection remain unverified/unimplemented. Do not repeat the
earlier unconfirmed saved-password attempt blindly. Dated availability also
returned access denial. Public directory “from” prices are not dated quotes;
dated hotel/room/rate/points/fee parsing is unfinished.

Marriott: authentication implementation has passed fixture tests and independent
review. Its single saved-password attempt was unconfirmed and reopening stayed
signed out; use the human fallback rather than repeat the password. Anonymous
search/property pages returned access denial. Dated hotel/room/rate/points/fee parsing is unfinished. Neither anonymous access
denial nor stored credentials prove the outcome after authentication.

`PRICING_UNAVAILABLE` means rate retrieval is unfinished in this checkout. Report
that limitation; do not retry authentication or invent rates. `ACCESS_DENIED` is
a real provider access refusal, and `SITE_CHANGED` indicates an unexpected contract.
