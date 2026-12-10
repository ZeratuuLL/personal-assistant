"""Real HTTP streams and server death with a synthetic managed driver and owned utility."""
import json
import os
import signal
import sys
import unittest

import httpx

from kit import Server, Workspace, pid_alive, wait_until


class ManagedHttpTests(unittest.TestCase):
    def setUp(self):
        self.ws = Workspace()
        self.addCleanup(self.ws.remove)
        self.ws.install_stub("stub-one")
        self.ws.install_stub("stub-two")
        self.addCleanup(self.end_children)
        utility = self.ws.bin / "managed-task"
        utility.write_text(f'#!{sys.executable}\n' + '''import json, os, pathlib, sys, time
root = pathlib.Path(os.environ["STUB_DIR"])
marker = json.load(sys.stdin)["marker"]
(root / ("hold-" + marker + ".pid")).write_text(str(os.getpid()))
while not (root / ("release-" + marker)).exists():
    time.sleep(0.01)
(root / ("effect-" + marker)).write_text("done")
''')
        utility.chmod(0o755)

    def end_children(self):
        for marker in self.ws.stub_dir.glob("hold-*.pid"):
            try:
                os.kill(int(marker.read_text()), signal.SIGKILL)
            except ProcessLookupError:
                pass

    def serve(self, runtimes="managed"):
        server = Server(self.ws, runtimes=runtimes).start()
        self.addCleanup(server.stop)
        return server

    def test_managed_catalog_available_and_settings_cycle_without_changing_history(self):
        server = self.serve(runtimes="bridge-managed")
        listing = server.get('/v1/runtimes').json()['runtimes']
        self.assertTrue(next(r for r in listing if r['name'] == 'stub-managed')['installed'])
        self.assertEqual(server.get('/v1/runtimes/stub-managed/models').json()['status'], 'ok')
        conversation = server.create('stub-managed')
        for runtime in ('stub-managed', 'stub-one', 'stub-managed', 'stub-two', 'stub-managed'):
            before = self.ws.records(conversation)
            response = server.post(f'/v1/conversations/{conversation}/settings',
                                   {'runtime': runtime, 'model': 'model-x', 'effort': 'low'})
            self.assertEqual(response.status_code, 200)
            self.assertEqual(self.ws.records(conversation), before)
            self.assertEqual(server.turn(conversation, 'say:answer final').names()[-1], 'turn_completed')
        self.assertEqual(len(server.read(conversation)['messages']), 10)

        records = self.ws.records(conversation)
        for managed_turn in (1, 3):
            [captured] = [record for record in records if record["type"] == "private_segment"
                          and record["source_turn"] == managed_turn]
            [evidence] = [record for record in records if record["type"] == "history_evidence"
                          and record["target_turn"] == managed_turn]
            native_turn = managed_turn + 1
            accepted = next(record for record in records if record["type"] == "private_segment"
                            and record["source_turn"] == native_turn)
            self.assertTrue(evidence["evidence"]["complete"])
            self.assertEqual([source["seq"] for source in evidence["evidence"]["private_segments"]],
                             [captured["seq"]])
            prior_messages = captured["capture"]["projected_prefix"]["messages"]
            native_messages = accepted["capture"]["projected_prefix"]["messages"]
            self.assertEqual(native_messages[:len(prior_messages) + 1],
                             [*prior_messages, {"role": "assistant", "content": "managed reply"}])

    def test_closed_stream_interrupts_owned_utility_and_next_request_still_works(self):
        server = self.serve()
        conversation = server.create('stub-managed')
        with httpx.Client(trust_env=False, timeout=5) as client, client.stream(
                'POST', server.url + f'/v1/conversations/{conversation}/turns', json={'text': 'hold:closed'}) as response:
            for line in response.iter_lines():
                if line == 'event: tool_progress':
                    break
        pid = self.ws.hold_pid('closed')
        wait_until(lambda: server.read(conversation)['messages'][0]['status'] == 'interrupted', 'stream interruption')
        wait_until(lambda: not pid_alive(pid), 'owned utility exit')
        self.assertFalse((self.ws.stub_dir / 'effect-closed').exists())
        self.assertEqual(server.turn(conversation, 'next').names()[-1], 'turn_completed')
        records = self.ws.records(conversation)
        self.assertEqual(next(r for r in records if r['type'] == 'tool_result')['outcome'], 'uncertain')

    def test_sigterm_and_sigkill_restart_stop_owned_work_without_replay(self):
        for stop in ('stop', 'kill'):
            with self.subTest(stop=stop):
                server = self.serve()
                conversation = server.create('stub-managed')
                stream = server.stream(conversation, 'hold:' + stop)
                stream.wait_for('tool_progress')
                pid = self.ws.hold_pid(stop)
                child = next(r['child'] for r in self.ws.records(conversation) if r['type'] == 'child')
                self.assertEqual(child['pid'], pid)
                getattr(server, stop)()
                stream.finish()
                reopened = self.serve()
                wait_until(lambda: not pid_alive(pid), 'owned utility stopped')
                records = self.ws.records(conversation)
                self.assertEqual(records[-1]['status'], 'interrupted')
                self.assertNotIn('reply', records[-1])
                self.assertEqual(records[-2]['outcome'], 'uncertain')
                self.assertFalse((self.ws.stub_dir / ('effect-' + stop)).exists())
                self.assertEqual(reopened.read(conversation)['messages'][0]['status'], 'interrupted')
                self.assertEqual(self.ws.records(conversation), records)
                self.assertEqual(reopened.turn(conversation, 'next').names()[-1], 'turn_completed')
                reopened.stop()
