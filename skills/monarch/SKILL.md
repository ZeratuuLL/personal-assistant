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
- `transactions` always needs both dates. When the person names no period, use the 12 months
  up to today and say so.

## Spending by category

```json
{"operation":"spending","start_date":"2026-11-01","end_date":"2026-11-30"}
```

`total_spent` and each `spent` are sizes; a negative `spent` means more came back than was
spent.

## Income and expenses

```json
{"operation":"cash_flow","start_date":"2026-11-01","end_date":"2026-11-30"}
```

`net` is what was left, negative when more went out than came in. To compare periods, call
once for each: November against December is two calls.

## Transactions

First turn a name into ids. Never make an id up.

```json
{"operation":"merchants","search":"corner bakery"}
{"operation":"transactions","start_date":"2026-11-01","end_date":"2026-11-30","merchant_ids":["1234567890"]}
```

- **Merchant:** when one name is exactly what the person asked for, ignoring letter case,
  use that merchant alone. Only when none is exact, include the spellings that are clearly
  the same business and name them. Ask which when they may be different businesses.
- **Category:** ids come from `categories`.
- **Tag:** ids come from `tags`. With several tags, a transaction with any one of them
  matches: say "any of", never that the results have all of them.
- **Signs:** negative is money out, positive is money in. At a merchant, a positive amount is
  a refund or credit, not a charge: list it as such, and say whether a total nets refunds.
- **Pending:** mark transactions with `pending` as pending.
- **Partial answers:** an answer with `more` is partial, even a last page. Fetch the missing
  pages with `offset`, or say that it is partial.

## Recurring items

```json
{"operation":"recurring","due_from":"2026-11-10","due_to":"2026-12-09"}
```

Bills and subscriptions are `bills_and_subscriptions` and `credit_card_payments`; name the
credit card payments as such. `income` and `transfers` are not bills. Each item appears
once, with its next date and frequency. When none is due, say so.

## Budget

```json
{"operation":"budget","month":"2026-11"}
```

- Give the overall result first, from `overall`, which covers expenses. It is over budget when
  `remaining` is negative, under when positive, on budget when zero. State `budgeted`,
  `actual` and, when present, `rollover`: money carried over from earlier months, already
  counted in `remaining`. Never work the overall out by adding items.
- The budget items are the entries of `lines` and `group_budgets`, each counted once. An
  item is over when its `status` says so, and only when its `type` is `expense`. The amount
  over is the size of its negative `remaining`, which counts money rolled over into it.
- `Flex Budget` is one item, the budget shared by the flexible categories. A line marked
  `flex_allocation` is part of it; say so when naming it.
- `group_subtotals` are sums of their lines. Never list one as an item that went over.
- When `budgeted` in `overall` is zero, say there is no budget for that month and list
  no item as over, whatever its `status` says. Never make up a figure.

## Totals

- Totals come from `spending` and `cash_flow`. Add up a transaction list only when it holds
  every matching transaction: one answer at `offset` 0 without `more`, or pages from
  `offset` 0 onward whose `shown` counts add up to `total`. Say how many items you added.
- Transfers between the person's own accounts and credit card payments are neither spending
  nor income. Monarch's totals already leave them out; never add to or subtract from a
  total. In a transaction list, say so when an item is a transfer: `categories` gives each
  category's type.

## Answer

- State the period and any filter used: the dates, the merchant names included, the
  category, the tags.
- Copy amounts as returned; round only in a summary.
- On an error, relay the tool's line. A new sign-in is done by the person on the Mac.
