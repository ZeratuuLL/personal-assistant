"""Pure todo operations over a validated in-memory document."""
from copy import deepcopy
from datetime import date, datetime, timezone
import uuid
import unicodedata
from zoneinfo import ZoneInfo

from .models import (TodoError, association_key, association_values, canonical_add, due,
                     due_point, due_text, fingerprint, normalize_title, notes, parse_ref,
                     request_uuid, tags, title, utc_iso, utc_now, zone)


def public_item(item):
    value = {key: deepcopy(data) for key, data in item.items() if key != "add_requests"}
    return value


def find_item(document, reference, *, include_deleted=True):
    kind, value = parse_ref(reference)
    for item in document["items"]:
        if item[kind] == value and (include_deleted or item["status"] != "deleted"):
            return item
    raise TodoError("NOT_FOUND", f"Item {reference} was not found.")


def envelope(document, **values):
    return {"schema_version": "todo.v1", "status": "ok", "store_id": document["store_id"],
            "generation": document["generation"], **values}


def add_operation(store, *, text, note="", tag_values=(), people_values=(), location_values=(),
                  record_kind="task", due_value=None, timezone_name=None,
                  due_phrase=None, origin_kind="direct", origin_quote=None, origin_by=None,
                  request_id=None, allow_duplicate=False, now=None, id_factory=None):
    canonical = canonical_add(text=text, note=note, tag_values=tag_values,
                              people_values=people_values, location_values=location_values,
                              record_kind=record_kind, due_value=due_value,
                              timezone_name=timezone_name, due_phrase=due_phrase,
                              origin_kind=origin_kind, origin_quote=origin_quote,
                              origin_by=origin_by, allow_duplicate=allow_duplicate)
    request_id = request_uuid(request_id)
    digest = fingerprint(canonical)
    now = now or utc_now()
    id_factory = id_factory or (lambda: str(uuid.uuid4()))

    def operation(document):
        if request_id:
            for item in document["items"]:
                existing = item.get("add_requests", {}).get(request_id)
                if existing is not None:
                    if existing != digest:
                        raise TodoError("REQUEST_ID_CONFLICT", "Request id was already used with different add inputs.")
                    return envelope(document, changed=False, created=False, replayed=True,
                                    duplicate_of=None, item=public_item(item)), False
        duplicate = None
        if not allow_duplicate:
            normalized = normalize_title(canonical["text"])
            def is_duplicate(item):
                if (item["status"] != "open" or item["kind"] != canonical["kind"]
                        or normalize_title(item["text"]) != normalized
                        or {association_key(value) for value in item["people"]}
                        != {association_key(value) for value in canonical["people"]}
                        or {association_key(value) for value in item["locations"]}
                        != {association_key(value) for value in canonical["locations"]}):
                    return False
                return item["kind"] == "task" or (
                    item["notes"] == canonical["notes"] and item["tags"] == canonical["tags"]
                )
            duplicate = next((item for item in document["items"] if is_duplicate(item)), None)
        if duplicate is not None:
            changed = False
            if request_id:
                duplicate.setdefault("add_requests", {})[request_id] = digest
                changed = True
            result = envelope(document, changed=changed, created=False, replayed=False,
                              duplicate_of=duplicate["id"], item=public_item(duplicate))
            if changed:
                result["_document"] = document
            return result, changed
        stamp = utc_iso(now)
        item = {"id": str(uuid.UUID(id_factory())), "ordinal": document["next_ordinal"], "revision": 1,
                "kind": canonical["kind"],
                "text": canonical["text"], "notes": canonical["notes"], "tags": canonical["tags"],
                "people": canonical["people"], "locations": canonical["locations"],
                "status": "open", "due": canonical["due"], "due_timezone": canonical["due_timezone"],
                "due_text": canonical["due_text"], "created_at": stamp, "updated_at": stamp,
                "completed_at": None, "deleted_at": None, "origin": canonical["origin"],
                "add_requests": ({request_id: digest} if request_id else {})}
        document["next_ordinal"] += 1
        document["items"].append(item)
        result = envelope(document, changed=True, created=True, replayed=False,
                          duplicate_of=None, item=public_item(item), _document=document)
        return result, True

    return store.mutate(operation)


def show(document, reference):
    return envelope(document, changed=False, item=public_item(find_item(document, reference)))


