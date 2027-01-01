"""Short chat titles, written by a small model on this Mac.

A title is made when the chat's last turn is later than the turn its saved title covers
(``store.title``); otherwise no model is asked. Three things only put a chat in the queue of
``Titles``: its first message, a client that left it, and the one pass over chats without a title.
One worker takes one job at a time, apart from every reply. A title that cannot be made is one line
on standard error, without chat text, and the chat keeps the title it had.

``LocalModel`` is the model: Qwen3.5-4B in ``llama-server``, asked as it was measured in the
``model_experiments`` repository. The agent servers of this Mac share the one on ``PORT``. Whichever
needs it first starts it, and a server ends only the one it started. Chat text goes nowhere else.
"""
import itertools
import json
import os
import queue
import re
import subprocess
import sys
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path

import httpx

from . import procs, store as storage
from .api import splash

LEFT_SECONDS = 15.0     # a client that left a chat waits this long for its title
MAX_CHARS = 80

PORT = 18393
MODEL = "small4/Qwen3.5-4B-Q4_K_M.gguf"   # below the folder of this Mac's model files
START_SECONDS = 60.0    # for the model to load, and then to leave one alone that could not be reached
ANSWER_SECONDS = 60.0
POLL_SECONDS = 0.1
GONE_SECONDS = 1.0           # until a model that is being stopped has left the port; it took half a second

# The instruction the model was measured with. The last message of every request also names the
# language, which ``mostly_chinese`` decides: the model alone gave Chinese chats English titles, and
# told to use "the user's language" it gave English chats Chinese ones.
INSTRUCTION = ("Write a short phrase of at most 8 words that names the main topic of the chat above, "
               "like a chat title in an app's sidebar. If it covers several main topics, name each one.\n"
               "Reply with only the phrase.")
IN_ENGLISH = " Write it in English."
# "The title must be in simplified Chinese, even with much English in the chat. Only proper nouns stay in
# English: copy names of people, places, brands and products as the chat writes them, do not translate."
IN_CHINESE = ("\n标题必须用简体中文写，即使聊天里有很多英文。"
              "只有专有名词保留英文：人名、地名、品牌和产品名照抄聊天里的写法，不要翻译。")

# Lengths of chat text in units: an ASCII character is one, any other two. The examples take half of
# the model's window, and a chat within ``CHAT_UNITS`` fits in the rest.
MESSAGE_UNITS, START_UNITS, CHAT_UNITS = 600, 1000, 4000
OWN_LINE_UNITS = 140
GAP = "[…]"
_CHINESE = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff]")
_LATIN_WORD = re.compile(r"[A-Za-z][A-Za-z'\u2019]*")
# Words that make a sentence Chinese or English, whatever dishes, products or terms it names.
_CHINESE_GRAMMAR = re.compile("[的了是我你吗呢怎么什哪这那个和跟把在有要想帮请给从到为说一下不没会能更最几多]")
_ENGLISH_GRAMMAR = re.compile(r"\b(the|an?|is|are|was|do|does|did|can|could|should|what|how|why|when|where|which|who|i|my|me|you|your|"
                              r"it|this|that|to|of|for|in|on|at|and|or|with|between|from|please)\b", re.IGNORECASE)
_QUOTED = re.compile(r'"[^"]*"|“[^”]*”|「[^」]*」|《[^》]*》')
# A line that starts as a request about a text, whose own words say nothing about the person's language:
# "What does … mean?", "Translate …", "请翻译 …", "这句话是什么意思"; and a line such as "Reply to this message:" above the text.
_ENGLISH_ABOUT = re.compile(r"(?:(?:can|could|would|will) you |please |help me )*(?:(?:translate|explain|summari[sz]e)\b(?!\s*一下)|"
                            r"what (?:does|do|did|is)\b.*\bmean|how (?:do|would|should|can) (?:you|i|we) (?:say|write|read|pronounce)\b)",
                            re.IGNORECASE)
_CHINESE_ABOUT = re.compile("(?:请|帮我|帮忙|麻烦|能不能|可不可以|能|可以|你)+(?:翻译|解释|总结)|(?:翻译|解释|总结) *[:：\u4e00-\u9fff]|"
                            "这.{0,8}(?:什么意思|怎么说|怎么读)")
_INTRODUCES = re.compile(r"(?:\b(?:this|these|following|below)\b|这|下面|以下).*[:：]$", re.IGNORECASE)
_LABEL = re.compile(r"\**(?:title|标题)\**\s*[:：]\**\s*", re.IGNORECASE)
_MARKS = ("**", "**"), ("*", "*"), ("`", "`"), ('"', '"'), ("'", "'"), ("“", "”"), ("‘", "’"), ("「", "」")


