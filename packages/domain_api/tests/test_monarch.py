"""The ``monarch`` definition: dates travel as data, bad requests are refused before any step, every
failure has its line, and a trace never holds a figure. Every value is made up."""
import json
import unittest

import packages.domain_api.tests  # noqa: F401  gives the traces a test home, also under ``discover -s``
from packages.agent.runtimes.codex_local import SCHEMA_MAX_BYTES
from packages.domain_api import definition, dispatch, errors, generate, results, trace
from packages.domain_api.validate import Request, check_examples, validate
from packages.monarch.lookups import LOOKUPS
from packages.monarch.test_lookups import RunsGet, SENTENCE, answered

MONARCH = definition.load(definition.DEFAULT_DIRECTORY / "monarch.json", require_bound=True)
PERIOD = {"start_date": "2001-02-01", "end_date": "2001-02-28"}
CODES = {"NOT_CONNECTED", "LOGIN_REQUIRED", "CREDENTIAL_ERROR", "KEYCHAIN_ERROR", "REFUSED", "REQUEST_NOT_ACCEPTED",
         "UNEXPECTED_ANSWER", "TIMEOUT", "CONNECTION_ERROR", "UNAVAILABLE", "BUSY"}


def check(**arguments):
    return validate("monarch", arguments, {"monarch": MONARCH})


class MonarchDefinitionTest(unittest.TestCase):
    def test_every_operation_only_reads_and_its_examples_validate(self):
        self.assertEqual([], check_examples(MONARCH))
        self.assertEqual({"read"}, {operation.effect for operation in MONARCH.operations.values()})

    def test_the_fields_are_payload_and_never_command_words(self):
        request = check(operation="cash_flow", **PERIOD)
        self.assertIsInstance(request, Request, request)
        command = MONARCH.command(request.operation, request.arguments)
        self.assertEqual((("bin/monarch", "get", "cash_flow"), PERIOD), (tuple(command.words), command.payload))

    def test_bad_requests_are_refused_naming_the_field(self):
        for field, arguments in [("end_date", {**PERIOD, "end_date": "2001-02-30"}),
                                 ("end_date", {**PERIOD, "start_date": "2001-03-01"}),
                                 ("account", {**PERIOD, "account": "x"}),
                                 ("end_date", {"start_date": "2001-02-01"})]:
            with self.subTest(arguments=arguments):
                self.assertEqual(results.invalid_parameter(field), check(operation="cash_flow", **arguments))

    def test_fields_outside_their_limits_are_refused(self):
        ids = [str(number) for number in range(51)]
        good = [{"operation": "transactions", **PERIOD, "merchant_ids": ids[:20], "category_ids": ids[:50], "tag_ids": ids[:20], "limit": 100},
                {"operation": "transactions", "start_date": "2001-02-01", "end_date": "2001-02-01"},
                {"operation": "budget", "month": "2001-12"}, {"operation": "merchants", "search": "x" * 100}, {"operation": "tags"}]
        for arguments in good:
            self.assertIsInstance(check(**arguments), Request, arguments)
        for operation, field, value in [
                ("transactions", "merchant_ids", ids[:21]), ("transactions", "category_ids", ids), ("transactions", "tag_ids", ids[:21]),
                ("transactions", "tag_ids", []), ("transactions", "tag_ids", ["1", "1"]), ("transactions", "merchant_ids", ["x" * 65]),
                ("transactions", "limit", 0), ("transactions", "limit", 101), ("transactions", "offset", -1),
                ("transactions", "search", "x"), ("recurring", "start_date", "2001-02-01"), ("recurring", "due_to", "2001-02-30"),
                ("budget", "month", "2001-13"), ("budget", "month", "2001-02-01"),
                ("merchants", "search", ""), ("merchants", "search", "x" * 101), ("categories", "search", "x")]:
            with self.subTest(operation=operation, field=field, value=value):
                refusal = check(operation=operation, **{**(PERIOD if operation == "transactions" else {}), field: value})
                self.assertEqual("invalid_parameter", refusal["error"])
                self.assertTrue(refusal["parameter"].startswith(field), refusal)
        self.assertEqual(results.invalid_parameter("month"), check(operation="budget"))
        # Monarch refuses a list of transactions without both dates (seen 2026-12-31).
        for missing, given in (("start_date", "end_date"), ("end_date", "start_date")):
            self.assertEqual(results.invalid_parameter(missing), check(operation="transactions", **{given: PERIOD[given]}))
        self.assertEqual(results.invalid_parameter("due_to"), check(operation="recurring", due_from="2001-02-02", due_to="2001-02-01"))

    def test_the_offered_operations_are_the_ones_the_command_answers(self):
        self.assertEqual(set(LOOKUPS), set(MONARCH.operations))

    def test_the_model_sees_the_whole_description_and_every_field(self):
        tool, = generate.tools_document({"monarch": MONARCH})["tools"]
        self.assertLessEqual(len(tool["description"]), generate.DESCRIPTION_LIMIT)
        self.assertLess(len(json.dumps(tool["input_schema"]).encode()), SCHEMA_MAX_BYTES)