def update_operation(store, reference, patch, *, expected_revision=None, now=None):
    now = now or utc_now()
    if expected_revision is not None and (type(expected_revision) is not int or expected_revision < 1):
        raise TodoError("INVALID_INPUT", "Expected revision must be a positive integer.")
    if not patch:
        raise TodoError("INVALID_INPUT", "Update needs at least one changed field.")
    allowed = {"text", "notes", "due", "due_timezone", "due_text", "add_tags", "remove_tags",
               "add_people", "remove_people", "add_locations", "remove_locations"}
    if set(patch) - allowed:
        raise TodoError("INVALID_INPUT", "Update contains an unsupported field.")

    def operation(document):
        item = find_item(document, reference)
        if item["status"] == "deleted":
            raise TodoError("INVALID_TRANSITION", "Restore a deleted item before editing it.")
        if expected_revision is not None and item["revision"] != expected_revision:
            raise TodoError("CONFLICT", "Task revision changed; read it again before editing.")
        before = deepcopy(item)
        if "text" in patch: item["text"] = title(patch["text"])
        if "notes" in patch: item["notes"] = notes(patch["notes"])
        if "due_timezone" in patch: item["due_timezone"] = zone(patch["due_timezone"])
        if "due" in patch: item["due"] = due(patch["due"], item.get("due_timezone"))
        if "due_text" in patch: item["due_text"] = due_text(patch["due_text"])
        current_tags = set(item["tags"])
        current_tags.update(tags(patch.get("add_tags", [])))
        current_tags.difference_update(tags(patch.get("remove_tags", [])))
        item["tags"] = tags(sorted(current_tags))
        for field, add_field, remove_field, label in (
                ("people", "add_people", "remove_people", "People"),
                ("locations", "add_locations", "remove_locations", "Locations")):
            additions = association_values(patch.get(add_field, []), label)
            removals = association_values(patch.get(remove_field, []), label)
            add_keys = {association_key(value) for value in additions}
            remove_keys = {association_key(value) for value in removals}
            if add_keys & remove_keys:
                raise TodoError("INVALID_INPUT", f"The same {label.lower()} value cannot be added and removed together.",
                                detail="ADDED_AND_REMOVED")
            current = {association_key(value): value for value in item[field]}
            for value in additions:
                current.setdefault(association_key(value), value)
            for key in remove_keys:
                current.pop(key, None)
            item[field] = association_values([current[key] for key in sorted(current)], label)
        if item["kind"] == "note" and any(
                item.get(field) is not None for field in ("due", "due_timezone", "due_text")):
            raise TodoError("INVALID_INPUT", "Notes do not support due dates or due text.",
                            detail="NOTE_TIMING")
        item["due"] = due(item.get("due"), item.get("due_timezone"))
        comparable = lambda value: {k: v for k, v in value.items() if k not in {"revision", "updated_at", "add_requests"}}
        changed = comparable(before) != comparable(item)
        if changed:
            item["revision"] += 1
            item["updated_at"] = utc_iso(now)
        result = envelope(document, changed=changed, item=public_item(item))
        if changed: result["_document"] = document
        return result, changed
    return store.mutate(operation)


def transition_operation(store, references, action, *, expected_revision=None, now=None):
    now = now or utc_now()
    if not references:
        raise TodoError("INVALID_INPUT", "Select at least one item.")
    if expected_revision is not None and len(references) != 1:
        raise TodoError("INVALID_INPUT", "Expected revision applies only to one selected task.",
                        detail="REVISION_FOR_BATCH")
    if expected_revision is not None and (type(expected_revision) is not int or expected_revision < 1):
        raise TodoError("INVALID_INPUT", "Expected revision must be a positive integer.")

    def operation(document):
        selected = [find_item(document, reference) for reference in references]
        if len({item["id"] for item in selected}) != len(selected):
            raise TodoError("INVALID_INPUT", "Select each task only once.")
        if expected_revision is not None and selected[0]["revision"] != expected_revision:
            raise TodoError("CONFLICT", "Task revision changed; read it again before updating status.")
        changed = False
        stamp = utc_iso(now)
        for item in selected:
            current = item["status"]
            target = {"complete": "completed", "reopen": "open", "delete": "deleted"}[action]
            allowed = ((action == "complete" and item["kind"] == "task" and current in {"open", "completed"}) or
                       (action == "reopen" and current in {"open", "completed", "deleted"}) or
                       (action == "delete" and current in {"open", "completed", "deleted"}))
            if item["kind"] == "note" and current == "completed":
                allowed = False
            if not allowed:
                raise TodoError("INVALID_TRANSITION", f"Item #{item['ordinal']} cannot be {action}d from {current}.")
            if current == target:
                continue
            item["status"] = target
            item["revision"] += 1
            item["updated_at"] = stamp
            if target == "completed":
                item["completed_at"] = stamp
                item["deleted_at"] = None
            elif target == "deleted":
                item["deleted_at"] = stamp
            else:
                item["completed_at"] = None
                item["deleted_at"] = None
            changed = True
        result = envelope(document, changed=changed, items=[public_item(item) for item in selected])
        if changed: result["_document"] = document
        return result, changed
    return store.mutate(operation)


