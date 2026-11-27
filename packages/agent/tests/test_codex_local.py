"""codex-local checks: the real server and description against a stand-in ``codex``.

Each test starts the ordinary server as a subprocess with a stand-in ``codex``
first on a ``PATH`` that leaves the installed CLI out, so no test can reach the
real Codex. Run from the repository root:

    uv run --frozen python -m unittest discover -s packages/agent/tests -v

The stand-in is this file run as ``test_codex_local.py --stand-in-codex ARGS...``.
It answers in Codex's own output format, taken from ``profiles/codex.json``. It
appends its arguments, prompt, folder and which of the two key variables it was
given (names only) to ``$STUB_DIR/invocations.jsonl``, and keeps a session file per
thread under ``$STUB_DIR/sessions/``; resuming a thread whose file is gone fails
the way Codex does. The prompt is either ``replay:RUN``, one whole captured run
from the profile, or space-separated steps:

- ``say:WORD``   one whole reply message ``WORD``
- ``count``      a reply message ``turns=N``, N being the earlier turns of this thread
- ``hold:NAME``  write ``hold-NAME.pid`` and wait for ``release-NAME`` in ``$STUB_DIR``
- ``final``      Codex's line for a completed turn
- ``exit:N``     exit at once with status N
"""
import json
import os
import shutil
import sys
import time
import unittest
import uuid
from pathlib import Path
from unittest.mock import patch

from kit import REASONS, REPO, Server, Workspace, asked, pid_alive, replied, saved_turn, wait_until

STAND_IN = "--stand-in-codex"
PROFILE = json.loads((Path(__file__).parent / "profiles" / "codex.json").read_text(encoding="utf-8"))
KEY_NAMES = ("OPENAI_API_KEY", "ANTHROPIC_API_KEY")
EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"]
FINALS = {"turn_completed", "turn_failed", "turn_cancelled"}


def _print(event: dict, **values: str) -> None:
    line = json.dumps(event, separators=(",", ":"), ensure_ascii=False)
    for name, value in values.items():
        line = line.replace(f"<{name}>", value)
    sys.stdout.buffer.write(line.encode("utf-8") + b"\n")
    sys.stdout.buffer.flush()


def _replay(run: dict, thread: str) -> int:
    sys.stderr.write(run.get("stderr", PROFILE["stderr"]).replace("<thread>", thread))
    sys.stderr.flush()
    for event in run["stdout"]:
        _print(event, thread=thread)
    return run["exit"]


def stand_in(argv: list[str]) -> int:
    stub_dir = Path(os.environ["STUB_DIR"])
    prompt = sys.stdin.read()
    with open(stub_dir / "invocations.jsonl", "a", encoding="utf-8") as log:
        log.write(json.dumps({"argv": argv, "prompt": prompt, "pid": os.getpid(), "cwd": os.getcwd(),
                              "key_names": [name for name in KEY_NAMES if name in os.environ]}) + "\n")

    sessions = stub_dir / "sessions"
    if "resume" in argv:
        thread = argv[argv.index("resume") + 1]
        if not (sessions / f"{thread}.json").exists():
            return _replay(PROFILE["runs"]["lost-session"], thread)
        earlier = json.loads((sessions / f"{thread}.json").read_text())["turns"]
    else:
        thread, earlier = str(uuid.uuid4()), 0
    sessions.mkdir(exist_ok=True)
    (sessions / f"{thread}.json").write_text(json.dumps({"turns": earlier + 1}))

    if prompt.startswith("replay:"):
        return _replay(PROFILE["runs"][prompt.strip()[len("replay:"):]], thread)
    sys.stderr.write(PROFILE["stderr"])
    sys.stderr.flush()
    lines = PROFILE["lines"]
    _print(lines["thread_started"], thread=thread)
    _print(lines["turn_started"])
    for number, step in enumerate(prompt.split()):
        kind, _, value = step.partition(":")
        if kind == "say":
            _print(lines["agent_message"], n=str(number), text=value)
        elif kind == "count":
            _print(lines["agent_message"], n=str(number), text=f"turns={earlier}")
        elif kind == "hold":
            (stub_dir / f"hold-{value}.pid").write_text(str(os.getpid()))
            while not (stub_dir / f"release-{value}").exists():
                time.sleep(0.02)
        elif kind == "final":
            _print(lines["turn_completed"])
        elif kind == "exit":
            return int(value)
    return 0


