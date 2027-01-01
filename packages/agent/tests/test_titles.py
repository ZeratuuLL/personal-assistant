"""When a chat gets a title, what the title model is sent, and the server's fields and requests for it.
Chats, examples and titles here are made up, and no test reaches a network or a model."""
import http.client
import json
import os
import shutil
import socket
import struct
import threading
import time
import unittest
import uuid
from pathlib import Path
from unittest import mock

import httpx

from packages.agent import procs, titles
from packages.agent.api import splash
from packages.agent.runner import Turns
from packages.agent.runtimes.base import AssistantMessage, Final, Text
from packages.agent.server import Server
from packages.agent.store import Missing, Store
from packages.agent.titles import LocalModel, TitleFailed, Titles, TitlesOff, clean, mostly_chinese, transcript

WORK = Path(__file__).resolve().parents[3] / ".dev" / "test-work"


def wait_until(what, condition):
    """Return once ``condition()`` holds; fail, naming ``what`` did not happen, after ten seconds."""
    deadline = time.monotonic() + 10
    while not condition():
        if time.monotonic() > deadline:
            raise AssertionError(f"did not happen: {what}")
        time.sleep(0.005)


class MadeUpModel:
    """Answers "Title N" and keeps the text it was sent; waits while ``free`` is cleared."""

    def __init__(self):
        self.asked, self.failing, self.set_up = [], False, True
        self.free, self.busy = threading.Event(), threading.Event()
        self.free.set()

    def ready(self):
        return self.set_up

    def ask(self, chat, chinese):
        if not self.set_up:
            raise TitlesOff()
        self.asked.append(chat)
        self.busy.set()
        self.free.wait(10)
        if self.failing:
            raise TitleFailed("made up")
        return f"Title {len(self.asked)}"

    def stop(self):
        pass


class TitleCase(unittest.TestCase):
    def setUp(self):
        self.root = WORK / uuid.uuid4().hex
        self.addCleanup(shutil.rmtree, self.root)
        self.store, self.model = Store(self.root), MadeUpModel()
        self.addCleanup(self.model.free.set)
        self.titles = Titles(self.store, self.model)
        printed = mock.patch("sys.stderr")
        self.stderr = printed.start()
        self.addCleanup(printed.stop)

    def chat(self, *turns):
        """A chat of these turns, each a message and how it ended: a reply, or a status, or None while it runs."""
        chat = self.store.create("made-up", "m", "low")["id"]
        for number, turn in enumerate(turns, 1):
            self.add(chat, number, *turn)
        return chat

    def add(self, chat, number, text, ending="Sure."):
        self.store.append(chat, number, "user", text=text)
        if ending in ("failed", "cancelled"):
            self.store.append(chat, number, "end", status=ending)
        elif ending:
            self.store.append(chat, number, "end", status="completed", reply=ending)

    def lines(self):
        return "".join(call.args[0] for call in self.stderr.write.call_args_list)


