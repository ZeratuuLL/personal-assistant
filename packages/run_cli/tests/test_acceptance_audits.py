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


if __name__ == "__main__":
    unittest.main()
