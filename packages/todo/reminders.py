"""Reminders: the open and recently completed tasks whose due value is an exact time.

They have no store of their own. Each function here uses the ordinary operations, so a
reminder follows the same validation, revisions and lock as every other record.
"""
from datetime import datetime

from .models import TodoError, invalid
from .operations import add_operation, find_item, transition_operation, update_operation

RECENT_COMPLETED = 50


def is_reminder(item):
    return item["kind"] == "task" and len(item.get("due") or "") > 10  # a date alone is 10 characters


def public(item):
    return {"id": item["id"], "text": item["text"], "notes": item["notes"], "due": item["due"],
            "timezone": item["due_timezone"], "status": item["status"], "revision": item["revision"]}


def listed(document):
    """Every open reminder by time, then the most recently completed ones, newest first."""
    found = [item for item in document["items"] if is_reminder(item)]
    waiting = sorted((item for item in found if item["status"] == "open"),
                     key=lambda item: (datetime.fromisoformat(item["due"]), item["ordinal"]))
    done = sorted((item for item in found if item["status"] == "completed"),
                  key=lambda item: (item["completed_at"], item["ordinal"]), reverse=True)
    return {"list": document["store_id"], "version": document["generation"],
            "reminders": [public(item) for item in waiting + done[:RECENT_COMPLETED]]}


def _exact(due):
    if not isinstance(due, str) or len(due) <= 10:
        invalid("A reminder needs a date, a time and a UTC offset.")
    return due


def _known(store, reference, *, include_deleted=False):
    item = find_item(store.read(), reference, include_deleted=include_deleted)
    if not is_reminder(item):
        raise TodoError("NOT_FOUND", "There is no such reminder.")
    return item


def add(store, *, request_id, text, due, timezone):
    if not request_id or not timezone:
        invalid("A reminder needs a request_id and a timezone.")
    # The person typed this one, so an open task with the same words does not replace it.
    return public(add_operation(store, text=text, due_value=_exact(due), timezone_name=timezone,
                                request_id=request_id, allow_duplicate=True)["item"])


def change(store, reference, changes):
    """Apply any of ``text``, ``due`` with ``timezone``, and ``status``."""
    status = changes.get("status")
    if not changes or set(changes) - {"text", "due", "timezone", "status"} or status not in (None, "open", "completed"):
        invalid("A reminder takes text, due with timezone, and status open or completed.")
    item = _known(store, reference)
    patch = {}
    if "text" in changes:
        patch["text"] = changes["text"]
    if "due" in changes:  # earlier wording such as "tomorrow" no longer describes the new time
        patch.update(due=_exact(changes["due"]), due_text=None)
    if "timezone" in changes:
        patch["due_timezone"] = changes["timezone"]
    if patch:
        item = update_operation(store, reference, patch)["item"]
    if status:
        action = "complete" if status == "completed" else "reopen"
        item = transition_operation(store, [reference], action)["items"][0]
    return public(item)


def delete(store, reference):
    """Delete a reminder; one that is already deleted stays so."""
    _known(store, reference, include_deleted=True)
    return transition_operation(store, [reference], "delete")["items"][0]["id"]