class RuleTests(TitleCase):
    def test_leaving_makes_a_title_only_after_a_new_turn(self):
        chat = self.chat(("A flat tire", "Patch it."))
        for _ in range(3):
            self.assertEqual(self.titles.left(chat), "Title 1")
        self.assertEqual(self.store.title(chat), {"title": "Title 1", "turn": 1})
        self.add(chat, 2, "A birthday menu", "Risotto.")
        for _ in range(2):
            self.assertEqual(self.titles.left(chat), "Title 2")
        self.assertEqual(self.model.asked, [
            "User: A flat tire\n\nAssistant: Patch it.",
            "User: A flat tire\n\nAssistant: Patch it.\n\nUser: A birthday menu\n\nAssistant: Risotto."])

    def test_a_turn_counts_however_it_ended_and_only_completed_replies_are_read(self):
        chat = self.chat(("One", "failed"), ("Two", "cancelled"), ("Three", None))
        self.store.append(chat, 3, "assistant_fragment", text="partial")
        self.store.append(chat, 3, "thinking", text="private", at=0, after=0)
        self.titles.left(chat)
        self.assertEqual(self.store.title(chat)["turn"], 3)
        self.assertEqual(self.model.asked, ["User: One\n\nUser: Two\n\nUser: Three"])

    def test_the_first_message_is_titled_from_its_own_text(self):
        chat = self.chat(("A flat tire", "Patch it."), ("Something else",))
        self.titles.first(chat, "A flat tire")
        self.assertEqual(self.titles.left(chat), "Title 2")   # waits behind it, and covers both turns
        self.assertEqual(self.model.asked[0], "User: A flat tire")

    def test_a_chat_without_text_from_the_person_gets_none(self):
        empty, picture = self.chat(), self.chat(("", "A cat."))
        self.assertIsNone(self.titles.left(empty))
        self.assertIsNone(self.titles.left(picture))
        self.assertEqual(self.model.asked, [])

    def test_a_failure_keeps_the_title_and_the_next_leave_tries_again(self):
        chat = self.chat(("A flat tire",))
        self.model.failing = True
        self.assertIsNone(self.titles.left(chat))
        self.assertEqual(self.lines().strip(), "No chat title: made up.")
        self.model.failing = False
        self.assertEqual(self.titles.left(chat), "Title 2")
        self.add(chat, 2, "More")
        self.model.failing = True
        self.assertEqual(self.titles.left(chat), "Title 2")

    def test_two_devices_that_leave_at_once_ask_once(self):
        chat, answers = self.chat(("A flat tire",)), []
        self.model.free.clear()
        leaving = [threading.Thread(target=lambda: answers.append(self.titles.left(chat))) for _ in range(2)]
        for thread in leaving:
            thread.start()
        self.model.busy.wait(10)
        self.model.free.set()
        for thread in leaving:
            thread.join(10)
        self.assertEqual((answers, len(self.model.asked)), (["Title 1", "Title 1"], 1))

    def test_a_leave_covers_only_the_turns_there_were_then(self):
        busy, chat = self.chat(("Another chat",)), self.chat(("A flat tire",))
        self.model.free.clear()
        self.titles.first(busy, "Another chat")
        self.assertTrue(self.model.busy.wait(10))
        leaving = threading.Thread(target=self.titles.left, args=(chat,))
        leaving.start()
        wait_until("the leave is queued", lambda: self.titles._jobs.qsize() == 1)
        self.add(chat, 2, "A birthday menu")   # back again before its title is made
        self.model.free.set()
        leaving.join(10)
        self.assertEqual(self.store.title(chat), {"title": "Title 2", "turn": 1})
        self.assertEqual(self.model.asked[1], "User: A flat tire\n\nAssistant: Sure.")
        self.assertEqual(self.titles.left(chat), "Title 3")

    def test_a_late_title_never_replaces_a_newer_one_or_brings_a_chat_back(self):
        chat = self.chat(("A flat tire",))
        self.store.set_title(chat, "Newer", 2)
        for turn in (1, 2):
            self.store.set_title(chat, "Late", turn)
        self.assertEqual(self.store.title(chat), {"title": "Newer", "turn": 2})
        gone, missing = self.chat(("Delete me",)), []

        def leave():
            try:
                self.titles.left(gone)
            except Missing:
                missing.append(True)
        self.model.free.clear()
        leaving = threading.Thread(target=leave)
        leaving.start()
        self.model.busy.wait(10)
        self.store.delete(gone)
        self.model.free.set()
        leaving.join(10)
        self.assertEqual(missing, [True])
        self.assertFalse((self.store.conversations / gone).exists())
        self.assertEqual(self.lines(), "")

    def test_a_title_changes_no_other_file_of_the_chat(self):
        chat = self.chat(("A flat tire",))
        files = [self.store.conversations / chat / name for name in ("meta.json", "turns.jsonl")]
        before = [(path.read_bytes(), path.stat().st_mtime_ns) for path in files]
        self.titles.left(chat)
        self.assertEqual([(path.read_bytes(), path.stat().st_mtime_ns) for path in files], before)
        self.assertEqual((self.store.conversations / chat / "title.json").stat().st_mode & 0o777, 0o600)

    def test_the_pass_titles_what_has_no_title_and_counts(self):
        older, newer, covered = self.chat(("Older",)), self.chat(("Newer",)), self.chat(("Covered",), ("More",))
        self.chat()
        self.chat(("", "A cat."))
        self.store.set_title(covered, "Kept", 1)
        self.assertEqual(self.titles.untitled(), {"chats": 5, "titled": 2, "already": 1, "empty": 2, "failed": 0})
        self.assertEqual([self.titles.title(chat) for chat in (newer, older, covered)], ["Title 1", "Title 2", "Kept"])
        self.assertEqual(self.titles.untitled(), {"chats": 5, "titled": 0, "already": 3, "empty": 2, "failed": 0})
        self.assertEqual(len(self.model.asked), 2)

    def test_a_leave_goes_before_the_rest_of_the_pass_which_then_skips_that_chat(self):
        oldest, _, _ = self.chat(("Oldest",)), self.chat(("Middle",)), self.chat(("Newest",))
        self.model.free.clear()
        counts = []
        whole = threading.Thread(target=lambda: counts.append(self.titles.untitled()))
        whole.start()
        self.model.busy.wait(10)
        leave = threading.Thread(target=self.titles.left, args=(oldest,))
        leave.start()
        wait_until("the leave is queued", lambda: self.titles._jobs.qsize() == 3)
        self.model.free.set()
        whole.join(10)
        leave.join(10)
        self.assertEqual(self.model.asked, [f"User: {text}\n\nAssistant: Sure." for text in ("Newest", "Oldest", "Middle")])
        self.assertEqual(counts, [{"chats": 3, "titled": 2, "already": 1, "empty": 0, "failed": 0}])

    def test_a_model_that_is_not_set_up_is_told_once(self):
        self.model.set_up = False
        chat = self.chat(("A flat tire",))
        for _ in range(2):
            self.assertIsNone(self.titles.left(chat))
        self.assertEqual(self.lines().strip(), "No chat title: the title model is not set up.")
        with self.assertRaises(TitlesOff):
            self.titles.untitled()

    def test_a_stop_makes_no_further_title(self):
        first, second = self.chat(("One",)), self.chat(("Two",))
        self.model.free.clear()
        for chat in (first, second):
            self.titles.first(chat, "One")
        self.model.busy.wait(10)
        self.titles.stop()
        self.model.free.set()
        self.titles.left(second)
        self.assertEqual(len(self.model.asked), 1)


