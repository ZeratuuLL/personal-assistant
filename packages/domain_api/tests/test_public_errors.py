"""Public error projection keeps backend detection and task data intact."""
import dataclasses
import json

from packages.domain_api import definition, errors, trace
from .test_dispatch import DispatchCase, NOTE, SENTENCE, UNKNOWN

BACKEND = "KEYCHAIN_FIXTURE_FAILURE"
PUBLIC = "credential_access_error"
OPERATOR = "macOS Keychain fixture diagnostic at /Users/synthetic/private-trace"


class PublicErrorsTest(DispatchCase):
    def setUp(self):
        super().setUp()
        loaded = self.definitions["probe"]
        self.definitions["probe"] = dataclasses.replace(
            loaded, errors={**loaded.errors, BACKEND: "Saved credential access failed."},
            public_error_codes={BACKEND: PUBLIC}, uncertain_errors=loaded.uncertain_errors | {BACKEND},
            error_details={**loaded.error_details, BACKEND: {"LOCKED": "Saved credentials are locked."}})

    def test_projection_preserves_detection_detail_uncertainty_and_private_evidence(self):
        stderr = f"{BACKEND}: {OPERATOR}\nError detail: LOCKED\n"
        result = self.failed(json.dumps({"code": BACKEND, "message": OPERATOR, "facts": [1, 2]}),
                             stderr=stderr, operation="write")
        self.assertEqual(result, {"status": "error", "error": PUBLIC, "detail": "LOCKED",
                                  "message": "Saved credentials are locked.", "partial": {"facts": [1, 2]},
                                  "uncertain": True, "note": NOTE})
        recorded = trace.lookup("host-call-1")
        self.assertEqual(recorded["call_id"], "host-call-1")
        self.assertEqual(recorded["trace"]["code"], BACKEND)
        self.assertIn(OPERATOR, recorded["trace"]["stderr"])
        loaded = self.definitions["probe"]
        self.assertEqual(errors.detect_code(loaded, {"code": BACKEND}, ""), BACKEND)
        self.assertEqual(errors.detect_detail(loaded, BACKEND, stderr), "LOCKED")
        self.assertEqual(loaded.uncertain_errors, {"WRITE_OUTCOME_UNKNOWN", BACKEND})
        self.assertEqual(errors.error_summary(BACKEND, loaded)["error"], PUBLIC)

    def test_nested_errors_project_on_success_and_failure_without_rewriting_task_content(self):
        content = {"text": OPERATOR, "code": BACKEND, "message": "User-authored content."}
        document = {"content": content, "sections": [
            {"parts": [{"hotel": "Synthetic Hotel"}], "failure": {
                "code": BACKEND, "message": OPERATOR, "step": "private-step", "choices": ["A", "B"]}}]}
        for exit_code in (0, 1):
            result = self.failed(json.dumps(document), code=exit_code, call_id=f"nested-{exit_code}")
            data = result["data"] if exit_code == 0 else result["partial"]
            self.assertEqual(data, {"content": content, "sections": [{"parts": [{"hotel": "Synthetic Hotel"}],
                "failure": {"code": PUBLIC, "message": "Saved credential access failed.", "choices": ["A", "B"]}}]})
            if exit_code:
                self.assertEqual(result["error"], PUBLIC)
                self.assertEqual(trace.lookup("nested-1")["trace"]["code"], BACKEND)

    def test_no_alias_timeout_cancellation_and_unknown_keep_existing_behavior(self):
        loaded = self.definitions["probe"]
        self.assertEqual(errors.error_summary("INVALID_INPUT", loaded)["error"], "INVALID_INPUT")
        changed = dataclasses.replace(loaded, public_error_codes={"LOGIN_TIMEOUT": "ignored", "TOOL_CRASHED": "ignored"})
        for code, expected in (("LOGIN_TIMEOUT", {"status": "error", "error": "LOGIN_TIMEOUT", "message": SENTENCE}),
                               ("TOOL_CRASHED", UNKNOWN), ("NOT_CLASSIFIED", UNKNOWN)):
            self.assertEqual(errors.error_summary(code, changed), expected)
        self.assertEqual(errors.stopped_summary()["error"], "cancelled")
        nested = errors.curated_failures({"sections": [{"failure": {"code": "LOGIN_TIMEOUT"}},
                                                       {"failure": {"code": "TOOL_CRASHED"}}]}, changed)
        self.assertEqual([section["failure"]["code"] for section in nested["sections"]],
                         ["LOGIN_TIMEOUT", "unknown_error"])

    def test_all_maintained_public_summaries_and_codes_exclude_machine_details(self):
        definitions = definition.load_all()
        forbidden = ("keychain", "macos", "chrome", "browser", "extension", "device", "checkout",
                     "environment", "client libraries", "file permissions", "/users/")
        for name in ("hotel", "flight", "gmail", "calendar", "map", "notion", "slack"):
            loaded = definitions[name]
            for code in loaded.errors:
                for detail in (None, *loaded.error_details.get(code, {})):
                    public = json.dumps(errors.error_summary(code, loaded, detail=detail)).lower()
                    for word in forbidden:
                        self.assertNotIn(word, public, (name, code, detail))
        self.assertEqual(definitions["calendar"].public_error_codes, definitions["gmail"].public_error_codes)
        expected = {("hotel", "HOTEL_BROWSER_CONNECTION_REQUIRED"): "hotel_connection_required",
                    ("hotel", "KEYCHAIN_ACCESSOR_UPDATE_REQUIRED"): "credential_access_update_required",
                    ("flight", "BROWSER_CONNECTION_REQUIRED"): "flight_connection_required",
                    ("map", "keychain_error"): "credential_access_error",
                    ("calendar", "KEYCHAIN_TIMEOUT"): "credential_access_timeout"}
        for (name, backend), public in expected.items():
            loaded = definitions[name]
            self.assertEqual(errors.detect_code(loaded, {"code": backend}, ""), backend)
            self.assertEqual(errors.error_summary(backend, loaded)["error"], public)
