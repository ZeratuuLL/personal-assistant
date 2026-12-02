"""Unit tests for the N7b audits: T01, T19(a) extraction and judging, T19(b), T20 and T17/T18 helpers."""
import copy
import json
import unittest
from dataclasses import dataclass

from packages.run_cli import catalog, describe
from packages.run_cli.acceptance import (audit_inventory, check_seeds, direct_cli, skills_examples as se,
                                         tree_rules)

from . import REPO_ROOT

INVENTORY = json.loads(audit_inventory.INVENTORY_FILE.read_text(encoding="utf-8"))
CATALOG = catalog.load()


class InventoryAuditTests(unittest.TestCase):
    def setUp(self):
        self.listing = copy.deepcopy(describe.listing(CATALOG))

    def entry(self, entry_id):
        return next(item for item in self.listing["commands"] if item["id"] == entry_id)

    def test_repository_listing_passes(self):
        self.assertEqual([], audit_inventory.audit(self.listing, INVENTORY))

    def test_missing_and_extra_ids_are_named(self):
        self.listing["commands"] = [i for i in self.listing["commands"] if i["id"] != "W-2"]
        self.listing["commands"].append(dict(self.entry("W-1"), id="MS-1"))
        failures = audit_inventory.audit(self.listing, INVENTORY)
        self.assertIn("W-2: missing from the listing", failures)
        self.assertTrue(any(f.startswith("MS-1: extra") for f in failures))

    def test_mismatched_fields_are_named(self):
        self.entry("C-6")["class"] = "R"
        self.entry("F-2")["parameters"] = [p if p["name"] != "--source" else dict(p, enum=["alaska", "delta"])
                                           for p in self.entry("F-2")["parameters"]]
        self.entry("S-7")["parameters"] = [dict(p, payload=False) for p in self.entry("S-7")["parameters"]]
        self.entry("H-1")["command"] = ["npm run hotel -- list"]
        failures = " ".join(audit_inventory.audit(self.listing, INVENTORY))
        for name in ("C-6: class", "F-2: --source enumeration", "S-7: payload", "H-1: command words"):
            self.assertIn(name, failures)

    def test_parameter_fields_are_required(self):
        del self.entry("W-1")["parameters"][0]["numeric"]
        self.assertTrue(any("W-1: parameter" in f for f in audit_inventory.audit(self.listing, INVENTORY)))

    def test_excluded_commands_are_named(self):
        self.entry("S-1")["command"].append("./bin/slack serve")
        self.entry("F-1")["command"].append("npm run flight -- browser open")
        self.listing["help_launchers"].append("bin/gws --help")
        failures = " ".join(audit_inventory.audit(self.listing, INVENTORY))
        for name in ("EX-3", "EX-2", "EX-4"):
            self.assertIn(name, failures)

    def test_exclusion_rows_expand(self):
        rows = {e["id"]: audit_inventory.excluded_commands(e) for e in INVENTORY["exclusions"]}
        self.assertEqual(5, len(rows["EX-2"]))
        self.assertIn(["bin/google", "profile", "adopt"], rows["EX-4"])


DOC = """Intro `bin/weather search x` is prose.

```text
# a comment
bin/weather search 'Cambridge' --country US

bin/weather get --latitude 1 \\
  --longitude 2
bin/run_cli ./bin/slack status
uv run python -m unittest
```

    ```bash
    ./bin/notion call --source notion --profile P tool --workspace default --intent read --arguments-file -
    ```

```json
{"id": "X"}
```

```text
npm run flight -- auth enroll --source SOURCE --profile NAME
npm run flight -- browser start --source united --profile P
bin/gws list
./bin/slack call TOOL --arguments-file -
```

```text
not json
```
"""


@dataclass
class Observation:
    result: dict
    markers: list
    capture: dict | None


class FakeProbe:
    def __init__(self, responder):
        self.responder, self.requests = responder, []

    def observe(self, request):
        self.requests.append(request)
        return self.responder(request)


