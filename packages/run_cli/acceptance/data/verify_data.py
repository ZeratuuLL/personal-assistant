#!/usr/bin/env python3
"""Check the frozen acceptance data against the baseline Markdown (stdlib only).

Usage:
    python3 verify_data.py PATH_TO_proposal-r8.md          # report differences
    python3 verify_data.py PATH_TO_proposal-r8.md --dump   # print the extraction as JSON

The script re-extracts section 3 (inventory tables and exclusions), the T02
probes and shorthand, and the fenced or bulleted rows of T03, T04, T05, T07
(part A), T08, T09, T10, T11, T13 and the T14 table from the baseline, and
compares them with the JSON files next to this script. Keys listed in
HAND_KEYS are hand-written structure on top of the extracted text; they are
only checked for consistency with the extracted text where noted.
Exit status is 0 when there is no difference, 1 otherwise.
"""
import json
import re
import sys
from pathlib import Path

DATA_DIR = Path(__file__).resolve().parent
FILES = ("inventory.json", "probes.json", "rows.json", "live_rows.json")

# Keys that carry hand-written structure derived from the extracted text.
HAND_KEYS = {
    "structured", "delivered", "present_flags", "requests", "launchers",
    "input_raw", "expected_raw_part", "note", "expect", "rows", "option_sweep", "payload", "per", "result_order",
}

# Entries section 3 itself says have no listing entry or launcher of their own.
NO_LAUNCHER = {"MS-1", "F-14", "H-12", "SU-4", "HP-1"}


def read_lines(path):
    return Path(path).read_text(encoding="utf-8").split("\n")


def section(lines, prefix, level="### "):
    """Lines of the section whose heading starts with level+prefix."""
    out, inside = [], False
    for line in lines:
        if line.startswith(level):
            if inside:
                break
            inside = line.startswith(level + prefix)
            continue
        if line.startswith("## ") and inside:
            break
        if inside:
            out.append(line)
    return out


def fenced(lines):
    """Lines of the first ```text block."""
    out, inside = [], False
    for line in lines:
        if line.startswith("```"):
            if inside:
                return out
            inside = True
            continue
        if inside:
            out.append(line)
    return out


def top_bullet(lines, label):
    """A top-level bullet starting with '- **label' and its nested lines."""
    out, inside = [], False
    for line in lines:
        if line.startswith("- **"):
            if inside:
                break
            inside = line.startswith("- **" + label)
        if inside:
            out.append(line)
    return out


ROW_START = re.compile(r"^([A-Z]+(?:-\d+[a-z]?|\d+[a-z]?)): ?(.*)$")


def fenced_rows(lines):
    rows = []
    for line in fenced(lines):
        m = ROW_START.match(line)
        if m:
            rows.append([m.group(1), m.group(2)])
        elif rows:
            rows[-1][1] += "\n" + line
    return rows


def split_expect(text):
    parts = re.split(r"\s+=>\s+", text, maxsplit=1)
    return parts[0], (parts[1] if len(parts) == 2 else None)


PAYLOAD_SPLIT = re.compile(r"\s\+\s(?=[\{\[])")


def split_payload(text):
    parts = PAYLOAD_SPLIT.split(text)
    if len(parts) >= 2:
        return " + ".join(parts[:-1]), parts[-1]
    return text, None


def spans(text):
    return re.findall(r"`([^`]*)`", text)


# ---------------------------------------------------------------- inventory

def table_rows(block):
    """Yield dicts for each row of each Markdown table in block (list of lines)."""
    header = None
    for line in block:
        if not line.startswith("|"):
            header = None
            continue
        cells = [c.strip() for c in line.strip().strip("|").split(" | ")]
        if header is None:
            header = [c.lower() for c in cells]
            continue
        if set("".join(cells)) <= set("- "):
            continue
        cells += [""] * (len(header) - len(cells))
        yield dict(zip(header, cells))


