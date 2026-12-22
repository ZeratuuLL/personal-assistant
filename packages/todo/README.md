# Todo component

`packages/todo` keeps the person's tasks and explicitly saved notes in one local
collection. Assistants use the registered `todo` and `todo_write`
[task tools](../domain_api/README.md); the [todo skill](../../skills/todo/SKILL.md)
owns capture, lookup and authorization decisions, and
[`definitions/todo.json`](../domain_api/definitions/todo.json) owns the fields,
bounds and combinations. The component contacts no provider and sends no reminders.

## Records

- Tasks are open, completed or deleted and may have due information. Notes are open
  or deleted, never implicit, and reject completion and timing. Deletion keeps the
  content, and reopening restores it. Repeating a satisfied change is a no-op.
- `ordinal` (`#41`) and the UUID never change or get reused. `revision` grows only
  when the record changes; `expected_revision` refuses an edit of a newer version.
- People and locations are exact labels, stored in Unicode NFC with collapsed
  spaces and compared without case. There is no alias, contact, fuzzy or
  containment matching, by design: a wrong match is worse than asking.
- A batch change applies to every reference or to none.

**Request IDs.** The caller supplies a fresh random UUID with each add, because only
the caller can repeat it after a lost result. The ID is looked up before anything
else and saved with the record. Repeating the same add returns that record's
current state, even once completed or deleted. The same ID with other fields is
`REQUEST_ID_CONFLICT`.

**Duplicates.** An open task with the same kind, normalized title, people and
locations is returned unchanged; notes also compare their details and tags.
`allow_duplicate` skips this comparison, never the request ID check.

**Due values.** A due date has no time of day. Sorting needs no time zone, but
deciding whether a date-only task is overdue does: the saved zone is used first,
then the one in the query, and with neither the lookup fails instead of guessing.

## Storage and recovery

The store is `todo/` in the [device directory](../../docs/device-local-state.md):
`todos.json`, the previous snapshot `todos.json.bak`, and `todo.lock`. Every
operation takes the lock without waiting; a second one gets `BUSY`. A change
validates and writes the whole next snapshot atomically. If the write fails midway,
one read decides whether it applied. If that read fails for any reason, the result
is `WRITE_OUTCOME_UNKNOWN`.

A new collection starts only when both snapshots are confirmed absent. A failed
file check is `STORAGE_ERROR`, never an empty collection. If only `todos.json.bak`
remains, the store is refused as `STORE_MALFORMED`.

Limits are 10,000 records and 8 MiB. A malformed, unsafe, oversized or newer-schema
store is refused and left untouched, never reset. To recover, stop other users of
the store and copy the remaining snapshots somewhere private before restoring one by
hand as `todos.json`, readable only by you. The backup lacks the last change.
This is neither synchronization between devices nor a backup.

## Design decisions

This is a personal tool. The store checks what its own writes and real file failures
can produce; it does not guard against every hand edit. These gaps are accepted:

- **Records without a request ID are valid.** `todo_write` requires `request_id` on
  every add, so a record without one comes only from editing the file by hand or
  calling the private backend directly. If a binding is removed by hand, repeating
  its add can create a second record instead of returning the first.
- **Store metadata is checked loosely.** A `store_id` that is not a UUID, a negative
  `generation` or a `revision` of `true` (read as 1) is accepted. The tool never
  generates these from a valid collection, and rejecting them would lock the whole
  list over values that do not affect the records' content. A hand-edited store ID is
  kept, and hand-edited numbers are counted on from there.

## Maintenance

`bin/todo OPERATION [--json]` is the private backend. It reads one JSON object of
the operation's fields from standard input. `HOME` decides which store it opens, so
point `HOME` at an isolated folder when trying changes.

```bash
uv run --frozen python -m unittest discover -s packages/todo/tests
uv run --frozen python -m unittest packages.domain_api.tests.test_todo
```
