---
name: hotel-search
description: Search IHG, Hilton, Marriott and Expedia hotels; read chain hotel amenities, rooms, rates and points. Does not book rooms.
---

# Hotels

Use the registered `hotel` tool. Its declared schema defines fields and
combinations. Supported sources are IHG, Hilton, Marriott and Expedia.
Every request selects `accounts` explicitly, with a source and saved profile
for each source. Resolve the intended profile from the user or established
context; do not infer a different account or enroll one.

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

Expedia supports a hotel-name substring filter, not brand filtering. Radius
requests must be whole kilometres from 1 to 200; mile or fractional values that
cannot be represented exactly are unsupported. Preserve the requested
restriction rather than rounding or widening it.

## Browse in layers

Use `hotels` for Expedia searches. For chain sources, use the view matching the
decision the user needs:

1. `hotels` finds hotels for one place/stay, with distance, starting prices and
   coverage. Use exact dates or the declared flexible-date fields, not both.
   A new place, dates or guests starts a new hotels request.
2. `details` opens selected hotels for address, parking, breakfast, amenities,
   policies and room-type names. It does not fetch rates.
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

The backend owns saved access, supported credential recovery and necessary human
verification. Relay pushed readiness. It verifies and resumes the existing request
without an extra finished acknowledgement. Do not start separate authentication,
installation or diagnostic operations.

Expedia can retrieve verification codes privately from an existing matching
Gmail connection. Code retrieval and submission remain backend-owned and use
the same ten-minute verification window.

After `LOGIN_TIMEOUT`, relay that human login is still needed and the attempt
timed out after 10 minutes. Do not retry automatically; wait for renewed human
availability. Keep identity, connection failures and page timeouts distinct.
Never ask for passwords or codes in chat or inspect private backend state.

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
page timeout can justify increasing it, up to the declared maximum. Do not
increase the human-login window or treat a page timeout as sign-out.

Report each source separately with dates, adults, provider, hotel and address from
details, room, rate label, amount/unit and what was verified. Preserve missing
addresses, fees, tax wording, unavailable data and coverage limits. Compare
options from returned facts; the tool does not compare chains itself.