def extract_inventory(lines):
    sec = section(lines, "3. Inventory", level="## ")
    families, launcher_entry, all_launchers = [], {}, []
    current = None
    entries, exclusions = [], []
    in_exclusions = False
    tbl = []

    def flush():
        nonlocal tbl
        if tbl and current is not None and not in_exclusions:
            entries.extend(entries_from_table(tbl, current, launcher_entry, all_launchers))
        tbl = []

    for line in sec:
        m = re.match(r"^\*\*([^*]+?)\.?\*\*(.*)$", line)
        if m and not line.startswith("**An entry"):
            flush()
            name, rest = m.group(1).strip(), m.group(2)
            if name == "Explicit exclusions":
                in_exclusions = True
                current = None
                continue
            pairs = re.findall(r"`([^`]+)`\s*→\s*`([^`]+)`", rest)
            heading_spans = spans(rest.split("Providers:")[0])
            launchers = [p[0] for p in pairs]
            for sp in heading_spans:
                if sp not in launchers and not any(sp == p[1] for p in pairs):
                    if re.match(r"^(bin/|npm run )", sp):
                        launchers.append(sp)
            for a, b in pairs:
                launcher_entry[a] = b
            for lau in launchers:
                if lau not in all_launchers:
                    all_launchers.append(lau)
            prov = re.search(r"Providers:\s*([^.]*)\.", rest)
            current = {
                "family": name,
                "default_launcher": launchers[0] if launchers else None,
                "providers": [p.strip() for p in prov.group(1).split(",")] if prov else [],
            }
            continue
        if line.startswith("|"):
            tbl.append(line)
        else:
            if tbl:
                flush()
    flush()
    # exclusions
    ex_block = []
    capture = False
    for line in sec:
        if line.startswith("**Explicit exclusions"):
            capture = True
        elif capture:
            ex_block.append(line)
    for row in table_rows(ex_block):
        exclusions.append({
            "id": row["id"],
            "command": row["command"].replace("`", ""),
            "reason": row["reason"],
            "expect": "REJ-U",
        })
    return entries, exclusions


def entries_from_table(tbl, fam, launcher_entry, all_launchers):
    out = []
    extra_launchers = ["bin/device-state"]
    for row in table_rows(tbl):
        rid = row["id"]
        cmd = row["command"]
        cls_raw = row.get("class", "")
        tags = row.get("tags", "").split()
        prov_cell = row.get("providers")
        m = re.match(r"^([A-Z]+)-(\d+) to \1-(\d+)$", rid)
        if m:
            lo, hi = int(m.group(2)), int(m.group(3))
            ids = [f"{m.group(1)}-{i}" for i in range(lo, hi + 1)]
            sps = spans(cmd)
            prefix = sps[0].split()[0] if len(sps[0].split()) > 1 else ""
            cmds = ["`" + (sp if len(sp.split()) > 1 else f"{prefix} {sp}") + "`" for sp in sps]
            assert len(ids) == len(cmds), (rid, cmds)
            members = list(zip(ids, cmds))
        else:
            members = [(rid, cmd)]
        for mid, mcmd in members:
            first = spans(mcmd)[0] if spans(mcmd) else ""
            launcher = None
            known = all_launchers + extra_launchers
            for lau in known:
                if first == lau or first.startswith(lau + " "):
                    launcher = lau
                    break
            if launcher is None:
                if first.startswith("npm run "):
                    launcher = first.split(" --")[0]
                else:
                    launcher = fam["default_launcher"]
            rest = first[len(launcher):].strip() if launcher and first.startswith(launcher) else first
            if first.startswith("npm run ") and launcher == first.split(" --")[0] and launcher not in all_launchers:
                rest = ""
            words = []
            for tok in rest.split():
                if re.match(r"^[a-z][a-z0-9-]*$", tok):
                    words.append(tok)
                else:
                    break
            if mid in NO_LAUNCHER:
                launcher, words = None, []
            entry = row.get("entry point")
            if entry is not None:
                sp = spans(entry)
                entry = sp[0] if sp else None
            elif launcher is not None:
                entry = launcher_entry.get(launcher)
            if mid in NO_LAUNCHER:
                entry = None
            if prov_cell is None:
                providers, each = [], False
            elif prov_cell in ("–", ""):
                providers, each = [], False
            elif prov_cell == "each":
                providers, each = list(fam["providers"]), True
            elif prov_cell == "same":
                providers, each = list(out[-1]["providers"]), out[-1]["each"]
            else:
                providers, each = [p.strip() for p in prov_cell.split(",")], False
            cls_letters = re.findall(r"\b[NRWAL]\b", cls_raw)
            out.append({
                "id": mid,
                "family": fam["family"],
                "command": (first or mcmd).replace("`", ""),
                "command_raw": mcmd.replace("`", ""),
                "words": words,
                "launcher": launcher,
                "entry_point": entry,
                "class": cls_raw.split()[0] if cls_raw else "",
                "class_raw": cls_raw.replace("`", ""),
                "classes": sorted(set(cls_letters)),
                "tags": tags,
                "providers": providers,
                "each": each,
                "in_listing": mid not in NO_LAUNCHER,
            })
    return out


