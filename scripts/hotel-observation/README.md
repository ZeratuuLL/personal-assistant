# Fixed Hilton developer observation

Implements development milestone `3.4C-Hilton-observe-r1` and the observer
diagnostics in plan revision `3.5-four-source-pricing-r2` in
`docs/plans/multi-hotel-search.md`. It is not a supported hotel search or quote.

Prerequisites: the selected ordinary Chrome hotel connection is already prepared,
the current isolated hotel extension is installed/enabled (Reload an older bundle),
and normal masked account attachment plus a bound account check have succeeded.
The observer does not set up, install, attach, launch Chrome, request passwords,
focus a tab or repair missing prerequisites.

Run from the repository, substituting the explicit profile and future dates:

```sh
HOTEL_DEV_OBSERVATION=1 node --import tsx scripts/hotel-observation/hilton-search.mts \
  --source hilton --profile PROFILE --destination 'Miami, Florida, USA' \
  --check-in 2026-11-23 --check-out 2026-11-25
```

This accepts only the five shown data flags. Occupancy is one room, one adult,
no children, using the native cash search once. It returns a finite outcome and
a private sanitized JSON file under the OS temporary `hotel-dev-observations`
directory. No whole-page, app/account payload, request headers, tokens, raw error
messages or unrelated GraphQL responses are exported. Location-to-property binding
remains explicitly unverified. Native amount fields carry no interpreted price
scope, tax/fee inclusion, cancellation or availability claim.

Every result has a finite `phase`: `initialization`, `home-navigation`,
`initial-account`, `entry-navigation`, `entry-account`, `document-pinning`,
`search-account`, `controls-capture`, `final-account`, `final-proof`, `cleanup`
or `completed`. The account phases are separate checks at the initial page,
search entry, pinned search document and after capture. `final-proof` validates
the captured evidence against the requested stay and bound proof. A failure keeps
the phase where it occurred even when its outcome is `site-changed`, `timeout`
or `capture-unavailable`; `evidence` is null. This identifies the failing step
without treating an unknown page shape as a provider refusal.

The account fallback recognizes the fixed auth and search application configurations
and uses the same bounded guest read for each. The availability observer recognizes
the search application's five native URL metadata fields, verifies its public runtime
app version, and skips unrelated named operations before reading their bodies. These
compatibility repairs follow `3.5-Hilton-search-config-r2` and
`3.5-Hilton-observer-transport-r1` in the same plan.

An optional `stage` retains an existing finite hotel account stage, such as
`native-config-unsupported` or `native-request-failed`. Pending-account expiry,
timeout and cancellation retain the last stage for that account check; a later
successful check clears it. No identity, account value or raw error text is a
diagnostic field. Cleanup failure returns `cleanup-failed` at `cleanup`, retains
any preceding account stage, and discards evidence. Successful capture uses
`completed` with no account failure stage, after owned-tab cleanup succeeds.

An interaction failure also includes a finite `control` identifier naming the failed
search-form step; it contains no page text, form values or selectors. Cleanup
failure retains that identifier. Successful capture has no failure identifier.

`captured` means bounded developer evidence passed query/document/account checks
and owned-tab cleanup; it does not prove successful hotel retrieval. Other outcomes
exit nonzero. Unsupported transport or full navigation is capture-unavailable;
there is no retry, visible fallback or alternate browser mode. The normal hotel
search guard and caches remain unchanged. Remove or supersede this bootstrap after
real dated parsing and ordinary-tool live acceptance are implemented.

Packaged regression fixture (temporary browser and local synthetic routes only):

```sh
npm run build:hotel-browser-extension
HOTEL_OBSERVATION_BROWSER_TEST=1 node --import tsx --test \
  packages/browser-extension/test/hotel-observation-packaged.test.ts
```

Run browser fixtures only within a coordinated browser testing window. This test
does not replace the fresh consumer's real future-dated developer invocation after
installation, attachment and bound check. The existing account package fixture
remains `FLIGHT_BROWSER_TEST=1 node --import tsx --test packages/browser-extension/test/hotel-packaged.test.ts`.

