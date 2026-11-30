"""A running, seeded app for the browser run and for looking at the UI by hand.

    uv run --frozen python packages/agent/tests/e2e_seed.py [--port P] [--root DIR] [--check]

It starts the real server from ``kit`` with the ``SEED`` stand-ins on its own
storage under the ignored ``.dev/agent-web-e2e/``, fills it with the conversations
below, restarts the server once so everything shown comes from saved files, prints
the address and the folders, and then stays up until Ctrl-C. Nothing here reaches a
real runtime, a login or the default storage folder.

Every model offered is synthetic (``kit.SEED_MODELS``): each has its own effort
list, one has unknown efforts, and its label, ID and resolved ID share no words.
``stub-one`` declares that catalog. ``stub-two``'s is read by the server's catalog
driver from the stub executable, so rewriting ``catalog-stub-two.json`` in the stub
folder and refreshing in the page shows an outage, an empty list or other models.
``stub-missing`` is not installed.

Conversations, by the name used in the manifest:

- ``legacy``    written before the server starts, byte for byte in the format saved
                before the web interface existed (``kit.legacy_conversation``), with
                the stub session it resumes: completed, failed and interrupted turns.
                Its saved model, ``model-legacy``, is in no catalog.
- ``missing``   written the same way, on the runtime that is not installed; its one
                turn never launched
- ``alpha``     ``stub-one``; remembers a word; a reply of several lines
- ``beta``      ``stub-two``; its model and effort changed between turns
- ``terminal``  created and used through the terminal client
- ``troubled``  a failed turn and a cancelled turn still showing, and one failed
                turn already dismissed
- ``scroll``    enough turns to need scrolling
- ``badges``    five turns whose settings ran A, A, B, B, A
- ``empty``     created and never used

``seed.json`` in the root is the manifest: address, folders, process IDs, the
runtimes and each runtime's catalog as served, and each conversation's ID, settings,
preview and stub session. It is written once the app is ready and again after each
restart.

A file dropped in the root's ``control`` folder steers the running seed, which
removes the file when it has acted: ``restart`` stops the server as Ctrl-C would and
starts it again on the same port and storage; ``stop`` ends the seed. ``--check``
instead lists every conversation over HTTP, compares it with what was seeded and
exits.
"""
import argparse
import json
import os
import signal
import sys
import time
from datetime import datetime
from pathlib import Path

from kit import REPO, SEED_MODELS, Server, Workspace, legacy_conversation, terminal_chat, wait_until

E2E_ROOT = REPO / ".dev" / "agent-web-e2e"

LEGACY_TURNS = [
    {"text": "Remember the word quartz. remember:quartz text:I_will_remember_quartz. final",
     "status": "completed", "reply": "I will remember quartz.", "remember": ["quartz"]},
    {"text": "This one broke. text:Starting_the_work... stderr:boom exit:2",
     "status": "failed", "error_code": "runtime_failed"},
    {"text": "The server stopped during this one. text:Working hold:legacy-gone text:_done. final",
     "status": "interrupted"},
    {"text": "How many turns came before this one? count final", "status": "completed", "reply": "turns=3"},
]


