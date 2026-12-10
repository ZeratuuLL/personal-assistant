"""Web interface checks over HTTP: the static UI routes, Host and Origin rules,
settings changes, the per-turn read, dismissal and terminal continuation.

Each test starts the real server as a subprocess with the stub runtimes from
``kit`` and judges it by its responses, by the files it saved and by what the
stub recorded about each launch. Run from the repository root:

    uv run --frozen python -m unittest discover -s packages/agent/tests -p "test_web_api.py" -v

The browser side of the same behaviour is ``packages/app/tests/e2e/ui.e2e.mjs`` on ``e2e_seed.py``.
"""
import json
import os
import subprocess
import threading
import unittest
import uuid
from contextlib import contextmanager
from urllib.parse import quote

from kit import (REPO, Server, Workspace, asked, legacy_conversation, pid_alive, replied, saved_turn, terminal_chat,
                 wait_until)

WEB = REPO / "packages" / "app" / "web"
# What every response carries, whatever its route or status.
HEADERS = {"content-security-policy": "default-src 'self'; frame-ancestors 'none'",
           "x-content-type-options": "nosniff", "cache-control": "no-store"}
TAILNET = "pa-test-mac.tail0e5t.ts.net"  # a synthetic private name for --allow-host
FOREIGN = "https://foreign.example"
JSON = {"Content-Type": "application/json"}
# Text found only in files outside the web folder; no /ui/ request may ever return it.
OUTSIDE_MARKERS = (b"ThreadingHTTPServer", b"[project]", b"PA_AGENT_HOME")


class WebCase(unittest.TestCase):
    def setUp(self):
        self.ws = Workspace()
        self.addCleanup(self.ws.remove)
        self.addCleanup(self.end_held_stubs)
        self.ws.install_stub("stub-one")
        self.ws.install_stub("stub-two")

    def end_held_stubs(self):
        for marker in self.ws.stub_dir.glob("hold-*.pid"):
            try:
                os.kill(int(marker.read_text()), 9)
            except ProcessLookupError:
                pass

    def serve(self, **options) -> Server:
        server = Server(self.ws, **options).start()
        self.addCleanup(server.stop)
        return server

    def launches(self, conversation_id):
        return [record for record in self.ws.records(conversation_id) if record["type"] == "launch"]

    def state(self, server: Server, *conversations) -> tuple:
        """Everything a refused request must leave alone: saved bytes, launches so far and the list."""
        return [self.ws.saved(c) for c in conversations], len(self.ws.invocations()), server.listed()

    @contextmanager
    def unchanged(self, server: Server, *conversations):
        before = self.state(server, *conversations)
        yield
        self.assertEqual(self.state(server, *conversations), before)

    def assert_refused(self, response, status: int, code: str):
        self.assertEqual((response.status_code, response.json()["error"]["code"]), (status, code), response.text)

    def assert_preview(self, preview, text: str):
        """A preview is the text itself up to 80 characters; a longer text is cut to at most 80."""
        if len(text) <= 80:
            self.assertEqual(preview, text)
        else:
            self.assertTrue(60 <= len(preview) <= 80, preview)
            self.assertTrue(text.startswith(preview.rstrip("….").rstrip()), preview)

    def turn_settings(self, server: Server, conversation_id: str) -> list[tuple]:
        return [(turn["turn"], turn["model"], turn["effort"], turn["dismissed"])
                for turn in server.read(conversation_id)["turns"]]

    def held(self, server: Server, conversation_id: str, name: str, before: str = "say:first", after: str = "say:rest"):
        """A turn stopped at ``hold:name`` after its first text; returns the stream and the stub's PID."""
        stream = server.stream(conversation_id, f"{before} hold:{name} {after} final")
        pid = self.ws.hold_pid(name)
        stream.wait_for("text")
        return stream, pid