class TitleFailed(Exception):
    """No title this time; the argument is a fixed reason without any chat text."""


class TitlesOff(TitleFailed):
    """The title model is not set up on this Mac."""

    def __init__(self):
        super().__init__("the title model is not set up")


def _units(text: str) -> int:
    return len(text) + sum(not c.isascii() for c in text)


def _clip(text: str) -> str:
    used = 0
    for at, c in enumerate(text):
        used += _units(c)
        if used > MESSAGE_UNITS:
            return text[:at].rstrip() + " …"
    return text


def transcript(messages: list[dict]) -> str:
    """What the model reads of ``store.messages``: a long chat is its start and its newest messages."""
    said = [f"{message['role'].capitalize()}: {_clip(message['text'].strip())}"
            for message in messages if message["text"].strip()]
    whole = "\n\n".join(said)
    if _units(whole) <= CHAT_UNITS:
        return whole
    sizes = [_units(part) + 2 for part in said]
    start, used = 1, sizes[0]
    while used + sizes[start] <= START_UNITS:
        used += sizes[start]
        start += 1
    end, used = len(said), used + _units(GAP)
    while used + sizes[end - 1] <= CHAT_UNITS:
        end -= 1
        used += sizes[end]
    return "\n\n".join([*said[:start], GAP, *said[end:]])


def mostly_chinese(messages: list[dict]) -> bool:
    """Whether the person wrote more of these messages in Chinese than in English, English terms included.

    Of a message with several lines only one counts, so that a pasted text or code does not decide: the
    first or last when it is a request about a text, else the last when that is a question or the first is
    too long to be the person's own, else the first.
    """
    balance = 0
    for message in messages:
        if message["role"] == "user" and message["text"].strip():
            lines = message["text"].strip().splitlines()
            own = next((line for line in (lines[0], lines[-1]) if _about_a_text(line)), None) or (
                lines[-1] if lines[-1].endswith(("?", "？")) or _units(lines[0]) > OWN_LINE_UNITS else lines[0])
            # Three Chinese characters say about as much as two English words.
            size = 2 * len(_CHINESE.findall(own)) + 3 * len(_LATIN_WORD.findall(own))
            balance += size if _in_chinese(own) else -size
    return balance > 0


def _about_a_text(line: str) -> bool:
    return _units(line) <= OWN_LINE_UNITS and any(
        (_ENGLISH_ABOUT.match(line), _CHINESE_ABOUT.match(line), _INTRODUCES.search(line.rstrip())))


def _in_chinese(line: str) -> bool:
    line = _QUOTED.sub("", line).strip() or line
    if _ENGLISH_ABOUT.match(line) or _CHINESE_ABOUT.match(line):
        return not _ENGLISH_ABOUT.match(line)
    return ((len(_CHINESE_GRAMMAR.findall(line)), len(_CHINESE.findall(line)))
            > (len(_ENGLISH_GRAMMAR.findall(line)), len(_LATIN_WORD.findall(line))))


def clean(answer: str) -> str:
    """The model's answer as a title: one line of at most ``MAX_CHARS``, empty when it has no words."""
    line = next((" ".join(line.split()) for line in answer.splitlines() if line.strip()), "")
    before = None
    while line != before:   # a label can be inside the marks or outside them
        before = line
        for left, right in _MARKS:
            inner = line[len(left):-len(right)]
            if line.startswith(left) and line.endswith(right) and inner and left not in inner:
                line = inner.strip()
        line = re.sub(r"[.。]$", "", line)
        line = line[label.end():] if (label := _LABEL.match(line)) else line
    if not any(c.isalnum() for c in line):
        return ""
    return line if len(line) <= MAX_CHARS else storage.shorten(line, MAX_CHARS - 1)


@dataclass
class _Job:
    conversation_id: str
    first: str | None = None    # the text of turn 1, for a title from that message alone
    until: int | None = None    # the last turn when a client left; a later one waits for the next leave
    untitled: bool = False      # only when the chat has no title yet
    outcome: str = "failed"     # or ``titled``, ``already`` or ``empty``
    done: threading.Event = field(default_factory=threading.Event)