def said(*messages: str) -> str:
    """Reply text for whole Codex messages: each one ends its own paragraph."""
    return "".join(message + "\n\n" for message in messages)


def launch_line(model: str, effort: str, thread: str | None = None) -> list[str]:
    """The arguments Codex must be given, after the executable itself."""
    session = ["resume", thread] if thread else []
    return ["exec", "--json", "--model", model, "-c", f'model_reasoning_effort="{effort}"',
            "--approve-for-me", "-C", str(REPO), *session, "-"]


class CodexCase(unittest.TestCase):
    def setUp(self):
        hermetic = patch.dict(os.environ, {"PATH": "/usr/bin:/bin"})  # the installed codex is not on it
        hermetic.start()
        self.addCleanup(hermetic.stop)
        self.ws = Workspace()
        self.addCleanup(self.ws.remove)
        self.addCleanup(self.end_held_stand_ins)
        self.codex = self.ws.bin / "codex"
        self.codex.write_text(f'#!/bin/sh\nexec "{sys.executable}" "{Path(__file__).resolve()}" {STAND_IN} "$@"\n')
        self.codex.chmod(0o755)

    def end_held_stand_ins(self):
        for marker in self.ws.stub_dir.glob("hold-*.pid"):
            try:
                os.kill(int(marker.read_text()), 9)
            except ProcessLookupError:
                pass

    def serve(self, **options) -> Server:
        server = Server(self.ws, neutral=False, **options).start()
        self.addCleanup(server.stop)
        return server

    def launches(self, conversation):
        return [record for record in self.ws.records(conversation) if record["type"] == "launch"]

    def native(self, conversation) -> dict:
        return json.loads((self.ws.home / "conversations" / conversation / "meta.json").read_text())["native"]

    def threads(self) -> list[str]:
        return sorted(path.stem for path in (self.ws.stub_dir / "sessions").glob("*.json"))


class LaunchTests(CodexCase):
    def test_launch_carries_the_exact_model_and_effort_and_later_turns_resume(self):
        server = self.serve()
        [listed] = [runtime for runtime in server.get("/v1/runtimes").json()["runtimes"]
                    if runtime["name"] == "codex-local"]
        self.assertEqual(listed, {"name": "codex-local", "efforts": EFFORTS, "installed": True})

        threads = []
        for effort in ("low", "high"):
            model = f"model-{effort}"
            conversation = server.create("codex-local", model, effort)
            first = server.turn(conversation, "say:hello final")
            self.assertEqual((first.names(), first.text()), (["turn_started", "text", "turn_completed"], said("hello")))
            [launch] = self.launches(conversation)
            self.assertEqual(launch["argv"], [str(self.codex), *launch_line(model, effort)])
            self.assertEqual((launch["model"], launch["effort"]), (model, effort))
            invocation = self.ws.invocations()[-1]
            self.assertEqual((invocation["argv"], Path(invocation["cwd"])), (launch_line(model, effort), REPO))

            thread = self.native(conversation)["thread_id"]
            threads.append(thread)
            second = server.turn(conversation, "count say:again final")
            self.assertEqual((second.names()[-1], second.text()), ("turn_completed", said("turns=1", "again")))
            self.assertEqual(self.launches(conversation)[1]["argv"][1:], launch_line(model, effort, thread))
            self.assertEqual(self.ws.invocations()[-1]["argv"], launch_line(model, effort, thread))
            self.assertEqual(self.native(conversation), {"thread_id": thread})
        self.assertEqual(self.threads(), sorted(threads))  # one session per conversation, none started by a resume

        invalid = server.post("/v1/conversations", {"runtime": "codex-local", "model": "model-x", "effort": "bogus"})
        self.assertEqual((invalid.status_code, invalid.json()["error"]["code"]), (400, "effort_invalid"))
        self.assertEqual(len(self.ws.invocations()), 4)

    def test_the_key_variables_never_reach_codex(self):
        secrets = {"OPENAI_API_KEY": "synthetic-openai-51c07e", "ANTHROPIC_API_KEY": "synthetic-anthropic-9ab4d2"}
        server = self.serve(env=secrets)
        conversation = server.create("codex-local", "model-x", "low")
        self.assertEqual(server.turn(conversation, "say:hi final").names()[-1], "turn_completed")
        self.assertEqual(server.turn(conversation, "replay:not-logged-in").names()[-1], "turn_failed")
        self.assertEqual([invocation["key_names"] for invocation in self.ws.invocations()], [[], []])
        server.stop()
        for path in self.ws.root.rglob("*"):
            if path.is_file():
                for value in secrets.values():
                    self.assertNotIn(value.encode(), path.read_bytes(), path)