class StaticTests(WebCase):
    def test_every_response_carries_the_three_headers(self):
        server = self.serve()
        conversation = server.create()
        stream = server.turn(conversation, "say:hi final")
        seen = {
            "the page": server.raw("GET", "/"),
            "a UI file": server.raw("GET", "/ui/app.js"),
            "a missing UI file": server.raw("GET", "/ui/no-such-file.js"),
            "runtimes": server.raw("GET", "/v1/runtimes"),
            "the list": server.raw("GET", "/v1/conversations"),
            "a read": server.raw("GET", f"/v1/conversations/{conversation}"),
            "a missing conversation": server.raw("GET", "/v1/conversations/" + "0" * 32),
            "no such route": server.raw("GET", "/v2/anything"),
            "a creation": server.raw("POST", "/v1/conversations", JSON,
                                     json.dumps({"runtime": "stub-one", "model": "m", "effort": "low"}).encode()),
            "a refused creation": server.raw("POST", "/v1/conversations", JSON, b"{}"),
            "a settings change": server.raw("POST", f"/v1/conversations/{conversation}/settings", JSON,
                                            json.dumps({"model": "m2", "effort": "high"}).encode()),
            "a refused Host": server.raw("GET", "/", host="foreign.example"),
            "a refused Origin": server.raw("GET", "/v1/runtimes", {"Origin": FOREIGN}),
            "a preflight": server.raw("OPTIONS", "/v1/conversations", {
                "Origin": FOREIGN, "Access-Control-Request-Method": "POST"}),
        }
        self.assertEqual({label: response.status for label, response in seen.items() if label in (
            "runtimes", "the list", "a read", "a creation", "a settings change")},
            {"runtimes": 200, "the list": 200, "a read": 200, "a creation": 201, "a settings change": 200})
        for label, response in seen.items():
            with self.subTest(label, status=response.status):
                self.assertEqual({name: response.headers.get(name) for name in HEADERS}, HEADERS)
        with self.subTest("a turn stream"):
            self.assertEqual(stream.status, 200)
            self.assertEqual({name: stream.headers.get(name) for name in HEADERS}, HEADERS)

    @unittest.skipUnless((WEB / "index.html").is_file(), "packages/app/web/ is not in this checkout yet")
    def test_the_page_and_its_files_come_from_the_web_folder(self):
        server = self.serve()
        page = server.raw("GET", "/")
        self.assertEqual((page.status, page.body), (200, (WEB / "index.html").read_bytes()))
        self.assertIn("text/html", page.headers["content-type"])
        # With nosniff, a script or style sheet is used only under its own content type.
        kinds = {".html": "text/html", ".js": "javascript", ".css": "text/css"}
        # Every page, script and style sheet in the folder is served whole, under its own type.
        files = [path for path in WEB.iterdir() if path.is_file() and path.suffix in kinds]
        self.assertGreaterEqual({path.name for path in files}, {"index.html", "app.js", "app.css", "commonmark.min.js"})
        for path in files:
            with self.subTest(path.name):
                served = server.raw("GET", f"/ui/{path.name}")
                self.assertEqual((served.status, served.body), (200, path.read_bytes()))
                self.assertIn(kinds[path.suffix], served.headers["content-type"])
        # The parser's licence text is kept beside it but is not a page asset: a file of a type the
        # server does not serve is not found, and none of its text is returned.
        licence = WEB / "commonmark.LICENSE"
        self.assertTrue(licence.is_file())
        refused = server.raw("GET", f"/ui/{licence.name}")
        self.assertEqual((refused.status, refused.code()), (404, "not_found"))
        self.assertNotIn(licence.read_bytes()[:200], refused.body)

    def test_nothing_outside_the_flat_web_folder_is_served(self):
        server = self.serve()
        targets = ["/ui/../server.py", "/ui/%2e%2e/server.py", "/ui/..%2fserver.py", "/ui/%2e%2e%2fserver.py",
                   "/ui/..%5cserver.py", "/ui/../../../pyproject.toml", "/ui/%2e%2e%2f%2e%2e%2f%2e%2e%2fpyproject.toml",
                   "/ui/tests/kit.py", "/ui/../tests/kit.py", "/ui//server.py", "/ui/./../server.py",
                   f"/ui/{quote(str(REPO))}/pyproject.toml", f"/ui/{quote(str(REPO), safe='')}%2Fpyproject.toml",
                   "/ui/..", "/ui/.", "/ui/", "/ui", "/server.py", "/../server.py", "/ui/no-such-file.js",
                   "/ui/server.py", "/ui/index.html/../../server.py"]
        for target in targets:
            with self.subTest(target):
                response = server.raw("GET", target)
                self.assertIn(response.status, (400, 403, 404))
                for marker in OUTSIDE_MARKERS:
                    self.assertNotIn(marker, response.body)
        self.assertEqual(server.get("/v1/runtimes").status_code, 200)  # still serving after all of them