class Titles:
    """The queue of chats to title. Without a ``model`` nothing is queued and no title is made."""

    def __init__(self, store: storage.Store, model: "LocalModel | None" = None):
        self.store, self.model = store, model
        self._jobs: queue.PriorityQueue = queue.PriorityQueue()
        self._numbers = itertools.count()
        self._stopping = self._told_off = False
        if model is not None:
            threading.Thread(target=self._work, daemon=True).start()

    def first(self, conversation_id: str, text: str) -> None:
        """Title a chat from the message of turn 1, which was just accepted."""
        if self.model is not None:
            self._add(0, _Job(conversation_id, first=text))

    def left(self, conversation_id: str) -> str | None:
        """The chat's title after a client left it, renewed first when a turn is not covered yet."""
        records = self.store.records(conversation_id)
        if self.model is not None and records and records[-1]["turn"] > self._covered(conversation_id):
            self._add(0, _Job(conversation_id, until=records[-1]["turn"])).done.wait(LEFT_SECONDS)
            self.store.meta(conversation_id)   # ``Missing`` when it was deleted meanwhile
        return self.title(conversation_id)

    def title(self, conversation_id: str) -> str | None:
        saved = self.store.title(conversation_id)
        return saved and saved["title"]

    def untitled(self) -> dict:
        """Title every chat that has a turn and no title, newest first, and count them all. ``TitlesOff``
        when the model is not set up. Messages and leaves that arrive meanwhile go first."""
        if self.model is None or not self.model.ready():
            raise TitlesOff()
        jobs = [self._add(1, _Job(meta["id"], untitled=True)) for meta in reversed(self.store.all())]
        counts = {"chats": len(jobs), "titled": 0, "already": 0, "empty": 0, "failed": 0}
        for job in jobs:
            job.done.wait()
            counts[job.outcome] += 1
        return counts

    def stop(self) -> None:
        """Make no further title and end the model this server started, without waiting for either."""
        self._stopping = True
        if self.model is not None:
            self.model.stop()

    def _covered(self, conversation_id: str) -> int:
        saved = self.store.title(conversation_id)
        return saved["turn"] if saved else 0

    def _add(self, priority: int, job: _Job) -> _Job:
        self._jobs.put((priority, next(self._numbers), job))
        return job

    def _work(self) -> None:
        while True:
            job = self._jobs.get()[2]
            try:
                if not self._stopping:
                    job.outcome = self._title(job)
            except storage.Missing:   # deleted meanwhile
                pass
            except TitlesOff as off:
                if not self._told_off:
                    self._told_off = True
                    self._tell(off)
            except TitleFailed as failure:
                self._tell(failure)
            except Exception:   # its text could hold chat text
                self._tell("unexpected error")
            finally:
                job.done.set()

    def _tell(self, reason) -> None:
        if not self._stopping:
            print(f"No chat title: {reason}.", file=sys.stderr, flush=True)

    def _title(self, job: _Job) -> str:
        # Text and covered turn come from one reading, so a later message is never counted as covered.
        if job.first is not None:
            messages, turn = [{"role": "user", "text": job.first}], 1
        else:
            records = [record for record in self.store.records(job.conversation_id)
                       if job.until is None or record["turn"] <= job.until]
            messages, turn = storage.messages(records), records[-1]["turn"] if records else 0
        if not any(message["role"] == "user" and message["text"].strip() for message in messages):
            return "empty"
        covered = self._covered(job.conversation_id)
        if turn <= covered or job.untitled and covered:
            return "already"
        title = clean(self.model.ask(transcript(messages), mostly_chinese(messages)))
        if not title:
            raise TitleFailed("the model gave none")
        self.store.set_title(job.conversation_id, title, turn)
        return "titled"


def _message(chat: str) -> dict:
    return {"role": "user", "content": f"{chat}\n\n---\n{INSTRUCTION}"}


def _setup() -> tuple[Path, Path, list[dict]]:
    """The program, the model file and the examples as messages, from this Mac's setting; else ``TitlesOff``.

    Read for every title, so that the setting can be added while a server runs. The examples are private
    and only ever read here.
    """
    try:
        setting = json.loads(splash.MODELS_FILE.read_text(encoding="utf-8"))
        model = Path(setting["models_dir"]).expanduser() / MODEL
        program, examples = (Path(setting["titles"][name]).expanduser() for name in ("server", "examples"))
        shots = [message for shot in json.loads(examples.read_text(encoding="utf-8"))
                 for message in (_message(shot["chat"]), {"role": "assistant", "content": shot["title"]})]
    except (OSError, ValueError, KeyError, TypeError):
        raise TitlesOff() from None
    if not program.is_file() or not model.is_file():
        raise TitlesOff()
    return program, model, shots