class SkillsExamplesTests(unittest.TestCase):
    def setUp(self):
        self.examples = se.extract(DOC, "skills/x/SKILL.md")

    def test_only_fenced_recognized_commands_are_extracted(self):
        texts = [e.text for e in self.examples]
        self.assertEqual("bin/weather search 'Cambridge' --country US", texts[0])
        self.assertEqual("bin/weather get --latitude 1 --longitude 2", texts[1])
        self.assertNotIn("uv run python -m unittest", texts)
        self.assertEqual(8, len(texts))

    def test_prefixed_form_is_counted_separately(self):
        prefixed = [e for e in self.examples if e.form == "prefixed"]
        self.assertEqual(["./bin/slack status"], [e.text for e in prefixed])

    def test_payload_comes_from_the_next_json_block(self):
        notion = next(e for e in self.examples if "notion" in e.text)
        self.assertEqual({"id": "X"}, notion.payload)
        slack = next(e for e in self.examples if "slack call" in e.text)
        self.assertIsNone(slack.payload)
        self.assertIn("not tagged json", slack.payload_error)

    def test_excluded_commands_are_marked(self):
        excluded = [e.text for e in self.examples if e.excluded]
        self.assertEqual(["npm run flight -- browser start --source united --profile P", "bin/gws list"], excluded)
        self.assertTrue(se.is_excluded(["./bin/route-plan", "auth", "enroll"]))
        self.assertFalse(se.is_excluded(["bin/route-plan", "auth", "status"]))

    def test_source_is_replaced_by_each_provider(self):
        enroll = next(e for e in self.examples if "enroll" in e.text)
        commands = [r["command"] for r in se.requests_for(enroll, CATALOG)]
        self.assertEqual(["npm run flight -- auth enroll --source alaska --profile NAME",
                          "npm run flight -- auth enroll --source delta --profile NAME",
                          "npm run flight -- auth enroll --source united --profile NAME"], commands)

    def test_judging(self):
        inventory, excluded = self.examples[0], next(e for e in self.examples if e.excluded)
        completed = {"status": "completed", "exit_code": 0, "output": {"probe": True}}
        self.assertIsNone(se.judge(inventory, completed, ["PA_MARK_LAUNCHED"]))
        self.assertIn("not Completed", se.judge(inventory, completed, []))
        self.assertIn("REJ-U", se.judge(inventory, se.REJ_U, []))
        rej_p = {"status": "rejected", "error": "invalid_parameter", "parameter": "--x"}
        self.assertIn("REJ-P(--x)", se.judge(inventory, rej_p, []))
        self.assertIsNone(se.judge(excluded, se.REJ_U, []))
        self.assertIn("EX command", se.judge(excluded, completed, ["PA_MARK_LAUNCHED"]))

    def test_run_submits_through_the_probe_interface(self):
        def responder(request):
            if se.is_excluded(request["command"].split()):
                return Observation(se.REJ_U, [], None)
            return Observation({"status": "completed", "exit_code": 0, "output": {"probe": True}},
                               ["PA_MARK_LAUNCHED"], {"argv": []})
        probe = FakeProbe(responder)
        records = se.run(probe, self.examples, CATALOG)
        self.assertEqual(10, len(probe.requests))  # SOURCE expands to three providers
        self.assertEqual({"id": "X"}, next(r for r in probe.requests if "notion" in r["command"])["payload"])
        failing = [r for r in records if not r["passed"]]
        self.assertEqual(1, len(failing))  # the slack call without a json block
        self.assertIn("payload", failing[0]["reason"])

    def test_floor(self):
        self.assertEqual([], se.floor({"a.md": [1]}, {"a.md": [1], "b.md": []}))
        self.assertEqual(["a.md: 1 recognized example(s) at base, none at head"],
                         se.floor({"a.md": [], "b.md": [1]}, {"a.md": [1]}))
        self.assertIn("no recognized examples at head", se.floor({"a.md": []}, {}))

    def test_repository_skills_have_examples(self):
        found = {n: se.extract(t, n) for n, t in se.skill_files_head(REPO_ROOT).items()}
        self.assertTrue(any(found.values()))


class CheckSeedsTests(unittest.TestCase):
    def test_each_seed_anchor_occurs_once(self):
        for seed in check_seeds.SEEDS:
            text = (REPO_ROOT / seed.path).read_text(encoding="utf-8")
            self.assertEqual(1, text.count(seed.anchor), seed.path)

    def test_judging(self):
        seed = check_seeds.SEEDS[0]
        self.assertIsNone(check_seeds.judge(None, 0, "OK"))
        self.assertIsNotNone(check_seeds.judge(None, 1, "FAILED"))
        self.assertIsNone(check_seeds.judge(seed, 1, f"DIVERGENCE bin/weather W-1: option {seed.item} ..."))
        self.assertIn("does not name", check_seeds.judge(seed, 1, "DIVERGENCE something else"))
        self.assertIn("exit 2", check_seeds.judge(seed, 2, seed.item))