class HostOriginTests(WebCase):
    def assert_host(self, server, host, allowed: bool, headers: dict | None = None):
        response = server.raw("GET", "/v1/runtimes", headers, host=host)
        expected = (200, None) if allowed else (403, "host_not_allowed")
        self.assertEqual((response.status, response.code()), expected, f"Host: {host} {headers or ''}")

    def assert_origin(self, server, origin, allowed: bool):
        body = json.dumps({"runtime": "stub-one", "model": "m", "effort": "low"}).encode()
        for method, target, sent, ok in (("GET", "/v1/runtimes", None, 200), ("POST", "/v1/conversations", body, 201)):
            response = server.raw(method, target, {"Origin": origin, **(JSON if sent else {})}, sent)
            expected = (ok, None) if allowed else (403, "origin_not_allowed")
            self.assertEqual((response.status, response.code()), expected, f"{method} with Origin: {origin}")

    def test_only_loopback_names_are_served_by_default(self):
        server = self.serve()
        for host in (f"127.0.0.1:{server.port}", f"localhost:{server.port}", "localhost", "127.0.0.1"):
            self.assert_host(server, host, True)
        for host in ("foreign.example", f"foreign.example:{server.port}", TAILNET, f"{TAILNET}:8443",
                     "127.0.0.1.foreign.example", "localhost.foreign.example", "notlocalhost", ""):
            self.assert_host(server, host, False)
        # Forwarded headers are never read: they neither admit a foreign Host nor refuse a loopback one.
        for forwarded in ({"X-Forwarded-Host": "localhost"}, {"Forwarded": "host=localhost;proto=https"},
                          {"X-Forwarded-For": "127.0.0.1", "X-Forwarded-Server": "localhost"},
                          {"X-Forwarded-Host": TAILNET}):
            self.assert_host(server, "foreign.example", False, forwarded)
            self.assert_host(server, TAILNET, False, forwarded)
        for forwarded in ({"X-Forwarded-Host": "foreign.example"}, {"Forwarded": "host=foreign.example"},
                          {"X-Forwarded-For": "203.0.113.9", "X-Forwarded-Proto": "https"}):
            self.assert_host(server, f"127.0.0.1:{server.port}", True, forwarded)
        # The private name means nothing until it is configured, as a Host or as an Origin.
        with self.unchanged(server):
            self.assert_origin(server, f"https://{TAILNET}:8443", False)

    def test_allow_host_adds_exactly_one_name_and_keeps_the_listener_on_loopback(self):
        server = self.serve(args=["--allow-host", TAILNET])
        for host in (TAILNET, f"{TAILNET}:8443", f"{TAILNET}:443", f"127.0.0.1:{server.port}",
                     f"localhost:{server.port}"):
            self.assert_host(server, host, True)
        for host in ("foreign.example", f"other.{TAILNET.split('.', 1)[1]}", f"sub.{TAILNET}",
                     f"{TAILNET}.foreign.example", TAILNET.split(".", 1)[0], ""):
            self.assert_host(server, host, False)
        self.assert_host(server, "foreign.example", False, {"X-Forwarded-Host": TAILNET})

        for origin in (f"https://{TAILNET}:8443", f"https://{TAILNET}", f"http://127.0.0.1:{server.port}",
                       f"http://localhost:{server.port}"):
            self.assert_origin(server, origin, True)
        created = len(server.listed())
        self.assertEqual(created, 4)
        for origin in (FOREIGN, f"https://{TAILNET}.foreign.example", f"https://sub.{TAILNET}",
                       "http://foreign.example:8377", "null"):
            self.assert_origin(server, origin, False)
        self.assertEqual(len(server.listed()), created)  # a refused Origin created nothing

        listeners = subprocess.run(["lsof", "-nP", "-a", "-p", str(server.proc.pid), "-iTCP", "-sTCP:LISTEN"],
                                   capture_output=True, text=True).stdout.splitlines()[1:]
        addresses = [line.split()[-2] for line in listeners]  # the HTTP interface and the task-tool event sink
        self.assertTrue(len(addresses) == 2 and f"127.0.0.1:{server.port}" in addresses, addresses)
        self.assertTrue(all(address.startswith("127.0.0.1:") for address in addresses), addresses)

    def test_a_foreign_origin_can_change_and_launch_nothing(self):
        server = self.serve()
        idle, busy = server.create(), server.create()
        server.turn(idle, "say:one final")
        server.turn(idle, "say:part stderr:boom exit:2")
        stream, pid = self.held(server, busy, "origin")
        foreign = {"Origin": FOREIGN, **JSON}
        attempts = [
            ("/v1/conversations", {"runtime": "stub-one", "model": "m", "effort": "low"}),
            (f"/v1/conversations/{idle}/turns", {"text": "say:never final"}),
            (f"/v1/conversations/{idle}/settings", {"model": "taken-over", "effort": "high"}),
            (f"/v1/conversations/{idle}/dismiss", {"turn": 2}),
            (f"/v1/conversations/{busy}/cancel", {}),
        ]
        with self.unchanged(server, idle, busy):
            for target, body in attempts:
                with self.subTest(target):
                    response = server.raw("POST", target, foreign, json.dumps(body).encode())
                    self.assertEqual((response.status, response.code()), (403, "origin_not_allowed"))
            self.assertEqual(server.raw("GET", f"/v1/conversations/{idle}", {"Origin": FOREIGN}).status, 403)
        self.assertTrue(pid_alive(pid))  # the running turn was not cancelled
        self.ws.release("origin")
        self.assertEqual(stream.finish().names()[-1], "turn_completed")

    def test_preflight_is_refused_and_nothing_grants_cross_origin_access(self):
        server = self.serve(args=["--allow-host", TAILNET])
        conversation = server.create()
        stream = server.turn(conversation, "say:hi final")
        responses = []
        for target in ("/", "/ui/app.js", "/v1/runtimes", "/v1/conversations",
                       f"/v1/conversations/{conversation}/turns", f"/v1/conversations/{conversation}/settings"):
            for origin in (FOREIGN, f"http://127.0.0.1:{server.port}", f"https://{TAILNET}:8443"):
                with self.subTest(target, origin=origin):
                    preflight = server.raw("OPTIONS", target, {
                        "Origin": origin, "Access-Control-Request-Method": "POST",
                        "Access-Control-Request-Headers": "content-type"})
                    self.assertEqual(preflight.status, 403)
                    responses.append(preflight)
        self.assertEqual(server.raw("OPTIONS", "/v1/conversations").status, 403)  # with no Origin either
        for origin in (None, FOREIGN, f"http://127.0.0.1:{server.port}", f"https://{TAILNET}:8443"):
            sent = {"Origin": origin} if origin else {}
            page = server.raw("GET", "/", sent)
            api = [server.raw("GET", "/v1/runtimes", sent),
                   server.raw("GET", f"/v1/conversations/{conversation}", sent),
                   server.raw("POST", f"/v1/conversations/{conversation}/settings", {**sent, **JSON},
                              json.dumps({"model": "model-y", "effort": "high"}).encode())]
            self.assertEqual([response.status for response in api], [403 if origin == FOREIGN else 200] * 3, origin)
            responses += [page, *api]
        for response in responses:
            self.assertEqual([name for name in response.headers if name.startswith("access-control-")], [])
        self.assertEqual([name for name in stream.headers if name.startswith("access-control-")], [])