def list_items(document, *, status="open", item_kind="all", search=None, tag_values=(),
               people_values=(), location_values=(), due_before=None,
               due_after=None, overdue=False, undated=False, sort="due", limit=50,
               timezone_name=None, now=None):
    if status not in {"open", "completed", "deleted", "all"}:
        raise TodoError("INVALID_INPUT", "Status must be open, completed, deleted, or all.")
    if not 1 <= limit <= 500:
        raise TodoError("INVALID_INPUT", "Limit must be between 1 and 500.")
    if item_kind not in {"task", "note", "all"}:
        raise TodoError("INVALID_INPUT", "Kind must be task, note, or all.")
    has_due_filter = bool(due_before or due_after or overdue or undated)
    if item_kind == "note" and has_due_filter:
        raise TodoError("INVALID_INPUT", "Due filters apply only to tasks.")
    timezone_name = zone(timezone_name)
    selected_tags = set(tags(tag_values))
    selected_people = {association_key(value) for value in association_values(people_values, "People")}
    selected_locations = {association_key(value) for value in association_values(location_values, "Locations")}
    try:
        before = date.fromisoformat(due_before) if due_before else None
        after = date.fromisoformat(due_after) if due_after else None
    except (ValueError, TypeError):
        raise TodoError("INVALID_INPUT", "Due bounds must be existing dates in YYYY-MM-DD format.") from None
    if search is not None and (not isinstance(search, str) or len(search) > 500):
        raise TodoError("INVALID_INPUT", "Search text must be at most 500 characters.")
    needle = " ".join(unicodedata.normalize("NFC", search).casefold().split()) if search else None
    now = now or utc_now()
    found = []
    for item in document["items"]:
        if status != "all" and item["status"] != status: continue
        if item_kind != "all" and item["kind"] != item_kind: continue
        if has_due_filter and item["kind"] != "task": continue
        searchable = [item["text"], item["notes"], *item["people"], *item["locations"]]
        if needle and not any(needle in " ".join(unicodedata.normalize("NFC", value).casefold().split())
                              for value in searchable): continue
        if not selected_tags.issubset(item["tags"]): continue
        item_people = {association_key(value) for value in item["people"]}
        item_locations = {association_key(value) for value in item["locations"]}
        if selected_people and not selected_people.intersection(item_people): continue
        if selected_locations and not selected_locations.intersection(item_locations): continue
        item_due = item.get("due")
        if undated and item_due is not None: continue
        if before or after:
            if not item_due: continue
            if len(item_due) == 10:
                local_date = date.fromisoformat(item_due)
            else:
                parsed = datetime.fromisoformat(item_due.replace("Z", "+00:00"))
                selected_zone = item.get("due_timezone") or timezone_name
                if selected_zone:
                    parsed = parsed.astimezone(ZoneInfo(selected_zone))
                local_date = parsed.date()
            if before and local_date > before: continue
            if after and local_date < after: continue
        if overdue:
            if item["status"] != "open" or not item_due: continue
            if len(item_due) == 10 and not (item.get("due_timezone") or timezone_name):
                raise TodoError(
                    "INVALID_INPUT",
                    f"Task #{item['ordinal']} has a date-only due value without a timezone; "
                    "supply a timezone to determine whether it is overdue.", detail="TIMEZONE_NEEDED",
                )
            point = due_point(item, timezone_name, end_of_day=len(item_due) == 10)
            if point is None or point > now: continue
        found.append(item)
    if sort == "created":
        found.sort(key=lambda item: (item["created_at"], item["ordinal"]))
    elif sort == "due":
        def key(item):
            value = item.get("due")
            if value is None:
                return (1, date.max, 1, datetime.max.replace(tzinfo=timezone.utc), item["ordinal"])
            if len(value) == 10:
                return (0, date.fromisoformat(value), 0,
                        datetime.min.replace(tzinfo=timezone.utc), item["ordinal"])
            parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
            selected_zone = item.get("due_timezone")
            if selected_zone:
                local_date = parsed.astimezone(ZoneInfo(selected_zone)).date()
            else:
                local_date = parsed.date()
            return (0, local_date, 1, parsed.astimezone(timezone.utc), item["ordinal"])
        found.sort(key=key)
    else:
        raise TodoError("INVALID_INPUT", "Sort must be due or created.")
    total = len(found)
    return envelope(document, changed=False, items=[public_item(item) for item in found[:limit]],
                    total_matching=total, truncated=total > limit)


def status(document, exists, size):
    counts = {kind: {name: 0 for name in ("open", "completed", "deleted")}
              for kind in ("task", "note")}
    for item in document["items"]: counts[item["kind"]][item["status"]] += 1
    return envelope(document, changed=False, exists=exists, file_bytes=size, counts=counts)


def list_values(document, dimension, *, item_kind="all", status_filter="open", limit=100):
    if dimension not in {"people", "locations"}:
        raise TodoError("INVALID_INPUT", "Values dimension must be people or locations.")
    if item_kind not in {"task", "note", "all"}:
        raise TodoError("INVALID_INPUT", "Kind must be task, note, or all.")
    if status_filter not in {"open", "completed", "deleted", "all"}:
        raise TodoError("INVALID_INPUT", "Status must be open, completed, deleted, or all.")
    if not 1 <= limit <= 500:
        raise TodoError("INVALID_INPUT", "Limit must be between 1 and 500.")
    counts = {}
    display = {}
    for item in document["items"]:
        if item_kind != "all" and item["kind"] != item_kind:
            continue
        if status_filter != "all" and item["status"] != status_filter:
            continue
        for value in item[dimension]:
            key = association_key(value)
            display.setdefault(key, value)
            counts[key] = counts.get(key, 0) + 1
    values = [{"value": display[key], "count": counts[key]} for key in sorted(counts)]
    return envelope(document, changed=False, dimension=dimension, values=values[:limit],
                    total_matching=len(values), truncated=len(values) > limit)
