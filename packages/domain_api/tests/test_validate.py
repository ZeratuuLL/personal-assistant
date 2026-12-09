"""Compact/legacy definitions, rejection behavior and command parity without provider I/O."""
import ast
import copy
import json
import shutil
import unittest
from pathlib import Path

from packages.domain_api import definition, results
from packages.domain_api.validate import Request, check_examples, validate

PACKAGE_DIR = Path(__file__).resolve().parents[1]
FIXTURE = Path(__file__).parent / "fixtures" / "definitions" / "sample.json"
SCRATCH = PACKAGE_DIR.parents[1] / ".dev" / "domain-api-tests"
SECRET = "do-not-echo-7391"


def search(**changes):
    request = {"operation": "search", "query": "Downtown Miami",
               "accounts": [{"source": "alpha", "profile": "home"}],
               "check_in": "2027-03-10", "check_out": "2027-03-13", **changes}
    return {key: value for key, value in request.items() if value is not None}


class ValidationTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.sample = definition.load(FIXTURE, require_bound=True)

    def check(self, arguments, tool="sample", loaded=None):
        return validate(tool, arguments, {"sample": loaded or self.sample})

    def changed(self, change):
        document = json.loads(FIXTURE.read_text())
        change(document)
        folder = SCRATCH / self.id().rsplit(".", 1)[-1]
        folder.mkdir(parents=True, exist_ok=True)
        self.addCleanup(shutil.rmtree, folder, True)
        path = folder / "sample.json"
        path.write_text(json.dumps(document))
        return definition.load(path)

    def test_rejections_and_precedence(self):
        unsupported = {"status": "rejected", "error": "unsupported_operation",
                       "message": "This operation is not supported. Check the skill instructions for a supported operation."}
        for tool in ("nope", None, ["sample"]):
            self.assertEqual(self.check(search(), tool), unsupported)
        for request in (None, [], {}, {"operation": 5}, search(operation="nope", adults="two")):
            self.assertEqual(self.check(request), unsupported)
        for request, field in ((search(command=SECRET), "command"), (search(check_in=None), "check_in"),
                               (search(adults=SECRET), "adults"), (search(adults=True), "adults"),
                               (search(check_in="2027-02-30"), "check_in"),
                               (search(accounts=[{"source": "alpha"}]), "accounts.profile"),
                               (search(**{SECRET + ";": 1}), None)):
            with self.subTest(request=request):
                result = self.check(request)
                self.assertEqual(result, results.invalid_parameter(field))
                self.assertNotIn(SECRET, results.dumps(result))
        self.assertEqual(results.dumps(results.invalid_parameter("adults")),
                         '{"status":"rejected","error":"invalid_parameter","parameter":"adults",'
                         '"message":"Invalid parameter: adults."}')
        self.assertEqual(self.check(search(place_id="p", adults="two")), results.invalid_parameter("adults"))

    def test_all_nine_rule_kinds(self):
        duplicate = [{"source": "alpha", "profile": "a"}, {"source": "alpha", "profile": "b"}]
        cases = {
            "exactly_one_of": (search(place_id="p"), "place_id"),
            "before": (search(check_out="2027-03-09"), "check_out"),  # E1
            "unique_by": (search(accounts=duplicate), "accounts"),
            "requires": (search(rail_only=True), "modes"),
            "required_if": (search(modes=["drive"]), "origin"),
            "forbidden_if": (search(modes=["drive"], origin={"address": "a"}, rail_only=True), "rail_only"),
            "allowed_values": (search(adults=4, payment="points"), "adults"),
            "at_least_one_of": ({"operation": "update_note", "note_id": "n1"}, "title"),
            "conflicts": ({"operation": "create_note", "title": "t", "note_id": "n1"}, "note_id"),
        }
        self.assertEqual(set(cases), set(definition.RULE_KINDS))
        for kind, (request, field) in cases.items():
            with self.subTest(kind=kind):
                self.assertEqual(self.check(request), results.invalid_parameter(field))
        for request in (search(), search(adults=4), search(payment="points", adults=2),
                        search(modes=["transit"], origin={"address": "a"}, rail_only=True)):
            self.assertIsInstance(self.check(request), Request)
        self.assertEqual(self.check(search(query=None)), results.invalid_parameter("query"))
        self.assertEqual(self.check(search(check_out="2027-03-10")), results.invalid_parameter("check_out"))

    def test_date_times_defaults_and_open_maps(self):
        note = {"operation": "create_note", "title": "t", "starts_at": "2027-03-10T18:00:00Z"}
        for end in ("2027-03-10T18:00:00+00:00", "2027-03-10T01:00:00"):
            self.assertIsInstance(self.check({**note, "ends_at": end}), Request)
        self.assertEqual(self.check({**note, "ends_at": "2027-03-10T19:00:00+02:00"}),
                         results.invalid_parameter("ends_at"))
        for properties in ({SECRET: 5}, {"": "x"}, [], {str(i): "v" for i in range(21)}):
            self.assertEqual(self.check({**note, "properties": properties}), results.invalid_parameter("properties"))
        properties = {"Status": "Draft", "operation": "delete", "名前": "値"}
        self.assertIsInstance(self.check({**note, "properties": properties}), Request)
        request = search()
        before = copy.deepcopy(request)
        validated = self.check(request)
        self.assertEqual(request, before)
        self.assertEqual((validated.tool, validated.operation, validated.effect), ("sample", "search", "read"))
        self.assertEqual(validated.arguments, {**self.sample.defaults("search"),
                                             **{k: v for k, v in request.items() if k != "operation"}})
        self.assertEqual(self.check({**note, "effect": "read"}), results.invalid_parameter("effect"))

    def test_fixed_command_words_and_payload(self):
        request = self.check(search(query="Miami; $(touch x) 'q'", fresh=True, adults=1, units="imperial",
                                    payment="points", modes=["drive", "transit"], rail_only=True,
                                    origin={"address": "400 Broad St"}))
        command = self.sample.command(request.operation, request.arguments)
        self.assertEqual(command.words, (
            "npm", "run", "sample", "--", "search", "--source", "alpha", "--profile", "home",
            "--destination", "Miami; $(touch x) 'q'", "--check-in", "2027-03-10", "--check-out", "2027-03-13",
            "--adults", "1", "--units", "mi", "--pay", "points", "--mode", "drive,transit",
            "--rail-only", "--from", "400 Broad St", "--json"))
        self.assertIsNone(command.payload)
        command = self.sample.command("create_note", {"title": "Packing", "starts_at": "2027-03-10T18:00:00Z"})
        self.assertEqual(command.words, ("npm", "run", "sample", "--", "call", "create-note", "--arguments-file", "-"))
        self.assertEqual(command.payload, {"pages": [{"title": "Packing"}], "when": {"start": "2027-03-10T18:00:00Z"}})
        request = self.check(search(query=None, place_id="p"))
        self.assertIn("--cached", self.sample.command(request.operation, request.arguments).words)

    def test_notion_call_template_and_mapping_exceptions(self):
        def change(d):
            d.update(launcher=["bin/notion"], payload=True, command=[
                "call", "$words", "--intent", "$effect", "--source", "notion",
                {"option": "--profile", "field": "profile"}, "--arguments-file", "-", "--json"])
            d["fields"]["profile"] = {"type": "string", "description": "Saved profile."}
            d["fields"]["query"]["key"] = "page_url"
            d["operations"] = {"search": {"description": "Search.", "effect": "read", "words": ["notion-search"],
                                           "fields": ["profile", "query"], "required": ["profile"]}}
        loaded = self.changed(change)
        command = loaded.command("search", {"profile": "home", "query": "page"})
        self.assertEqual(command.words, ("bin/notion", "call", "notion-search", "--intent", "read", "--source",
                                         "notion", "--profile", "home", "--arguments-file", "-", "--json"))
        self.assertEqual(command.payload, {"page_url": "page"})
        self.assertEqual(loaded.command("search", {"profile": "home"}).payload, {})

        def non_call(d):
            change(d)
            d["operations"]["status"] = {"description": "Check.", "effect": "read", "fields": ["profile"],
                                          "command": ["auth", "check", "$fields"], "payload": False}
        loaded = self.changed(non_call)
        self.assertIsNone(loaded.command("status", {"profile": "home"}).payload)

        def exceptions(d):
            d["fields"]["enabled"] = {"type": "boolean", "description": "An explicit boolean option."}
            d["operations"]["points"].update(fields=["accounts", "query", "fresh", "enabled"], parts={
                "accounts": {"option": "--accounts", "field": "accounts", "json": True},
                "query": {"field": "query", "json": True}, "fresh": None})
        loaded = self.changed(exceptions)
        command = loaded.command("points", {"accounts": [{"source": "alpha", "profile": "home"}],
                                             "query": "text", "enabled": False})
        self.assertEqual(command.words[-5:], ("--accounts", '[{"source":"alpha","profile":"home"}]',
                                              '"text"', "--enabled", "false"))

    def test_legacy_form_expands_to_same_commands(self):
        def legacy(d):
            for key in ("launcher", "command", "max_invocation_seconds"):
                d.pop(key)
            for name, op in d["operations"].items():
                expanded = self.sample.operations[name]
                for key in ("words", "command", "payload"):
                    op.pop(key, None)
                op.update(command=expanded.command, rules=list(expanded.rules), max_invocation_seconds=1500)
        loaded = self.changed(legacy)
        self.assertEqual(check_examples(loaded), [])
        for name, operation in self.sample.operations.items():
            for example in operation.examples:
                request = self.check(example)
                self.assertEqual(loaded.command(name, request.arguments), self.sample.command(name, request.arguments))

    def test_every_operation_has_valid_examples_and_all_49_rules_remain(self):
        definitions = definition.load_all()
        rules = [rule for tool in definitions.values() for op in tool.operations.values() for rule in op.rules]
        self.assertEqual(len(rules), 49)
        self.assertEqual({rule["kind"] for op in self.sample.operations.values() for rule in op.rules},
                         set(definition.RULE_KINDS))
        for tool in [self.sample, *definitions.values()]:
            self.assertEqual(check_examples(tool), [], tool.tool)
            for operation in tool.operations.values():
                self.assertTrue(operation.examples, f"{tool.tool}.{operation.name}")

    def test_malformed_definitions(self):
        def set_path(*path, value):
            def change(d):
                for key in path[:-1]:
                    d = d[key]
                d[path[-1]] = value
            return change
        changes = [
            set_path("shell", value="sh -c"), set_path("operations", "search", "effect", value="admin"),
            lambda d: d.pop("launcher"),
            set_path("operations", "points", "fields", value=["ghost"]),
            set_path("operations", "points", "required", value=["query"]),
            set_path("operations", "search", "required", value=["adults"]),
            set_path("operations", "points", "command", value=[{"field": "query"}]),
            set_path("fields", "operation", value={"type": "string", "description": "x"}),
            set_path("fields", "adults", "default", value="two"),
            set_path("fields", "properties", "properties", value={"a": {"type": "string"}}),
            lambda d: d["fields"]["modes"].pop("items"),
            set_path("errors", "INVALID_INPUT", value={"uncertain": True}),
            set_path("readiness", 0, "streams", value=["tty"]),
        ]
        for rule in ({"requires": []}, {"before": ["query"]}, {"unique_by": "accounts"},
                     {"conflicts": ["accounts", "query"]}, {"kind": "maybe"},
                     {"required_if": "accounts", "when": {}}, {"conflicts": ["accounts", "accounts"]},
                     {"before": ["query", "place_id"], "conflicts": ["query", "place_id"]}):
            changes.append(set_path("operations", "points", "rules", value=[rule]))
        for index, change in enumerate(changes):
            with self.subTest(case=index), self.assertRaises(definition.DefinitionError):
                self.changed(change)

    def test_shared_errors_keep_details_uncertainty_and_local_overrides(self):
        loaded = self.changed(lambda d: d["errors"].update(
            INVALID_INPUT={"line": "Shared line.", "public_code": "shared_invalid"},
            OUTCOME_UNKNOWN={"line": "Unconfirmed.", "uncertain": True, "public_code": "outcome_uncertain",
                             "details": {"LOST": "Lost reply."}}))
        shared = loaded.path.with_name("shared.json")
        loaded.path.rename(shared)
        document = json.loads(FIXTURE.read_text())
        document.update(errors_from="shared", errors={"INVALID_INPUT": "Local line."})
        loaded.path.write_text(json.dumps(document))
        loaded = definition.load(loaded.path)
        self.assertEqual(loaded.errors["INVALID_INPUT"], "Local line.")
        self.assertEqual(loaded.uncertain_errors, frozenset({"OUTCOME_UNKNOWN"}))
        self.assertEqual(loaded.error_details["OUTCOME_UNKNOWN"], {"LOST": "Lost reply."})
        self.assertEqual(loaded.public_error_codes, {"OUTCOME_UNKNOWN": "outcome_uncertain"})
        shared.write_text(json.dumps(document))
        with self.assertRaises(definition.DefinitionError):
            definition.load(loaded.path)

    def test_public_error_codes_are_nonempty_identifiers_and_optional(self):
        self.assertEqual(self.sample.public_error_codes, {})
        for alias in ("", None, 3, [], "../private", "has space", "code\n", "code\r\n", "code;run", "1code"):
            with self.subTest(alias=alias), self.assertRaises(definition.DefinitionError):
                self.changed(lambda d: d["errors"].update(INVALID_INPUT={"line": "Invalid.", "public_code": alias}))
        for alias in ("public_error", "ERROR_2", "E"):
            loaded = self.changed(lambda d: d["errors"].update(INVALID_INPUT={"line": "Invalid.", "public_code": alias}))
            self.assertEqual(loaded.public_error_codes, {"INVALID_INPUT": alias})

    def test_tool_bounds_and_strict_host_limit(self):
        definitions = definition.load_all(require_bound=True)
        self.assertEqual(self.sample.max_invocation_seconds, 1500)
        self.assertTrue(all(op.max_invocation_seconds == 1500 for op in self.sample.operations.values()))
        self.assertEqual(definition.check_call_limit(64800, definitions), 60300)
        for tool in definitions.values():
            self.assertGreater(64800, tool.max_invocation_seconds)
            with self.assertRaises(definition.CallLimitError):
                definition.check_call_limit(tool.max_invocation_seconds, {tool.tool: tool})
        for limit in (0, -1, None, "64800", True, float("nan")):
            with self.assertRaises(definition.CallLimitError):
                definition.check_call_limit(limit, definitions)
        for bound in (0, -1, 1.5, "600", None, True):
            with self.assertRaises(definition.DefinitionError):
                self.changed(lambda d: d.update(max_invocation_seconds=bound))
        with self.assertRaises(definition.DefinitionError):
            self.changed(lambda d: d["operations"]["points"].update(max_invocation_seconds=1501))
        loose = self.changed(lambda d: d.pop("max_invocation_seconds"))
        self.assertIsNone(loose.max_invocation_seconds)
        self.assertEqual(definition.missing_bounds({"sample": loose}),
                         [f"sample.{name}" for name in loose.operations])
        with self.assertRaises(definition.DefinitionError):
            definition.load(loose.path, require_bound=True)
        with self.assertRaises(definition.CallLimitError):
            definition.check_call_limit(64800, {"sample": loose})

    def test_validation_imports_no_provider_or_credential_io(self):
        allowed = {"copy", "datetime", "json", "re", "dataclasses", "pathlib", "jsonschema"}
        for name in ("__init__.py", "definition.py", "validate.py", "results.py"):
            source = (PACKAGE_DIR / name).read_text()
            for node in ast.walk(ast.parse(source)):
                if isinstance(node, ast.Import):
                    self.assertTrue({alias.name.split(".")[0] for alias in node.names} <= allowed)
                elif isinstance(node, ast.ImportFrom):
                    self.assertIn(node.module or "", ("", "definition", "results") if node.level else allowed)
                    if node.level and not node.module:
                        self.assertTrue({alias.name for alias in node.names} <= {"definition", "results"})
            for word in ("__import__", "importlib", "os.system", "exec(", "eval("):
                self.assertNotIn(word, source)


if __name__ == "__main__":
    unittest.main()
