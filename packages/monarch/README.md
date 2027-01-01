# Monarch Money

The assistant can answer questions about your spending, bills and budget from your
[Monarch Money](https://www.monarch.com) account. It only looks things up. It changes
nothing in Monarch, moves no money and gives no investment advice.

The [skill](../../skills/monarch/SKILL.md) tells the assistant how to choose a lookup and
word the answer.

## Connect this Mac

You sign in once per Mac. From the repository root, run:

```bash
bin/monarch login
```

Monarch's sign-in page opens in the browser. Sign in and allow access within ten minutes.
Every copy of this repository on the Mac then uses that one connection. Ask your questions in
a new chat: [older chats may not know the skill](../../docs/setup.md#verify-and-maintain-the-device).

After that the connection renews itself. Monarch's key lasts about an hour, and the next
question after that gets a new one, without a browser. Nothing runs in the background, so
`status` often says that the key has expired. That is normal.

| Command | What it does |
| --- | --- |
| `bin/monarch login` | Signs in, in the browser. Running it again replaces the saved sign-in. |
| `bin/monarch status` | Shows the saved connection. It does not ask Monarch. |
| `bin/monarch renew` | Gets a new key now, without a browser. This shows whether Monarch still accepts the sign-in. |
| `bin/monarch tools` | Lists the names of Monarch's own tools. |
| `bin/monarch get OPERATION` | Answers one [lookup](#the-eight-lookups) in the terminal. It prints real figures. |

[Saved state](../../docs/device-local-state.md) says what is kept on the Mac and where.

### If the sign-in is lost

The assistant says that Monarch needs a new sign-in on the Mac, or that it is not connected.
No browser opens by itself. Run `bin/monarch login` on the Mac, then ask again. When Monarch has
ended the sign-in, `status` can still say that the Mac is connected, because it only reads what
is saved. `renew` asks Monarch.

If the assistant says it could not open the saved sign-in, unlock the Mac and ask again.

### Disconnect

Monarch's [policy](https://www.monarch.com/AI-connector-privacy) says you can disconnect an app
in Monarch under **Settings > Integrations**. `bin/monarch` has no command for it.

## Monarch may block this connection

Monarch's [written policy](https://www.monarch.com/AI-connector-privacy) allows only apps that
it has approved. This app has no such approval that we know of. It connects under its own name,
"Personal Assistant", and Monarch accepted that on 2026-12-31. Monarch may block it later.

If it does, the assistant says that Monarch refused the connection, and stops. Nothing tries to
get around a block, and no change to this code may: no other app's name, no copied browser
session, no other way in.

## Who sees your figures

The figures the assistant looks up go to the model that answers the chat:

| Chat uses | Who receives the figures |
| --- | --- |
| A local model | Nobody outside the Mac |
| OpenAI API or Codex | OpenAI |
| Anthropic API or Claude Code | Anthropic |

Chats with these figures are saved on the Mac like every other chat, and so are the lookups'
answers. See [where chats are saved](../agent/README.md#where-the-transcript-is-saved).

## Limits

- The figures are only as current as Monarch's own.
- A recurring item shows only its next date. A weekly bill therefore appears once in a
  30-day list, not four times.
- Transactions are read for a period. If you name none, the assistant uses the last 12 months
  and says so.
- Long lists are cut: transactions come at most 100 at a time, and a search by name shows at most
  100 merchants. The answer then says that it is incomplete.
- A budget is read one month at a time. The overall result covers expenses only. What is left
  includes money rolled over from earlier months.

## How it works

The `monarch` [task tool](../domain_api/README.md) starts `bin/monarch get OPERATION` with the
fields as JSON on standard input. That command reads the saved key, renews it when it ends
within five minutes, asks Monarch once, and prints a small answer. All backends use this same
tool. None of them sees Monarch's own tools.

[`lookups.py`](lookups.py) builds each request and keeps only the parts of Monarch's answer
that it names. [`definitions/monarch.json`](../domain_api/definitions/monarch.json) owns the
fields, their limits and the error lines. Monarch gives no overall budget result, so the code
works it out from Monarch's own totals: budgeted expenses plus rollover, minus actual expenses.

### The eight lookups

| Operation | Monarch's tool | What it answers |
| --- | --- | --- |
| `spending` | `GetSpendingByCategory` | Total spent in a period, and the amount per category |
| `transactions` | `GetTransactions` | Single transactions in a period, optionally only for given merchants, categories or tags |
| `cash_flow` | `GetCashFlow` | Income, expenses and what was left for one period |
| `recurring` | `GetRecurring` | Recurring bills, credit card payments, income and transfers, each with its next date |
| `budget` | `GetBudget` | One month's budget against what was spent |
| `merchants` | `GetMerchants` | Merchants by part of their name, with the IDs that `transactions` takes |
| `categories` | `GetCategories` | All categories, with their IDs |
| `tags` | `GetTags` | Tags, with their IDs |

This list is fixed in the code. Monarch has many more tools, and no lookup can reach them.
Never add one that changes something.

The sign-in asks for one permission, `mcp:read`. If Monarch grants anything else, the key is
neither saved nor used.

### Errors

- Monarch answers a request it does not accept with an ordinary sentence that is not marked as
  an error. Any answer that is not a JSON object is therefore reported as
  `REQUEST_NOT_ACCEPTED`. The one exception is the exact sentence `No transactions found.` from
  `GetCashFlow`, which counts as zero income and expenses.
- Monarch's own error text is never passed on or logged, because it can hold private data. Every
  error message is written in this code.
- A lookup is never repeated, and never opens a browser.
- When several questions arrive at once, a lock lets one of them renew the key. The others wait
  and use the new one.

## No development agent sees real figures

An agent that works on this code runs on a hosted model, so it must never receive a real
figure, name, ID or account. This covers chats, tests, logs, commits and reports.

- Tests use made-up values only.
- An agent never runs `bin/monarch get` directly, and never asks a hosted model a question that
  needs the person's records.
- A live check goes through a small script that is kept out of Git. The script holds the answers
  in its own memory and compares them there. It prints only fixed words, yes or no, known error
  codes and plain counts such as the length of an answer. Before its first live run it is tried
  on made-up data that tries to leak.
- A check that needs a model to read real figures uses a local model, on a server with its
  [own storage folder](../agent/README.md#using-a-fresh-folder-for-testing). Delete that folder
  afterwards, because its chats hold real answers. The folder does not separate the Monarch
  connection: a test server uses the same one.
- Only the person compares the answers with what Monarch's app shows.

## Known risk and a declined change

- **Accepted risk: saving a new key can lose the connection.** The `keyring` library deletes the
  old Keychain item before it adds the new one. If the save fails or is stopped between the two,
  the connection is gone and one new sign-in is needed. If this is ever seen, replace the item
  in place, as [`packages/expedia/_keychain_helper.py`](../expedia/_keychain_helper.py) does.
- **Declined: blocking a second renewal after a lost answer.** If the answer to a renewal never
  arrives, the next question tries again with the same saved sign-in. Blocking that would turn
  every such network failure into a new sign-in.

## Tests

```bash
npm run test:monarch
uv run --frozen python -m unittest packages.domain_api.tests.test_monarch packages.agent.tests.test_monarch_skill
```

They use made-up data and contact nobody. Three things are proven only this way, not on a real
account: matching tagged transactions, flex budget allocations and group budgets.