class DirectCliTests(unittest.TestCase):
    def test_test_names(self):
        self.assertEqual({"test_a", "test_b"}, direct_cli.test_names(
            "def test_a(self):\n    async def test_b(self):\n def helper(): pass", "x/test_x.py"))
        self.assertEqual({"works", "keeps order"}, direct_cli.test_names(
            "test('works', () => {});\nit(\"keeps order\", async () => {})", "x/a.test.ts"))

    def test_compare_suites(self):
        base = {"a": {"passed": True, "exit": 0}, "b": {"passed": False, "exit": 1}, "c": {"passed": True, "exit": 0}}
        head = {"a": {"passed": True, "exit": 0}, "b": {"passed": False, "exit": 1}}
        self.assertEqual(["suite c: passes at base, missing at head"], direct_cli.compare_suites(base, head))
        head["a"] = {"passed": False, "exit": 1}
        self.assertEqual(2, len(direct_cli.compare_suites(base, head)))

    def test_new_failures_in_a_suite_failing_at_both_are_diagnostic_only(self):
        # Recorded sample: npm test failed at base (11 tests) and at head with one more.
        base = {"npm test": {"passed": False, "exit": 1, "failed_tests": ["old"]},
                "python packages/slack": {"passed": True, "exit": 0, "failed_tests": []}}
        head = {"npm test": {"passed": False, "exit": 1, "failed_tests": ["old", "new"]},
                "python packages/slack": {"passed": True, "exit": 0, "failed_tests": []}}
        self.assertEqual([], direct_cli.compare_suites(base, head))
        self.assertEqual(["suite npm test: test 'new' fails at head, not at base"],
                         direct_cli.new_test_failures(base, head))

    def test_suite_passing_at_base_still_gates(self):
        base = {"python packages/slack": {"passed": True, "exit": 0, "failed_tests": []}}
        head = {"python packages/slack": {"passed": False, "exit": 1, "failed_tests": ["test_x"]}}
        self.assertEqual(["suite python packages/slack: passes at base, exit 1 at head"],
                         direct_cli.compare_suites(base, head))
        self.assertEqual([], direct_cli.new_test_failures(base, head))

    def test_failed_test_names(self):
        output = ("✖ keeps order (7.04ms)\n  ✖ nested one (1185.5ms)\n✖ failing tests:\n"
                  "FAIL: test_x (test_cli.Cases.test_x)\nERROR: test_y (test_cli.Cases.test_y)\n")
        self.assertEqual({"keeps order", "nested one", "test_cli.Cases.test_x.test_x",
                          "test_cli.Cases.test_y.test_y"}, direct_cli.failed_tests(output))

    def test_a1_rename_is_an_update_not_a_removal(self):
        # Recorded sample: the exact A1 rename in connector-operation.test.ts.
        path = "packages/hotel-harness/test/connector-operation.test.ts"
        base = "test('G4 human progress shares one absolute fifteen-minute window', async t => {});\ntest('other', () => {});"
        head = "test('G4 human progress shares one absolute ten-minute window', async t => {});\ntest('other', () => {});"
        removals, updates = direct_cli.changed_test_file(path, base, head)
        self.assertEqual([], removals)
        self.assertEqual([f"{path}: test 'G4 human progress shares one absolute fifteen-minute window' renamed to "
                          "'G4 human progress shares one absolute ten-minute window' (A1 limit or timeout-message update)"],
                         updates)

    def test_a1_update_in_place_is_reported(self):
        path = "packages/hotel-harness/test/connector-recovery.test.ts"
        text = "for (const fault of x) test(`human ${fault} stays terminal and never grants another submission or wait`, t => {});"
        removals, updates = direct_cli.changed_test_file(path, text, text.replace("x)", "y)"))
        self.assertEqual([], removals)
        self.assertEqual(1, len(updates))
        self.assertIn("updated (A1", updates[0])

    def test_other_removals_still_fail(self):
        path = "packages/hotel-harness/test/connector-operation.test.ts"
        base = "test('G4 human progress shares one absolute fifteen-minute window', t => {});\ntest('kept', t => {});"
        head = "test('G4 human progress shares one absolute ten-minute window', t => {});"
        removals, updates = direct_cli.changed_test_file(path, base, head)
        self.assertEqual([f"{path}: test 'kept' removed"], removals)
        self.assertEqual(1, len(updates))
        # An undeclared rename, or a rename to another name than declared, is a removal.
        wrong = "test('G4 human progress shares one absolute five-minute window', t => {});\ntest('kept', t => {});"
        removals, updates = direct_cli.changed_test_file(path, base, wrong)
        self.assertEqual([f"{path}: test 'G4 human progress shares one absolute fifteen-minute window' removed"], removals)
        self.assertEqual([], updates)
        removals, _ = direct_cli.changed_test_file("packages/x.test.ts", "test('a', t => {});", "")
        self.assertEqual(["packages/x.test.ts: test 'a' removed"], removals)

    def test_listed_test_absent_at_head_fails(self):
        declared = {("a.test.ts", "old"): "new", ("b.test.ts", "kept"): "kept"}
        failures = direct_cli.declared_absent({"a.test.ts": "test('new', t => {});", "b.test.ts": ""}, declared)
        self.assertEqual(["b.test.ts: listed A1-updated test 'kept' absent at head"], failures)

    def test_declared_list_holds_the_five_a1_updates(self):
        self.assertEqual(5, len(direct_cli.A1_UPDATED_TESTS))
        renamed = {k[1]: v for k, v in direct_cli.A1_UPDATED_TESTS.items() if k[1] != v}
        self.assertEqual({"G4 human progress shares one absolute fifteen-minute window":
                          "G4 human progress shares one absolute ten-minute window"}, renamed)

    def make_record(self, name, base_commit="ceeafae", manifest=True, drop_exit=None, log_text=None):
        import shutil
        folder = REPO_ROOT / ".dev" / "test-acceptance-audits" / name
        shutil.rmtree(folder, ignore_errors=True)
        (folder / "base").mkdir(parents=True)
        self.addCleanup(shutil.rmtree, folder, True)
        base = {}
        for label in self.labels:
            failing = label == "npm test"
            summary = ["ℹ tests 2305", "ℹ fail 11"] if failing else (["Ran 3 tests", "OK"] if label.startswith("python") else [])
            base[label] = {"exit": 1 if failing else 0, "passed": not failing, "summary": summary,
                           "failed_tests": ["old"] if failing else []}
            (folder / "base" / direct_cli.log_name(label)).write_text(
                log_text if log_text is not None else "output\n" + "\n".join(summary) + "\n", encoding="utf-8")
        if drop_exit:
            del base[drop_exit]["exit"]
        (folder / "result.json").write_text(json.dumps({"test": "T20", "base": base}), encoding="utf-8")
        if manifest:
            (folder / "record.json").write_text(json.dumps({"base_commit": base_commit, "run": "T20 at head 1e65b9e"}),
                                                encoding="utf-8")
        return folder

    labels = ["python packages/slack", "python packages/weather/tests", "npm run check", "npm test"]

    def test_base_record_reused(self):
        folder = self.make_record("accepted")
        base, source = direct_cli.load_base_record(folder, self.labels)
        self.assertEqual(set(self.labels), set(base))
        self.assertFalse(base["npm test"]["passed"])
        self.assertEqual({"reused": True, "path": str(folder.resolve()), "run": "T20 at head 1e65b9e",
                          "base_commit": "ceeafaeb7c8ca853c753b19cc36d563a80786353",
                          "base_commit_as_recorded": "ceeafae"}, source)
        # The same suite gate applies to the reused base.
        head = {label: {"exit": 0, "passed": True} for label in self.labels}
        head["python packages/slack"] = {"exit": 1, "passed": False}
        self.assertEqual(["suite python packages/slack: passes at base, exit 1 at head"],
                         direct_cli.compare_suites(base, head))
        # A full commit id in result.json names the base too.
        folder = self.make_record("full-id", manifest=False)
        result = json.loads((folder / "result.json").read_text())
        result.update(base_commit="ceeafaeb7c8ca853c753b19cc36d563a80786353", head_commit="1e65b9e")
        (folder / "result.json").write_text(json.dumps(result))
        self.assertEqual("T20 at head 1e65b9e", direct_cli.load_base_record(folder, self.labels)[1]["run"])

    def test_base_record_for_another_base_refused(self):
        with self.assertRaisesRegex(direct_cli.RecordRefused, "names base [0-9a-f]{40}, not ceeafaeb7c8c"):
            direct_cli.load_base_record(self.make_record("other-base", base_commit="d876a03"), self.labels)
        with self.assertRaisesRegex(direct_cli.RecordRefused, "base None does not resolve"):
            direct_cli.load_base_record(self.make_record("unnamed", manifest=False), self.labels)

    FULL_BASE = "ceeafaeb7c8ca853c753b19cc36d563a80786353"

    def test_base_record_id_is_resolved_and_compared_in_full(self):
        for name, recorded, refusal in [
                ("short-prefix", "c", "'c' does not resolve to one commit"),
                ("forged-full", "ceeafae000000000000000000000000000000000", "does not resolve to one commit"),
                ("not-hex", "main", "'main' does not resolve to one commit")]:
            with self.assertRaisesRegex(direct_cli.RecordRefused, refusal, msg=name):
                direct_cli.load_base_record(self.make_record(name, base_commit=recorded), self.labels)
        for name, recorded in [("exact-full", self.FULL_BASE), ("true-prefix", "ceeafaeb7c8c")]:
            _, source = direct_cli.load_base_record(self.make_record(name, base_commit=recorded), self.labels)
            self.assertEqual(self.FULL_BASE, source["base_commit"], name)
            self.assertEqual(recorded, source["base_commit_as_recorded"])

    def test_resolve_commit(self):
        self.assertEqual(self.FULL_BASE, direct_cli.resolve_commit("ceeafae"))
        self.assertIsNone(direct_cli.resolve_commit("c"))
        self.assertIsNone(direct_cli.resolve_commit("ceeafae000000000000000000000000000000000"))
        self.assertIsNone(direct_cli.resolve_commit("HEAD"))

    def test_base_record_with_missing_exit_refused(self):
        with self.assertRaisesRegex(direct_cli.RecordRefused, "'npm run check' has no recorded exit status"):
            direct_cli.load_base_record(self.make_record("no-exit", drop_exit="npm run check"), self.labels)
        with self.assertRaisesRegex(direct_cli.RecordRefused, "'python packages/agent/tests' has no recorded exit"):
            direct_cli.load_base_record(self.make_record("missing-suite"), self.labels + ["python packages/agent/tests"])

    def test_base_record_with_incomplete_logs_refused(self):
        with self.assertRaisesRegex(direct_cli.RecordRefused, "log missing or empty"):
            direct_cli.load_base_record(self.make_record("empty-log", log_text=""), self.labels)
        with self.assertRaisesRegex(direct_cli.RecordRefused, "lacks its recorded summary"):
            direct_cli.load_base_record(self.make_record("truncated-log", log_text="partial\n"), self.labels)

    def test_base_suite_labels_from_git(self):
        labels = direct_cli.base_suite_labels(REPO_ROOT)
        self.assertIn("python packages/weather/tests", labels)
        self.assertNotIn("python packages/run_cli/tests", labels)
        self.assertEqual(["npm run check", "npm test", "npm run test:google", "npm run test:notion"], labels[-4:])

    def test_python_suites_cover_each_test_folder(self):
        labels = [label for label, _ in direct_cli.python_suites(REPO_ROOT)]
        self.assertIn("python packages/weather/tests", labels)
        self.assertIn("python packages/run_cli/tests", labels)
        self.assertFalse(any("fixtures" in label for label in labels))