class SettingsTests(WebCase):
    def test_a_change_applies_to_the_next_turn_of_the_same_native_session(self):
        server = self.serve()
        conversation = server.create("stub-one", "model-a", "low")
        other = server.create("stub-two", "model-o", "high")
        server.turn(conversation, "remember:cobalt say:kept final")
        created = server.read(conversation)
        native = self.ws.meta(conversation)["native"]
        self.assertEqual(self.ws.invocations()[0]["session"], native["session"])
        log_before = self.ws.saved(conversation)[1]

        other_before = self.ws.saved(other)
        changed = server.settings(conversation, "model-b", "high")
        self.assertEqual(changed.status_code, 200, changed.text)
        self.assertEqual(self.ws.saved(other), other_before)
        public = {key: changed.json()[key] for key in ("id", "runtime", "model", "effort", "created_at")}
        self.assertEqual(public, {"id": conversation, "runtime": "stub-one", "model": "model-b", "effort": "high",
                                  "created_at": created["created_at"]})
        # The change itself launched nothing and rewrote only the current settings.
        self.assertEqual(len(self.ws.invocations()), 1)
        self.assertEqual(self.ws.saved(conversation)[1], log_before)
        meta = self.ws.meta(conversation)
        self.assertEqual((meta["model"], meta["effort"], meta["native"], meta["runtime"], meta["created_at"]),
                         ("model-b", "high", native, "stub-one", created["created_at"]))
        read = server.read(conversation)
        self.assertEqual({**read, "model": "model-a", "effort": "low"}, created)  # nothing else in the read moved
        self.assertEqual(self.turn_settings(server, conversation), [(1, "model-a", "low", False)])
        [item] = [item for item in server.listed() if item["id"] == conversation]
        self.assertEqual((item["model"], item["effort"]), ("model-b", "high"))

        unique = f"recall count id:{uuid.uuid4().hex} final"
        stream = server.turn(conversation, unique)
        self.assertEqual((stream.names()[-1], stream.text()), ("turn_completed", "cobaltturns=1"))  # earlier context
        invocation = self.ws.invocations()[-1]
        self.assertEqual(invocation["argv"], ["--model", "model-b", "--effort", "high", "--resume", native["session"]])
        self.assertEqual(invocation["session"], native["session"])
        self.assertEqual(self.ws.meta(conversation)["native"], native)
        self.assertTrue(self.ws.saved(conversation)[1].startswith(log_before))  # earlier records are untouched
        self.assertEqual([(launch["model"], launch["effort"]) for launch in self.launches(conversation)],
                         [("model-a", "low"), ("model-b", "high")])
        self.assertEqual(self.turn_settings(server, conversation),
                         [(1, "model-a", "low", False), (2, "model-b", "high", False)])
        # The message went to the runtime once and was saved once.
        self.assertEqual([i["prompt"] for i in self.ws.invocations()].count(unique), 1)
        self.assertEqual([r.get("text") for r in self.ws.records(conversation) if r["type"] == "user"].count(unique), 1)

        # Effort alone, then model alone; each turn keeps the settings it ran with.
        self.assertEqual(server.settings(conversation, "model-b", "low").status_code, 200)
        server.turn(conversation, "say:three final")
        self.assertEqual(server.settings(conversation, "model-c", "low").status_code, 200)
        expected = [(1, "model-a", "low", False), (2, "model-b", "high", False), (3, "model-b", "low", False)]
        self.assertEqual(self.turn_settings(server, conversation), expected)  # a change alone adds no turn
        read_before = server.read(conversation)
        self.assertEqual((read_before["model"], read_before["effort"]), ("model-c", "low"))

        server.stop()
        server = self.serve()
        self.assertEqual(server.read(conversation), read_before)
        server.turn(conversation, "count say:four final")
        self.assertEqual(self.ws.invocations()[-1]["argv"],
                         ["--model", "model-c", "--effort", "low", "--resume", native["session"]])
        self.assertEqual(self.turn_settings(server, conversation), [*expected, (4, "model-c", "low", False)])
        self.assertEqual(server.read(other)["model"], "model-o")
        self.assertEqual(len(self.ws.invocations()), 4)
        self.assertEqual({i["session"] for i in self.ws.invocations()}, {native["session"]})

    def test_efforts_are_those_of_the_conversations_own_runtime(self):
        server = self.serve(wide=True)
        narrow, wide = server.create("stub-one", "model-n", "low"), server.create("stub-two", "model-w", "max")
        with self.unchanged(server, narrow):
            for effort in ("medium", "max"):  # stub-two takes these; stub-one does not
                self.assert_refused(server.settings(narrow, "model-n", effort), 400, "effort_invalid")
        self.assertEqual(server.settings(wide, "model-w", "medium").status_code, 200)
        self.assertEqual(server.turn(wide, "say:hi final").names()[-1], "turn_completed")
        self.assertEqual(self.ws.invocations()[-1]["argv"], ["--model", "model-w", "--effort", "medium"])

    def test_backend_switches_preserve_native_sessions_and_prior_turn_settings(self):
        server = self.serve(runtimes="bridge")
        conversation = server.create("stub-one", "model-a", "low")
        server.turn(conversation, "say:first final")
        first_session = self.ws.meta(conversation)["native"]
        for runtime, model in (("stub-two", "model-b"), ("stub-one", "model-c")):
            response = server.post(f"/v1/conversations/{conversation}/settings",
                                   {"runtime": runtime, "model": model, "effort": "high"})
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.json()["runtime"], runtime)
            self.assertEqual(server.turn(conversation, "say:next final").names()[-1], "turn_completed")
        meta = self.ws.meta(conversation)
        self.assertEqual(meta["native"], first_session)
        self.assertEqual(meta["native_backends"]["stub-one"]["data"], first_session)
        self.assertNotEqual(meta["native_backends"]["stub-two"]["data"], first_session)
        self.assertEqual([turn["runtime"] for turn in server.read(conversation)["turns"]],
                         ["stub-one", "stub-two", "stub-one"])
        self.assertEqual([record["runtime"] for record in self.ws.records(conversation)
                          if record["type"] == "user"], ["stub-one", "stub-two", "stub-one"])
        self.assertEqual(len(self.ws.invocations()), 3)

    def test_invalid_changes_are_refused_and_change_nothing(self):
        server = self.serve()
        conversation = server.create("stub-one", "model-a", "low")
        server.turn(conversation, "say:one final")
        refusals = [
            ({"runtime": "unknown", "model": "model-b", "effort": "high"}, "runtime_unknown"),
            ({"runtime": [], "model": "model-b", "effort": "high"}, "runtime_unknown"),
            ({"runtime": "stub-two", "model": "unlisted", "effort": "low"}, "model_not_in_catalog"),
            ({"model": "", "effort": "high"}, "invalid_request"),
            ({"model": "   ", "effort": "high"}, "invalid_request"),
            ({"model": "\t\n", "effort": "low"}, "invalid_request"),
            ({"model": "model-b", "effort": "medium"}, "effort_invalid"),
            ({"model": "model-b", "effort": "HIGH"}, "effort_invalid"),
            ({"model": "model-b", "effort": ""}, "effort_invalid"),
        ]
        read_before = server.read(conversation)
        with self.unchanged(server, conversation):
            for body, code in refusals:
                with self.subTest(body=body):
                    self.assert_refused(server.post(f"/v1/conversations/{conversation}/settings", body), 400, code)
            self.assert_refused(server.settings("0" * 32, "model-b", "high"), 404, "not_found")
            # The turn route still takes no settings, so a turn cannot carry a change either.
            for field, value in (("runtime", "stub-two"), ("model", "model-b"), ("effort", "high")):
                self.assert_refused(server.post(f"/v1/conversations/{conversation}/turns",
                                                {"text": "say:no final", field: value}), 400, "config_immutable")
            self.assertEqual(server.read(conversation), read_before)
        after = server.turn(conversation, "count say:two final")
        self.assertEqual((after.names()[-1], after.text()), ("turn_completed", "turns=1two"))
        self.assertEqual(self.ws.invocations()[-1]["argv"][:4], ["--model", "model-a", "--effort", "low"])

    def test_a_running_turn_refuses_changes_and_keeps_its_settings(self):
        server = self.serve()
        a, b = server.create("stub-one", "model-a", "low"), server.create("stub-two", "model-b", "low")
        stream, pid = self.held(server, a, "a")
        with self.unchanged(server, a):
            self.assert_refused(server.settings(a, "model-a2", "high"), 409, "turn_in_progress")
            self.assert_refused(server.post(f"/v1/conversations/{a}/settings",
                                            {"runtime": "stub-two", "model": "model-b", "effort": "low"}),
                                409, "turn_in_progress")
            self.assert_refused(server.post(f"/v1/conversations/{a}/turns", {"text": "say:twice final"}),
                                409, "turn_in_progress")
            self.assertEqual(self.turn_settings(server, a), [(1, "model-a", "low", False)])
        # B is free meanwhile: a change, then a turn that uses it.
        self.assertEqual(server.settings(b, "model-b2", "high").status_code, 200)
        done = server.turn(b, "say:b final")
        self.assertEqual(done.names()[-1], "turn_completed")
        self.assertEqual(self.ws.invocations()[-1]["argv"], ["--model", "model-b2", "--effort", "high"])
        self.assertTrue(pid_alive(pid))
        self.assertEqual(server.read(a)["messages"], [asked(1, "say:first hold:a say:rest final", "running")])

        self.ws.release("a")
        self.assertEqual((stream.finish().names()[-1], stream.text()), ("turn_completed", "firstrest"))
        self.assertEqual(self.ws.meta(a)["model"], "model-a")
        self.assertEqual(server.settings(a, "model-a2", "high").status_code, 200)  # idle again
        server.turn(a, "say:next final")
        self.assertEqual([(launch["model"], launch["effort"]) for launch in self.launches(a)],
                         [("model-a", "low"), ("model-a2", "high")])
        self.assertEqual(self.turn_settings(server, a), [(1, "model-a", "low", False), (2, "model-a2", "high", False)])
        self.assertEqual([i["name"] for i in self.ws.invocations()], ["stub-one", "stub-two", "stub-one"])
        read = server.read(a)
        self.assertEqual(read["messages"], [asked(1, "say:first hold:a say:rest final"), replied(1, "firstrest"),
                                            asked(2, "say:next final"), replied(2, "next")])

    def test_a_change_racing_a_new_turn_never_lands_inside_it(self):
        """Sent at the same moment, the change is either applied before the turn launches or refused."""
        server = self.serve()
        outcomes = []
        for round_ in range(12):
            conversation = server.create("stub-one", "old-model", "low")
            name = f"race{round_}"
            start = threading.Barrier(2)
            result = {}

            def change():
                start.wait()
                result["settings"] = server.settings(conversation, "new-model", "high")
            changer = threading.Thread(target=change, daemon=True)
            changer.start()
            start.wait()
            stream = server.stream(conversation, f"say:x hold:{name} final")
            changer.join(15)
            status = result["settings"].status_code
            wait_until(lambda: stream.status is not None, "the turn request to be answered")
            with self.subTest(round=round_, settings=status, turn=stream.status):
                meta = self.ws.meta(conversation)
                if stream.status == 200:
                    self.ws.hold_pid(name)
                    [launch] = self.launches(conversation)
                    used = (launch["model"], launch["effort"])
                    self.assertEqual(self.ws.invocations()[-1]["argv"], ["--model", used[0], "--effort", used[1]])
                    if status == 200:    # applied first: the turn launched with the new settings
                        self.assertEqual(used, ("new-model", "high"))
                        self.assertEqual((meta["model"], meta["effort"]), ("new-model", "high"))
                    else:                # the turn was first: refused, and nothing moved
                        self.assert_refused(result["settings"], 409, "turn_in_progress")
                        self.assertEqual(used, ("old-model", "low"))
                        self.assertEqual((meta["model"], meta["effort"]), ("old-model", "low"))
                    self.ws.release(name)
                    self.assertEqual(stream.finish().names()[-1], "turn_completed")
                    self.assertEqual(self.turn_settings(server, conversation), [(1, *used, False)])
                else:                    # the change held the conversation: the turn was refused unsaved
                    self.assertEqual((status, stream.finish().status, stream.rejection["error"]["code"]),
                                     (200, 409, "turn_in_progress"))
                    self.assertEqual((meta["model"], meta["effort"]), ("new-model", "high"))
                    self.assertEqual(self.ws.records(conversation), [])
            outcomes.append((status, stream.status))
        launched = sum(1 for _, turn in outcomes if turn == 200)
        self.assertEqual(len(self.ws.invocations()), launched)


