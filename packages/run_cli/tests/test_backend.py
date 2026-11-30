"""The backend callable against fixture launchers: starting, payloads, results, npm."""
import json
import os
import subprocess
import sys
import time

from packages.run_cli import backend, results, store
from packages.run_cli.backend import command_argv
from packages.run_cli.classify import classify

from . import REPO_ROOT
from .fixtures.exec.support import EXEC_DIR, FIXTURE_REPO, ExecTestCase

REJ_U = results.unsupported_command()
PAYLOAD_COMMAND = "./bin/fixture-tool call some-tool --intent read --arguments-file -"


class StartTest(ExecTestCase):
    def test_valid_request_starts_its_launcher_exactly_once(self):
        result = self.backend.handle({"command": "bin/fixture-tool record 'a b' --name \"it's\" --flag"})
        self.assertEqual(result, {"status": "completed", "exit_code": 0, "output": {"probe": True}})
        launches = self.launches()
        self.assertEqual(len(launches), 1)
        self.assertEqual(launches[0]["argv"], ["record", "a b", "--name", "it's", "--flag"])
        self.assertEqual(launches[0]["stdin"], "")
        self.assertEqual(os.path.realpath(launches[0]["cwd"]), os.path.realpath(FIXTURE_REPO))

    def test_both_bin_spellings_and_help_start_the_launcher(self):
        for command in ("./bin/fixture-tool record", "bin/fixture-tool --help"):
            self.assertEqual(self.backend.handle({"command": command})["status"], "completed")
        self.assertEqual([launch["argv"] for launch in self.launches()], [["record"], ["--help"]])

    def test_handle_words_delivers_shell_split_words_unchanged(self):
        words = ["bin/fixture-tool", "record", "line one\nline two $HOME *", "--name", "東京 🙂"]
        self.assertEqual(self.backend.handle_words(words)["status"], "completed")
        self.assertEqual(self.launches()[0]["argv"], words[1:])

    def test_handle_words_classifies_like_handle(self):
        self.assertEqual(self.backend.handle_words(["bin/fixture-tool", "nope"]), REJ_U)
        self.assertEqual(self.backend.handle_words(["bin/fixture-tool", "record", "--bogus"]),
                         results.invalid_parameter("--bogus"))
        self.assertEqual(self.backend.handle_words("bin/fixture-tool record"), REJ_U)
        self.assertEqual(self.launches(), [])

    def test_rejections_start_nothing(self):
        cases = [
            (None, REJ_U), ("bin/fixture-tool record", REJ_U), ([], REJ_U), ({}, REJ_U),
            ({"command": ""}, REJ_U), ({"command": 5}, REJ_U), ({"command": None}, REJ_U),
            ({"payload": {}}, REJ_U),
            ({"command": "bin/fixture-tool record; touch x"}, REJ_U),
            ({"command": "bin/fixture-tool record $(touch x)"}, REJ_U),
            ({"command": "bin/unknown-tool record"}, REJ_U),
            ({"command": "bin/fixture-tool nope"}, REJ_U),
            ({"command": "npm run fixture-npm record"}, REJ_U),
            ({"command": "bin/fixture-tool record", "extra": 1}, REJ_U),
            ({"command": "bin/fixture-tool record", "job": "j-000000000000"}, REJ_U),
            ({"job": "j-000000000000", "cancel": False}, REJ_U),
            ({"job": "j-000000000000", "cancel": "true"}, REJ_U),
            ({"diagnostic": "/etc/hosts", "job": "j-000000000000"}, REJ_U),
            ({"command": "bin/fixture-tool record --bogus"}, results.invalid_parameter("--bogus")),
            ({"command": "bin/fixture-tool record a b"}, results.invalid_parameter("VALUE")),
            ({"command": "bin/fixture-tool call --arguments-file -", "payload": {}},
             results.invalid_parameter("TOOL")),
            ({"command": "bin/fixture-tool emit --exit x"}, results.invalid_parameter("--exit")),
        ]
        for request, expected in cases:
            with self.subTest(request=request):
                self.assertEqual(self.backend.handle(request), expected)
        self.assertEqual(self.launches(), [])
        self.assertEqual(self.npm_calls(), [])
        self.assertEqual(store.list_jobs(), [])

    def test_module_level_functions_use_the_repository_catalog(self):
        self.assertEqual(backend.handle({"command": "bin/no-such-launcher x"}), REJ_U)
        self.assertEqual(backend.handle(5), REJ_U)
        self.assertEqual(backend.handle_words(["bin/no-such-launcher"]), REJ_U)
        self.assertEqual(backend.handle({"command": "bin/weather search"}), results.invalid_parameter("QUERY"))

    def test_launcher_that_cannot_be_started_is_exit_127(self):
        result = self.backend.handle({"command": "bin/missing-tool run"})
        self.assertEqual(result, {"status": "completed", "exit_code": 127, "output": "",
                                  "stderr": "run_cli: the launcher could not be started.\n"})

    def test_command_runs_in_its_own_session(self):
        self.backend.handle({"command": "bin/fixture-tool record"})
        launch = self.launches()[0]
        self.assertEqual(launch["sid"], launch["pid"])
        self.assertNotEqual(launch["sid"], os.getsid(0))

    def test_caller_pipes_are_released_while_the_job_still_runs(self):
        # bin/agent reads the runtime's pipes to end-of-file; the supervisor must hold none of them.
        script = (
            "import json, sys\n"
            "from packages.run_cli import catalog, jobs\n"
            "from packages.run_cli.backend import Backend\n"
            "b = Backend(catalog.load(sys.argv[1], repo_root=sys.argv[2]), jobs.Timings(wait_limit=0.3))\n"
            "print(json.dumps(b.handle({'command': 'bin/fixture-tool slow --seconds 6'})))\n")
        started = time.monotonic()
        done = subprocess.run([sys.executable, "-c", script, str(EXEC_DIR / "catalog"), str(FIXTURE_REPO)],
                              cwd=REPO_ROOT, stdin=subprocess.PIPE, capture_output=True, text=True, timeout=30)
        elapsed = time.monotonic() - started
        self.assertEqual(done.returncode, 0, done.stderr)
        result = json.loads(done.stdout)
        self.assertEqual(result["status"], "running")
        self.assertLess(elapsed, 5)
        self.assertEqual(self.backend.handle({"job": result["job"]})["status"], "running")


