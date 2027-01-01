---
name: monarch
description: Read-only figures from the person's Monarch Money account, covering spending by category, single transactions, income against expenses for a period, upcoming recurring bills and subscriptions, and the monthly budget against actual spending. Cannot change anything in Monarch or move money, and gives no investment advice.
---

# Monarch Money

Use the registered `monarch` tool; select the lookup with `operation`.

## What it cannot do

- **It only reads.** When asked to change, add, delete or recategorize anything, or to move
  or pay money, say plainly that this connection can only read Monarch and that the person
  must do it in Monarch. Never say or suggest that a change was made, and do not look for
  another way.
- **No investment advice.** Report what is recorded. Do not recommend buying, selling or
  holding anything, or any financial product.

## Dates

Take today from the line with the time on the device in the current message, or from the UTC
line when there is none. Always give explicit dates; both ends are included.

- "Last month" is the first to the last day of the previous calendar month.
- "This month so far" is the first of the month to today.
- "The next 30 days" is today and the 29 days after it. State both dates.

## Income and expenses

```json
{"operation":"cash_flow","start_date":"2026-11-01","end_date":"2026-11-30"}
```

`income` and `expenses` are totals, both given as sizes, and `net` is what was left:
negative when more went out than came in. To compare periods, call once for each: November
against December is two calls.

## Answer

- State the period and any filter used: the dates, the merchant names included, the
  category, the tags.
- Totals are sizes. A single transaction or recurring item is signed: negative is money out,
  positive is money in. At a merchant, a positive amount is a refund or credit, not a
  charge: list it as such, and say whether a total nets refunds.
- On an error, relay the tool's line. A new sign-in is done by the person on the Mac.