class ReadTests(WebCase):
    def test_a_read_keeps_its_shape_and_adds_each_turns_settings(self):
        server = self.serve()
        conversation = server.create("stub-one", "model-a", "low")
        empty = server.read(conversation)
        self.assertEqual(set(empty), {"id", "runtime", "model", "effort", "created_at", "next_actor", "messages",
                                      "turns", "usage"})
        self.assertEqual((empty["messages"], empty["turns"], empty["next_actor"]), ([], [], "user"))

        server.turn(conversation, "say:one final")
        server.settings(conversation, "model-b", "high")
        server.turn(conversation, "say:part stderr:boom exit:2")
        cancelled, _ = self.held(server, conversation, "c")
        self.assertEqual(server.post(f"/v1/conversations/{conversation}/cancel").status_code, 200)
        cancelled.finish()
        server.settings(conversation, "model-c", "low")
        running, _ = self.held(server, conversation, "r")
        read = server.read(conversation)
        self.assertEqual(set(read), set(empty))
        self.assertEqual((read["model"], read["effort"], read["next_actor"]), ("model-c", "low", "agent"))
        # The messages are exactly what they were before the web interface: no new keys, same outcomes.
        self.assertEqual(read["messages"], [
            asked(1, "say:one final"), replied(1, "one"),
            asked(2, "say:part stderr:boom exit:2", "failed", "runtime_failed"),
            asked(3, "say:first hold:c say:rest final", "cancelled"),
            asked(4, "say:first hold:r say:rest final", "running")])
        self.assertEqual(read["turns"], [
            {"turn": 1, "model": "model-a", "effort": "low", "dismissed": False, "runtime": "stub-one", "usage": None},
            {"turn": 2, "model": "model-b", "effort": "high", "dismissed": False, "runtime": "stub-one", "usage": None},
            {"turn": 3, "model": "model-b", "effort": "high", "dismissed": False, "runtime": "stub-one", "usage": None},
            {"turn": 4, "model": "model-c", "effort": "low", "dismissed": False, "runtime": "stub-one", "usage": None}])
        self.assertEqual([(launch["turn"], launch["model"], launch["effort"]) for launch in self.launches(conversation)],
                         [(turn["turn"], turn["model"], turn["effort"]) for turn in read["turns"]])
        self.ws.release("r")
        running.finish()
        self.assertEqual(server.read(conversation)["turns"], read["turns"])

        # A turn that never launched still retains its accepted settings.
        absent = server.create("stub-missing", "model-m", "high")
        self.assertEqual(server.turn(absent, "say:never final").names(), ["turn_started", "turn_failed"])
        self.assertEqual(self.launches(absent), [])
        read = server.read(absent)
        self.assertEqual(read["turns"], [{"turn": 1, "model": "model-m", "effort": "high", "dismissed": False, "runtime": "stub-missing", "usage": None}])
        self.assertEqual((read["model"], read["effort"]), ("model-m", "high"))
        self.assertEqual(read["messages"], [asked(1, "say:never final", "failed", "runtime_not_installed")])

    def test_the_list_adds_a_preview_of_the_first_user_text(self):
        server = self.serve()
        untouched = server.create("stub-one", "model-a", "low")
        short = server.create("stub-two", "model-b", "high")
        long = server.create("stub-one", "model-c", "high")
        failed = server.create("stub-missing", "model-d", "low")
        first = "say:hello this is the first message final"
        lengthy = "say:long " + " ".join(f"word{n:03d}" for n in range(40)) + " final"
        self.assertGreater(len(lengthy), 200)
        server.turn(short, first)
        server.turn(short, "say:later a second message final")
        server.turn(long, lengthy)
        server.turn(failed, "say:never but still the first text final")

        listed = server.listed()
        self.assertEqual([item["id"] for item in listed], [untouched, short, long, failed])  # each once, in order
        by_id = {item["id"]: item for item in listed}
        for item in listed:
            self.assertGreaterEqual(set(item), {"id", "runtime", "model", "effort", "created_at", "preview"})
            read = server.read(item["id"])
            self.assertEqual({key: item[key] for key in ("id", "runtime", "model", "effort", "created_at")},
                             {key: read[key] for key in ("id", "runtime", "model", "effort", "created_at")})
        self.assertIn(by_id[untouched]["preview"], ("", None))
        self.assertEqual(by_id[short]["preview"], first)
        self.assertEqual(by_id[failed]["preview"], "say:never but still the first text final")
        self.assert_preview(by_id[long]["preview"], lengthy)

        server.settings(short, "model-b2", "low")
        server.stop()
        server = self.serve()
        again = {item["id"]: item for item in server.listed()}
        self.assertEqual(again, {**by_id, short: {**by_id[short], "model": "model-b2", "effort": "low"}})

    def test_markup_is_saved_and_returned_as_the_text_it_is(self):
        server = self.serve()
        conversation = server.create()
        markup = '<img src=x onerror="window.__pa_markup=1"> <script>window.__pa_markup=2</script> & echo final'
        stream = server.turn(conversation, markup)
        self.assertEqual((stream.names()[-1], stream.text()), ("turn_completed", markup))
        page = server.raw("GET", f"/v1/conversations/{conversation}")
        self.assertIn("application/json", page.headers["content-type"])  # never a document a browser would run
        self.assertEqual(json.loads(page.body)["messages"], [asked(1, markup), replied(1, markup)])
        [item] = server.listed()
        self.assertGreater(len(markup), 80)
        self.assert_preview(item["preview"], markup)  # cut, but not escaped or rewritten
        self.assertEqual([i["prompt"] for i in self.ws.invocations()], [markup])


