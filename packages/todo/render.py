"""Compact human-readable rendering for todo CLI responses."""


def item_line(item):
    suffix = []
    if item.get("kind") == "note":
        suffix.append("note")
    if item.get("due"):
        value = f"due {item['due']}"
        if item.get("due_text"): value += f" ({item['due_text']})"
        suffix.append(value)
    elif item.get("due_text"):
        suffix.append(item["due_text"])
    if item.get("tags"):
        suffix.append("[" + ", ".join(item["tags"]) + "]")
    if item.get("people"):
        suffix.append("with " + ", ".join(item["people"]))
    if item.get("locations"):
        suffix.append("at " + ", ".join(item["locations"]))
    if item.get("status") != "open":
        suffix.append(item["status"])
    return f"#{item['ordinal']}  {item['text']}" + ("  " + "  ".join(suffix) if suffix else "")


def render(result):
    if result.get("status") != "ok":
        return f"todo | {result.get('code', 'ERROR')}: {result.get('message', 'Todo operation failed.')}"
    if "condition" in result:
        return f"Todo store cannot be read: {result['condition']}"
    if "items" in result:
        lines = [item_line(item) for item in result["items"]]
        if result.get("truncated"):
            lines.append(f"Showing {len(result['items'])} of {result['total_matching']} matching items.")
        return "\n".join(lines) if lines else "No matching saved items."
    if "values" in result:
        lines = [f"{value['value']}  ({value['count']})" for value in result["values"]]
        if result.get("truncated"):
            lines.append(f"Showing {len(result['values'])} of {result['total_matching']} values.")
        return "\n".join(lines) if lines else "No matching saved values."
    if "item" in result:
        prefix = "Already on the list: " if result.get("duplicate_of") else ""
        return prefix + item_line(result["item"])
    if "counts" in result:
        counts = result["counts"]
        return ("Todo store: "
                f"tasks {counts['task']['open']} open, {counts['task']['completed']} completed, "
                f"{counts['task']['deleted']} deleted; "
                f"notes {counts['note']['open']} open, {counts['note']['deleted']} deleted.")
    return "Todo operation completed."