class MonarchFailureTest(RunsGet, unittest.TestCase):
    def shaped(self, status, exit_code, output, stderr):
        """The model's result and the filed trace."""
        call_id = trace.call_id_for()
        result = dispatch._shape(check(operation="cash_flow", **PERIOD), {
            "status": status, "exit_code": exit_code, "output": output, "stderr": stderr}, call_id)
        record = trace.lookup(call_id)
        self.assertIsNotNone(record, "no trace was stored, so nothing was checked")
        return result, record

    def test_every_code_gives_its_line_and_another_code_none(self):
        self.assertEqual(CODES, set(MONARCH.errors))
        for code in CODES:
            result, _ = self.shaped("completed", 1, {"status": "error", "code": code, "message": "The child's own text."}, "")
            self.assertEqual({"status": "error", "error": code, "message": MONARCH.errors[code]}, result)
        result, _ = self.shaped("completed", 1, {"status": "error", "code": "INTERNAL_ERROR", "message": "x"}, "")
        self.assertEqual({"status": "error", "error": errors.UNKNOWN_CODE, "message": errors.UNKNOWN_MESSAGE}, result)

    def test_monarchs_sentence_reaches_neither_the_model_nor_the_trace(self):
        exit_code, printed = self.asked(answered(SENTENCE))
        result, record = self.shaped("completed", exit_code, json.loads(printed), "")
        self.assertEqual({"status": "error", "error": "REQUEST_NOT_ACCEPTED",
                          "message": "Monarch did not accept this request. Stop and tell the person. Do not retry."}, result)
        self.assertNotIn("Quibblefort", json.dumps([result, record]))

    def test_nothing_a_failed_or_stopped_call_printed_is_returned_or_traced(self):
        answer = {"total": 1, "transactions": [{"merchant": "MADE_UP_MERCHANT: Quibblefort", "amount": -73519.37}]}
        whole = json.dumps(answer)
        unknown = {"status": "error", "error": errors.UNKNOWN_CODE, "message": errors.UNKNOWN_MESSAGE}
        timeout = {"status": "error", "error": "TIMEOUT", "message": MONARCH.errors["TIMEOUT"]}
        for status, output, stderr, expected in [
                ("completed", whole[:-9], "", unknown),
                ("completed", whole[:-9].replace("MADE_UP_MERCHANT", "TIMEOUT"), "", unknown),  # a name, not the error
                ("completed", answer, whole, unknown),
                ("completed", "Error code: MADE_UP_MERCHANT", '{"error": "MADE_UP_MERCHANT"}', unknown),
                ("completed", {"status": "error", "code": "MADE_UP_MERCHANT"}, "", unknown),
                ("completed", {"status": "error", "code": "TIMEOUT", **answer}, whole, timeout),
                ("cancelled", whole[:-9], whole, errors.stopped_summary()),
                ("cancelled", answer, "", errors.stopped_summary())]:
            with self.subTest(status=status, output=output, stderr=stderr):
                result, record = self.shaped(status, 1, output, stderr)
                self.assertEqual(expected, result)
                self.assertEqual(("TIMEOUT" if expected is timeout else None, 1, ["end_date", "start_date"]),
                                 tuple(record["trace"][key] for key in ("code", "exit_code", "fields")))
                self.assertNotRegex(json.dumps(record), r"MADE_UP|Quibblefort|73519|2001-02")

    def test_a_successful_answer_is_returned_whole(self):
        page = {"total": 2, "shown": 1, "next_offset": 1, "more": "x", "transactions": [{"merchant": "MADE_UP_MERCHANT: Quibblefort"}]}
        request = check(operation="transactions", **PERIOD)
        self.assertEqual({"status": "ok", "data": page}, dispatch._shape(
            request, {"status": "completed", "exit_code": 0, "output": page, "stderr": ""}, trace.call_id_for()))


if __name__ == "__main__":
    unittest.main()
