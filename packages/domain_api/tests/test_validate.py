"""The definition format, the validator and the two rejection shapes, against the sample definition."""
import ast
import copy
import json
import shutil
import unittest
from pathlib import Path

from packages.domain_api import definition, results
from packages.domain_api.validate import Request, check_examples, validate

TESTS_DIR = Path(__file__).resolve().parent
PACKAGE_DIR = TESTS_DIR.parent
FIXTURES = TESTS_DIR / "fixtures" / "definitions"
SCRATCH = PACKAGE_DIR.parents[1] / ".dev" / "domain-api-tests"

UNSUPPORTED = {"status": "rejected", "error": "unsupported_operation",
               "message": "This operation is not supported. Check the skill instructions for a supported operation."}
SECRET = "do-not-echo-7391"


def invalid(name):
    message = "Invalid parameter." if name is None else f"Invalid parameter: {name}."
    return {"status": "rejected", "error": "invalid_parameter", "parameter": name, "message": message}


def search(**changes):
    request = {"operation": "search", "query": "Downtown Miami",
               "accounts": [{"source": "alpha", "profile": "home"}],
               "check_in": "2027-03-10", "check_out": "2027-03-13"}
    request.update(changes)
    return {key: value for key, value in request.items() if value is not None}


class SampleCase(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.definitions = definition.load_all(FIXTURES)
        cls.sample = cls.definitions["sample"]

    def check(self, tool, arguments):
        return validate(tool, arguments, self.definitions)

    def assert_invalid(self, arguments, name):
        result = self.check("sample", arguments)
        self.assertEqual(result, invalid(name))
        self.assertNotIn(SECRET, results.dumps(result))


class RejectionShapeTest(SampleCase):
    def test_unknown_tool_is_unsupported(self):
        for tool in ("nope", "Sample", "", "sample ", None, 5, ["sample"], "run_cli"):
            with self.subTest(tool=tool):
                self.assertEqual(self.check(tool, search()), UNSUPPORTED)

    def test_unknown_operation_is_unsupported(self):
        for arguments in ({"operation": "delete_everything"}, {"operation": 5}, {"operation": None},
                          {"operation": ["search"]}, {}, {"query": "x"}, {"view": "search"},
                          None, "search", [], 7):
            with self.subTest(arguments=arguments):
                self.assertEqual(self.check("sample", arguments), UNSUPPORTED)

    def test_unknown_operation_wins_over_a_bad_field(self):
        for arguments in ({"operation": "nope", "adults": "two"},
                          {"operation": "nope", "command": "echo x"},
                          {"adults": "two", "bogus": 1},
                          search(operation="login", check_out="2027-03-01")):
            with self.subTest(arguments=arguments):
                self.assertEqual(self.check("sample", arguments), UNSUPPORTED)
        self.assertEqual(self.check("nope", {"operation": "search", "adults": "two"}), UNSUPPORTED)

    def test_unknown_field_is_named(self):
        self.assert_invalid(search(command=SECRET), "command")
        self.assert_invalid(search(note_id="n1"), "note_id")  # declared for the tool, not for this operation
        self.assert_invalid({"operation": "points", "accounts": [{"source": "beta", "profile": "p"}],
                             "check_in": "2027-03-10"}, "check_in")

    def test_unknown_field_with_an_unsafe_name_is_not_echoed(self):
        for name in (f"x; {SECRET}", "a b", "", "9lives", "x" * 41, "naïve"):
            with self.subTest(name=name):
                self.assert_invalid(search(**{name: 1}), None)

    def test_missing_required_field_is_named(self):
        self.assert_invalid(search(check_in=None), "check_in")
        self.assert_invalid({"operation": "create_note"}, "title")

    def test_wrong_type_is_named_and_the_value_is_never_echoed(self):
        cases = [
            (search(adults=SECRET), "adults"),
            (search(adults=True), "adults"),
            (search(adults=2.5), "adults"),
            (search(adults=0), "adults"),
            (search(adults=9), "adults"),
            (search(query=["Miami", SECRET]), "query"),
            (search(query=""), "query"),
            (search(units=SECRET), "units"),
            (search(fresh="true"), "fresh"),
            (search(modes="drive"), "modes"),
            (search(modes=["drive", SECRET]), "modes"),
            (search(modes=["drive", "drive"]), "modes"),
            (search(query=None, place_id=f"bad id {SECRET}"), "place_id"),
            (search(check_in=SECRET), "check_in"),
            (search(check_in="2027-02-30"), "check_in"),
            (search(check_in="2027-03-10T10:00:00Z"), "check_in"),
            (search(accounts=[]), "accounts"),
            (search(accounts=SECRET), "accounts"),
            ({"operation": "create_note", "title": "t", "starts_at": "2027-03-10"}, "starts_at"),
        ]
        for arguments, name in cases:
            with self.subTest(name=name, arguments=arguments):
                self.assert_invalid(arguments, name)

    def test_nested_faults_are_named_by_their_declared_path(self):
        self.assert_invalid(search(accounts=[{"source": SECRET, "profile": "p"}]), "accounts.source")
        self.assert_invalid(search(accounts=[{"source": "alpha"}]), "accounts.profile")
        self.assert_invalid(search(accounts=[{"source": "alpha", "profile": "p", SECRET: 1}]), "accounts")
        self.assert_invalid(search(modes=["drive"], origin={"label": SECRET}), "origin.address")
        self.assert_invalid(search(modes=["drive"], origin={"address": 5}), "origin.address")

    def test_serialized_rejections_are_exact(self):
        self.assertEqual(results.dumps(self.check("nope", {})), json.dumps(UNSUPPORTED, separators=(",", ":")))
        self.assertEqual(results.dumps(self.check("sample", search(adults="2"))),
                         '{"status":"rejected","error":"invalid_parameter","parameter":"adults",'
                         '"message":"Invalid parameter: adults."}')
        self.assertEqual(results.dumps(results.invalid_parameter()),
                         '{"status":"rejected","error":"invalid_parameter","parameter":null,'
                         '"message":"Invalid parameter."}')
        self.assertTrue(results.is_rejection(UNSUPPORTED))
        self.assertFalse(results.is_rejection(self.check("sample", search())))


class CompositionRuleTest(SampleCase):
    def test_conflicting_pair_is_rejected(self):
        self.assert_invalid(search(place_id="p1"), "place_id")  # query and place_id together
        self.assert_invalid(search(query=None), "query")  # neither

    def test_check_out_must_come_after_check_in(self):
        self.assert_invalid(search(check_in="2027-03-10", check_out="2027-03-09"), "check_out")
        self.assert_invalid(search(check_in="2027-03-10", check_out="2027-03-10"), "check_out")

    def test_before_with_date_times_and_allow_equal(self):
        note = {"operation": "create_note", "title": "t", "starts_at": "2027-03-10T18:00:00Z"}
        self.assertIsInstance(self.check("sample", {**note, "ends_at": "2027-03-10T18:00:00+00:00"}), Request)
        self.assertIsInstance(self.check("sample", {**note, "ends_at": "2027-03-10T12:30:00-06:00"}), Request)
        self.assert_invalid({**note, "ends_at": "2027-03-10T19:00:00+02:00"}, "ends_at")
        # a zoned and an unzoned time cannot be ordered here; the tool decides
        self.assertIsInstance(self.check("sample", {**note, "ends_at": "2027-03-10T01:00:00"}), Request)

    def test_requires_required_if_and_forbidden_if(self):
        self.assert_invalid(search(rail_only=True), "modes")
        self.assert_invalid(search(modes=["drive"]), "origin")
        self.assert_invalid(search(modes=["drive"], origin={"address": "a"}, rail_only=True), "rail_only")
        self.assertIsInstance(
            self.check("sample", search(modes=["drive", "transit"], origin={"address": "a"}, rail_only=True)), Request)
        self.assert_invalid({"operation": "create_note", "title": "t", "ends_at": "2027-03-10T18:00:00Z"}, "starts_at")

    def test_allowed_values_under_a_condition(self):
        self.assertIsInstance(self.check("sample", search(adults=4)), Request)
        self.assertIsInstance(self.check("sample", search(adults=2, payment="points")), Request)
        self.assert_invalid(search(adults=4, payment="points"), "adults")

    def test_unique_by_and_at_least_one_of(self):
        same = [{"source": "alpha", "profile": "a"}, {"source": "alpha", "profile": "b"}]
        self.assert_invalid(search(accounts=same), "accounts")
        self.assert_invalid({"operation": "points", "accounts": same}, "accounts")
        self.assert_invalid({"operation": "update_note", "note_id": "n1"}, "title")
        self.assertIsInstance(self.check("sample", {"operation": "update_note", "note_id": "n1", "title": "t"}), Request)

    def test_type_fault_is_reported_before_a_rule_fault(self):
        self.assert_invalid(search(place_id="p1", adults="two"), "adults")
        self.assert_invalid(search(place_id="p1", bogus=1), "bogus")


class ValidRequestTest(SampleCase):
    def test_valid_request_carries_operation_effect_and_defaults(self):
        request = self.check("sample", search(adults=3))
        self.assertIsInstance(request, Request)
        self.assertEqual((request.tool, request.operation, request.effect), ("sample", "search", "read"))
        self.assertEqual(request.arguments, {
            "query": "Downtown Miami", "accounts": [{"source": "alpha", "profile": "home"}],
            "check_in": "2027-03-10", "check_out": "2027-03-13",
            "adults": 3, "units": "metric", "payment": "cash", "fresh": False})
        self.assertNotIn("operation", request.arguments)

    def test_effect_belongs_to_the_operation(self):
        note = {"operation": "create_note", "title": "t"}
        self.assertEqual(self.check("sample", note).effect, "write")
        for field in ("effect", "intent", "authorized", "preview"):
            self.assert_invalid({**note, field: "read"}, field)
        self.assertEqual({name: operation.effect for name, operation in self.sample.operations.items()},
                         {"search": "read", "points": "read", "create_note": "write", "update_note": "write"})

    def test_validation_does_not_change_the_request(self):
        arguments = search()
        before = copy.deepcopy(arguments)
        self.check("sample", arguments)
        self.assertEqual(arguments, before)

    def test_examples_validate(self):
        self.assertEqual(check_examples(self.sample), [])


class OpenMapTest(SampleCase):
    def note(self, properties):
        return {"operation": "create_note", "title": "t", "properties": properties}

    def test_open_keys_are_task_data(self):
        properties = {"Status": "Draft", "Due date": "soon", "operation": "delete", "tool": "x; rm", "名前": "値"}
        request = self.check("sample", self.note(properties))
        self.assertIsInstance(request, Request)
        self.assertEqual((request.operation, request.effect), ("create_note", "write"))
        self.assertEqual(request.arguments["properties"], properties)

    def test_only_structure_is_checked_and_keys_are_never_echoed(self):
        self.assert_invalid(self.note([["Status", "Draft"]]), "properties")
        self.assert_invalid(self.note(SECRET), "properties")
        self.assert_invalid(self.note({SECRET: 5}), "properties")
        self.assert_invalid(self.note({"": "x"}), "properties")
        self.assert_invalid(self.note({f"k{index}": "v" for index in range(21)}), "properties")

    def test_an_open_map_is_open_only_where_declared(self):
        self.assert_invalid({"operation": "create_note", "title": "t", "Status": "Draft"}, "Status")
        self.assert_invalid(search(origin={"address": "a", "Status": "Draft"}), "origin")


class CommandMappingTest(SampleCase):
    def command(self, arguments):
        request = self.check("sample", arguments)
        self.assertIsInstance(request, Request)
        return self.sample.command(request.operation, request.arguments)

    def test_fixed_words_from_a_validated_request(self):
        command = self.command(search(
            query="Miami; $(touch x) 'q'", adults=1, units="imperial", payment="points", fresh=True,
            accounts=[{"source": "alpha", "profile": "home"}, {"source": "beta", "profile": "work"}],
            modes=["drive", "transit"], rail_only=True, origin={"address": "400 Broad St", "label": "x"}))
        self.assertEqual(command.words, (
            "npm", "run", "sample", "--", "search",
            "--source", "alpha", "--profile", "home", "--source", "beta", "--profile", "work",
            "--destination", "Miami; $(touch x) 'q'",
            "--check-in", "2027-03-10", "--check-out", "2027-03-13", "--adults", "1", "--units", "mi",
            "--pay", "points", "--mode", "drive,transit", "--rail-only", "--from", "400 Broad St", "--json"))
        self.assertIsNone(command.payload)

    def test_absent_fields_defaults_and_conditions(self):
        command = self.command(search(query=None, place_id="p-1"))
        self.assertEqual(command.words, (
            "npm", "run", "sample", "--", "search", "--source", "alpha", "--profile", "home",
            "--place-id", "p-1", "--check-in", "2027-03-10", "--check-out", "2027-03-13",
            "--adults", "2", "--units", "km", "--cached", "--json"))

    def test_payload_template_drops_absent_values(self):
        command = self.command({"operation": "create_note", "title": "Packing", "properties": {"Status": "Draft"},
                                "starts_at": "2027-03-10T18:00:00Z"})
        self.assertEqual(command.words, ("bin/sample-notes", "call", "create-note", "--arguments-file", "-"))
        self.assertEqual(command.payload, {"pages": [{"title": "Packing", "properties": {"Status": "Draft"}}],
                                           "when": {"start": "2027-03-10T18:00:00Z"}})
        command = self.command({"operation": "update_note", "note_id": "n1", "title": "New"})
        self.assertEqual(command.words, ("bin/sample-notes", "call", "update-note", "n1", "--arguments-file", "-"))
        self.assertEqual(command.payload, {"title": "New"})


class DefinitionFormatTest(SampleCase):
    def load_changed(self, change):
        document = json.loads((FIXTURES / "sample.json").read_text(encoding="utf-8"))
        change(document)
        folder = SCRATCH / self.id().rsplit(".", 1)[-1]
        shutil.rmtree(folder, ignore_errors=True)
        folder.mkdir(parents=True)
        self.addCleanup(shutil.rmtree, folder, True)
        (folder / "sample.json").write_text(json.dumps(document), encoding="utf-8")
        return definition.load(folder / "sample.json")

    def test_sample_carries_every_part_of_the_format(self):
        self.assertEqual(self.sample.selector, "operation")
        self.assertEqual(set(self.sample.errors), {"INVALID_INPUT", "LOGIN_TIMEOUT", "PROFILE_NOT_FOUND"})
        self.assertEqual(self.sample.readiness[0]["streams"], ["stdout", "stderr"])
        self.assertEqual(self.sample.defaults("search"), {"adults": 2, "units": "metric", "payment": "cash", "fresh": False})
        kinds = {rule["kind"] for operation in self.sample.operations.values() for rule in operation.rules}
        self.assertEqual(kinds, {"exactly_one_of", "at_least_one_of", "requires", "required_if", "forbidden_if",
                                 "allowed_values", "before", "unique_by"})

    def test_unchanged_copy_loads(self):
        self.assertEqual(self.load_changed(lambda document: None).tool, "sample")

    def rates_definition(self):
        def change(document):
            document["fields"]["rooms"] = {
                "type": "array", "description": "Rooms a search returned.", "minItems": 1,
                "items": {"type": "object", "properties": {"hotel": {"type": "string"}, "room": {"type": "string"}},
                          "required": ["hotel", "room"]}}
            document["fields"]["stay"] = {
                "type": "object", "description": "The stay a search returned, passed back as it came.",
                "properties": {"checkIn": {"type": "string", "format": "date"},
                               "checkOut": {"type": "string", "format": "date"},
                               "adults": {"type": "integer"}},
                "required": ["checkIn", "checkOut"]}
            document["operations"]["rates"] = {
                "description": "Rates of selected rooms.", "effect": "read",
                "fields": ["rooms", "stay"], "required": ["rooms", "stay"],
                "command": {"launcher": ["npm", "run", "sample", "--"], "args": [
                    "rooms", {"option": "--rooms", "field": "rooms", "json": True},
                    {"option": "--check-in", "field": "stay.checkIn"},
                    {"option": "--query", "field": "stay", "json": True},
                    {"field": "rooms", "json": True, "when": {"field": "stay.adults", "equals": 9}}]}}
        return self.load_changed(change)

    def test_json_part_writes_the_whole_value_as_one_word(self):
        changed = self.rates_definition()
        rooms = [{"hotel": "Hôtel A", "room": "1 King, \"Bay\" view"}, {"hotel": "B", "room": "Two Queens"}]
        stay = {"checkIn": "2027-03-10", "checkOut": "2027-03-13"}
        request = validate("sample", {"operation": "rates", "rooms": rooms, "stay": stay}, {"sample": changed})
        self.assertIsInstance(request, Request)
        words = changed.command("rates", request.arguments).words
        self.assertEqual(words[:5], ("npm", "run", "sample", "--", "rooms"))
        self.assertEqual(words[5:], ("--rooms", json.dumps(rooms, ensure_ascii=False, separators=(",", ":")),
                                     "--check-in", "2027-03-10", "--query", '{"checkIn":"2027-03-10","checkOut":"2027-03-13"}'))
        self.assertEqual(json.loads(words[6]), rooms)
        self.assertIn("Hôtel A", words[6])

    def test_nested_properties_may_keep_the_utility_spelling(self):
        changed = self.rates_definition()
        rooms = [{"hotel": "A", "room": "King"}]

        def check(stay):
            return validate("sample", {"operation": "rates", "rooms": rooms, "stay": stay}, {"sample": changed})

        self.assertEqual(check({"checkIn": "2027-03-10"}), invalid("stay.checkOut"))
        self.assertEqual(check({"checkIn": SECRET, "checkOut": "2027-03-13"}), invalid("stay.checkIn"))
        self.assertEqual(check({"checkIn": "2027-03-10", "checkOut": "2027-03-13", "check_in": "x"}), invalid("stay"))
        with self.assertRaises(definition.DefinitionError):  # top-level names stay lower-case
            self.load_changed(lambda document: document["fields"].update(
                checkIn={"type": "string", "description": "x"}))

    def test_malformed_definitions_are_refused(self):
        def set_path(*path, value):
            def change(document):
                node = document
                for key in path[:-1]:
                    node = node[key]
                node[path[-1]] = value
            return change

        changes = {
            "unknown top-level key": set_path("shell", value="sh -c"),
            "effect outside read and write": set_path("operations", "search", "effect", value="admin"),
            "operation without a command": lambda d: d["operations"]["points"].pop("command"),
            "operation field not declared": set_path("operations", "points", "fields", value=["accounts", "ghost"]),
            "required field not accepted": set_path("operations", "points", "required", value=["query"]),
            "required field with a default": set_path("operations", "search", "required", value=["adults"]),
            "rule naming a foreign field": set_path("operations", "points", "rules",
                                                    value=[{"kind": "conflicts", "fields": ["accounts", "query"]}]),
            "unknown rule kind": set_path("operations", "points", "rules", value=[{"kind": "maybe", "fields": ["a", "b"]}]),
            "command reading a foreign field": set_path("operations", "points", "command", "args",
                                                        value=[{"option": "--q", "field": "query"}]),
            "payload reading a foreign field": set_path("operations", "update_note", "command", "payload",
                                                        value={"x": {"$field": "starts_at"}}),
            "selector declared as a field": set_path("fields", "operation", value={"type": "string", "description": "x"}),
            "field without a description": lambda d: d["fields"]["query"].pop("description"),
            "field with an unknown keyword": set_path("fields", "query", "$ref", value="#/x"),
            "open map with properties": set_path("fields", "properties", "properties", value={"a": {"type": "string"}}),
            "default that does not fit": set_path("fields", "adults", "default", value="two"),
            "array without items": lambda d: d["fields"]["modes"].pop("items"),
            "readiness on an unknown stream": set_path("readiness", 0, "streams", value=["tty"]),
            "error line that is not text": set_path("errors", "INVALID_INPUT", value=5),
            "error entry without a line": set_path("errors", "INVALID_INPUT", value={"uncertain": True}),
            "error entry with an empty line": set_path("errors", "INVALID_INPUT", value={"line": ""}),
            "error entry with an unknown key": set_path("errors", "INVALID_INPUT", value={"line": "x", "retry": True}),
            "error entry whose mark is not a boolean": set_path("errors", "INVALID_INPUT",
                                                                value={"line": "x", "uncertain": "yes"}),
        }
        for label, change in changes.items():
            with self.subTest(label):
                with self.assertRaises(definition.DefinitionError):
                    self.load_changed(change)

    def test_an_error_entry_may_be_text_or_an_object_with_a_line(self):
        self.assertEqual(self.sample.uncertain_errors, frozenset())  # plain text entries mark nothing

        def change(document):
            document["errors"]["OUTCOME_UNKNOWN"] = {"line": "The result could not be confirmed.", "uncertain": True}
            document["errors"]["NETWORK_ERROR"] = {"line": "The service could not be reached."}

        changed = self.load_changed(change)
        self.assertEqual(changed.errors["OUTCOME_UNKNOWN"], "The result could not be confirmed.")
        self.assertEqual(changed.errors["NETWORK_ERROR"], "The service could not be reached.")
        self.assertEqual(changed.errors["INVALID_INPUT"], self.sample.errors["INVALID_INPUT"])
        self.assertTrue(all(isinstance(line, str) for line in changed.errors.values()))
        self.assertEqual(changed.uncertain_errors, frozenset({"OUTCOME_UNKNOWN"}))

    def test_two_files_for_one_tool_are_refused(self):
        folder = SCRATCH / "duplicate-tool"
        shutil.rmtree(folder, ignore_errors=True)
        folder.mkdir(parents=True)
        self.addCleanup(shutil.rmtree, folder, True)
        for name in ("a.json", "b.json"):
            shutil.copy(FIXTURES / "sample.json", folder / name)
        with self.assertRaises(definition.DefinitionError):
            definition.load_all(folder)


class InvocationBoundTest(SampleCase):
    load_changed = DefinitionFormatTest.load_changed

    def test_every_sample_operation_declares_its_bound(self):
        strict = definition.load_all(FIXTURES, require_bound=True)["sample"]
        self.assertEqual({name: operation.max_invocation_seconds for name, operation in strict.operations.items()},
                         {"search": 1500, "points": 900, "create_note": 120, "update_note": 120})
        self.assertEqual(definition.missing_bounds({"sample": strict}), [])

    def test_call_limit_must_strictly_exceed_every_bound(self):
        self.assertEqual(definition.check_call_limit(1501, self.definitions), 1500)
        self.assertEqual(definition.check_call_limit(7200, self.definitions), 1500)
        self.assertEqual(definition.check_call_limit(1500.5, self.definitions), 1500)
        for limit in (1500, 1499, 900, 120, 1):  # equality fails as well
            with self.subTest(limit=limit):
                with self.assertRaises(definition.CallLimitError) as caught:
                    definition.check_call_limit(limit, self.definitions)
                self.assertIn("sample.search (1500 s)", str(caught.exception))
        with self.assertRaises(definition.CallLimitError) as caught:
            definition.check_call_limit(900, self.definitions)
        self.assertIn("sample.points (900 s)", str(caught.exception))
        self.assertNotIn("create_note", str(caught.exception))

    def test_a_limit_that_is_not_a_positive_number_fails(self):
        for limit in (0, -5, None, "7200", True, float("nan")):
            with self.subTest(limit=limit):
                with self.assertRaises(definition.CallLimitError):
                    definition.check_call_limit(limit, self.definitions)

    def test_an_operation_without_a_bound(self):
        def drop(document):
            del document["operations"]["points"]["max_invocation_seconds"]

        loose = self.load_changed(drop)  # still loads while tool files are being completed
        self.assertIsNone(loose.operations["points"].max_invocation_seconds)
        self.assertEqual(definition.missing_bounds({"sample": loose}), ["sample.points"])
        with self.assertRaises(definition.CallLimitError) as caught:  # but no limit can be confirmed
            definition.check_call_limit(10**9, {"sample": loose})
        self.assertIn("sample.points", str(caught.exception))
        with self.assertRaises(definition.DefinitionError) as caught:
            definition.load(loose.path, require_bound=True)
        self.assertIn("sample.points", str(caught.exception))
        with self.assertRaises(definition.DefinitionError):
            definition.load_all(loose.path.parent, require_bound=True)

    def test_a_bound_is_a_positive_whole_number(self):
        for value in (0, -1, 1.5, "600", None, True):
            with self.subTest(value=value):
                with self.assertRaises(definition.DefinitionError):
                    self.load_changed(lambda document: document["operations"]["points"].update(
                        max_invocation_seconds=value))


class ImportTest(unittest.TestCase):
    ALLOWED = {"copy", "datetime", "json", "re", "dataclasses", "pathlib", "jsonschema"}

    def test_validator_modules_import_nothing_that_starts_a_process_or_reads_a_credential(self):
        for name in ("__init__.py", "definition.py", "validate.py", "results.py"):
            tree = ast.parse((PACKAGE_DIR / name).read_text(encoding="utf-8"))
            for node in ast.walk(tree):
                if isinstance(node, ast.Import):
                    modules = [alias.name.split(".")[0] for alias in node.names]
                elif isinstance(node, ast.ImportFrom):
                    # a relative import stays inside these four modules
                    modules = [] if node.level else [node.module.split(".")[0]]
                    if node.level:
                        self.assertIn(node.module or "", ("", "definition", "results"), name)
                        for alias in node.names:
                            if not node.module:
                                self.assertIn(alias.name, ("definition", "results"), name)
                else:
                    continue
                for module in modules:
                    self.assertIn(module, self.ALLOWED, f"{name} imports {module}")
            source = (PACKAGE_DIR / name).read_text(encoding="utf-8")
            for word in ("__import__", "importlib", "os.system", "exec(", "eval("):
                self.assertNotIn(word, source, name)


if __name__ == "__main__":
    unittest.main()