class PayloadTest(ExecTestCase):
    def test_payload_arrives_on_standard_input(self):
        payload = {"id": "notion://x", "note": "a b; $(touch PA_MARK) 'q' \"d\" 東京", "n": [1, 2.5, None]}
        result = self.backend.handle({"command": PAYLOAD_COMMAND, "payload": payload})
        self.assertEqual(result["status"], "completed")
        launch = self.launches()[0]
        self.assertEqual(json.loads(launch["stdin"]), payload)
        self.assertEqual(launch["argv"], ["call", "some-tool", "--intent", "read", "--arguments-file", "-"])
        self.assertEqual(len(self.launches()), 1)

    def test_payload_is_never_written_to_the_store_or_the_repository(self):
        self.backend.handle({"command": PAYLOAD_COMMAND, "payload": {"secret-marker-value": 1}})
        for folder in (store.home(), FIXTURE_REPO):
            for path in folder.rglob("*"):
                if path.is_file():
                    self.assertNotIn(b"secret-marker-value", path.read_bytes(), path)

    def test_large_payload_is_delivered_whole(self):
        payload = {"text": "x" * 500_000}
        self.backend.handle_words(["bin/fixture-tool", "call", "t", "--arguments-file", "-"], payload)
        self.assertEqual(json.loads(self.launches()[0]["stdin"]), payload)

    def test_the_three_payload_rejections(self):
        rejected = results.invalid_parameter("--arguments-file")
        other_value = PAYLOAD_COMMAND[:-1] + "/etc/hosts"
        self.assertEqual(self.backend.handle({"command": other_value}), rejected)
        self.assertEqual(self.backend.handle({"command": other_value, "payload": {"a": 1}}), rejected)
        self.assertEqual(self.backend.handle({"command": PAYLOAD_COMMAND}), rejected)
        self.assertEqual(self.backend.handle({"command": PAYLOAD_COMMAND, "payload": [1, 2]}), rejected)
        self.assertEqual(self.backend.handle({"command": PAYLOAD_COMMAND, "payload": "text"}), rejected)
        self.assertEqual(self.launches(), [])

    def test_command_without_a_payload_option_gets_empty_standard_input(self):
        self.backend.handle({"command": "bin/fixture-tool record", "payload": {"a": 1}})
        self.assertEqual(self.launches()[0]["stdin"], "")