def serve_arguments(program: Path, model: Path) -> list[str]:
    return [str(program), "-m", str(model), "--host", "127.0.0.1", "--port", str(PORT),
            "-ngl", "999", "-fa", "on", "-c", "16384", "-np", "1", "--jinja", "-lm", "none", "--cache-ram", "0",
            "--sleep-idle-seconds", "600", "--no-slots", "--no-webui"]


class LocalModel:
    """The title model on ``PORT``, whoever started it, and the process of it that this server started."""

    def __init__(self, folder: Path, *, http_transport=None):
        self._transport = http_transport
        self._record = folder / "title-model.json"   # the identity of ``_process``, for ``recover``
        self._guard = threading.Lock()
        self._process: subprocess.Popen | None = None
        self._stopped = False
        self._pause_until = 0.0

    def ready(self) -> bool:
        try:
            _setup()
        except TitlesOff:
            return False
        return True

    def ask(self, chat: str, chinese: bool) -> str:
        """The model's answer, in Chinese or English, for this text of a chat; ``TitleFailed`` without one."""
        program, model, shots = _setup()
        if time.monotonic() < self._pause_until:
            raise TitleFailed("the title model could not be reached a moment ago")
        question = _message(chat)
        question["content"] += IN_CHINESE if chinese else IN_ENGLISH
        body = {"messages": [*shots, question], "temperature": 0, "max_tokens": 256,
                "chat_template_kwargs": {"enable_thinking": False}}
        with httpx.Client(base_url=f"http://127.0.0.1:{PORT}", trust_env=False, follow_redirects=False,
                          transport=self._transport) as client:
            for last in (False, True):
                self._reach(client, program, model)
                try:
                    answer = client.post("/v1/chat/completions", json=body, timeout=ANSWER_SECONDS)
                    if last or answer.status_code < 500:   # a model that is being stopped answers 503
                        break
                except httpx.TimeoutException:
                    raise TitleFailed("the title model did not answer in time") from None
                except httpx.HTTPError:   # such as the server that started it has stopped
                    if last:
                        raise TitleFailed("the connection to the title model broke") from None
                time.sleep(GONE_SECONDS)
        if answer.status_code != 200:
            raise TitleFailed(f"the title model answered with status {answer.status_code}")
        return answer.json()["choices"][0]["message"]["content"]

    def _reach(self, client: httpx.Client, program: Path, model: Path) -> None:
        """Return once the port serves our model, which is started when nothing is there."""
        deadline, started = time.monotonic() + START_SECONDS, False
        while time.monotonic() < deadline:
            try:
                answer = client.get("/props", timeout=5)   # does not wake a sleeping model
            except httpx.ConnectError:
                if not started:
                    try:
                        self._start(program, model)
                    except OSError:   # such as a program that may not be run
                        break
                    started = True
                elif self._process.poll() is not None:   # a port won by another server would answer
                    break
            except httpx.HTTPError:
                pass
            else:
                if answer.status_code == 200 and self._path(answer) == str(model):
                    return
                if answer.status_code != 503:   # 503 while it loads
                    raise TitleFailed("another program holds the title model's port")
            time.sleep(POLL_SECONDS)
        self._pause_until = time.monotonic() + START_SECONDS
        raise TitleFailed("the title model could not be reached")

    @staticmethod
    def _path(answer: httpx.Response) -> str | None:
        try:
            return answer.json()["model_path"]
        except (ValueError, KeyError, TypeError):
            return None

    def _start(self, program: Path, model: Path) -> None:
        with self._guard:
            if self._stopped:
                raise TitleFailed("the server stops")
            if self._process is not None and self._process.poll() is None:
                return
            env = {key: value for key, value in procs.clean_env(os.environ).items() if not key.startswith("LLAMA_")}
            self._process = subprocess.Popen(
                serve_arguments(program, model), cwd=self._record.parent, env=env, process_group=0,
                stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            self._record.write_text(json.dumps(procs.identity(self._process.pid)))

    def recover(self) -> None:
        """End the model an earlier server of this storage folder left behind, if it still runs."""
        try:
            child = json.loads(self._record.read_text())
        except (OSError, ValueError):   # none, or cut short by a crash
            return
        procs.terminate_owned(child)

    def stop(self) -> None:
        """End the process this server started, if it did, and start none any more."""
        with self._guard:
            self._stopped = True
            if self._process is not None and self._process.poll() is None:
                procs.terminate(self._process)