## Fixed Marriott and Hyatt entry discovery

Plan revision `3.5-four-source-pricing-r2` also provides a passive entry collector.
It uses the existing installed Hotels connection, selected separately from the
provider being inspected; it does not attach an account or claim that the browser
is signed out. The result context is `unverified-browser`, and it is not a quote.

```sh
HOTEL_DEV_OBSERVATION=1 node --import tsx scripts/hotel-observation/entry.mts \
  --source marriott --profile PROFILE \
  --connection-source hilton --connection-profile INSTALLED_PROFILE
```

Use `--source hyatt` for Hyatt. These are the four required data flags. The temporary Hyatt comparison below adds one optional flag. Marriott opens
its fixed official homepage; Hyatt opens the homepage entry
`https://www.hyatt.com/` (ordinary same-origin redirects are allowed). Each request
uses one inactive owned tab and returns only bounded search-control descriptors,
relevant public links and static script URLs, with no form values or account data.
It performs no clicks, submissions, password actions or programmatic site requests.
The browser's ordinary navigation still loads the provider's page resources.

Hyatt inspection includes standard open shadow roots under one 24,000-step
traversal budget and at most 32 nested roots; Marriott stays light-DOM-only.
Visibility and account exclusions follow slots and shadow hosts, with a 64-ancestor
bound. Password/email and sensitive-autocomplete fields exclude their native form
and immediate shadow host before label reads. No closed roots or frame contents
are inspected, and assigned nodes are not enumerated a second time. Label text
remains bounded to its local subtree. Hyatt layout counts include visited shadow
elements, so counts across providers are not directly comparable. Duplicate IDs
across roots can appear in descriptors; these are evidence, not unique locators
for a later action. Traversal overflow returns `site-changed` without evidence;
that outcome does not prove that the document changed or that the provider refused
access. See plan revision `3.5-provider-entry-r3.2`.

Discovery v2 retains safe native controls with `relevance: search` or `unknown`;
the heuristic does not establish that a control can perform a hotel search.
Hyatt may also return `tag: element` with an explicit button/searchbox/combobox
role and an attribute-only label, including a form container with such a role.
These descriptors do not establish that clicking or filling is appropriate. Unknown controls do not end the eight-second
readiness allowance early. Search candidates and search links rank before other
candidates under the existing caps. Low-priority complete records may be omitted
to meet the byte limit; absence from these bounded samples does not prove absence
from the page.

The installed Hotels bundle must support discovery implementation revision 9
(Hotels 0.1.27); the action and result schema remain v2. Legacy v1 callers keep
the original homepage entry. See plan revision `3.6-hyatt-entry-parity-r1`. The host checks that support
before opening a tab and returns an update error for older bundles. The global
protocol 11 handshake and v1 discovery route remain available for existing callers;
account and credential recovery do not use the new negotiation. Marriott and Hyatt access is
optional so updating the bundle preserves Hilton access. A `permission-required`
result opens no provider tab. Grant the specific site through the installed Hotels
extension icon's site-access popup, backed by packaged `sites.html` (Chrome displays its normal permission
prompt), then repeat the same developer command. The tool does not auto-grant site
permissions. An unavailable browser connection requires Chrome with the existing
Hotels extension enabled; the collector never launches or repairs a browser.

`ready` returns nonempty sanitized search metadata after owned cleanup. A zero-signal page returns `entry-unrecognized` and a nonzero exit; it may retain the latest empty descriptor arrays with bounded layout counts. Legacy responses may have null evidence. This does not classify a provider refusal. Layout reports element/control counts, excluded controls, open-shadow hosts and frames; these counts guide further inspection and do not prove where the search UI is located. Provider refusal, challenge,
rate limit, timeout, document changes and cleanup failures return finite outcomes
with null evidence. No visible fallback or repeated navigation follows a refusal.

