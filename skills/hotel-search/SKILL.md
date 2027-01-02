---
name: hotel-search
description: Search IHG, Hilton, Marriott and Expedia hotels; read chain hotel amenities, rooms, rates and points. Does not book rooms.
---

# Hotels

Use the registered `hotel` tool with its declared schema.
Supported sources are IHG, Hilton, Marriott and Expedia.
Every request lists its sources in `accounts`. Leave `profile` out: each source
then uses its one saved account, in every view, and the result names it. A chain
with none saved is read as a visitor who is not signed in; `points` then fails.
If a source has several, it returns `PROFILE_CHOICE_REQUIRED` with the names as
`choices`: use the one the user or established context means, else ask. Set
`"profile": "@visitor"` only for visitor prices the user asked for, or after a
failed or lost sign-in (one that worked but could no longer be confirmed) as
described below. It is not available for Expedia or `points`.
Do not enroll an account.

Scope is one room for one to three adults, no children, with cash prices in USD.
For chain sources, payments can include cash and points; cash-plus-points is
supported by IHG/Hilton, not Marriott. Preserve provider coverage rather than
inventing a missing rate.
Expedia supports cash hotel searches with booking links; it does not support
the chain sources' details, room-rate or points operations. The tool does not book.

For each Expedia hotel you list, include its supplied booking link in the
answer. Copy the entire URL unchanged, including all query parameters.
Show a full-stay price only when a positive inclusive stay total is returned.
Otherwise report the price as unavailable and still include the link.
Do not substitute a different total or a nightly amount.

Expedia supports a hotel-name substring filter of up to 100 characters, not brand
filtering. Radius requests must be whole kilometres from 1 to 200; mile or fractional values that
cannot be represented exactly are unsupported. Preserve the requested
restriction rather than rounding or widening it.

Select the operation with `view`, not `operation`. Use the declared fields and
types. Flexible arrivals span at most 30 days; `weekdays_only` excludes
Friday/Saturday nights. Request cash only for Expedia.

## Browse in layers

Use `hotels` for Expedia searches. For chain sources, use the view matching the
decision the user needs:

1. `hotels` finds hotels for one place/stay, with distance, starting prices and
   coverage. Use exact dates or flexible-date fields, not both.
   A new place, dates or guests starts a new hotels request.
2. `details` opens selected hotels for address, parking, breakfast, amenities,
   policies and room-type names. It does not fetch rates.
   When a hotel's details say its hotel page was not read
   (`information.notRead`, shown as "Hotel page not read"), its address,
   amenities and policies are unknown, not absent.
3. `rates` reads selected hotel/room pairs, with features and each rate's label,
   amount, unit, tax wording, cancellation and payment options.
4. `points` reads the selected accounts' points balances live.

Copy the result's `query` object unchanged into details/rates requests for that
stay. Use hotel names from hotels, room names from that hotel's details, and rate
labels from that pair's rates. Copy qualifiers too; matching ignores only case
and spacing. Do not substitute numbered selections, partial names or provider
codes.

Each `hotels` or `rooms` selection names its source. Include selections for
every chain in `accounts`, and no extra chain. Open a shortlist together in one
details request, or read selected pairs together in one rates request. Avoid
one request per hotel and fetching details before they are relevant.

For deeper verification, repeat the selected pair with `verify` containing
actual returned rate labels. The existing rate snapshot remains dated as
listed; the deeper read supplies its own evidence or an explicit limitation.
Do not imply that a listed amount became a final verified total.

## Accounts and concurrency

A request selects sources within the tool's declared limit, at most one account
per source. Their sections run independently: one source's failure does not hide the others.
Never run two hotel requests naming the same provider simultaneously.
Prefer one multi-source request when the task needs all of them.

The backend owns account verification and authentication recovery. Use only the
final task result or terminal error. Do not start separate authentication,
setup or diagnostic operations.

A person who must sign in has two minutes once the tab is shown. When a hotels,
details or rates sign-in ends without a sign-in (tab closed, timed out, not
accepted), the tool reads that source as a visitor instead; that is a result, not
an error. After `LOGIN_TIMEOUT`, relay that human login is still needed: the person
did not sign in within the sign-in time (two minutes once the tab was shown). Do not retry automatically; wait for renewed human
availability. Keep identity, connection failures and page timeouts distinct.
Never ask for passwords or codes in chat or inspect private backend state.

## Signed-in and visitor prices

Each source's result carries `pricing_session`, and a `pricing_note` when there is
something to pass on to the user with its prices. Signed-in prices and points
balances have a note only when the site refused the login saved on this Mac. Give
the user that note and the command it names, for them to run; never run it
yourself. What was read is still valid. Never present prices whose
`pricing_session.state` is not `signed_in` as member prices or as the person's
account prices. Expedia prices are always `not_member_priced`. A room's
`points_note` says why a signed-out read has no points prices: pass it on as
written, and never claim the hotel has no points rates for a signed-in member.
When the sign-in for a `verify` fails, the rates returned are a visitor's and the
chosen rate is reported as not verified.

After a source fell back to visitor prices (`reason` `sign_in_failed` or
`session_lost`), set that source's profile to `@visitor` in later details and rates requests for the same
stay, so the person is not asked to sign in again. Leaving the profile out would
start another sign-in. Use the saved account again only when the user asks.

Keep one account through a stay's hotels, details and rates requests: repeat
`@visitor`, or the name you chose, in each one.

## Freshness, coverage and retries

For chain sources, an identical complete request can return its saved result for
60 minutes, including its saved time. Use `fresh: true` when the user requests fresh data.
Points are always live. Details/rates require their parent result within that
window; verified detail expires with its rate snapshot.

Expedia has no local result cache; every search contacts its service. Preserve
any returned provider cache time and coverage. It does not supply the chain
sources' saved parent results for details or rates.

Only complete selections are saved. If a result is partial, distinguish items
not read from items read with no price. A timeout is not unavailable inventory.
Retry only unresolved selections when still needed, preserving the same query
and exact names; do not replay completed work or sign-in automatically.

`page_timeout_seconds` bounds one provider page, normally 20 seconds. A reported
page timeout can justify increasing it, up to 120 seconds. Do not
change account recovery or treat a page timeout as sign-out.

Report each source separately with dates, adults, provider, hotel and address from
details, room, rate label, amount/unit and what was verified. Preserve missing
addresses, fees, tax wording, unavailable data and coverage limits. Compare
options from returned facts; the tool does not compare chains itself.