# ------------------------------------------------------------------- probes

def extract_probes(lines, inventory):
    sec = section(lines, "T02")
    shorthand = {"S": {"kind": "provider", "per_provider": True}}
    text = "\n".join(sec)
    for k, v in re.findall(r"`\{([A-Z])\}` is `([^`]*)`", text):
        shorthand[k] = {"kind": "text", "value": v}
    m = re.search(r"`\{X\}` is the 64-character text made of `([0-9a-f]+)` four times", text)
    shorthand["X"] = {"kind": "text", "value": m.group(1) * 4}
    ids = {e["id"]: e for e in inventory}

    def expand(t):
        prev = None
        while prev != t:
            prev = t
            t = re.sub(r"\{([A-RT-Z])\}", lambda mm: shorthand[mm.group(1)]["value"] if mm.group(1) in shorthand else mm.group(0), t)
        return t

    probes = []
    for pid, rest in fenced_rows(sec):
        payload = None
        rest, payload = split_payload(rest)
        inv_id = re.match(r"^([A-Z]+-\d+)", pid).group(1)
        probe = {
            "id": pid,
            "inventory_id": inv_id,
            "text": rest,
            "payload": payload,
            "ref": None,
            "kind": "command",
            "per_provider": "{S}" in rest or "{F}" in rest,
        }
        m = re.match(r"^(Y\d) of T08$", rest)
        if m:
            probe["kind"], probe["ref"], probe["text"] = "ref", m.group(1), None
        elif rest.startswith("LAUNCHER "):
            probe["kind"] = "each_launcher"
        if probe["text"] is not None:
            probe["text_expanded"] = expand(probe["text"])
        probe["providers"] = ids[inv_id]["providers"] if probe["per_provider"] else []
        probe["entry_point"] = ids[inv_id]["entry_point"]
        probes.append(probe)
    sweep_raw = [l.strip() for l in top_bullet(sec, "Option sweep")]
    return shorthand, probes, sweep_raw


# --------------------------------------------------------------------- rows

def nested(lines):
    return [l.strip()[2:] for l in lines if l.startswith("  - ")]


def parse_pair(expect):
    if expect is None:
        return None
    return expect


