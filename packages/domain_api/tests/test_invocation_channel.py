"""Durable invocation ordering and redelivery, using only synthetic utility work."""
import json
import os
from pathlib import Path
import socket
import threading
from unittest.mock import patch

import anyio
from mcp.shared.memory import create_connected_server_and_client_session

from packages.domain_api import errors, generate, invoke, trace
from packages.domain_api.invocation_channel import (
    ADDRESS_ENV, TOKEN_ENV, SCOPE_ENV, Authority, ChannelError, Client, Server, binding_for, execution_id,
)
from packages.domain_api.mcp_server import ToolServer
from .test_dispatch import DispatchCase

SCOPE = {"conversation_id": "synthetic-conversation", "turn": 1, "launch_id": "synthetic-launch"}
TOKEN = "synthetic-private-channel-token"
ARGS = {"operation": "read", "stdout_text": '{"facts":[1,2]}'}


class Ledger:
    """A test journal that genuinely flushes before acknowledging, reopened on recovery."""
    def __init__(self, path, before=None, after=None):
        self.path, self.before, self.after = Path(path), before, after

    def records(self):
        return [json.loads(line) for line in self.path.read_text().splitlines()] if self.path.exists() else []

    def lookup(self, identity):
        return next((item for item in reversed(self.records()) if item["execution_id"] == identity), None)

    def commit(self, record):
        if self.before:
            self.before(record)
        with self.path.open("a") as stream:
            stream.write(json.dumps(record) + "\n")
            stream.flush()
            os.fsync(stream.fileno())
        if self.after:
            self.after(record)


class Background:
    def __init__(self, work):
        self.ended, self.value, self.error = threading.Event(), None, None

        def run():
            try:
                self.value = work()
            except BaseException as error:
                self.error = error
            finally:
                self.ended.set()
        self.thread = threading.Thread(target=run, daemon=True)
        self.thread.start()

    def result(self):
        if not self.ended.wait(10):
            raise AssertionError("invocation did not settle")
        self.thread.join()
        if self.error:
            raise self.error
        return self.value