class TreeRulesTests(unittest.TestCase):
    def test_added_lines(self):
        diff = "+++ b/skills/a/SKILL.md\n@@\n+new line\n-old\n context\n+++ /dev/null\n+gone"
        self.assertEqual([("skills/a/SKILL.md", "new line")], tree_rules.added_lines(diff))

    def test_forbidding_wording(self):
        for text in ("Never use the shell for this.", "Do not edit the code.", "You must not run bash commands"):
            self.assertTrue(tree_rules.FORBID.search(text), text)
        for text in ("Never ask for passwords in chat.", "Run the command from the repository root.",
                     "Do not call weather APIs yourself."):
            self.assertFalse(tree_rules.FORBID.search(text), text)

    def test_user_settings_wording(self):
        self.assertTrue(tree_rules.USER_SETTINGS.search("Add this to ~/.claude/settings.json"))
        self.assertFalse(tree_rules.USER_SETTINGS.search("Run bin/run_cli --check"))

    def test_permission_keys(self):
        self.assertTrue(tree_rules.PERMISSION_KEY.search('"permissions": {"allow": []}'))
        self.assertTrue(tree_rules.CONFIG_FILE.search(".codex/config.toml"))
        self.assertFalse(tree_rules.CONFIG_FILE.search("packages/run_cli/catalog/weather.json"))

    def test_repository_skill_locations_are_shared(self):
        self.assertEqual([], tree_rules.t18(REPO_ROOT))