class TextTests(unittest.TestCase):
    def test_a_long_chat_is_cut_to_its_start_and_its_newest_messages(self):
        def said(number, text):
            return {"role": ("user", "assistant")[number % 2], "text": f"{number} {text}"}
        fits = [said(number, "word " * 20) for number in range(10)]
        self.assertEqual(transcript(fits).count("\n\n"), 9)
        for text in ("word " * 60, "字" * 200, "word " * 1000):
            chat = transcript([said(number, text) for number in range(40)])
            self.assertLessEqual(titles._units(chat), titles.CHAT_UNITS)
            self.assertGreater(titles._units(chat), titles.CHAT_UNITS - titles.MESSAGE_UNITS - 20)
            parts = chat.split("\n\n")
            gap = parts.index(titles.GAP)
            numbers = [int(part.split()[1]) for part in parts if part != titles.GAP]
            self.assertEqual(numbers, [*range(gap), *range(40 - len(parts) + gap + 1, 40)])
            self.assertGreater(gap, 0)
        self.assertEqual(transcript([{"role": "user", "text": "字" * 301}]), "User: " + "字" * 300 + " …")

    def test_the_language_is_the_one_the_person_mostly_writes(self):
        long = "这是一段很长的文章，" * 30
        for chinese, *said in (
                (True, "怎么做红烧肉？"), (True, "Docker container 一直 restart，log 里说 port already in use，怎么排查？"),
                (True, "这段代码为什么报错？\n\ndf = left.merge(right, on='user_id', how='left')\nprint(len(df))"),
                (True, "for name, group in df.groupby('user_id'):\n    print(name)\n为什么报错？"),
                (True, "How long does it take?", "那加急呢？需要准备哪些材料？", "Thanks!"),
                (False, "What's the difference between 红烧肉 and 东坡肉?"), (False, "What does 加油 mean?"), (False, "Can you translate this?\n\n" + long),
                (False, long + "\n\nSummarize this in three points."), (False, "你好", "Find me a hotel in Kyoto please"),
                (True, "“How are you” 是什么意思？"), (True, "《三体》"), (True, "请翻译下面这句话：\nWhere is the nearest railway station?"),
                (True, "翻译：How are you?"), (True, "请翻译：What time is it?"),
                (True, "帮我翻译：Where is the nearest train station?"), (True, "翻译一下 What do you think about this?"),
                (True, "翻译 How are you?"), (True, "翻译 What time is it?"), (True, "翻译\nHow are you?"),
                (True, "解释 how does this work"),
                (True, "How are you doing these days?\n这句话是什么意思"),
                (True, "Explain 一下 transformer 的 attention mechanism"), (True, "How are you doing these days\n\n翻译成中文"),
                (True, "Traceback (most recent call last):\n  File x, line 1\nKeyError: 1\n\n怎么解决？"),
                (False, "What does 我不知道 mean?"), (False, "What does 我想你 mean?"), (False, "Is “我是说” too informal?"),
                (False, "Is “翻译” a noun or a verb?"), (False, "Is “什么意思” rude?"),
                (False, "What is the difference between 翻译 and 口译?"), (False, "Which is better, 百度翻译 or Google Translate?"),
                (False, "Translate this into English:\n你明天想去哪儿？"), (False, "Reply to this message:\n你明天想去哪儿？"),
                (False, "How do you say 你明天想去哪儿 in Cantonese?"), (False, "你明天想去哪儿？\nTranslate this please"),
                (False, "hi"), (False, "🙂 123"), (False, "")):
            self.assertEqual(mostly_chinese([{"role": "user", "text": text} for text in said]), chinese, said[0][:40])
        self.assertFalse(mostly_chinese([{"role": "user", "text": "Say it in Chinese"}, {"role": "assistant", "text": long}]))

    def test_the_answer_becomes_one_short_line(self):
        for answer, title in (
                ("\n  Fixing a   flat tire. \nMore", "Fixing a flat tire"), ('Title: "Flat tire"', "Flat tire"),
                ("**Flat tire.**", "Flat tire"), ("标题：红烧肉做法。", "红烧肉做法"), ("「红烧肉」", "红烧肉"),
                ('"Dune" and "Emma"', '"Dune" and "Emma"'), ("《三体》读后感", "《三体》读后感"), (" \n", ""),
                ("**Title: Flat tire**", "Flat tire"), ("**Title:** Flat tire", "Flat tire"), ("Title: **Flat tire**", "Flat tire"),
                ('Title: ""', ""), ("Title: ****", ""), ("**", ""), ("…", ""),
                ("x" * 80, "x" * 80), ("x" * 81, "x" * 79 + "…")):
            self.assertEqual(clean(answer), title)