class LegacyTests(WebCase):
    TURNS = [
        {"text": "Remember the word quartz. remember:quartz say:Noted. final", "status": "completed",
         "reply": "Noted.", "remember": ["quartz"]},
        {"text": "say:part stderr:boom exit:2", "status": "failed", "error_code": "runtime_failed"},
        {"text": "say:first hold:gone say:rest final", "status": "interrupted"},
        {"text": "say:never final", "status": "failed", "error_code": "runtime_not_installed", "launched": False},
        {"text": "count say:back final", "status": "completed", "reply": "turns=3back"},
    ]

    def test_a_pre_upgrade_conversation_reads_truthfully_and_takes_new_settings(self):
        legacy = legacy_conversation(self.ws, "stub-one", "legacy-model", "high", self.TURNS, observed_source=True)
        conversation, session = legacy["id"], legacy["native"]["session"]
        saved_before = self.ws.saved(conversation)
        self.assertEqual(set(self.ws.meta(conversation)), {"id", "runtime", "model", "effort", "created_at", "native"})
        server = self.serve(runtimes="bridge-legacy")
        fresh = server.create("stub-two", "model-new", "low")

        self.assertEqual(self.ws.saved(conversation), saved_before)  # starting the server migrated nothing
        listed = server.listed()
        self.assertEqual([item["id"] for item in listed], [conversation, fresh])  # once, by its own creation time
        self.assertEqual({key: listed[0][key] for key in ("runtime", "model", "effort", "created_at", "preview")},
                         {"runtime": "stub-one", "model": "legacy-model", "effort": "high",
                          "created_at": legacy["created_at"], "preview": self.TURNS[0]["text"]})
        read = server.read(conversation)
        self.assertEqual(read["messages"], [
            asked(1, self.TURNS[0]["text"]), replied(1, "Noted."),
            asked(2, self.TURNS[1]["text"], "failed", "runtime_failed"),
            asked(3, self.TURNS[2]["text"], "interrupted"),
            asked(4, self.TURNS[3]["text"], "failed", "runtime_not_installed"),
            asked(5, self.TURNS[4]["text"]), replied(5, "turns=3back")])
        old = [(1, "legacy-model", "high", False), (2, "legacy-model", "high", False),
               (3, "legacy-model", "high", False), (4, None, None, False), (5, "legacy-model", "high", False)]
        self.assertEqual(self.turn_settings(server, conversation), old)
        self.assertEqual(self.ws.saved(conversation), saved_before)  # reading it wrote nothing either

        # Its settings change like any other's; the records of its earlier turns stay as they were.
        self.assertEqual(server.settings(conversation, "upgraded-model", "low").status_code, 200)
        self.assertEqual(self.ws.saved(conversation)[1], saved_before[1])
        meta = self.ws.meta(conversation)
        self.assertEqual((meta["model"], meta["effort"], meta["native"], meta["created_at"], meta["runtime"]),
                         ("upgraded-model", "low", {"session": session}, legacy["created_at"], "stub-one"))
        stream = server.turn(conversation, "recall count final")
        # The answer needs the pre-upgrade session: its remembered word and its four earlier launches.
        self.assertEqual((stream.names()[-1], stream.text()), ("turn_completed", "quartzturns=4"))
        self.assertEqual(self.ws.invocations(), [self.ws.invocations()[0]])
        self.assertEqual(self.ws.invocations()[0]["argv"],
                         ["--model", "upgraded-model", "--effort", "low", "--resume", session])
        self.assertTrue(self.ws.saved(conversation)[1].startswith(saved_before[1]))
        self.assertEqual(self.turn_settings(server, conversation), [*old, (6, "upgraded-model", "low", False)])
        self.assertEqual(self.ws.session(session), {"turns": 5, "memory": ["quartz"]})

        records = self.ws.records(conversation)
        self.assertEqual([record["target_turn"] for record in records if record["type"] == "history_evidence"],
                         [1, 2, 3, 4, 5])
        self.assertFalse(any(record["type"] == "private_segment" and record["source_turn"] == 4 for record in records))
        accepted = next(record for record in records if record["type"] == "private_segment"
                        and record["source_turn"] == 6)
        messages = accepted["capture"]["projected_prefix"]["messages"]
        self.assertEqual([message["content"] for message in messages
                          if message["role"] == "user" and isinstance(message["content"], str)],
                         [turn["text"] for turn in self.TURNS] + ["recall count final"])

        # Its unfinished turns can be dismissed, and the terminal still shows them.
        self.assertEqual(server.dismiss(conversation, 2).status_code, 200)
        self.assertEqual(self.ws.meta(conversation)["dismissed"], [2])
        self.assertEqual([turn[3] for turn in self.turn_settings(server, conversation)],
                         [False, True, False, False, False, False])
        shown = terminal_chat(server, "--resume", conversation)
        self.assertEqual(shown.returncode, 0, shown.stderr)
        for line in ("[turn 2: runtime failed]", "[turn 3: turn interrupted]", "[turn 4: runtime not installed]",
                     "quartzturns=4"):
            self.assertIn(line, shown.stdout)