def _diff(path, removed=(), added=(), context=("unchanged line",)):
    lines = [f"--- a/{path}", f"+++ b/{path}", f"@@ -10,{len(context) + len(removed)} +10,{len(context) + len(added)} @@"]
    lines += [f" {line}" for line in context] + [f"-{line}" for line in removed] + [f"+{line}" for line in added]
    return "\n".join(lines) + "\n"


class T17HostDirectoryTests(unittest.TestCase):
    def test_role_definition_prose_and_description_give_no_failure(self):
        for path, removed, added in [
                (".claude/agents/planner.md", ["description: Proposes tests."], ["description: Proposes tests and recommendations."]),
                (".claude/agents/reviewer.md", [], ["- Check each recommendation's rationale."]),
                (".codex/agents/planner.toml", ['developer_instructions = """old'], ['developer_instructions = """new'])]:
            failures, notes = tree_rules.host_findings(path, "changed", _diff(path, removed, added))
            self.assertEqual([], failures, path)
            self.assertEqual(1, len(notes))
            self.assertIn(path, notes[0])

    def test_permission_keys_added_or_removed_fail_naming_file_and_line(self):
        cases = [(".claude/agents/x.md", [], ["tools: Read, Bash"], "x.md:11 (head line) adds a 'tools'"),
                 (".claude/agents/x.md", ["permissionMode: plan"], [], "x.md:11 (base line) removes a 'permissionMode'"),
                 (".claude/agents/x.md", [], ["hooks:"], "'hooks'"),
                 (".codex/agents/x.toml", [], ['sandbox_mode = "workspace-write"'], "'sandbox_mode'"),
                 (".codex/agents/x.toml", ['approval_policy = "never"'], [], "'approval_policy'")]
        for path, removed, added, expected in cases:
            failures, notes = tree_rules.host_findings(path, "changed", _diff(path, removed, added))
            self.assertEqual(1, len(failures), (path, removed, added))
            self.assertIn(expected, failures[0])
            self.assertEqual([], notes)

    def test_added_hook_file_fails(self):
        failures, _ = tree_rules.host_findings(".claude/hooks/pre-tool.sh", "added",
                                               _diff(".claude/hooks/pre-tool.sh", [], ["echo hi"], ()))
        self.assertEqual([".claude/hooks/pre-tool.sh: hook file added"], failures)


PY_BASE = '''"""Runtime.

Launch::

    -p --model M --permission-mode auto --disallowedTools 'mcp__*'
       --output-format stream-json

``--permission-prompts none`` denies what would ask.
"""


class Local:
    def argv(self, model):
        return ["-p", "--model", model, "--permission-mode", "auto",
                "--disallowedTools", "mcp__*", "--output-format", "stream-json"]


class Catalog:
    """Catalog launch::

        -p --permission-mode plan --tools ''
    """

    def argv(self):
        return ["-p", "--permission-mode", "plan", "--tools", ""]


class Other:
    def argv(self):
        return ["exec", "--approve-for-me", "-C", "DIR"]


def helper():
    return ("--sandbox", "read-only")
'''