class InvocationChannelTest(DispatchCase):
    def setUp(self):
        super().setUp()
        self.ledger = Ledger(self.scratch / "invocations.jsonl")
        self.owned = []
        self.registry = invoke.Registry(definitions=self.definitions, root=self.root)
        self.authority = self.authority_for(self.ledger)

    def authority_for(self, ledger, **options):
        return Authority(scope=SCOPE, registry=self.registry, ledger=ledger,
                         on_child=self.owned.append, **options)

    def binding(self, call_id="host-call"):
        return binding_for(SCOPE, call_id)

    def call(self, call_id="host-call", name="probe", arguments=None, authority=None):
        return (authority or self.authority).invoke(self.binding(call_id), name, ARGS if arguments is None else arguments)

    def server(self, authority=None):
        server = Server(authority or self.authority, TOKEN)
        self.addCleanup(server.close)
        return Client(server.address, TOKEN, SCOPE), server

    def test_durable_begin_precedes_effect_and_exact_result_precedes_return(self):
        at_begin, at_result = threading.Event(), threading.Event()
        release_begin, release_result = threading.Event(), threading.Event()
        self.addCleanup(release_begin.set)
        self.addCleanup(release_result.set)

        def before(record):
            gate, release = (at_begin, release_begin) if record["phase"] == "begin" else (at_result, release_result)
            gate.set()
            if not release.wait(5):
                raise AssertionError("durability gate was not released")
        self.ledger.before = before
        work = Background(self.call)
        self.assertTrue(at_begin.wait(5))
        self.assertEqual(self.launches(), [])
        self.assertFalse(work.ended.is_set())
        release_begin.set()
        self.assertTrue(at_result.wait(5))
        self.assertEqual(len(self.launches()), 1)
        self.assertEqual([item["phase"] for item in self.ledger.records()], ["begin"])
        self.assertFalse(work.ended.is_set())
        release_result.set()
        answer = work.result()
        begin, settled = self.ledger.records()
        self.assertEqual(begin["arguments"], ARGS)
        self.assertEqual(begin["binding"], self.binding())
        self.assertEqual(answer, {"result": settled["result"], "outcome": settled["outcome"]})
        self.assertEqual(answer["result"], {"status": "ok", "data": {"facts": [1, 2]}})
        self.assertEqual(self.owned[0]["pid"], self.launches()[0]["pid"])

    def test_seal_waits_for_winning_begin_and_result_and_refuses_late_identity(self):
        at_begin, at_result = threading.Event(), threading.Event()
        release_begin, release_result = threading.Event(), threading.Event()
        self.addCleanup(release_begin.set)
        self.addCleanup(release_result.set)

        def before(record):
            at, release = (at_begin, release_begin) if record["phase"] == "begin" else (at_result, release_result)
            at.set()
            if not release.wait(5):
                raise AssertionError("durability gate was not released")
        self.ledger.before = before
        work = Background(self.call)
        self.assertTrue(at_begin.wait(5))
        sealing = Background(lambda: self.authority.seal(5))
        self.assertFalse(sealing.ended.is_set())
        release_begin.set()
        self.assertTrue(at_result.wait(5))
        # A zero-budget attempt deterministically closes admission even if the
        # concurrent seal has not yet acquired the lock; the result is still pending.
        self.assertIsNone(self.authority.seal(0))
        with self.assertRaisesRegex(ChannelError, "admission_closed"):
            self.call("losing-late-call")
        self.assertEqual(len(self.ledger.records()), 1)
        self.assertFalse(sealing.ended.is_set())
        release_result.set()
        answer = work.result()
        self.assertEqual(sealing.result(), {"scope": SCOPE, "drained": True,
                                          "admitted": [execution_id(self.binding())]})
        self.assertEqual(self.call(), answer)
        self.assertEqual(len(self.launches()), 1)
        self.assertEqual(len(self.ledger.records()), 2)

    def test_cancel_before_callback_seals_empty_and_late_delivery_has_no_effect(self):
        self.authority.cancel_all()
        expected = {"scope": SCOPE, "drained": True, "admitted": []}
        self.assertEqual(self.authority.seal(0), expected)
        with self.assertRaisesRegex(ChannelError, "admission_closed"):
            self.call()
        self.assertEqual(self.ledger.records(), [])
        self.assertEqual(self.launches(), [])
        self.assertEqual(self.authority.seal(0), expected)

    def test_seal_has_sorted_ids_and_returns_independent_scope_and_list(self):
        self.call("z")
        self.call("a")
        expected = {"scope": SCOPE, "drained": True,
                    "admitted": sorted(execution_id(self.binding(name)) for name in ("z", "a"))}
        actual = self.authority.seal(1)
        self.assertEqual(actual, expected)
        actual["scope"]["turn"] = 99
        actual["admitted"].clear()
        self.assertEqual(self.authority.seal(1), expected)

    def test_seal_timeout_closes_admission_but_can_later_observe_durable_completion(self):
        at_result, release = threading.Event(), threading.Event()
        self.addCleanup(release.set)

        def before(record):
            if record["phase"] == "result":
                at_result.set()
                if not release.wait(5):
                    raise AssertionError("result gate was not released")
        self.ledger.before = before
        work = Background(self.call)
        self.assertTrue(at_result.wait(5))
        self.assertIsNone(self.authority.seal(0.01))
        with self.assertRaisesRegex(ChannelError, "admission_closed"):
            self.call("after-timeout")
        release.set()
        work.result()
        self.assertEqual(self.authority.seal(1)["admitted"], [execution_id(self.binding())])

    def test_seal_timeout_behind_begin_commit_still_permanently_closes_admission(self):
        at_begin, release = threading.Event(), threading.Event()
        self.addCleanup(release.set)

        def before(record):
            if record["phase"] == "begin":
                at_begin.set()
                if not release.wait(5):
                    raise AssertionError("begin gate was not released")
        self.ledger.before = before
        work = Background(self.call)
        self.assertTrue(at_begin.wait(5))
        self.assertIsNone(self.authority.seal(0.01))
        late = Background(lambda: self.call("late-after-lock-timeout"))
        release.set()
        work.result()
        with self.assertRaisesRegex(ChannelError, "admission_closed"):
            late.result()
        self.assertEqual(len(self.launches()), 1)
        self.assertEqual(len(self.ledger.records()), 2)
        self.assertEqual(self.authority.seal(1)["admitted"], [execution_id(self.binding())])

    def test_failed_terminal_recording_never_seals_even_after_worker_ended(self):
        for failure_at in ("before", "after"):
            with self.subTest(failure_at=failure_at):
                ledger = Ledger(self.scratch / ("result-" + failure_at + ".jsonl"))

                def fail(record):
                    if record["phase"] == "result":
                        raise OSError("synthetic result acknowledgment failure")
                setattr(ledger, failure_at, fail)
                authority = self.authority_for(ledger)
                with self.assertRaisesRegex(ChannelError, "acknowledgment_failed"):
                    self.call(authority=authority)
                self.assertTrue(authority.wait(0))
                self.assertIsNone(authority.seal(1))
                setattr(ledger, failure_at, None)
                self.assertIsNone(authority.seal(1))

    def test_seal_checks_actual_terminal_facts_not_only_finished_workers(self):
        self.call()
        original_lookup = self.ledger.lookup
        for altered in (None, self.ledger.records()[0],
                        {**self.ledger.records()[-1], "binding": self.binding("wrong")},
                        {**self.ledger.records()[-1], "outcome": "uncertain"}):
            with self.subTest(altered=altered):
                self.ledger.lookup = lambda identity: altered
                self.assertTrue(self.authority.wait(0))
                self.assertIsNone(self.authority.seal(1))
        self.ledger.lookup = original_lookup
        self.assertTrue(self.authority.seal(1)["drained"])

    def test_seal_lookup_failure_and_recovered_ownership_cannot_certify_scope(self):
        self.call()
        recovered = self.authority_for(Ledger(self.ledger.path))
        self.call(authority=recovered)
        self.assertIsNone(recovered.seal(1))
        with patch.object(self.ledger, "lookup", side_effect=OSError("synthetic lookup failure")):
            self.assertIsNone(self.authority.seal(1))
        self.assertIsNone(self.authority.seal(1))

    def test_punctuated_host_id_correlates_owner_events_and_ledger_but_not_private_trace(self):
        host_id = "native:call/1"

        def own(child):
            self.assertEqual(child["call_id"], host_id)
            self.assertEqual(self.ledger.records()[-1]["binding"], self.binding(host_id))
            self.assertEqual(self.ledger.records()[-1]["phase"], "begin")
            self.assertEqual(self.launches(), [])
            self.assertEqual(os.getpgid(child["pid"]), child["pgid"])
            self.owned.append(child)

        authority = Authority(scope=SCOPE, registry=self.registry, ledger=self.ledger,
                              on_child=own, sink=self.seen.append)
        arguments = {"operation": "read", "stdout_text": "PA_READY sign in in the opened tab\n",
                     "stderr_text": "INVALID_INPUT: synthetic failure", "exit_code": 2}
        with patch.object(trace, "record", wraps=trace.record) as recorded:
            answer = self.call(host_id, arguments=arguments, authority=authority)
        self.assertEqual(answer["result"]["error"], "INVALID_INPUT")
        self.assertEqual(len(self.launches()), 1)
        self.assertEqual(self.owned, [{"call_id": host_id, "pid": self.launches()[0]["pid"],
                                      "pgid": self.launches()[0]["pid"]}])
        self.assertEqual({event["kind"] for event in self.seen}, {"progress", "readiness", "result"})
        self.assertTrue(all(event["call_id"] == host_id for event in self.seen))
        self.assertEqual([event["sequence"] for event in self.seen], list(range(1, len(self.seen) + 1)))
        self.assertTrue(all(record["binding"] == self.binding(host_id) for record in self.ledger.records()))
        recorded.assert_called_once()
        private_id = recorded.call_args.args[0]
        self.assertNotEqual(private_id, host_id)
        self.assertTrue(trace.is_call_id(private_id))
        self.assertEqual(trace.lookup(private_id)["call_id"], private_id)
        self.assertNotIn(private_id, json.dumps([answer, self.owned, self.seen, self.ledger.records()]))
        self.assertEqual(self.call(host_id, arguments=arguments, authority=authority), answer)
        self.assertEqual(len(self.launches()), 1)

    def test_failed_begin_ack_prevents_effect_even_when_begin_was_already_saved(self):
        for phase in ("before", "after"):
            with self.subTest(phase=phase):
                ledger = Ledger(self.scratch / (phase + ".jsonl"))
                setattr(ledger, phase, lambda record: (_ for _ in ()).throw(OSError("synthetic storage failure")))
                authority = self.authority_for(ledger)
                with self.assertRaises(ChannelError):
                    self.call("native:call/1", authority=authority)
                self.assertEqual(self.launches(), [])
                self.assertIsNone(authority.seal(1))
                setattr(ledger, phase, None)
                if phase == "after":
                    recovered = self.authority_for(Ledger(ledger.path))
                    self.assertEqual(self.call("native:call/1", authority=recovered)["outcome"], "uncertain")
                    self.assertEqual(self.launches(), [])

    def test_duplicate_conflict_and_distinct_calls_survive_ledger_reopen(self):
        first = self.call()
        recovered = self.authority_for(Ledger(self.ledger.path))
        self.assertEqual(self.call(authority=recovered), first)
        original = self.ledger.records()
        with self.assertRaisesRegex(ChannelError, "conflicting_call"):
            self.call(arguments={**ARGS, "stdout_text": "different"}, authority=recovered)
        self.assertEqual(self.ledger.records(), original)
        self.assertEqual(len(self.launches()), 1)
        self.assertEqual(self.call(call_id="distinct", authority=recovered), first)
        self.assertEqual(len(self.launches()), 2)

    def test_result_ack_failure_never_replays_and_returns_only_durable_facts(self):
        def fail(record):
            if record["phase"] == "result":
                raise OSError("synthetic failure before result persistence")
        self.ledger.before = fail
        with self.assertRaises(ChannelError):
            self.call()
        self.assertEqual(len(self.launches()), 1)
        self.ledger.before = None
        answer = self.call(authority=self.authority_for(Ledger(self.ledger.path)))
        self.assertEqual(answer["outcome"], "uncertain")
        self.assertTrue(answer["result"]["uncertain"])
        self.assertEqual(len(self.launches()), 1)
        self.assertEqual(self.ledger.records()[-1]["result"], answer["result"])

    def test_result_committed_but_ack_lost_is_returned_exactly_on_redelivery(self):
        def fail(record):
            if record["phase"] == "result":
                raise OSError("synthetic lost acknowledgment")
        self.ledger.after = fail
        with self.assertRaises(ChannelError):
            self.call()
        self.ledger.after = None
        answer = self.call(authority=self.authority_for(Ledger(self.ledger.path)))
        self.assertEqual(answer["result"], {"status": "ok", "data": {"facts": [1, 2]}})
        self.assertEqual(len(self.launches()), 1)

    def test_concurrent_redelivery_waits_for_original_without_repeating_effect(self):
        ready, release = threading.Event(), threading.Event()
        self.addCleanup(release.set)
        def before(record):
            if record["phase"] == "result":
                ready.set()
                if not release.wait(5):
                    raise AssertionError("result gate was not released")
        self.ledger.before = before
        first = Background(self.call)
        self.assertTrue(ready.wait(5))
        second = Background(self.call)
        self.assertFalse(second.ended.is_set())
        self.assertEqual(len(self.launches()), 1)
        release.set()
        self.assertEqual(first.result(), second.result())
        self.assertEqual(len(self.ledger.records()), 2)

    def test_skill_text_and_arbitrary_domain_strings_keep_exact_correlation(self):
        result = self.call(name="expand_skill_details", arguments={"name": "weather"})
        self.assertEqual(result["result"], generate.skill_text("weather"))
        self.assertEqual(self.ledger.records()[-1]["result"], generate.skill_text("weather"))
        literal = "/Users/synthetic/Keychain file; literal unknown_error and host-call text"
        answer = self.call(call_id="data", arguments={"operation": "read", "stdout_text": literal})
        self.assertEqual(answer["result"], {"status": "ok", "data": literal})
        self.assertNotIn(TOKEN, str(self.ledger.records()))
        self.assertEqual(len(self.launches()), 1)

    def test_no_child_owner_or_cancel_before_start_never_releases_utility(self):
        authority = Authority(scope=SCOPE, registry=self.registry, ledger=self.ledger)
        self.assertEqual(self.call(authority=authority)["outcome"], "failed")
        not_started = {"outcome": "cancelled", "result": {
            "status": "error", "error": "not_started", "message": "The request did not start."}}
        self.authority.cancel(self.binding("stopped"))
        self.assertEqual(self.call(call_id="stopped"), not_started)
        self.authority.cancel_all()
        self.assertEqual(self.call(call_id="late"), not_started)
        self.assertEqual(self.launches(), [])

    def test_remote_cancel_records_actual_uncertain_write_result_without_replay(self):
        ready = threading.Event()
        authority = self.authority_for(self.ledger, sink=lambda event: ready.set() if event["kind"] == "readiness" else None)
        client, _ = self.server(authority)
        call = client.begin("probe_write", {"operation": "slow_write", "seconds": 30}, "native:write/1")
        work = Background(call.wait)
        self.assertTrue(ready.wait(5))
        self.assertTrue(call.cancel()["cancel_requested"])
        result = work.result()
        self.assertEqual(result["error"], "cancelled")
        self.assertTrue(result["uncertain"])
        self.assertEqual(self.ledger.records()[-1]["outcome"], "uncertain")
        replay = client.begin("probe_write", {"operation": "slow_write", "seconds": 30}, "native:write/1").wait()
        self.assertEqual(replay, result)
        self.assertEqual(len(self.launches()), 1)

    def test_disconnect_before_delivery_still_records_actual_result(self):
        ready, release = threading.Event(), threading.Event()
        self.addCleanup(release.set)
        def before(record):
            if record["phase"] == "result":
                ready.set()
                if not release.wait(5):
                    raise AssertionError("result gate was not released")
        self.ledger.before = before
        client, _ = self.server()
        connection = socket.create_connection(client.address)
        request = {"version": 1, "token": TOKEN, "method": "invoke", "binding": self.binding(),
                   "name": "probe", "arguments": ARGS}
        connection.sendall((json.dumps(request) + "\n").encode())
        self.assertTrue(ready.wait(5))
        connection.close()
        release.set()
        self.assertTrue(self.authority.wait(5))
        result = client.begin("probe", ARGS, "host-call").wait()
        self.assertEqual(result, {"status": "ok", "data": {"facts": [1, 2]}})
        self.assertEqual(len(self.launches()), 1)

    def test_invalid_private_binding_token_and_partial_configuration_cannot_execute(self):
        client, server = self.server()
        wrong_token = Client(server.address, "wrong-token", SCOPE)
        wrong_scope = Client(server.address, TOKEN, {**SCOPE, "launch_id": "wrong-launch"})
        for other in (wrong_token, wrong_scope):
            with self.assertRaises(ChannelError):
                other.begin("probe", ARGS, "host-call").wait()
        with self.assertRaises(ChannelError):
            client.begin("probe", ARGS, None)
        with patch.dict(os.environ, {ADDRESS_ENV: server.address, TOKEN_ENV: "", SCOPE_ENV: json.dumps(SCOPE)}):
            with self.assertRaises(ChannelError):
                Client.from_environment()
        self.assertEqual(self.launches(), [])
        self.assertEqual(self.ledger.records(), [])

    def test_mcp_routes_expansion_and_domain_calls_only_through_acknowledged_channel(self):
        client, _ = self.server()
        tools = ToolServer(definitions={}, channel=client, sink=lambda event: self.fail("remote progress belongs to runner"))
        async def work():
            async with create_connected_server_and_client_session(tools.server) as session:
                no_id = await session.call_tool("probe", ARGS)
                self.assertTrue(no_id.isError)
                self.assertEqual(self.launches(), [])
                loaded = await session.call_tool("expand_skill_details", {"name": "weather"},
                                                meta={"claudecode/toolUseId": "load"})
                self.assertEqual(loaded.content[0].text, generate.skill_text("weather"))
                called = await session.call_tool("probe", ARGS, meta={"claudecode/toolUseId": "task"})
                return json.loads(called.content[0].text)
        self.assertEqual(anyio.run(work), {"status": "ok", "data": {"facts": [1, 2]}})
        self.assertEqual([record["binding"]["host_call_id"] for record in self.ledger.records()],
                         ["load", "load", "task", "task"])
        self.assertEqual(len(self.launches()), 1)


    def test_stop_during_child_ownership_persistence_keeps_launch_barrier_closed(self):
        owning, release = threading.Event(), threading.Event()
        self.addCleanup(release.set)
        def owner(child):
            self.owned.append(child)
            owning.set()
            if not release.wait(5):
                raise AssertionError("ownership gate was not released")
        authority = Authority(scope=SCOPE, registry=self.registry, ledger=self.ledger, on_child=owner)
        work = Background(lambda: self.call(authority=authority))
        self.assertTrue(owning.wait(5))
        self.assertEqual(self.launches(), [])
        authority.cancel(self.binding())
        release.set()
        answer = work.result()
        self.assertEqual(answer["outcome"], "cancelled")
        self.assertEqual(answer["result"], errors.not_started_summary())
        self.assertNotIn("uncertain", answer["result"])
        self.assertEqual(self.launches(), [])
        with self.assertRaises(ProcessLookupError):
            os.kill(self.owned[0]["pid"], 0)

    def test_private_connection_loss_stops_running_work_and_records_uncertainty(self):
        ready = threading.Event()
        authority = self.authority_for(self.ledger, sink=lambda event: ready.set() if event["kind"] == "readiness" else None)
        client, _ = self.server(authority)
        connection = socket.create_connection(client.address)
        request = {"version": 1, "token": TOKEN, "method": "invoke", "binding": self.binding(),
                   "name": "probe_write", "arguments": {"operation": "slow_write", "seconds": 30}}
        connection.sendall((json.dumps(request) + "\n").encode())
        self.assertTrue(ready.wait(5))
        connection.shutdown(socket.SHUT_RDWR)
        connection.close()
        self.assertTrue(authority.wait(5))
        settled = self.ledger.records()[-1]
        self.assertEqual((settled["phase"], settled["outcome"]), ("result", "uncertain"))
        self.assertEqual(settled["result"]["error"], "cancelled")
        self.assertEqual(len(self.launches()), 1)

    def test_shared_binding_validation_still_refuses_shell_and_read_to_write_calls(self):
        for identity, name, arguments in (
                ("shell", "run_task", {"tool": "probe", "arguments": ARGS}),
                ("write", "probe", {"operation": "write"}),
                ("invalid", "probe", {"operation": "read", "exit_code": "bad"})):
            result = self.call(identity, name, arguments)
            self.assertEqual(result["outcome"], "failed")
            self.assertEqual(result["result"]["status"], "rejected")
        self.assertEqual(self.launches(), [])
        self.assertEqual([item["phase"] for item in self.ledger.records()], ["begin", "result"] * 3)