class Seed:
    def __init__(self, root: Path, port: int | None):
        self.ws = Workspace(root)
        self.control = self.ws.root / "control"
        self.control.mkdir()
        self.manifest_path = self.ws.root / "seed.json"
        self.ws.install_stub("stub-one")
        self.ws.install_stub("stub-two")
        self.fixtures: dict[str, dict] = {}
        self.restarts = 0
        self.ws.catalog("stub-two", SEED_MODELS[:6], SEED_MODELS[6:])  # two pages, read by the catalog driver
        # Before the server exists: conversations from before the web interface, whose models no catalog lists.
        legacy = legacy_conversation(self.ws, "stub-one", "model-legacy", "high", LEGACY_TURNS)
        missing = legacy_conversation(self.ws, "stub-missing", "model-absent", "low", [
            {"text": "Is anyone there? say:never final", "status": "failed", "error_code": "runtime_not_installed",
             "launched": False}], created_at="2026-10-06T08:15:00.000000+00:00")
        self.server = Server(self.ws, runtimes="seed", port=port).start()
        self.server.fixed_port = self.server.port  # every restart returns to the same address
        written = "files written in the pre-upgrade format before the server started"
        self.note("legacy", legacy["id"], written, "completed, failed and interrupted turns; its stub session "
                                                   "remembers 'quartz'; its saved model is in no catalog")
        self.note("missing", missing["id"], written, "on the runtime that is not installed: one turn that never launched")

    def note(self, name: str, conversation_id: str, created_by: str, about: str) -> str:
        self.fixtures[name] = {"id": conversation_id, "created_by": created_by, "about": about}
        return conversation_id

    def say(self, conversation_id: str, text: str, expect: str = "turn_completed") -> None:
        stream = self.server.turn(conversation_id, text)
        assert stream.names()[-1] == expect, (text, stream.events, stream.rejection)

    def change(self, conversation_id: str, model: str, effort: str) -> None:
        response = self.server.settings(conversation_id, model, effort)
        assert response.status_code == 200, response.text

    def fill(self) -> None:
        server, http = self.server, "the HTTP interface, as the page uses it"

        alpha = self.note("alpha", server.create("stub-one", "nova-small", "low"), http,
                          "its stub session remembers 'cobalt'; the second reply has three lines")
        self.say(alpha, "Remember the word cobalt. remember:cobalt text:I_will_remember_cobalt. final")
        self.say(alpha, "Give me three short lines. text:First_line. nl text:Second_line. nl text:Third_line. final")

        beta = self.note("beta", server.create("stub-two", "nova-large", "high"), http,
                         "turn 1 ran as nova-large/high, turn 2 as quill/high; now nova-large/max")
        self.say(beta, "Beta opens with nova-large at high effort. text:Opened_at_high_effort. final")
        self.change(beta, "quill", "high")
        self.say(beta, "Now answer after the change. text:Answered_after_the_change. final")
        self.change(beta, "nova-large", "max")

        started = terminal_chat(server, "--runtime", "stub-two", "--model", "nova-large", "--effort", "max", lines=(
            "Hello from the terminal client. remember:terminal-word text:Hello_from_the_stub. final",))
        assert started.returncode == 0 and "New chat started." in started.stdout, started
        known = {fixture["id"] for fixture in self.fixtures.values()}
        [terminal] = [item["id"] for item in server.listed() if item["id"] not in known]
        self.note("terminal", terminal, "the terminal client, bin/agent chat",
                  "one completed turn typed in the terminal; its stub session remembers 'terminal-word'")

        troubled = self.note("troubled", server.create("stub-one", "nova-small", "low"), http,
                             "turn 2 failed and turn 3 was cancelled, both still showing; turn 4 failed and is "
                             "dismissed; turns 1 and 5 completed")
        self.say(troubled, "Troubled starts well. text:A_good_first_answer. final")
        self.say(troubled, "This turn fails after some text. text:Partial_text_that_is_never_saved stderr:boom exit:2",
                 "turn_failed")
        held = server.stream(troubled, "This turn gets cancelled. text:Working_on_it hold:seed-cancel text:_never. final")
        self.ws.hold_pid("seed-cancel")
        assert server.post(f"/v1/conversations/{troubled}/cancel").status_code == 200
        assert held.finish().names()[-1] == "turn_cancelled", held.events
        self.say(troubled, "This failed turn is already dismissed. stderr:error:_not_logged_in exit:1", "turn_failed")
        assert server.dismiss(troubled, 4).status_code == 200
        self.say(troubled, "And it recovers. text:Back_to_normal. final")

        scroll = self.note("scroll", server.create("stub-two", "nova-small", "low"), http,
                           "fourteen completed turns with replies of several lines")
        for number in range(1, 15):
            self.say(scroll, f"Scroll question {number:02d} of 14. text:Answer_{number:02d},_line_one. nl "
                             f"text:Line_two_of_answer_{number:02d}. nl text:Line_three. final")

        badges = self.note("badges", server.create("stub-one", "nova-small", "low"), http,
                           "five turns run as A, A, B, B, A: nova-small/low twice, nova-large/high twice, "
                           "nova-small/low once; the settings change at turns 3 and 5")
        for number, settings in enumerate([None, None, ("nova-large", "high"), None, ("nova-small", "low")], 1):
            if settings:
                self.change(badges, *settings)
            self.say(badges, f"Badge sequence turn {number} of 5. text:Reply_{number}_of_the_badge_sequence. final")

        self.note("empty", server.create("stub-one", "quill", "high"), http, "created and never used")

    def describe(self) -> None:
        """Complete each fixture's entry from what the server and the saved files now say."""
        listed = {item["id"]: item for item in self.server.listed()}
        for fixture in self.fixtures.values():
            item = listed[fixture["id"]]
            fixture.update({key: item[key] for key in ("runtime", "model", "effort", "created_at", "preview")})
            fixture["native_session"] = self.ws.meta(fixture["id"])["native"].get("session")

    def write_manifest(self) -> dict:
        runtimes = self.server.get("/v1/runtimes").json()["runtimes"]
        manifest = {
            "catalogs": {runtime["name"]: self.server.models(runtime["name"]).json() for runtime in runtimes},
            "ready": True, "url": self.server.url + "/", "port": self.server.port, "restarts": self.restarts,
            "seed_pid": os.getpid(), "server_pid": self.server.proc.pid, "root": str(self.ws.root),
            "storage": str(self.ws.home), "stub_dir": str(self.ws.stub_dir), "log": str(self.ws.log),
            "control": str(self.control), "repo": str(REPO), "python": sys.executable,
            "runtimes": self.server.get("/v1/runtimes").json()["runtimes"], "fixtures": self.fixtures,
        }
        pending = self.manifest_path.with_name("seed.json.tmp")
        pending.write_text(json.dumps(manifest, indent=2) + "\n")
        os.replace(pending, self.manifest_path)
        return manifest

    def restart(self) -> None:
        self.server.stop()
        self.server.start()
        self.restarts += 1
        self.describe()
        self.write_manifest()

    def check(self) -> bool:
        """List what the server now serves beside what was seeded; True when they agree."""
        listed = self.server.listed()
        by_id = {item["id"]: item for item in listed}
        ok = len(listed) == len(by_id) == len(self.fixtures) and set(by_id) == {f["id"] for f in self.fixtures.values()}
        print(f"\n{len(listed)} conversations listed over HTTP for {len(self.fixtures)} seeded:")
        for name, fixture in self.fixtures.items():
            read = self.server.read(fixture["id"])
            outcomes = [message["status"] for message in read["messages"] if message["role"] == "user"]
            settings = [f"{turn['model']}/{turn['effort']}" + ("*" if turn["dismissed"] else "") for turn in read["turns"]]
            saved = self.ws.records(fixture["id"])
            agrees = (len(read["turns"]) == len(outcomes) == len({record["turn"] for record in saved})
                      and [turn["model"] for turn in read["turns"] if turn["model"]] ==
                      [record["model"] for record in saved if record["type"] == "launch"])
            ok = ok and agrees
            print(f"  {name:9} {fixture['id']}  {read['runtime']} {read['model']}/{read['effort']}"
                  f"\n            preview: {by_id[fixture['id']]['preview']!r}"
                  f"\n            outcomes: {outcomes}\n            per-turn settings (* dismissed): {settings}"
                  f"\n            read agrees with saved records: {agrees}")
        return ok

    def announce(self) -> None:
        print(f"URL: {self.server.url}/", f"Storage: {self.ws.home}", f"Stub records: {self.ws.stub_dir}",
              f"Server log: {self.ws.log}", f"Manifest: {self.manifest_path}", f"Control: {self.control}",
              "Runtimes: " + ", ".join(f"{r['name']} [{' '.join(r['efforts'])}]" + ("" if r["installed"] else
                                       " (not installed)") for r in self.server.get("/v1/runtimes").json()["runtimes"]),
              "Conversations:", *(f"  {name:9} {f['id']}  {f['runtime']} {f['model']}/{f['effort']}  - {f['about']}"
                                  for name, f in self.fixtures.items()), sep="\n", flush=True)

    def stay(self) -> None:
        """Serve until a stop request, acting on control files; return when it is time to end."""
        stopping = []
        for signum in (signal.SIGINT, signal.SIGTERM):
            signal.signal(signum, lambda *_: stopping.append(True))
        print("\nRunning. Ctrl-C stops the server; the folders stay for inspection.", flush=True)
        while not stopping and not (self.control / "stop").exists():
            if (self.control / "restart").exists():
                self.restart()
                (self.control / "restart").unlink()
                print(f"Restarted the server (restart {self.restarts}); same address and storage.", flush=True)
            if self.server.proc.poll() is not None:
                raise SystemExit(f"The server exited on its own; see {self.ws.log}")
            time.sleep(0.05)

    def close(self) -> None:
        for marker in self.ws.stub_dir.glob("hold-*.pid"):  # a turn still held by a test
            try:
                os.kill(int(marker.read_text()), signal.SIGKILL)
            except (ProcessLookupError, ValueError):
                pass
        self.server.stop()
        (self.control / "stop").unlink(missing_ok=True)


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description="Start a seeded agent app on stub runtimes.")
    parser.add_argument("--port", type=int, help="port on 127.0.0.1 (default: a free one)")
    parser.add_argument("--root", type=Path, help="new folder for storage, stub records and the manifest "
                                                  f"(default: a dated folder under {E2E_ROOT})")
    parser.add_argument("--check", action="store_true", help="list the seeded conversations over HTTP and exit")
    args = parser.parse_args(argv)
    root = args.root.absolute() if args.root else E2E_ROOT / f"seed-{datetime.now():%Y%m%d-%H%M%S}-{os.getpid()}"
    seed = Seed(root, args.port)
    try:
        seed.fill()
        seed.restart()
        wait_until(lambda: seed.manifest_path.exists(), "the manifest")
        seed.announce()
        if args.check:
            agreed = seed.check()
            print("\nSeed check: " + ("ok" if agreed else "MISMATCH"))
            return 0 if agreed else 1
        seed.stay()
        return 0
    finally:
        seed.close()


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
