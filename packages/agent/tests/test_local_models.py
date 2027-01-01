"""Local models: what is offered, how Splash is started, which turns may hold a model, and resuming a chat."""
import json
import os
import shutil
import subprocess
import unittest
import uuid
from pathlib import Path
from unittest import mock

from packages.agent import runtimes
from packages.agent.api import OpenAIRuntime, SplashRuntime, splash, wire
from packages.agent.api.transport import ProviderError
from packages.agent.model_catalog import Catalogs
from packages.agent.runner import Turns
from packages.agent.runtimes.base import Refused
from packages.agent.server import _selection
from packages.agent.store import Store

WORK = Path(__file__).resolve().parents[3] / ".dev" / "test-work"
GLIMMER, Q4, Q8 = splash.MODELS


class LocalModelTests(unittest.TestCase):
    def setUp(self):
        """A folder with every model's files, a ``splash`` command and the device file naming the folder."""
        self.root = WORK / uuid.uuid4().hex
        self.addCleanup(shutil.rmtree, self.root)
        self.models = self.root / "models"
        for name in (GLIMMER.weights, GLIMMER.pictures, Q4.weights + "/Q4.gguf", Q8.weights + "/Q8-00001-of-00002.gguf",
                     Q4.pictures):
            (self.models / name).parent.mkdir(parents=True, exist_ok=True)
            (self.models / name).touch()
        self.command = self.root / "bin" / "splash"
        self.command.parent.mkdir()
        self.command.touch(mode=0o755)
        self.device_file = self.root / "local-models.json"
        self.device_file.write_text(json.dumps({"models_dir": str(self.models)}))
        for patch in (mock.patch.dict(os.environ, PATH=str(self.command.parent)),
                      mock.patch.object(splash, "MODELS_FILE", self.device_file)):
            patch.start()
            self.addCleanup(patch.stop)

    def refusal(self, action):
        with self.assertRaises(Refused) as refused:
            action()
        return refused.exception.code

    def test_the_three_models_are_offered_and_a_chat_can_switch_among_them(self):
        catalogs = Catalogs(runtimes.get, ".")
        answer = catalogs.get("local-api")
        self.assertEqual([(entry["id"], entry["default_effort"]) for entry in answer["models"]],
                         [("muse-glimmer-1.5-30b-int4", "medium"), ("qwen4-35b-a3b-ud-q4", "high"),
                          ("qwen4-35b-a3b-q8", "high")])
        self.assertEqual(answer["older"], [])
        store, runtime = Store(self.root / "home"), SplashRuntime()

        def chosen(model, effort):
            return _selection(catalogs, runtime, {"model": model.id, "effort": effort})
        chat = store.create(runtime.name, **chosen(GLIMMER, "medium"))["id"]
        for model, effort in ((Q4, "none"), (Q8, "high"), (GLIMMER, "xhigh")):
            store.set_settings(chat, **chosen(model, effort))
            self.assertEqual((store.meta(chat)["model"], store.meta(chat)["effort"]), (model.id, effort))

    def test_splash_is_started_with_this_macs_files_and_never_the_hub(self):
        self.assertEqual(splash.serve_arguments(Q4), [
            str(self.command), "serve", "--model", "unsloth/Qwen4-35B-A3B-GGUF:UD-Q4_K_XL",
            "--model-dir", str(self.models / "qwen4-35b-a3b-ud-q4_k_xl/UD-Q4_K_XL"),
            "--mmproj", str(self.models / "qwen4-35b-a3b-mmproj-f16/mmproj-F16.gguf"),
            "--offline", "--port", "18391", "--no-webui", "--kv-format", "bf16", "--cached-states", "exact",
            "--activations", "bf16", "--max-context", "128K", "--idle-release", "10m"])

    def test_a_weights_folder_without_a_model_file_is_refused(self):
        (self.models / Q8.weights / "Q8-00001-of-00002.gguf").rename(self.models / Q8.weights / "Q8.partial")
        self.assertEqual(self.refusal(lambda: splash.serve_arguments(Q8)), "local_model_files_missing")
        self.assertTrue(splash.serve_arguments(GLIMMER))

    def test_an_unreadable_process_record_counts_as_none(self):
        with mock.patch.dict(os.environ, PA_AGENT_HOME=str(self.root / "home")):
            server = splash.SplashServer()
            server.recover()
            server.folder.mkdir(parents=True)
            (server.folder / "process.json").touch()
            server.recover()

    def test_a_message_that_cannot_run_is_refused_and_leaves_nothing_behind(self):
        store = Store(self.root / "home")
        turns = Turns(store, ".", runtimes.get)
        chat = store.create("local-api", GLIMMER.id, "low")["id"]
        self.device_file.write_text(json.dumps({"models_dir": str(self.root / "bin")}))
        for _ in range(2):   # the second is refused for the same reason, not because the chat is busy
            self.assertEqual(self.refusal(lambda: turns.start(chat, "Hello")), "local_model_files_missing")
        self.device_file.unlink()
        self.assertEqual(self.refusal(lambda: turns.start(chat, "Hello")), "local_model_files_missing")
        self.command.unlink()
        self.assertEqual(self.refusal(lambda: turns.start(chat, "Hello")), "local_model_not_installed")
        self.assertEqual(store.records(chat), [])
        self.assertIsNone(turns.events(chat))

    def test_turns_share_a_model_and_another_waits_until_all_have_ended(self):
        server = splash.SplashServer()
        first, second = server.reserve(GLIMMER), server.reserve(GLIMMER)
        self.assertEqual(self.refusal(lambda: server.reserve(Q8)), "local_model_busy")
        first()
        self.assertEqual(self.refusal(lambda: server.reserve(Q8)), "local_model_busy")
        second()
        server.reserve(Q8)
        self.assertEqual(self.refusal(lambda: server.reserve(GLIMMER)), "local_model_busy")

    def test_no_request_is_addressed_once_the_turns_own_process_has_exited(self):
        transport = splash.SplashTransport()
        transport.process = subprocess.Popen(["/bin/sleep", "60"])
        self.addCleanup(transport.process.wait)
        self.assertEqual(transport.endpoint("openai"), "http://127.0.0.1:18391/v1/responses")
        transport.process.kill()
        transport.process.wait()
        with self.assertRaises(ProviderError):
            transport.endpoint("openai")

    def test_a_saved_chat_resumes_with_its_own_instructions_after_they_changed(self):
        target = {"model": GLIMMER.id, "protocol": wire.PROTOCOLS["openai"], "credential_binding": "local"}
        earlier = {"prefix": [{"role": "developer", "content": "Earlier instructions"}], "tools": []}
        output = [{"type": "message", "role": "assistant", "status": "completed",
                   "content": [{"type": "output_text", "text": "One"}]}]
        clocks = [{"turn": 1, "text": "clock 1"}, {"turn": 2, "text": "clock 2"}]
        saved = {"version": 5, "provider": "openai", "target": target, "bootstrap": earlier,
                 "context_updates": clocks[:1],
                 "responses": [{"anchor": 1, "output": output, "output_digest": wire.digest(output)}]}
        history = [{"turn": 1, "type": "user", "text": "first"}, {"turn": 1, "type": "assistant", "text": "One"},
                   {"turn": 2, "type": "user", "text": "second"}]

        def resume(runtime):
            return wire.initial("openai", history, saved, target={**target, "model": Q8.id},
                                bootstrap=runtime.bootstrap(saved), context_updates=clocks)
        _, native, state = resume(SplashRuntime())
        self.assertEqual(native, [earlier["prefix"][0], {"role": "user", "content": "first"},
                                  {"role": "developer", "content": "clock 1"}, *output,
                                  {"role": "user", "content": "second"}, {"role": "developer", "content": "clock 2"}])
        self.assertEqual(state["bootstrap"], earlier)
        with self.assertRaises(ProviderError):   # the hosted backends still check it
            resume(OpenAIRuntime())


if __name__ == "__main__":
    unittest.main()