class LocalModelTests(unittest.TestCase):
    """The request to the title model's port, with made-up answers from it."""

    def setUp(self):
        self.root = WORK / uuid.uuid4().hex
        self.addCleanup(shutil.rmtree, self.root)
        self.weights = self.root / "models" / titles.MODEL
        self.weights.parent.mkdir(parents=True)
        self.weights.touch()
        self.examples = self.root / "examples.json"
        self.examples.write_text(json.dumps([{"chat": "A: Hi\nB: Hello", "title": "Greeting"}]))
        self.setting = self.root / "local-models.json"
        self.program("exit 1")
        self.save_setting()
        for patch in (mock.patch.object(splash, "MODELS_FILE", self.setting), mock.patch.multiple(titles, POLL_SECONDS=0.01, GONE_SECONDS=0.01)):
            patch.start()
            self.addCleanup(patch.stop)
        self.requests = []
        self.props = [httpx.Response(200, json={"model_path": str(self.weights)})]
        self.answers = [httpx.Response(200, json={"choices": [{"message": {"content": "Flat tire"}}]})]
        self.model = LocalModel(self.root, http_transport=httpx.MockTransport(self.port))
        self.addCleanup(self.model.stop)

    def save_setting(self, **titles_entry):
        entry = {"server": str(self.root / "llama-server"), "examples": str(self.examples), **titles_entry}
        self.setting.write_text(json.dumps({"models_dir": str(self.root / "models"), "titles": entry}))

    def program(self, script):
        path = self.root / "llama-server"
        path.write_text(f"#!/bin/sh\n{script}\n")
        path.chmod(0o755)

    def port(self, request):
        """The next of ``props`` or ``answers``; the last one stays."""
        self.requests.append(request)
        given = self.props if request.url.path == "/props" else self.answers
        step = given.pop(0) if len(given) > 1 else given[0]
        if isinstance(step, Exception):
            raise step
        return step

    def sent(self):
        return [json.loads(request.content) for request in self.requests if request.method == "POST"]

    def test_the_request_is_the_measured_one(self):
        self.assertEqual(self.model.ask("User: A flat tire", False), "Flat tire")
        self.assertEqual([str(request.url) for request in self.requests],
                         ["http://127.0.0.1:18393/props", "http://127.0.0.1:18393/v1/chat/completions"])
        self.model.ask("User: 红烧肉", True)
        ask = "\n\n---\n" + titles.INSTRUCTION
        english, chinese = self.sent()
        self.assertEqual(chinese["messages"].pop()["content"], "User: 红烧肉" + ask + titles.IN_CHINESE)
        self.assertEqual(chinese, {**english, "messages": english["messages"][:-1]})
        self.assertEqual(english, {
            "messages": [{"role": "user", "content": "A: Hi\nB: Hello" + ask}, {"role": "assistant", "content": "Greeting"},
                         {"role": "user", "content": "User: A flat tire" + ask + titles.IN_ENGLISH}],
            "temperature": 0, "max_tokens": 256, "chat_template_kwargs": {"enable_thinking": False}})

    def test_chat_text_goes_only_to_our_model_file(self):
        for answer in (httpx.Response(200, json={"model_path": "/another.gguf"}), httpx.Response(200, text="Hello"),
                       httpx.Response(404)):
            self.props = [answer]
            with self.assertRaises(TitleFailed):
                self.model.ask("User: private", False)
        self.assertEqual(self.sent(), [])

    def test_a_loading_model_is_waited_for_and_a_broken_connection_tried_once_more(self):
        self.props.insert(0, httpx.Response(503))
        self.answers.insert(0, httpx.ReadError("gone"))
        self.assertEqual(self.model.ask("User: A flat tire", False), "Flat tire")
        self.assertEqual([request.url.path for request in self.requests],
                         ["/props", "/props", "/v1/chat/completions", "/props", "/v1/chat/completions"])
        self.answers.insert(0, httpx.Response(503))   # what a model that is being stopped answers
        self.assertEqual(self.model.ask("User: A flat tire", False), "Flat tire")
        self.answers = [httpx.ReadError("gone")]
        with self.assertRaises(TitleFailed):
            self.model.ask("User: A flat tire", False)
        self.assertEqual(len(self.sent()), 6)

    def test_a_program_that_ends_at_once_pauses_further_tries(self):
        self.props = [httpx.ConnectError("nothing there")]
        for _ in range(2):
            with self.assertRaises(TitleFailed):
                self.model.ask("User: A flat tire", False)
            self.requests, tried = [], len(self.requests)
        self.assertEqual(tried, 0)

    def test_a_program_that_cannot_be_run_pauses_further_tries(self):
        (self.root / "llama-server").chmod(0o644)
        self.props = [httpx.ConnectError("nothing there")]
        for _ in range(2):
            with self.assertRaises(TitleFailed):
                self.model.ask("User: A flat tire", False)
        self.assertEqual(len(self.requests), 1)

    def test_the_process_is_started_as_set_and_ended_with_the_server_or_at_its_next_start(self):
        self.assertEqual(titles.serve_arguments(Path("/p/llama-server"), Path("/m.gguf")), [
            "/p/llama-server", "-m", "/m.gguf", "--host", "127.0.0.1", "--port", "18393", "-ngl", "999", "-fa", "on",
            "-c", "16384", "-np", "1", "--jinja", "-lm", "none", "--cache-ram", "0", "--sleep-idle-seconds", "600",
            "--no-slots", "--no-webui"])
        self.program('echo "${LLAMA_ARG_PORT+passed on} ready" > started.txt; exec sleep 60')
        ready, started = self.props[0], self.root / "started.txt"
        self.props = [httpx.ConnectError("nothing there"), httpx.Response(503), ready]
        with mock.patch.dict(os.environ, LLAMA_ARG_PORT="1"):
            self.model.ask("User: A flat tire", False)
        running = json.loads((self.root / "title-model.json").read_text())
        self.assertTrue(procs.owned(running))
        wait_until("the program runs", lambda: started.exists() and "ready" in started.read_text())
        self.assertEqual(started.read_text().strip(), "ready")
        self.model.stop()
        self.assertFalse(procs.owned(running))
        self.props = [httpx.ConnectError("nothing there")]
        with self.assertRaises(TitleFailed):   # and none starts after the stop
            self.model.ask("User: A flat tire", False)
        self.assertEqual(json.loads((self.root / "title-model.json").read_text()), running)
        left_behind = LocalModel(self.root, http_transport=httpx.MockTransport(self.port))
        self.addCleanup(left_behind.stop)
        self.props = [httpx.ConnectError("nothing there"), ready]
        left_behind.ask("User: A flat tire", False)
        LocalModel(self.root).recover()
        self.assertIsNotNone(left_behind._process.wait(10))

    def test_any_missing_part_of_the_setting_turns_titles_off(self):
        self.assertTrue(self.model.ready())
        for change in (lambda: self.save_setting(server=str(self.root / "none")), lambda: self.save_setting(examples="/none"),
                       lambda: self.setting.write_text(json.dumps({"models_dir": str(self.root / "models")})),
                       self.setting.unlink, self.weights.unlink):
            self.save_setting()
            change()
            self.assertFalse(self.model.ready())
            with self.assertRaises(TitlesOff):
                self.model.ask("User: A flat tire", False)
        self.assertEqual(self.requests, [])


