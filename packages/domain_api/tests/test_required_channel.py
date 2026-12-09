"""App-required invocation cannot degrade to standalone local execution."""
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import threading
from unittest.mock import patch

import anyio
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client

from packages.domain_api import generate, invoke, mcp_server
from packages.domain_api.invocation_channel import (
    ADDRESS_ENV, TOKEN_ENV, SCOPE_ENV, REQUIRE_CHANNEL_ARGUMENT, Authority, ChannelError, Server,
)
from .test_dispatch import DispatchCase
from .test_invocation_channel import ARGS, Ledger, SCOPE, TOKEN

ROOT = Path(__file__).resolve().parents[3]
CHANNEL_ENV = (ADDRESS_ENV, TOKEN_ENV, SCOPE_ENV)
# The child has no access to test accounts. Any accidental local invocation leaves
# an observable marker, even if its public error otherwise resembles channel failure.
GUARDED_MAIN = """
import sys
import threading
from pathlib import Path
from packages.domain_api import invoke, mcp_server
marker = Path(sys.argv[1])
def forbidden(*args, **kwargs):
    marker.write_text('unexpected local execution')
    raise RuntimeError('unexpected local execution')
invoke.Registry.begin = forbidden
invoke.Registry.refusal = forbidden
invoke.expand_skill_details = forbidden
raise SystemExit(mcp_server.main(sys.argv[2:]))
"""