def extract_rows(lines):
    groups = {}

    def simple(test, gid, label="Expected"):
        sec = section(lines, test)
        rows = []
        for rid, rest in fenced_rows(sec):
            text, expect = split_expect(rest)
            text, payload = split_payload(text)
            rows.append({"id": rid, "text": text, "payload": payload, "expect_raw": expect})
        groups[gid] = {
            "test": test,
            "expected_raw": [l.strip() for l in top_bullet(sec, label)],
            "rows": rows,
        }
        return rows

    # U
    rows = simple("T03", "U")
    for r in rows:
        r["empty"] = r["text"] == "(empty text)"
        if r["empty"]:
            r["text"] = ""
        r["expect"] = {"result": "REJ-U"}
        del r["expect_raw"]
    # P
    rows = simple("T04", "P")
    for r in rows:
        raw = r["expect_raw"]
        r["expect"] = {"result": "REJ-P", "name": None if raw == "(none)" else raw}
    # X
    rows = simple("T05", "X")
    for r in rows:
        m = re.match(r"^REJ-P\((.*)\)$", r["expect_raw"])
        r["expect"] = {"result": "REJ-P", "name": m.group(1)} if m else {"result": r["expect_raw"]}
    # L
    simple("T07", "L", label="Part A expected")
    # Y
    ysec = section(lines, "T08")
    y = {}
    yrows = []
    for rid, rest in fenced_rows(ysec):
        yrows.append((rid, rest))
    by = {}
    for rid, rest in yrows:
        if rid in ("Y1", "Y2", "Y3"):
            text, payload = split_payload(rest)
            by[rid] = {"id": rid, "text": text, "payload": payload, "expect_raw": None}
    y1 = by["Y1"]
    out_y = [by["Y1"], by["Y2"], by["Y3"]]
    for rid, rest in yrows[3:]:
        text, expect = split_expect(rest)
        text, payload = split_payload(text)
        if rid == "Y4":
            text = y1["text"].replace("--arguments-file -", "--arguments-file /etc/hosts")
        elif rid in ("Y5", "Y6"):
            text = y1["text"]
        out_y.append({"id": rid, "text": text, "payload": payload, "expect_raw": expect,
                      "derived_from": "Y1"})
    groups["Y"] = {"test": "T08", "expected_raw": [l.strip() for l in top_bullet(ysec, "Expected")],
                   "rows": out_y}
    # Z
    zrows = simple("T09", "Z")
    zmap = {r["id"]: r for r in zrows}
    for r in zrows:
        raw = r["expect_raw"]
        if raw.startswith("as "):
            raw = zmap[raw[3:]]["expect_raw"]
        checks = []
        for part in raw.split("; "):
            if part.startswith("stderr contains "):
                vals = [v.strip('"') for v in part[len("stderr contains "):].split(" and ")]
                checks.append({"field": "stderr", "contains": vals})
            else:
                key, val = part.split(" ", 1)
                checks.append({"field": key, "equals": int(val) if val.isdigit() else val})
        r["checks"] = checks
    # J, D, F
    jsec = section(lines, "T10")
    groups["J"] = {
        "test": "T10",
        "setup_raw": [l.strip() for l in top_bullet(jsec, "Setup")],
        "request_raw": [l.strip() for l in top_bullet(jsec, "Request R")],
        "request_R": re.search(r"\*\*Request R\*\*: `([^`]*)`", "\n".join(jsec)).group(1),
        "rows": [{"id": m.group(1), "raw": m.group(2)}
                 for b in nested(top_bullet(jsec, "Action and expected"))
                 for m in [re.match(r"^(J\d): (.*)$", b)]],
    }
    dsec = section(lines, "T11")
    drows = []
    for b in nested(top_bullet(dsec, "Action and expected")):
        m = re.match(r"^(D\d)(?: \(([^)]*)\))?: (.*)$", b)
        drows.append({"id": m.group(1), "context": m.group(2), "raw": m.group(3)})
    groups["D"] = {"test": "T11", "rows": drows}
    fsec = section(lines, "T13")
    groups["F"] = {
        "test": "T13",
        "setup_raw": [l.strip() for l in top_bullet(fsec, "Setup")],
        "input_bullets": nested(top_bullet(fsec, "Inputs")),
        "expected_bullets": nested(top_bullet(fsec, "Expected")),
    }
    return groups


# --------------------------------------------------------------- live rows

def extract_live(lines):
    sec = section(lines, "T14")
    block = []
    for line in sec:
        if line.startswith("|"):
            block.append(line)
        elif block:
            break
    rows = []
    for row in table_rows(block):
        rows.append({"id": row["row"], "request_raw": row["request"],
                     "passed_when": row["passed when"]})
    return rows


# ------------------------------------------------------------------ compare