class ResultTest(ExecTestCase):
    def emit(self, stdout="", stderr="", exit_code=0):
        return self.backend.handle_words(
            ["bin/fixture-tool", "emit", "--stdout", stdout, "--stderr", stderr, "--exit", str(exit_code)])

    def test_output_is_json_for_one_json_document(self):
        self.assertEqual(self.emit('{"a": [1, "二"]}\n')["output"], {"a": [1, "二"]})
        self.assertEqual(self.emit(' [1, 2]\n\n')["output"], [1, 2])

    def test_output_is_text_otherwise(self):
        for text in ("", "plain text\n", '{"a":1}\n{"b":2}\n', 'PA_READY\n{"probe":true}\n', "{broken", "NaN"):
            with self.subTest(text=text):
                self.assertEqual(self.emit(text)["output"], text)

    def test_stderr_only_when_the_command_wrote_any(self):
        self.assertNotIn("stderr", self.emit("x"))
        self.assertEqual(self.emit("x", "warn: é\n")["stderr"], "warn: é\n")

    def test_exit_code_and_output_pass_through_unchanged(self):
        result = self.emit('{"status":"invalid_input"}', "INVALID_INPUT\n", 2)
        self.assertEqual(result, {"status": "completed", "exit_code": 2,
                                  "output": {"status": "invalid_input"}, "stderr": "INVALID_INPUT\n"})
        self.assertEqual(results.dumps(result),
                         '{"status":"completed","exit_code":2,"output":{"status":"invalid_input"},'
                         '"stderr":"INVALID_INPUT\\n"}')
        self.assertEqual(len(self.launches()), 1)


class NpmTest(ExecTestCase):
    def test_npm_launcher_is_started_silent_with_the_arguments_after_a_separator(self):
        result = self.backend.handle({"command": "npm run fixture-npm -- record 'Miami, FL, USA' --name x=y"})
        self.assertEqual(result, {"status": "completed", "exit_code": 0, "output": {"probe": True}})
        self.assertEqual(self.npm_calls(),
                         [["run", "--silent", "fixture-npm", "--", "record", "Miami, FL, USA", "--name", "x=y"]])
        self.assertEqual(self.launches()[0]["argv"], ["record", "Miami, FL, USA", "--name", "x=y"])
        self.assertEqual(os.path.realpath(self.launches()[0]["cwd"]), os.path.realpath(FIXTURE_REPO))

    def test_alias_runs_as_written_and_nothing_is_added(self):
        self.assertEqual(self.backend.handle({"command": "npm run fixture-npm:alt"})["status"], "completed")
        self.assertEqual(self.backend.handle({"command": "npm run fixture-npm:alt -- v"})["status"], "completed")
        self.assertEqual(self.npm_calls(), [["run", "--silent", "fixture-npm:alt"],
                                            ["run", "--silent", "fixture-npm:alt", "--", "v"]])
        self.assertEqual([launch["argv"] for launch in self.launches()], [["record"], ["record", "v"]])

    def test_command_argv(self):
        def argv(*words):
            return command_argv(classify(list(words), None, self.catalog), self.catalog)

        self.assertEqual(argv("./bin/fixture-tool", "record", "v"),
                         [str(FIXTURE_REPO / "bin" / "fixture-tool"), "record", "v"])
        self.assertEqual(argv("npm", "run", "fixture-npm", "--", "record"),
                         ["npm", "run", "--silent", "fixture-npm", "--", "record"])
        self.assertEqual(argv("npm", "run", "fixture-npm:alt"), ["npm", "run", "--silent", "fixture-npm:alt"])