Packaged discovery regression (temporary browser with local synthetic routes):

```sh
npm run build:hotel-browser-extension
HOTEL_DISCOVERY_BROWSER_TEST=1 node --import tsx --test \
  packages/browser-extension/test/hotel-discovery-packaged.test.ts
```


Hyatt's current developer inspection also supplements DOM script URLs from the
page's Resource Timing buffer. It reads only names, applying the same public
static URL filter and combined24-script cap. It performs no fetch or timing/body
read. An unavailable/oversized buffer contributes nothing, preserving DOM
metadata. This is a bounded, possibly incomplete asset sample; it establishes
neither a cached file nor a working search. See `3.5-resource-evidence-r3.4` in the
multi-hotel plan for the single-read stopping rule and remaining acceptance.


Plan `3.6-hyatt-frame-evidence-r2` adds optional Hyatt `publicFrames` metadata
(up to eight entries) to the same developer command. It reports a declared
Hyatt src pathname, or srcdoc/blank kind with null path, plus safe optional
id/title and visibility of the iframe element. These declarations do not prove
the loaded frame's origin, readiness or search contents. Frame bodies, query
strings, fragments, srcdoc content and other origins are not returned. The
aggregate `layout.frames` still includes omitted frames. No frame is entered,
navigated or clicked, and supplemental metadata is not search-readiness proof.

## Fixed Marriott destination interaction

Plan/spec `3.6-marriott-form-r3` in `docs/plans/multi-hotel-search.md` adds a
destination-only developer operation. Use the already prepared Hotels connection:

```sh
HOTEL_DEV_OBSERVATION=1 node --import tsx scripts/hotel-observation/marriott-destination.mts \
  --source marriott --profile PROFILE \
  --connection-source hilton --connection-profile INSTALLED_PROFILE \
  --destination Miami
```

Only these five explicit data flags are accepted, once each. Destination is a
nonempty public place name of at most 120 characters. Account identifiers,
credentials, email addresses, tokens and control characters are rejected.
The installed Hotels bundle must support Marriott destination operation version 3
(Hotels 0.1.26). A fresh authenticated operation-specific negotiation rejects
missing or stale support before any provider tab opens. The global v11 protocol,
shared native helper and credential worker remain unchanged.

This command holds the selected connection profile's lock, requires existing
Marriott site permission, and opens one owned inactive page at the fixed Marriott
homepage. It allows initial same-origin redirects, then pins the settled document
and URL. Within an eight-second initial readiness allowance it locates exactly
one visible enabled observed Destination text input, focuses that DOM input once,
uses its native value setter once, and sends one input/change event pair. No tab
or OS window is activated. It never reads preexisting input values or private
application state. The returned evidence does not prove the input value was
accepted by Marriott's application.

For up to ten seconds after the fill, it checks only explicit input or nearest
ordinary combobox relationships (`aria-controls`, `aria-owns`,
`aria-activedescendant`, `list`). Unambiguous public listboxes or datalists can
establish a relationship; at most twelve visible public option ID/label pairs
are returned. Browser-drawn native datalist popups are not inspected: their
non-rendered DOM options yield `no-catalog`. Private/auth/footer/history/recent
and saved contexts are excluded. No option is selected, date changed or form
submitted. No account verification, credentials, asset request, additional page,
fallback navigation or automatic install/launch is attempted.

`catalog` means bounded public suggestions were observed after the single fill
and owned-tab cleanup succeeded. `no-catalog` means a supported relationship
yielded no visible safe options within the allowance; `unsupported-relationship`
means no unambiguous supported relationship resolved. Both close this exact probe
without guessed URLs or parameters. Refusal, permission, changed document,
timeout and cancellation remain distinct; a cleanup failure discards evidence.
The entire browser operation has a 45-second deadline plus bounded owned cleanup.