class MadeUpRuntime:
    name, provider = "made-up", "made-up"

    def run(self, request, callbacks, cancel):
        callbacks.event(Text("Patch it."))
        callbacks.event(AssistantMessage("Patch it."))
        return Final(True)


class RequestTests(TitleCase):
    """The real HTTP server with a made-up backend and title model."""

    def setUp(self):
        super().setUp()
        self.server = self.serve(title_service=self.titles)

    def serve(self, **options):
        server = Server(0, self.store, Turns(self.store, "", lambda name: MadeUpRuntime()), **options)
        self.addCleanup(server.server_close)
        thread = threading.Thread(target=server.serve_forever)
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(server.shutdown)
        return server

    def ask(self, method, path, body=None, server=None):
        connection = http.client.HTTPConnection(*(server or self.server).server_address, timeout=20)
        self.addCleanup(connection.close)
        connection.request(method, "/v1" + path, None if body is None else json.dumps(body),
                           {"Content-Type": "application/json"})
        response = connection.getresponse()
        answer = response.read()
        return response.status, json.loads(answer) if response.headers["Content-Type"] == "application/json" else answer

    def test_a_first_message_gets_a_title_and_a_later_one_does_not(self):
        chat = self.chat()
        self.model.free.clear()
        status, stream = self.ask("POST", f"/conversations/{chat}/turns", {"text": "A flat tire"})
        self.assertEqual(status, 200)
        self.assertIn(b"turn_completed", stream)   # while the title is still being made
        listed = self.ask("GET", "/conversations")[1]
        self.assertTrue(listed["titles"])
        self.assertEqual([(row["title"], row["preview"]) for row in listed["conversations"]], [(None, "A flat tire")])
        self.model.free.set()
        wait_until("the first message is titled", lambda: self.store.title(chat))
        self.assertEqual(self.ask("GET", "/conversations")[1]["conversations"][0]["title"], "Title 1")
        self.assertEqual(self.ask("GET", f"/conversations/{chat}")[1]["title"], "Title 1")
        self.ask("POST", f"/conversations/{chat}/turns", {"text": "A birthday menu"})
        self.assertEqual(self.model.asked, ["User: A flat tire"])
        for _ in range(2):
            self.assertEqual(self.ask("POST", f"/conversations/{chat}/left", {}), (200, {"id": chat, "title": "Title 2"}))

    def test_leaving_an_unknown_chat_and_the_pass(self):
        self.assertEqual(self.ask("POST", "/conversations/" + "0" * 32 + "/left", {})[0], 404)
        self.chat(("A flat tire",))
        self.assertEqual(self.ask("POST", "/titles", {}),
                         (200, {"chats": 1, "titled": 1, "already": 0, "empty": 0, "failed": 0}))
        self.model.set_up = False
        self.assertEqual(self.ask("POST", "/titles", {})[0], 503)

    def test_a_page_that_closes_after_leaving_still_gets_the_chat_titled(self):
        chat = self.chat(("A flat tire",))
        self.model.free.clear()
        with mock.patch.object(self.server, "handle_error") as problem:
            connection = http.client.HTTPConnection(*self.server.server_address, timeout=20)
            connection.request("POST", f"/v1/conversations/{chat}/left", "{}", {"Content-Type": "application/json"})
            self.model.busy.wait(10)
            connection.close()
            self.model.free.set()
            wait_until("the chat is titled", lambda: self.store.title(chat))
            self.ask("GET", "/conversations")
        problem.assert_not_called()

    def test_a_client_that_is_gone_when_its_chat_was_deleted_is_no_error(self):
        chat, answered = self.chat(("A flat tire",)), threading.Event()
        self.model.free.clear()
        finish = self.server.shutdown_request
        with mock.patch.object(self.server, "handle_error") as problem, \
                mock.patch.object(self.server, "shutdown_request", lambda request: (finish(request), answered.set())):
            connection = http.client.HTTPConnection(*self.server.server_address, timeout=20)
            connection.request("POST", f"/v1/conversations/{chat}/left", "{}", {"Content-Type": "application/json"})
            self.assertTrue(self.model.busy.wait(10))
            connection.sock.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack("ii", 1, 0))
            connection.close()   # with a reset, so that the answer cannot be written
            self.store.delete(chat)
            self.model.free.set()
            self.assertTrue(answered.wait(10))
        problem.assert_not_called()

    def test_a_server_without_a_title_service_asks_no_model(self):
        plain, chat = self.serve(), self.chat()
        self.assertIn(b"turn_completed", self.ask("POST", f"/conversations/{chat}/turns", {"text": "Hi"}, plain)[1])
        self.assertEqual(self.ask("POST", f"/conversations/{chat}/left", {}, plain), (200, {"id": chat, "title": None}))
        status, answer = self.ask("POST", "/titles", {}, plain)
        self.assertEqual((status, answer["error"]["code"], self.model.asked), (503, "titles_off", []))