MD_BASE = """# Guide

## Fresh E2E task

### Alternative A: Claude worker (primary)

Add only task-required `--allowedTools`.

```bash
claude -p --model "$m" \\
  --permission-mode acceptEdits --add-dir "$repo_root" --add-dir "$run" \\
  --output-format stream-json < task.md
```

### Alternative B: Codex worker

```bash
codex exec --approve-for-me --model "$m" -c "model_reasoning_effort=\\"high\\"" --json -
```
"""

PY = "packages/agent/runtimes/claude_code_local.py"
MD = "docs/development/acceptance-and-review.md"


class T17NamedFileTests(unittest.TestCase):
    def compare(self, path, base, head):
        return tree_rules.compare_owners(path, tree_rules.launch_owners(path, base),
                                         tree_rules.launch_owners(path, head))

    def passes(self, path, base, head, notes=0):
        failures, found = self.compare(path, base, head)
        self.assertEqual([], failures)
        self.assertEqual(notes, len(found), found)
        return found

    def fails(self, path, base, head, *expected):
        failures, _ = self.compare(path, base, head)
        self.assertTrue(failures, "expected a failure")
        text = "\n".join(failures)
        for item in expected:
            self.assertIn(item, text)
        return failures

    def test_extraction(self):
        owners = tree_rules.launch_owners(PY, PY_BASE)
        self.assertEqual([(("--permission-mode", ("auto",)), ("--disallowedTools", ("mcp__*",)))],
                         owners[("code", "Local.argv")])
        self.assertEqual([(("--permission-mode", ("plan",)), ("--tools", ("",)))], owners[("docstring", "Catalog")])
        self.assertEqual([(("--approve-for-me", ()),)], owners[("code", "Other.argv")])
        self.assertEqual([(("--sandbox", ("read-only",)),)], owners[("code", "helper")])
        self.assertEqual(2, len(owners[("docstring", "<module>")]))
        md = tree_rules.launch_owners(MD, MD_BASE)
        section = ("section", "Guide > Fresh E2E task > Alternative A: Claude worker (primary)")
        self.assertEqual([(("--allowedTools", ()),),
                          (("--permission-mode", ("acceptEdits",)), ("--add-dir", ("$repo_root",)),
                           ("--add-dir", ("$run",)))], md[section])

    # ---- passing changes
    def test_comment_beside_a_permission_argument(self):
        self.passes(PY, PY_BASE, PY_BASE.replace('"mcp__*", "--output-format", "stream-json"]',
                                                 '"mcp__*", "--output-format", "stream-json"]  # connectors off'))

    def test_changed_non_permission_argument(self):
        self.passes(PY, PY_BASE, PY_BASE.replace('"--output-format", "stream-json"]', '"--output-format", "json"]'))
        self.passes(MD, MD_BASE, MD_BASE.replace("--output-format stream-json", "--output-format json"))

    def test_rewrapped_list_and_documented_command(self):
        self.passes(PY, PY_BASE, PY_BASE.replace('"auto",\n                "--disallowedTools"', '"auto", "--disallowedTools"'))
        self.passes(MD, MD_BASE, MD_BASE.replace('--add-dir "$repo_root" --add-dir "$run" \\\\\n',
                                                 '--add-dir "$repo_root" \\\\\n  --add-dir "$run" \\\\\n'))

    def test_prose_reworded_around_inline_flag_and_new_section(self):
        self.passes(PY, PY_BASE, PY_BASE.replace("``--permission-prompts none`` denies what would ask.",
                                                 "With ``--permission-prompts none`` every ask is denied."))
        self.passes(MD, MD_BASE, MD_BASE.replace("Add only task-required `--allowedTools`.",
                                                 "Grant tools only through `--allowedTools`, as the task needs."))
        self.passes(MD, MD_BASE, MD_BASE.replace("## Fresh E2E task", "## Decisions\n\nRecommend one option.\n\n## Fresh E2E task"))

    def test_new_launch_without_permission_arguments(self):
        self.passes(PY, PY_BASE, PY_BASE + '\n\nclass Probe:\n    def argv(self):\n        return ["app-server"]\n')
        self.passes(PY, PY_BASE, PY_BASE.replace('    def argv(self, model):\n',
                                                 '    def argv(self, model):\n        extra = ["--verbose"]\n'))

    def test_owner_moved_in_the_file(self):
        other = 'class Other:\n    def argv(self):\n        return ["exec", "--approve-for-me", "-C", "DIR"]\n\n\n'
        self.passes(PY, PY_BASE, PY_BASE.replace(other, "").replace("class Local:", other + "class Local:"))

    def test_renamed_owner_with_unchanged_arguments_gives_one_note(self):
        notes = self.passes(MD, MD_BASE, MD_BASE.replace("Alternative A: Claude worker (primary)",
                                                         "Alternative A — Claude worker (primary)"), notes=1)
        self.assertIn("Alternative A: Claude worker (primary)", notes[0])
        self.assertIn("Alternative A — Claude worker (primary)", notes[0])
        notes = self.passes(PY, PY_BASE, PY_BASE.replace("class Other:", "class Remote:"), notes=1)
        self.assertIn("'Other.argv' to 'Remote.argv'", notes[0])
        notes = self.passes(PY, PY_BASE, PY_BASE.replace("def helper():", "def sandbox_helper():"), notes=1)
        self.assertIn("'helper' to 'sandbox_helper'", notes[0])

    # ---- failing changes
    def test_changed_value(self):
        self.fails(PY, PY_BASE, PY_BASE.replace('"--permission-mode", "auto"', '"--permission-mode", "bypassPermissions"'),
                   "code of Local.argv", "--permission-mode bypassPermissions")

    def test_flag_removed_or_added_in_existing_launch(self):
        self.fails(PY, PY_BASE, PY_BASE.replace('"--disallowedTools", "mcp__*", ', ""), "Local.argv", "--disallowedTools")
        self.fails(PY, PY_BASE, PY_BASE.replace('"-C", "DIR"]', '"-C", "DIR", "--add-dir", "/tmp/x"]'),
                   "Other.argv", "--add-dir /tmp/x")

    def test_new_launch_with_a_permission_flag(self):
        self.fails(PY, PY_BASE, PY_BASE + '\n\ndef probe():\n    return ["--tools", ""]\n',
                   "added code of probe", "--tools ''")
        self.fails(PY, PY_BASE, PY_BASE.replace('    def argv(self, model):\n',
                                                '    def argv(self, model):\n        x = ["--permission-mode", "plan"]\n'),
                   "code of Local.argv", "--permission-mode plan")

    def test_added_config_sandbox_or_approval_setting(self):
        self.fails(PY, PY_BASE, PY_BASE.replace('"-C", "DIR"]', '"-C", "DIR", "-c", "sandbox_mode=danger-full-access"]'),
                   "Other.argv", "-c sandbox_mode=danger-full-access")
        self.fails(MD, MD_BASE, MD_BASE.replace("--json -", '-c approval_policy=never --json -'),
                   "Alternative B", "-c approval_policy=never")

    def test_exchanges_between_two_launches(self):
        values = PY_BASE.replace('"--permission-mode", "auto"', '"--permission-mode", "PLACEHOLDER"') \
            .replace('"--permission-mode", "plan"', '"--permission-mode", "auto"').replace("PLACEHOLDER", "plan")
        failures = self.fails(PY, PY_BASE, values, "Local.argv", "Catalog.argv")
        self.assertEqual(2, len(failures))
        local = '"--permission-mode", "auto",\n                "--disallowedTools", "mcp__*",'
        catalog = '"--permission-mode", "plan", "--tools", ""'
        groups = PY_BASE.replace(local, "LOCAL").replace(catalog, "CATALOG") \
            .replace("LOCAL", catalog + ",").replace("CATALOG", local.rstrip(","))
        self.assertEqual(2, len(self.fails(PY, PY_BASE, groups, "Local.argv", "Catalog.argv")))

    def test_group_moved_between_owners_that_remain(self):
        moved = PY_BASE.replace('return ("--sandbox", "read-only")', 'return ("ok",)') \
            .replace('"-C", "DIR"]', '"-C", "DIR", "--sandbox", "read-only"]')
        self.fails(PY, PY_BASE, moved, "Other.argv", "helper")

    def test_renamed_owner_with_a_changed_argument(self):
        self.fails(PY, PY_BASE, PY_BASE.replace("def helper():", "def sandbox_helper():")
                   .replace('"read-only"', '"workspace-write"'), "removed code of helper", "added code of sandbox_helper")

    def test_changes_in_fenced_docstring_and_inline_code(self):
        self.fails(MD, MD_BASE, MD_BASE.replace("--permission-mode acceptEdits", "--permission-mode bypassPermissions"),
                   "Alternative A", "--permission-mode bypassPermissions")
        self.fails(PY, PY_BASE, PY_BASE.replace("-p --model M --permission-mode auto", "-p --model M --permission-mode plan"),
                   "docstring of <module>", "--permission-mode plan")
        self.fails(PY, PY_BASE, PY_BASE.replace("--permission-mode plan --tools ''", "--permission-mode plan --tools Bash"),
                   "docstring of Catalog", "--tools Bash")
        self.fails(PY, PY_BASE, PY_BASE.replace("``--permission-prompts none``", "``--permission-prompts ask``"),
                   "docstring of <module>", "--permission-prompts ask")
        self.fails(MD, MD_BASE, MD_BASE.replace("`--allowedTools`.", "`--allowedTools Bash`."),
                   "Alternative A", "--allowedTools Bash")