class SessionTests(CodexCase):
    def test_a_lost_session_is_an_explicit_error_and_never_a_fresh_session(self):
        server = self.serve()
        conversation = server.create("codex-local", "model-x", "high")
        server.turn(conversation, "say:alpha final")
        self.assertEqual(server.turn(conversation, "count say:beta final").text(), said("turns=1", "beta"))
        thread = self.native(conversation)["thread_id"]
        read_before = server.read(conversation)
        self.assertEqual([message["text"] for message in read_before["messages"]],
                         ["say:alpha final", said("alpha"), "count say:beta final", said("turns=1", "beta")])

        server.stop()
        shutil.rmtree(self.ws.stub_dir / "sessions")  # Codex's own record of the thread is gone
        server = self.serve()
        self.assertEqual(server.read(conversation), read_before)
        for _ in range(2):  # the first failure does not turn the next send into a fresh session either
            lost = server.turn(conversation, "say:fabricated final")
            self.assertEqual(lost.names(), ["turn_started", "turn_failed"])
            failure = lost.events[-1][1]
            self.assertEqual((failure["error_code"], failure["reason"], failure["next_actor"]),
                             ("session_unavailable", "runtime session unavailable", "agent"))
            self.assertEqual(self.ws.invocations()[-1]["argv"], launch_line("model-x", "high", thread))
        self.assertEqual(self.threads(), [])
        self.assertEqual(self.native(conversation), {"thread_id": thread})
        read = server.read(conversation)  # the earlier messages, then two unanswered ones and no reply
        self.assertEqual(read["messages"], [*read_before["messages"],
                                            asked(3, "say:fabricated final", "failed", "session_unavailable"),
                                            asked(4, "say:fabricated final", "failed", "session_unavailable")])
        self.assertEqual(read["next_actor"], "agent")

        self.codex.unlink()  # and now the CLI itself
        launched = len(self.ws.invocations())
        gone = server.turn(conversation, "say:fabricated final")
        self.assertEqual((gone.names(), gone.events[-1][1]["error_code"]),
                         (["turn_started", "turn_failed"], "runtime_not_installed"))
        self.assertEqual(len(self.ws.invocations()), launched)