class RequiredChannelTest(DispatchCase):
    def environment(self, **fields):
        return {**{key: value for key, value in os.environ.items() if key not in CHANNEL_ENV}, **fields}

    def configured(self, address, token=TOKEN):
        return self.environment(**{ADDRESS_ENV: address, TOKEN_ENV: token, SCOPE_ENV: json.dumps(SCOPE)})

    def stdio_calls(self, environment, *, standalone=False, repeat=False):
        marker = self.scratch / "local-execution"
        arguments = (['-m', 'packages.domain_api.mcp_server'] if standalone else
                     ['-c', GUARDED_MAIN, str(marker), REQUIRE_CHANNEL_ARGUMENT])
        parameters = StdioServerParameters(command=sys.executable, args=arguments, cwd=ROOT, env=environment)
        async def run():
            with anyio.fail_after(15), (self.scratch / "stdio-errors").open("w") as errors:
                async with stdio_client(parameters, errlog=errors) as (read, write):
                    async with ClientSession(read, write) as session:
                        await session.initialize()
                        loaded = await session.call_tool("expand_skill_details", {"name": "weather"},
                                                         meta={"claudecode/toolUseId": "load"})
                        called = None if standalone else await session.call_tool(
                            "probe", ARGS, meta={"claudecode/toolUseId": "task"})
                        if repeat:
                            again = await session.call_tool("probe", ARGS, meta={"claudecode/toolUseId": "task"})
                            self.assertEqual(again.content, called.content)
                            self.assertFalse(again.isError)
                        return loaded, called
        answer = anyio.run(run)
        self.assertFalse(marker.exists(), "required app mode fell back to local execution")
        return answer

    def test_required_constructor_rejects_absent_config_before_registry_creation(self):
        with patch.dict(os.environ, self.environment(), clear=True), patch.object(invoke, "Registry") as registry:
            with self.assertRaises(ChannelError):
                mcp_server.ToolServer(require_invocation_channel=True)
            registry.assert_not_called()

    def test_actual_launcher_required_flag_rejects_absent_partial_and_malformed_config(self):
        malformed = [self.environment(), self.environment(**{ADDRESS_ENV: "127.0.0.1:1234"}),
                     {**self.configured("127.0.0.1:1234"), SCOPE_ENV: "not-json"},
                     self.configured("127.0.0.1:70000"), self.configured("127.0.0.1:1234", token="")]
        for env in malformed:
            with self.subTest(keys=sorted(key for key in CHANNEL_ENV if key in env)):
                completed = subprocess.run([str(ROOT / "bin" / "pa-tools"), REQUIRE_CHANNEL_ARGUMENT], cwd=ROOT,
                                           env=env, input="", text=True, capture_output=True, timeout=15)
                self.assertEqual(completed.returncode, 1)
                self.assertEqual(completed.stdout, "")
                self.assertEqual(completed.stderr, "Task invocation is unavailable.\n")
        self.assertEqual(self.launches(), [])

    def assert_unavailable(self, answers):
        for answer in answers:
            self.assertTrue(answer.isError)
            text = answer.content[0].text
            self.assertIn("The request could not finish.", text)
            for private in (TOKEN, SCOPE["conversation_id"], SCOPE["launch_id"], "127.0.0.1", "/Users/"):
                self.assertNotIn(private, text)

    def test_unreachable_channel_cannot_fall_back_for_loader_or_task(self):
        with socket.socket() as unavailable:
            unavailable.bind(("127.0.0.1", 0))  # reserved port with no listener
            address = "127.0.0.1:%d" % unavailable.getsockname()[1]
            self.assert_unavailable(self.stdio_calls(self.configured(address)))
        self.assertEqual(self.launches(), [])

    def test_failed_acknowledgment_or_wrong_token_never_executes_locally_or_remotely(self):
        ledger = Ledger(self.scratch / "ledger", before=lambda record: (_ for _ in ()).throw(OSError("no durable ack")))
        authority = Authority(scope=SCOPE, registry=invoke.Registry(definitions=self.definitions, root=self.root),
                              ledger=ledger, on_child=lambda child: None)
        server = Server(authority, TOKEN)
        self.addCleanup(server.close)
        for token in (TOKEN, "wrong-token"):
            self.assert_unavailable(self.stdio_calls(self.configured(server.address, token=token)))
        self.assertEqual(ledger.records(), [])
        self.assertEqual(self.launches(), [])

    def test_no_flag_standalone_still_reads_exact_skill_without_any_channel_config(self):
        loaded, called = self.stdio_calls(self.environment(), standalone=True)
        self.assertFalse(loaded.isError)
        self.assertEqual(loaded.content[0].text, generate.skill_text("weather"))
        self.assertIsNone(called)
        self.assertEqual(self.launches(), [])

    def test_no_flag_partial_config_also_fails_closed(self):
        completed = subprocess.run([sys.executable, "-m", "packages.domain_api.mcp_server"], cwd=ROOT,
                                   env=self.environment(**{TOKEN_ENV: TOKEN}), input="", text=True,
                                   capture_output=True, timeout=15)
        self.assertEqual(completed.returncode, 1)
        self.assertEqual(completed.stderr, "Task invocation is unavailable.\n")
        self.assertEqual(completed.stdout, "")


    def test_required_subprocess_uses_ledger_and_duplicate_identity_executes_once(self):
        ledger = Ledger(self.scratch / "ledger")
        authority = Authority(scope=SCOPE, registry=invoke.Registry(definitions=self.definitions, root=self.root),
                              ledger=ledger, on_child=lambda child: None)
        server = Server(authority, TOKEN)
        self.addCleanup(server.close)
        loaded, called = self.stdio_calls(self.configured(server.address), repeat=True)
        self.assertEqual(loaded.content[0].text, generate.skill_text("weather"))
        self.assertEqual(json.loads(called.content[0].text), {"status": "ok", "data": {"facts": [1, 2]}})
        self.assertEqual(len(self.launches()), 1)
        self.assertEqual([record["binding"]["host_call_id"] for record in ledger.records()],
                         ["load", "load", "task", "task"])

    def test_malformed_acknowledgment_is_generic_and_cannot_fall_back(self):
        listener = socket.create_server(("127.0.0.1", 0))
        listener.settimeout(5)
        self.addCleanup(listener.close)
        replies = []
        def serve_invalid_ack():
            try:
                for _ in range(2):
                    connection, _ = listener.accept()
                    with connection, connection.makefile("rb") as reader:
                        reader.readline()
                        connection.sendall(b'{"ok":true,"result":{},"outcome":{}}\n')
                        replies.append(True)
            except OSError:
                return
        worker = threading.Thread(target=serve_invalid_ack, daemon=True)
        worker.start()
        address = "127.0.0.1:%d" % listener.getsockname()[1]
        self.assert_unavailable(self.stdio_calls(self.configured(address)))
        worker.join(5)
        self.assertFalse(worker.is_alive())
        self.assertEqual(replies, [True, True])
        self.assertEqual(self.launches(), [])
