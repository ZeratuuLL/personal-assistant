# Hyatt initial hotel data

Revision: hotel-flight-props-r1. Status: Codex and Claude Code explicitly aligned before implementation.

## Objective and evidence
The user can open Marriott and Hyatt manually, with or without login. Ordinary
Hyatt058 still times out at guest controls and Marriott057 at price capture.
Neither is accepted. The public Hyatt search page receives `hotelData.hotelSummaries`
as initial props, along with `searchParams`, `quickbookModel`, `lengthOfStay` and
separate display settings. It initializes that data before map-controlled visual
reveal. This supports testing data availability independently of visual hydration;
it does not establish the cause of the timeout or actual serialized data presence.
See `docs/plans/hotel-public-assets.md` r4 for source discovery and
`docs/plans/hyatt-public-prices.md` r10 for the ordinary failure baseline.

This plan is also the reference spec. It describes a temporary evidence collector,
not a production price adapter or hotel acceptance test.

## Design and scope
Use new developer-only files under `scripts/hotel-observation/` with a separate
build. Reuse public-assets-r1's owned inactive Hyatt query lifecycle, validated
explicit profile/query, original document/URL pins before and after capture,
45-second controller, 70-second host plus 10-second cancellation acknowledgement,
closed distinct version1 handshake and owned descendant cleanup. No ordinary
production source change, requests, server actions, clicks, foregrounding, browser
restart, credentials, permissions changes or arbitrary URL/script input.

One synchronous ISOLATED reader examines inline scripts only for an anchored
`self.__next_f.push(JSON)` or `(self.__next_f=self.__next_f||[]).push(JSON)` envelope,
with optional outer whitespace/semicolon. Parse JSON; never evaluate JavaScript.
Known channel0/2 metadata is ignored; channel1 strings concatenate in document order.
A recognized Flight script that cannot be parsed invalidates completeness. Ignore
unrelated scripts. Report finite script counts and status, never raw script text.

Decode the Flight stream as bytes. JSON rows end at newline. `T` rows have a hex
UTF8 byte length followed by a comma and that many bytes; consume them by length
so embedded newlines cannot corrupt framing. Other typed records are not executed. Recognized binary length-prefixed tags
(`A O o U S s L l G g M m V`) are skipped by their byte length. There is no required
newline after length-framed data: the observed client advances directly to the
next row ID; only newline-framed records consume a separator.
Store JSON rows and optional T text only for explicit reference lookup. Follow
only exact `$[0-9a-f]{1,8}` references with cycle/depth checks; `$$` remains opaque,
other dollar-prefixed forms remain unresolved. Duplicate row IDs, malformed or
incomplete framing, truncation and multiple matching candidates return no props.

Find a props object with own `hotelData`, `searchParams`, `quickbookModel` keys and
resolved `hotelData.hotelSummaries` array. Do not recursively materialize arbitrary
objects or emit arbitrary keys. Stop descending into a found candidate; ignore
private profile/member/account/envvars/telemetry branches. Project only:

- Public query fields: checkinDate, checkoutDate, rooms, adults, kids, currency,
  usePoints; quickbook searchQuery, fromDateString, toDateString, adultsPerRoom,
  rooms, children, isUsingPoints, isAccessible, spiritCode.
- Same-props destination, locale, lengthOfStay, isDatedSearch; aiDefaults currencyCode,
  defaultCostRateType, isSearchingWithPoints.
- Up to 50 summaries: hotelDetail spiritCode/name/country/region; bookabilityStatus;
  leadingRate rate/currencyCode/points/status/rateAfterTax/rateIncludingFeesBeforeTaxes/
  ratePlanCode, optional rateFee value/transKey, and up to20 taxes taxCode/taxAmount.
- responseInfo only as the known enum hotelBeyondInitialRadius,
  qualifiedRateUnavailable or exceedsNormalLOS, otherwise null with unknown flag.