class OutcomeTests(CodexCase):
    def test_only_codex_own_end_of_turn_line_decides_the_outcome(self):
        server = self.serve()
        progress = [event["item"]["text"] for event in PROFILE["runs"]["command-failed"]["stdout"]
                    if event.get("item", {}).get("type") == "agent_message"]
        cases = [  # prompt, final event, error code, text delivered
            ("say:ok final", "turn_completed", None, said("ok")),
            ("replay:command-failed", "turn_completed", None, said(*progress)),  # a failed command ends nothing
            ("replay:not-logged-in", "turn_failed", "runtime_not_logged_in", ""),  # nor do its reconnect errors
            ("replay:model-not-found", "turn_failed", "model_or_effort_rejected", ""),
            ("replay:effort-unsupported", "turn_failed", "effort_unsupported", ""),
            ("replay:effort-invalid-value", "turn_failed", "model_or_effort_rejected", ""),
            ("say:part exit:1", "turn_failed", "runtime_failed", said("part")),
            ("say:part final exit:1", "turn_failed", "runtime_failed", said("part")),
            ("say:part", "turn_failed", "runtime_failed", said("part")),
        ]
        self.assertEqual(len(progress), 2)
        for prompt, final, code, text in cases:
            with self.subTest(prompt=prompt):
                conversation = server.create("codex-local", "model-x", "medium")
                stream = server.turn(conversation, prompt)
                self.assertEqual([name for name in stream.names() if name in FINALS], [final])
                self.assertEqual((stream.names()[-1], stream.events[-1][1].get("error_code")), (final, code))
                self.assertEqual(stream.text(), text)
                read = server.read(conversation)
                if final == "turn_completed":
                    self.assertEqual((read["messages"], read["next_actor"]),
                                     ([asked(1, prompt), replied(1, text)], "user"))
                    self.assertEqual(self.ws.turn_log(conversation, 1), saved_turn(prompt, reply=text))
                else:  # whatever was delivered before the failure is not saved as a reply
                    self.assertEqual(stream.events[-1][1]["reason"], REASONS[code])
                    self.assertEqual((read["messages"], read["next_actor"]),
                                     ([asked(1, prompt, "failed", code)], "agent"))
                    self.assertEqual(self.ws.turn_log(conversation, 1), saved_turn(prompt, "failed", code))
                self.assertEqual(len(self.launches(conversation)), 1)
        self.assertEqual(len(self.ws.invocations()), len(cases))  # one launch per request, none retried


class LifecycleTests(CodexCase):
    def test_simultaneous_turns_and_resume_after_a_cancelled_first_turn(self):
        server = self.serve()
        a, b = (server.create("codex-local", "model-x", "low") for _ in range(2))
        stream_a = server.stream(a, "say:a1 hold:a say:a2 final")
        stream_b = server.stream(b, "say:b1 hold:b say:b2 final")
        pids = self.ws.hold_pid("a"), self.ws.hold_pid("b")
        stream_a.wait_for("text"), stream_b.wait_for("text")
        self.assertTrue(all(map(pid_alive, pids)))  # both are waiting at the same time
        self.ws.release("a"), self.ws.release("b")
        for stream, text in ((stream_a.finish(), said("a1", "a2")), (stream_b.finish(), said("b1", "b2"))):
            self.assertEqual(stream.names(), ["turn_started", "text", "text", "turn_completed"])
            self.assertEqual(stream.text(), text)  # each conversation received only its own text
        self.assertNotEqual(self.native(a), self.native(b))

        c = server.create("codex-local", "model-x", "low")
        held = server.stream(c, "say:c1 hold:c say:c2 final")
        held.wait_for("text")
        pid = self.ws.hold_pid("c")
        self.assertEqual(server.post(f"/v1/conversations/{c}/cancel").status_code, 200)
        self.assertEqual(held.text(), said("c1"))  # delivered before the cancel, and not saved as a reply
        saved = server.read(c)
        self.assertEqual((saved["messages"], saved["next_actor"]),
                         ([asked(1, "say:c1 hold:c say:c2 final", "cancelled")], "agent"))
        wait_until(lambda: not pid_alive(pid), "the cancelled stand-in to be gone")
        self.assertEqual(held.finish().names(), ["turn_started", "text", "turn_cancelled"])

        thread = self.native(c)["thread_id"]  # saved from Codex's first line, before the turn was cancelled
        after = server.turn(c, "count say:d final")
        self.assertEqual((after.names()[-1], after.text()), ("turn_completed", said("turns=1", "d")))
        self.assertEqual(self.ws.invocations()[-1]["argv"], launch_line("model-x", "low", thread))


if __name__ == "__main__":
    if sys.argv[1:2] == [STAND_IN]:
        sys.exit(stand_in(sys.argv[2:]))
    unittest.main()