The result context is always `unverified-browser` and stdout explicitly says this
is not an account check or price quote. Sanitized diagnostics use the existing
owner-only OS temporary `hotel-dev-observations` directory and a 24 KiB message
budget. No full URL, HTML, control value or account state is exported. This
bootstrap and its DOM regressions do not establish Marriott hotel-price retrieval.

Portable DOM regression tests use jsdom and the actual serialized page function,
with native input events and asynchronous fixture population. They do not launch
Chrome or contact Marriott:

```sh
node --import tsx --test packages/browser-extension/test/marriott-destination*.test.ts
```

After guarded Hotels-only activation, a fresh consumer must use the documented
command for Miami. Live acceptance and later selection/calendar/dated-price work
remain separate from these regressions.


Plan/spec `3.7-native-booking-diagnosis-r2` keeps these commands and adds bounded
failure information. Marriott reports finite diagnostic stages/reasons for input,
document and parsing failures, with no raw errors, metadata or values. Public
component IDs and provider branding do not alone make a search field private;
exported strings still pass independent privacy checks.

Hyatt may include supplemental diagnostics: control omission counts, visible
public custom-component tag names and descendant control counts, plus reasons
frame declarations were omitted. A visible public frame can report its declared
HTTPS origin only; hidden/private frames expose no origin. No frame content is
read. These samples share the existing evidence size bound and can be omitted to
preserve primary descriptors. Counts and declarations explain observation limits;
they do not prove booking readiness, account verification or prices.

Diagnostic interpretation: `authContext` includes conservative context-depth
rejections; `path-rejected` includes unsafe declaration origins as well as paths.
A `public` frame with null origin represents a blank/srcdoc declaration and makes
no claim about its loaded origin. Custom-host counts are structural descendants,
not a claim that every counted field is public, visible or ready for interaction.


`3.8-marriott-remount-r2` handles a Destination component replacing its native
input. After the single focus, it can find the replacement before its first and
only fill. Later replacements are read only. Reacquisition keeps the original
deadlines and public-field checks; it does not repeat focus, values or events.
A catalog obtained this way does not prove query acceptance. A focus-triggered
listbox may remain closed on an unfocused replacement, so `no-catalog` is also
inconclusive about the site's capabilities.


## Temporary Hyatt active-tab comparison

Plan/spec `3.9-hyatt-active-comparison-r2` provides one development-only comparison
when the ordinary inactive observation misses a manually usable booking form.
It requires the existing Hotels connection and Hyatt site permission, as above.

```sh
HOTEL_DEV_OBSERVATION=1 node --import tsx scripts/hotel-observation/entry.mts \
  --source hyatt --profile PROFILE \
  --connection-source hilton --connection-profile INSTALLED_PROFILE \
  --active-tab-check
```

The flag is Hyatt-only. Omit it for the unchanged ordinary inactive observation.
This mode creates one inactive owned tab, observes it, then briefly selects that
tab in its existing window. It does not bring the Chrome window forward, launch
a browser, log in, fill fields or submit a search. It waits up to eight seconds
in each observation period and preserves the same settled document and full URL
across the comparison. An unavailable prior active tab returns
`activation-unavailable` before selecting anything.

The tool restores the prior tab only if its own tab is still active and both tabs
remain in the original window. A user's intervening tab selection takes precedence.
It then closes only its owned tabs. The `comparison` field contains before counts
and layout, before/after document visibility, and the restoration outcome; the
normal `evidence` is the after sample. `restored` means the restoration update
fulfilled, not a guarantee that the tab remains active afterward. Interrupted,
unsettled or failed cleanup discards evidence and reports failure. Chrome's async
update requests cannot be cancelled, so a hung request can leave a late selection
effect; this must not be reported as successful restoration.

A hidden after sample is inconclusive about rendering. A visible after sample with
new controls supports state-dependent availability, but time and hydration also
changed. Identical samples establish only that this test did not expose the form.
None establishes account readiness, accepted search parameters or hotel prices.
Make one planned comparison; do not automatically repeat variants or ask for login
because the form is absent. This temporary flag will be removed or superseded by
the working native booking flow.