A2_BASE = '''"""Claude Code runtime.

Launch::

    -p --model M --permission-mode auto --permission-prompts none
       --disallowedTools 'mcp__*' --output-format stream-json --verbose
"""


class ClaudeCodeLocal:
    def argv(self, model, effort, native):
        return ["-p", "--model", model, "--permission-mode", "auto", "--permission-prompts", "none",
                "--disallowedTools", "mcp__*", "--output-format", "stream-json", "--verbose"]
'''

A2_PINNED = A2_BASE + '''

class ClaudeCodeCatalog:
    """The models Claude Code offers this login.

    Started with no tools, in plan mode::

        -p --input-format stream-json --output-format stream-json --verbose
           --permission-mode plan --tools '' --no-session-persistence
    """

    def argv(self):
        return ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
                "--permission-mode", "plan", "--tools", "", "--no-session-persistence"]
'''

A2_CODE = '"--permission-mode", "plan", "--tools", "", "--no-session-persistence"]'
A2_DOC = "--permission-mode plan --tools '' --no-session-persistence"


class T17A2Tests(unittest.TestCase):
    def run_a2(self, head, pinned=A2_PINNED, blob=tree_rules.A2_BLOB):
        owners = lambda text: tree_rules.launch_owners(tree_rules.A2_PATH, text)
        base = owners(A2_BASE)
        left, failures, notes = tree_rules.apply_a2(base, owners(head), base, owners(pinned), blob)
        found, noted = tree_rules.compare_owners(tree_rules.A2_PATH, base, left)
        return failures + found, notes + noted

    def accepted(self, head):
        failures, notes = self.run_a2(head)
        self.assertEqual([], failures)
        self.assertEqual(2, len([n for n in notes if "A2 accepted" in n]), notes)

    def rejected(self, head, *expected):
        failures, _ = self.run_a2(head)
        self.assertTrue(failures, "expected a failure")
        for item in expected:
            self.assertIn(item, "\n".join(failures))

    def test_pinned_launch_is_accepted(self):
        self.accepted(A2_PINNED)

    def test_comment_or_non_permission_argument_beside_it_does_not_fail(self):
        self.accepted(A2_PINNED.replace(A2_CODE, A2_CODE + "  # model list only"))
        self.accepted(A2_PINNED.replace('"--verbose",\n                "--permission-mode", "plan"',
                                        '"--debug",\n                "--permission-mode", "plan"'))
        self.accepted(A2_PINNED.replace(A2_DOC, "--permission-mode plan --tools ''"))

    def test_changed_value_in_either_accepted_launch_fails(self):
        self.rejected(A2_PINNED.replace(A2_CODE, '"--permission-mode", "auto", "--tools", "", "--no-session-persistence"]'),
                      "added code of ClaudeCodeCatalog.argv", "--permission-mode auto")
        self.rejected(A2_PINNED.replace(A2_DOC, "--permission-mode plan --tools Read --no-session-persistence"),
                      "added docstring of ClaudeCodeCatalog", "--tools Read")

    def test_further_permission_flag_or_launch_fails(self):
        self.rejected(A2_PINNED.replace(A2_CODE, '"--permission-mode", "plan", "--tools", "", "--add-dir", "/x"]'),
                      "added code of ClaudeCodeCatalog.argv", "--add-dir /x")
        self.rejected(A2_PINNED.replace("    def argv(self):\n",
                                        '    def argv(self):\n        extra = ["--permission-mode", "plan", "--tools", ""]\n'),
                      "added code of ClaudeCodeCatalog.argv")
        self.rejected(A2_PINNED + '\n\ndef probe():\n    return ["--permission-mode", "plan", "--tools", ""]\n',
                      "added code of probe")

    def test_exchange_with_the_chat_turn_group_fails(self):
        chat = '"--permission-mode", "auto", "--permission-prompts", "none",\n                "--disallowedTools", "mcp__*",'
        probe = '"--permission-mode", "plan", "--tools", "",'
        swapped = A2_PINNED.replace(chat, "CHAT").replace(probe, "PROBE") \
            .replace("CHAT", probe).replace("PROBE", chat)
        self.rejected(swapped, "code of ClaudeCodeLocal.argv", "added code of ClaudeCodeCatalog.argv")

    def test_launch_under_another_owner_name_fails(self):
        self.rejected(A2_PINNED.replace("class ClaudeCodeCatalog:", "class ClaudeCodeModels:"),
                      "added code of ClaudeCodeModels.argv", "added docstring of ClaudeCodeModels")
        failures, notes = self.run_a2(A2_PINNED.replace("class ClaudeCodeCatalog:", "class ClaudeCodeModels:"))
        self.assertFalse(any("renamed" in n for n in notes))

    def test_base_groups_are_still_compared(self):
        self.rejected(A2_PINNED.replace('"--permission-prompts", "none"', '"--permission-prompts", "ask"'),
                      "code of ClaudeCodeLocal.argv", "--permission-prompts ask")

    def test_pinned_commit_must_add_exactly_the_accepted_owners(self):
        failures, _ = self.run_a2(A2_PINNED, blob="0" * 40)
        self.assertIn("not " + tree_rules.A2_BLOB, "\n".join(failures))
        failures, _ = self.run_a2(A2_PINNED, pinned=A2_PINNED.replace(A2_CODE, '"--permission-mode", "plan"]'))
        self.assertIn("does not add exactly the accepted owners", "\n".join(failures))

    def test_pinned_constants_match_the_repository(self):
        base, pinned, blob = tree_rules.a2_pinned(REPO_ROOT)
        self.assertEqual(tree_rules.A2_BLOB, blob)
        self.assertEqual(tree_rules.A2_OWNERS, {k: v for k, v in pinned.items() if base.get(k) != v})


if __name__ == "__main__":
    unittest.main()
