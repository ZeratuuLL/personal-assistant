"""Diagnostic reads: allowed by provenance only, through the launcher's declared markers."""
import time

from packages.run_cli import results, store

from .fixtures.exec.support import ExecTestCase

REJ_DIAGNOSTIC = results.invalid_parameter("diagnostic")
JSON_TEXT = '{"code": "INVALID_INPUT", "detail": ["é", 1]}\n'
LOG_TEXT = "Check uv\nprobe line 2\n"
NPM = ("npm", "run", "fixture-npm", "--")


class DiagnosticTest(ExecTestCase):
    def setUp(self):
        super().setUp()
        self.json_path = self.scratch / "diag with space.json"
        self.json_path.write_text(JSON_TEXT, encoding="utf-8")
        self.log_path = self.scratch / "setup.log"
        self.log_path.write_text(LOG_TEXT, encoding="utf-8")

    def emit(self, stdout="", stderr="", launcher=("bin/fixture-tool",)):
        result = self.backend.handle_words([*launcher, "emit", "--stdout", stdout, "--stderr", stderr, "--exit", "1"])
        self.assertEqual((result["status"], result["exit_code"]), ("completed", 1))

    def read(self, path):
        return self.backend.handle({"diagnostic": str(path)})

    def test_json_file_printed_after_a_marker_is_returned_as_json(self):
        self.emit(stderr=f"INVALID_INPUT: bad name\nDiagnostic: {self.json_path}\n")
        self.assertEqual(self.read(self.json_path), {"status": "completed", "exit_code": 0,
                                                     "output": {"code": "INVALID_INPUT", "detail": ["é", 1]}})

    def test_text_file_is_returned_unchanged(self):
        self.emit(stdout=f"Debug log: {self.log_path}\n")
        self.assertEqual(self.read(self.log_path), {"status": "completed", "exit_code": 0, "output": LOG_TEXT})

    def test_marker_inside_a_line_and_on_each_declared_stream(self):
        self.emit(stderr=f"ERROR: message Debug log: {self.json_path}\r\n")
        self.emit(stdout=f"done\nnote Debug log: {self.log_path}")
        self.assertEqual(self.read(self.json_path)["exit_code"], 0)
        self.assertEqual(self.read(self.log_path)["output"], LOG_TEXT)

    def test_npm_launcher_and_its_alias_share_the_markers(self):
        self.emit(stderr=f"Logs saved at {self.json_path}\n", launcher=NPM)
        self.assertEqual(self.read(self.json_path)["exit_code"], 0)
        before = set(store.list_jobs())
        self.backend.handle({"command": "npm run fixture-npm:alt"})
        (job,) = set(store.list_jobs()) - before
        meta = store.read_meta(job)
        self.assertEqual(meta["launcher"], {"kind": "npm", "name": "fixture-npm:alt"})
        self.assertEqual(meta["markers"], [{"marker": "Logs saved at ", "streams": ["stderr"]}])

    def test_path_no_job_printed_is_rejected(self):
        self.emit(stdout="nothing here\n")
        for path in ("/etc/hosts", str(self.json_path), "", "relative.json"):
            with self.subTest(path=path):
                self.assertEqual(self.read(path), REJ_DIAGNOSTIC)
        for path in (None, 5, ["/etc/hosts"], {"path": "/etc/hosts"}):
            with self.subTest(path=path):
                self.assertEqual(self.backend.handle({"diagnostic": path}), REJ_DIAGNOSTIC)
        self.assertEqual(results.dumps(REJ_DIAGNOSTIC),
                         '{"status":"rejected","error":"invalid_parameter","parameter":"diagnostic",'
                         '"message":"Invalid parameter: diagnostic."}')

    def test_path_printed_without_a_declared_marker_is_rejected(self):
        self.emit(stdout=f"{self.json_path}\nSaved: {self.json_path}\ndiagnostic: {self.json_path}\n",
                  stderr=f"Logs saved at {self.json_path}\n")  # the other launcher's marker
        self.assertEqual(self.read(self.json_path), REJ_DIAGNOSTIC)

    def test_path_printed_on_an_undeclared_stream_is_rejected(self):
        self.emit(stdout=f"Diagnostic: {self.json_path}\n")
        self.emit(stdout=f"Logs saved at {self.log_path}\n", launcher=NPM)
        self.assertEqual(self.read(self.json_path), REJ_DIAGNOSTIC)
        self.assertEqual(self.read(self.log_path), REJ_DIAGNOSTIC)

    def test_the_path_is_the_whole_rest_of_the_line(self):
        self.emit(stderr=f"Diagnostic: {self.json_path} (see above)\n")
        self.assertEqual(self.read(self.json_path), REJ_DIAGNOSTIC)
        self.assertEqual(self.read(self.scratch), REJ_DIAGNOSTIC)

    def test_printed_path_that_cannot_be_read_any_more(self):
        self.emit(stderr=f"Diagnostic: {self.json_path}\n")
        self.json_path.unlink()
        self.assertEqual(self.read(self.json_path),
                         {"status": "completed", "exit_code": 1, "output": "",
                          "stderr": "run_cli: the diagnostic file could not be read."})

    def test_provenance_ends_when_the_job_is_pruned(self):
        self.emit(stderr=f"Diagnostic: {self.json_path}\n")
        store.prune(now=time.time() + store.RETENTION_SECONDS + 60)
        self.assertEqual(self.read(self.json_path), REJ_DIAGNOSTIC)

    def test_path_printed_while_another_job_is_still_running_can_be_read(self):
        backend = self.make_backend(wait_limit=0.3)
        self.assertEqual(backend.handle({"command": "bin/fixture-tool slow --seconds 30"})["status"], "running")
        self.emit(stdout=f"Debug log: {self.log_path}\n")
        self.assertEqual(self.read(self.log_path)["output"], LOG_TEXT)

    def test_a_diagnostic_read_starts_nothing(self):
        self.read("/etc/hosts")
        self.assertEqual(self.launches(), [])
        self.assertEqual(store.list_jobs(), [])