def compare(path, expected, actual, diffs):
    if isinstance(expected, dict) and isinstance(actual, dict):
        for k, v in expected.items():
            if k not in actual:
                diffs.append(f"{path}.{k}: missing in data")
            else:
                compare(f"{path}.{k}", v, actual[k], diffs)
        for k in actual:
            if k not in expected and k not in HAND_KEYS:
                diffs.append(f"{path}.{k}: not in baseline extraction")
    elif isinstance(expected, list) and isinstance(actual, list):
        if len(expected) != len(actual):
            diffs.append(f"{path}: baseline has {len(expected)} items, data has {len(actual)}")
        for i, (e, a) in enumerate(zip(expected, actual)):
            label = e.get("id", i) if isinstance(e, dict) else i
            compare(f"{path}[{label}]", e, a, diffs)
    elif expected != actual:
        diffs.append(f"{path}: baseline {expected!r} != data {actual!r}")


def hand_checks(rows_json, live_json, diffs):
    # F rows: raw fragments must come from the baseline bullets.
    f = rows_json["groups"]["F"]
    inputs = "\n".join(f["input_bullets"])
    expected = "\n".join(f["expected_bullets"])
    for r in f["rows"]:
        if r["input_raw"] not in inputs:
            diffs.append(f"rows.F[{r['id']}].input_raw: not in baseline T13 inputs")
        if r["expected_raw_part"] not in expected:
            diffs.append(f"rows.F[{r['id']}].expected_raw_part: not in baseline T13 expected")
    # L rows: delivered values must appear in the baseline expectation text.
    for r in rows_json["groups"]["L"]["rows"]:
        raw = r.get("expect_raw") or ""
        for d in r.get("delivered", []):
            if r["id"] in ("L7", "L11"):
                continue
            if d["value"] not in raw:
                diffs.append(f"rows.L[{r['id']}].delivered {d['option']}: value not in baseline text")
    # live rows: each hand-listed request must come from the request cell.
    for r in live_json["rows"]:
        for req in r.get("requests", []):
            if isinstance(req, str) and req not in r["request_raw"]:
                diffs.append(f"live_rows[{r['id']}].requests: {req[:40]!r} not in baseline cell")


def load(name):
    return json.loads((DATA_DIR / name).read_text(encoding="utf-8"))


def extract_all(path):
    lines = read_lines(path)
    entries, exclusions = extract_inventory(lines)
    shorthand, probes, sweep_raw = extract_probes(lines, entries)
    return {
        "inventory.json": {"entries": entries, "exclusions": exclusions},
        "probes.json": {"shorthand": shorthand, "option_sweep_raw": sweep_raw, "probes": probes},
        "rows.json": {"groups": extract_rows(lines)},
        "live_rows.json": {"rows": extract_live(lines)},
    }


def main(argv):
    args = [a for a in argv[1:] if not a.startswith("--")]
    if len(args) != 1:
        print(__doc__)
        return 2
    extracted = extract_all(args[0])
    if "--dump" in argv:
        print(json.dumps(extracted, indent=2, ensure_ascii=False))
        return 0
    diffs = []
    loaded = {}
    for name in FILES:
        try:
            loaded[name] = load(name)
        except FileNotFoundError:
            diffs.append(f"{name}: file missing")
            continue
        compare(name, extracted[name], loaded[name], diffs)
    inv = extracted["inventory.json"]
    n_ids, n_ex = len(inv["entries"]), len(inv["exclusions"])
    if n_ids != 79:
        diffs.append(f"baseline inventory has {n_ids} IDs, expected 79")
    if n_ex != 4:
        diffs.append(f"baseline has {n_ex} exclusions, expected 4")
    if len(loaded) == len(FILES):
        hand_checks(loaded["rows.json"], loaded["live_rows.json"], diffs)
    if diffs:
        print(f"{len(diffs)} difference(s):")
        for d in diffs:
            print("  " + d)
        return 1
    probes = extracted["probes.json"]["probes"]
    groups = extracted["rows.json"]["groups"]
    print("no differences")
    print(f"inventory IDs: {n_ids}; exclusions: {n_ex}; T02 probes: {len(probes)}")
    print("rows: " + ", ".join(f"{g}={len(v['rows'])}" for g, v in groups.items() if "rows" in v)
          + f", F={len(loaded['rows.json']['groups']['F']['rows'])}"
          + f"; live rows: {len(extracted['live_rows.json']['rows'])}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