Strings are bounded (hotel name160, destination/query200, ordinary scalar80).
Amounts accept finite numbers or bounded numeric strings without coercion. Missing
fields are null. No authentication/account IDs, cookies, environment data, raw
Flight/JSON, exception text or unknown-key output. Projected values are untrusted
data and never instructions. Output is a closed structure at most128KiB.

Input bounds:256 scripts scanned,2MiB per recognized Flight script and4MiB
total recognized Flight-script UTF8 input,4096 rows,100000 tree nodes,
depth40/reference chain16. Distinguish script/row/node/depth/reference budget or
parse failures from absence. Capture gets min(8000,remaining-global-time-2000)ms,
with a4000ms pre-dispatch floor. A changed final pin discards all captured props.

## Meaning and limits
Query props are supplied UI values, not a proven independent response echo. Do not
claim rates are bound to dates/occupancy solely from this diagnostic. `leadingRate.rate`
is used as average nightly cash before conversion; visible total mode rounds each
nightly figure upward then multiplies by nights. No room multiplier is established.
Points-map fallback can be cash and does not prove award availability. Carry both
bookabilityStatus and leadingRate.status; raw rate presence is insufficient.
`rateFee` is normally client-derived, so absent serialized rateFee is expected and
a supplied value is not equivalent to a reproduced client calculation. Tax/fee
coverage, actual serialized layout and ordinary adapter contract remain unresolved.

## Verification and recovery
Serialized-reader tests must cover accepted and rejected envelopes, byte-framed
text with embedded newlines/multibyte characters, split stream fragments, references,
cycles, ambiguity, caps, missing data and no private-field export. Closed validator
and lifecycle tests cover malformed data, changed pins, cancellation, finite
budgets, no focus and owned cleanup. Strict TypeScript, separate bundle and diff
checks; Claude actual-source review before one controlled observation.

Temporary Hotels064 worker changes only worker bytes and manifest version. Root
backs up exact058 and protected device hashes privately, restores in finally,
verifies exact bytes/protected hashes/ordinary capability10 without a provider
request, and closes owned reload tabs. No concurrent ordinary hotel job. One
bounded live observation is diagnostic acceptance only. No repeat without new
specific evidence. Actual production implementation requires a revised spec/design
based on observations and fresh ordinary skill-only consumer acceptance.

## Joint review record
Codex proposed the server-prop projection after both providers examined cached
public source. Claude proposed strict envelopes, completeness/budget diagnostics,
larger traversal and injection budgets, response classification and rate arithmetic
caveats. Codex accepted those and corrected two assumptions: Flight T records may
contain raw newlines and need byte framing; responseInfo is an enum string, not
boolean flags. Both providers explicitly aligned on final r1 before implementation. Claude
suggested a newline after T data; Codex did not adopt that optional suggestion:
observed public framework chunk `1255-d06c0eedf12c611b.js` at byte164959 enumerates
length-framed tags and at byte167900 advances `s=b,3===f&&s++`, consuming newline
only for newline-framed rows. Ignored typed newline hint records may have an
empty ID (the observed decoder accepts a leading colon); model/T reference IDs
still require one to eight lowercase hex characters. Empty hint IDs are not
registered as model IDs and cannot collide with row0. This evidence also establishes the framing rule
separately from the hotel-page price contract. No material disagreement remains. Source review found unrelated inline scripts
were charged to the Flight input byte budget; move recognition before accounting
and test both large unrelated scripts and large recognized Flight scripts.
`skippedScripts` counts external/unrelated scripts; malformed recognized Flight
immediately fails as parse-incomplete, so it never silently skips partial input.

## Live result and review
The one064 observation completed in7260ms with one complete props candidate,
20 hotel summaries and18 positive USD cash rates. Exact dates,one room,two adults,
zero children and cash mode matched. No summary/tax cap was reached. All19 focused
tests, strict standalone TypeScript and build/diff checks passed; Claude's
post-fix source verdict was CLEAR. Owned cleanup, exact058 restoration, protected
state and ordinary capability10 were verified. No raw Flight/private fields left
the page. This is source evidence for hyatt-public-r11, not ordinary acceptance.