class DismissTests(WebCase):
    def test_dismissal_marks_a_turn_and_keeps_its_record(self):
        server = self.serve()
        conversation = server.create("stub-one", "model-a", "low")
        server.turn(conversation, "remember:cobalt say:one final")
        server.turn(conversation, "say:part stderr:boom exit:2")
        cancelled, pid = self.held(server, conversation, "c")
        self.assertEqual(server.post(f"/v1/conversations/{conversation}/cancel").status_code, 200)
        cancelled.finish()
        wait_until(lambda: not pid_alive(pid), "the cancelled stub to be gone")
        interrupted, _ = self.held(server, conversation, "i")
        server.stop()
        interrupted.finish()
        server = self.serve()

        read_before, saved_before = server.read(conversation), self.ws.saved(conversation)
        self.assertEqual(read_before["messages"], [
            asked(1, "remember:cobalt say:one final"), replied(1, "one"),
            asked(2, "say:part stderr:boom exit:2", "failed", "runtime_failed"),
            asked(3, "say:first hold:c say:rest final", "cancelled"),
            asked(4, "say:first hold:i say:rest final", "interrupted")])
        self.assertEqual([turn["dismissed"] for turn in read_before["turns"]], [False] * 4)
        self.assertNotIn("dismissed", {key for key, value in self.ws.meta(conversation).items() if value})

        def dismissed() -> list:
            return [turn["turn"] for turn in server.read(conversation)["turns"] if turn["dismissed"]]

        for number, so_far in ((2, [2]), (4, [2, 4]), (3, [2, 3, 4])):
            with self.subTest(turn=number):
                self.assertEqual(server.dismiss(conversation, number).status_code, 200)
                self.assertEqual(sorted(self.ws.meta(conversation)["dismissed"]), so_far)
                self.assertEqual(dismissed(), so_far)
        # Hidden in the page only: the read still has every message and outcome, and no record moved.
        read = server.read(conversation)
        self.assertEqual(read["messages"], read_before["messages"])
        self.assertEqual({**read, "turns": read_before["turns"]}, read_before)
        self.assertEqual(self.ws.saved(conversation)[1], saved_before[1])
        self.assertEqual(self.ws.turn_log(conversation, 2),
                         saved_turn("say:part stderr:boom exit:2", "failed", "runtime_failed"))
        self.assertEqual(len(self.ws.invocations()), 4)  # dismissing launched nothing
        meta = self.ws.meta(conversation)
        self.assertEqual((meta["model"], meta["effort"]), ("model-a", "low"))

        shown = terminal_chat(server, "--resume", conversation)
        self.assertEqual(shown.returncode, 0, shown.stderr)
        for line in ("you> say:part stderr:boom exit:2", "[turn 2: runtime failed]", "[turn 3: cancelled]",
                     "[turn 4: turn interrupted]"):
            self.assertIn(line, shown.stdout)

        # Dismissals outlive a settings change, a later turn and a restart; the session carries on.
        native = self.ws.meta(conversation)["native"]
        self.assertEqual(server.settings(conversation, "model-b", "high").status_code, 200)
        self.assertEqual(sorted(self.ws.meta(conversation)["dismissed"]), [2, 3, 4])
        after = server.turn(conversation, "recall count final")
        self.assertEqual((after.names()[-1], after.text()), ("turn_completed", "cobaltturns=4"))
        self.assertEqual(self.ws.invocations()[-1]["argv"],
                         ["--model", "model-b", "--effort", "high", "--resume", native["session"]])
        server.stop()
        server = self.serve()
        self.assertEqual(dismissed(), [2, 3, 4])
        self.assertEqual(server.read(conversation)["messages"][:5], read_before["messages"])
        meta = self.ws.meta(conversation)
        self.assertEqual((meta["model"], meta["effort"], meta["native"]), ("model-b", "high", native))

    def test_a_dismissal_survives_the_session_being_created_later(self):
        server = self.serve(runtimes="bridge")
        conversation = server.create("stub-one", "model-a", "low")
        (self.ws.bin / "stub-one").unlink()
        self.assertEqual(server.turn(conversation, "say:never final").names(), ["turn_started", "turn_failed"])
        self.assertEqual(server.dismiss(conversation, 1).status_code, 200)
        self.ws.install_stub("stub-one")
        self.assertEqual(server.turn(conversation, "say:now final").names()[-1], "turn_completed")
        meta = self.ws.meta(conversation)  # the turn saved its new native session into the same metadata
        self.assertEqual((meta["dismissed"], meta["native"]), ([1], {"session": self.ws.invocations()[0]["session"]}))
        self.assertEqual(self.turn_settings(server, conversation), [(1, "model-a", "low", True), (2, "model-a", "low", False)])

    def test_only_a_turn_that_ended_without_completing_can_be_dismissed(self):
        server = self.serve()
        conversation = server.create("stub-one", "model-a", "low")
        server.turn(conversation, "say:one final")
        server.turn(conversation, "say:part stderr:boom exit:2")
        running, pid = self.held(server, conversation, "r")
        with self.unchanged(server, conversation):
            for label, body in (("a completed turn", {"turn": 1}), ("a running turn", {"turn": 3}),
                                ("a turn that does not exist", {"turn": 9}), ("turn zero", {"turn": 0}),
                                ("no turn", {}), ("a turn that is not a number", {"turn": "2"})):
                with self.subTest(label):
                    response = server.post(f"/v1/conversations/{conversation}/dismiss", body)
                    self.assertIn(response.status_code, (400, 404, 409), response.text)
                    self.assertIn("code", response.json()["error"])
            self.assert_refused(server.dismiss("0" * 32, 2), 404, "not_found")
            self.assertEqual([turn["dismissed"] for turn in server.read(conversation)["turns"]], [False] * 3)
        self.assertTrue(pid_alive(pid))
        self.ws.release("r")
        self.assertEqual(running.finish().names()[-1], "turn_completed")
        self.assertEqual(server.dismiss(conversation, 2).status_code, 200)
        self.assertEqual(self.turn_settings(server, conversation), [
            (1, "model-a", "low", False), (2, "model-a", "low", True), (3, "model-a", "low", False)])


class TerminalTests(WebCase):
    def test_the_terminal_continues_a_changed_session_with_its_current_settings(self):
        server = self.serve(wide=True)
        # Created from the terminal, as before the web interface.
        started = terminal_chat(server, "--runtime", "stub-two", "--model", "term-model", "--effort", "max",
                                lines=("Remember the word cobalt. remember:cobalt say:Noted. final",))
        self.assertEqual(started.returncode, 0, started.stderr)
        self.assertIn("New chat started.", started.stdout)
        [item] = server.listed()
        conversation = item["id"]
        self.assertEqual((item["runtime"], item["model"], item["effort"], item["preview"]),
                         ("stub-two", "term-model", "max", "Remember the word cobalt. remember:cobalt say:Noted. final"))
        self.assertEqual(self.turn_settings(server, conversation), [(1, "term-model", "max", False)])
        native = self.ws.meta(conversation)["native"]

        # Changed as the page changes it, then continued from the terminal.
        self.assertEqual(server.settings(conversation, "web-model", "medium").status_code, 200)
        resumed = terminal_chat(server, "--resume", conversation,
                                lines=("What word did I ask you to remember? recall count final",))
        self.assertEqual(resumed.returncode, 0, resumed.stderr)
        self.assertIn("Chat resumed.", resumed.stdout)
        self.assertIn("cobaltturns=1", resumed.stdout)
        self.assertEqual(self.ws.invocations()[-1]["argv"],
                         ["--model", "web-model", "--effort", "medium", "--resume", native["session"]])
        self.assertEqual(self.turn_settings(server, conversation),
                         [(1, "term-model", "max", False), (2, "web-model", "medium", False)])
        self.assertEqual(self.ws.meta(conversation)["native"], native)

        # Settings flags with --resume are still refused before anything is sent.
        with self.unchanged(server, conversation):
            for flag, value in (("--runtime", "stub-one"), ("--model", "another"), ("--effort", "low")):
                with self.subTest(flag):
                    refused = terminal_chat(server, "--resume", conversation, flag, value,
                                            lines=("say:never final",))
                    self.assertEqual(refused.returncode, 2)
                    self.assertIn("--resume continues a saved conversation", refused.stderr)
        self.assertEqual(len(self.ws.invocations()), 2)


if __name__ == "__main__":
    unittest.main()
