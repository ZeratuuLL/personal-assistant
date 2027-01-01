"""Loopback HTTP interface, the browser UI's files and server lifecycle.

Routes (JSON bodies; errors are ``{"error": {"code", "message"}}``):

- ``GET /`` -> the browser UI, ``packages/app``'s ``web/index.html``; ``GET /ui/<name>`` -> a file beside it
- ``GET /v1/runtimes`` -> ``{"runtimes": [{name, efforts, installed}]}``
- ``GET /v1/runtimes/{name}/models`` -> ``{runtime, status, reason, models}``
- ``POST /v1/runtimes/{name}/models/refresh`` -> the same, asked of the runtime again
- ``POST /v1/conversations`` ``{runtime, model, effort}`` -> 201 metadata
- ``GET /v1/conversations`` -> ``{"conversations": [metadata plus title, preview and running], "follow": true,
  "picture_limits": {count, bytes}}``
- ``GET /v1/conversations/{id}`` -> metadata plus ``title``, ``next_actor``, ``messages`` and ``turns``
- ``GET /v1/conversations/{id}/pictures/{name}`` -> the picture's file
- ``POST /v1/conversations/{id}/turns`` ``{text, pictures?, timezone?, device?, location?}`` -> ``text/event-stream``
- ``GET /v1/conversations/{id}/events`` -> ``text/event-stream`` of the running turn
- ``POST /v1/conversations/{id}/settings`` ``{model, effort, runtime?}`` -> 200 metadata
- ``POST /v1/conversations/{id}/dismiss`` ``{turn}`` -> 200 ``{turn, dismissed}``
- ``POST /v1/conversations/{id}/delete`` ``{}`` -> 200 ``{id, deleted}``
- ``POST /v1/conversations/{id}/cancel`` ``{turn?}`` -> 200 once the final record is written
- ``POST /v1/conversations/{id}/left`` ``{}`` -> 200 ``{id, title}``
- ``POST /v1/titles`` ``{}`` -> 200 ``{chats, titled, already, empty, failed}``
- ``POST /v1/transcriptions`` with a recording as ``audio/mp4`` -> 200 ``{text}``
- ``GET /v1/reminders`` -> ``{list, version, reminders}``
- ``POST /v1/reminders`` ``{request_id, text, due, timezone}`` -> 201 ``{"reminder": R}``
- ``POST /v1/reminders/{id}`` ``{text?, due? with timezone?, status?}`` -> 200 ``{"reminder": R}``
- ``POST /v1/reminders/{id}/delete`` ``{}`` -> 200 ``{id, deleted}``

Metadata is ``{id, runtime, model, effort, created_at}``; ``model`` and ``effort``
are the conversation's current settings, and ``preview`` is the start of its first
user message on one line, ending in "…" at a word boundary when text was left out, or
"Picture" or "N pictures" when that message has no text.
``title`` is a short name for the chat or null, then ``preview`` names it. A first message gets one by
itself, which a later read of the list shows.
``running`` says whether the chat has a turn in progress now, and ``follow`` that this
server has the ``events`` request.
A read returns the saved messages in order and ``next_actor``, the saved owner of the
next turn: ``user`` or ``agent``. Each user message carries its
turn's ``status`` and, when the turn did not complete, the ``error_code`` and
``reason``; an assistant message exists only for a completed turn (see
``store.messages``). ``turns`` lists, per turn, the model and effort that turn was
accepted with (legacy records may lack these settings) and whether it was dismissed.

Metadata and each of ``turns`` also have ``model_name``, what a person is shown instead of the ID
in ``model`` (``_model_name``). A turn has ``model_identity`` too, the exact model, null when its
records do not say it (``store.turns``).

Each of ``turns`` also has ``calls``, its tool calls in order as ``{tool, outcome, at}``:
the tool's display name; ``completed``, ``failed``, ``cancelled`` or ``uncertain``, null while
the call runs; and how many UTF-16 code units of the turn's reply came before it. The stream
carries the same calls as ``call_started`` ``{turn, call_id, tool, at}`` and ``call_ended``
``{turn, call_id, outcome}``. A call still open when the turn ends gets no ``call_ended``.
These ``call_id`` values may differ from those of the ``tool_progress``, ``tool_readiness``
and ``tool_result`` events, so the two sets are never matched. Loading a skill's
instructions is such a call too, with the tool "Skill" and, there and in ``call_started``, one more field,
``skill``: the skill's name, or "" when the call names none of ours.

Each of ``turns`` also has ``thinking``, the blocks of the model's thinking that its provider showed,
in order as ``{text, at, after}``: ``at`` as in ``calls``, and ``after`` is how many of ``calls`` came
before the block. The stream carries them piece by piece as ``thinking`` ``{turn, index, at, after, text}``,
where ``index`` names the block; a client that joins gets each block so far in one event. For replies of
local models from before thinking was recorded, it is read from the saved provider state.

A runtime's models are its catalog (see ``model_catalog``), read from the runtime
only when asked for, never as part of ``GET /v1/runtimes``. ``status`` is ``ok``,
``unavailable`` (``reason`` then says why: ``runtime_not_installed``,
``runtime_not_logged_in``, ``catalog_timeout`` or ``catalog_failed``) or
``unsupported`` for a runtime that lists no models; ``reason`` is null otherwise.
Each model is ``{id, label, resolved_id, family, efforts, default_effort}``, with
``efforts`` null when the runtime does not say which efforts the model takes, and
``default_effort`` the suggested effort when the client has no earlier choice that the
model supports: medium or the model's middle level. An unknown runtime name is 404 ``not_found``.

A model and effort are selected when a conversation is created and when its
settings change, and every selection is checked against the catalog
(``_selection``): the model must be exactly an id in ``models`` and the effort one that
model lists. A settings change may also keep the conversation's current model while the
catalog has it in ``older``, the listed models too old for a new selection. Nothing in a request turns this off and no runtime-wide effort list
stands in for a model's own. Refusals: 400 ``invalid_request`` for a blank model,
503 ``catalog_unavailable`` when the catalog is not ``ok``, 400
``model_not_in_catalog``, and 400 ``effort_invalid`` for an effort the model does
not list or a model whose efforts are unknown. A refusal saves and launches
nothing. The ``efforts`` in ``GET /v1/runtimes`` are every documented value and
decide nothing.

``timezone`` in a turn request is the IANA zone name of the device that sent the message. The
assistant sees the local time there beside the UTC time of that turn. A missing or unknown name
is ignored: the turn then has the UTC time only.

Settings select the model and effort for the next turn. The backend and model
family stay fixed; any runtime field is refused. Unknown family permits only the
same canonical model. Model and effort are required. Validation
and mutation run under the same idle lock, so busy or invalid requests save
nothing. A running turn retains its accepted settings. A turn request itself
never carries settings (``config_immutable``); saved settings remain usable even
when a later catalog does not list them. Native continuations keep their saved session.

A turn whose backend cannot take it now is refused with 409 and saves nothing. This happens with
local models: ``local_model_not_installed``, ``local_model_files_missing`` or, while another chat's
turn holds a different local model, ``local_model_busy``.

Dismiss marks a failed, cancelled or interrupted turn as hidden for the browser
UI. Nothing is removed: the turn's records and its place in ``messages`` stay.

Delete moves an idle conversation's folder to the storage root's ``trash`` folder, so it
leaves the list for every client; a running turn refuses it with 409 ``turn_in_progress``.
No route restores it or empties the trash, and the runtime's own session data stays. A
request that was waiting on it, like any later one, gets 404 ``not_found``.

``left`` says that a client stopped showing the chat. With a turn that the title does not cover yet,
the answer waits up to ``titles.LEFT_SECONDS`` for a new one, made from the saved messages, also while a
reply runs. Otherwise it comes at once. It always holds the title saved then, and a title that could not
be made is no error.
``POST /v1/titles`` is for maintenance: it titles every chat that has a turn and no title and answers
with counts when it is done, or 503 ``titles_off`` when the title model is not set up (see ``titles``).

A turn's ``device`` and ``location`` say which device sent the message and where it was
(see ``origin``). They are held in memory for that reply's ``location`` tool only, never
saved or logged; a field not in the documented form counts as absent.

A turn's ``pictures`` are 1 to ``MAX_PICTURES`` strings, each the base64 of one JPEG file of
at most ``MAX_PICTURE_BYTES``; ``text`` may be empty only beside them. Only a turn with
pictures may use ``MAX_TURN_BODY_BYTES``, and a recording ``MAX_AUDIO_BYTES``; any other request
stays within ``MAX_BODY_BYTES``.
A refused picture is 400 ``invalid_request`` and saves and launches nothing. The check reads
the JPEG's structure up to its size (``_jpeg_size``), not the image data. ``picture_limits``
in the list gives both limits, and its presence says that this server takes pictures. A user
message with pictures has their names as ``pictures``; ``GET .../pictures/{name}`` returns
the file as ``image/jpeg``, or 404 ``not_found`` for an unknown name or a deleted conversation.

A turn stream carries ``turn_started``, ``text`` and ``thinking`` events, then one of
``turn_completed``, ``turn_failed`` or ``turn_cancelled``. ``text`` events are the
reply as it arrives and are saved only if the turn completes; the final event
carries the saved ``next_actor`` and, for a failed turn, ``error_code`` and
``reason``. While a task tool runs it also carries ``tool_progress``,
``tool_readiness`` and ``tool_result`` (see ``runner``). A turn does not depend on
its streams: when they close it runs on until it ends by itself, is cancelled or the
server stops. A server stop ends them without a final event. A comment line is written
every ``KEEPALIVE_SECONDS`` so that either side notices a lost connection while a tool
is silent.

``events`` joins the running turn, for any number of clients at once. It starts with
``turn_started``, one ``text`` with the whole reply so far if there is any, every
``call_started`` and ``call_ended`` so far with one ``thinking`` per block among them, and each
open task tool's start and latest readiness sentence, then continues with the live events. Without
a turn in progress it is 409 ``not_running``; the saved chat then has the outcome.
Cancel with a ``turn`` stops only that turn: 409 ``not_running`` when another one, or
none, is in progress.

``transcriptions`` turns one finished recording into text and does nothing else: it starts no
turn, belongs to no conversation and keeps neither the recording nor the text. Without words
the answer is an error whose message is a sentence for the person (see ``transcribe``).

A reminder is a task of the to-do list whose due value is an exact time (``packages/todo/reminders``).
R is ``{id, text, notes, due, timezone, status, revision}``: ``due`` is RFC 3339 with an offset,
``timezone`` an IANA name or null, ``status`` ``open`` or ``completed``. The list holds every open
one by time, then the 50 most recently completed, newest first. ``list`` names the to-do list and
``version`` grows with every change of it, so a client can see that nothing changed. Repeating a
``request_id`` returns the reminder it made. Refusals: 404 ``not_found``, 400 ``invalid_request``,
and 503 ``reminders_unavailable`` when the list is busy or cannot be read. The server sends no
alert; the iPhone app sets them from this list.

The listener binds 127.0.0.1 only. A request is served only when its ``Host`` names
a loopback name or the one name given with ``serve --allow-host`` (any port), which
is how a private proxy on this Mac reaches it; forwarded headers are never read.
An ``Origin`` header must name one of the same hosts, ``OPTIONS`` is always
refused, no response carries a cross-origin grant, and a POST is accepted only as
``application/json``, or ``audio/mp4`` for a recording, which a page cannot send elsewhere
without asking by ``OPTIONS`` first. So a page from another site cannot drive the service or
read from it. Every response forbids caching, framing and content loaded from elsewhere.
"""
import base64
import json
import re
import shutil
import signal
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

from filelock import FileLock, Timeout

from ..app import WEB_DIR
from ..todo import reminders
from ..todo.models import TodoError
from ..todo.store import Store as TodoStore
from . import origin, runtimes, store as storage, titles, transcribe
from .model_catalog import Catalogs, stated_name
from .api import splash, wire
from .api.usage import summarize
from .runner import Busy, Events, Turns, recover
from .runtimes.base import Refused

HOST = "127.0.0.1"
DEFAULT_PORT = 8377
ALLOWED_HOSTNAMES = ("127.0.0.1", "localhost")
MAX_BODY_BYTES = 1 << 20
MAX_PICTURES = 4
MAX_PICTURE_BYTES = 1 << 20
MAX_TURN_BODY_BYTES = 6 << 20  # the pictures as base64, plus the text
AUDIO_TYPE = "audio/mp4"
MAX_AUDIO_BYTES = 16 << 20
# The repository checkout this server runs from; runtimes work here so they find its skills.
SKILL_CHECKOUT = Path(__file__).resolve().parents[2]
# What a refusal of the to-do list means here; any other code says the list cannot be used now.
TODO_REFUSALS = {"NOT_FOUND": (404, "not_found"), "INVALID_INPUT": (400, "invalid_request"),
                 "REQUEST_ID_CONFLICT": (400, "invalid_request")}
CONFIG_FIELDS = ("runtime", "model", "effort")
KEEPALIVE_SECONDS = 2.0
# Sent with every response, whatever its status or type.
RESPONSE_HEADERS = (("Content-Security-Policy", "default-src 'self'; frame-ancestors 'none'"),
                    ("X-Content-Type-Options", "nosniff"), ("Cache-Control", "no-store"))
# The browser UI: one flat folder of files, served by name. The files belong to the sibling
# ``packages/app``, which says where they are (``WEB_DIR``); this server only serves them.
WEB_INDEX = "index.html"
WEB_TYPES = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
             ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png",
             ".ico": "image/x-icon"}
_WEB_NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]*")


class _Reply(Exception):
    def __init__(self, status: int, code: str, message: str):
        super().__init__(message)
        self.status, self.code, self.message = status, code, message


def _not_running() -> _Reply:
    return _Reply(409, "not_running", "This conversation has no turn in progress.")


def _bad_length() -> _Reply:
    return _Reply(400, "invalid_request", "The request body length is not acceptable.")


def _jpeg_size(data: bytes) -> tuple[int, int] | None:
    """Width and height from a JPEG's frame header; None without one or without the start and end markers."""
    if not data.startswith(b"\xff\xd8") or not data.endswith(b"\xff\xd9"):
        return None
    at = 2
    while at + 9 <= len(data) and data[at] == 0xFF:
        marker = data[at + 1]
        if 0xC0 <= marker <= 0xCF and marker not in (0xC4, 0xC8, 0xCC):
            height, width = int.from_bytes(data[at + 5:at + 7]), int.from_bytes(data[at + 7:at + 9])
            return (width, height) if width and height else None
        at += 2 + int.from_bytes(data[at + 2:at + 4])
    return None


def _pictures(body: dict) -> list[bytes]:
    """The JPEG files sent with a turn, in order; empty when it has none."""
    if "pictures" not in body:
        return []
    sent = body["pictures"]
    if not isinstance(sent, list) or not 1 <= len(sent) <= MAX_PICTURES:
        raise _Reply(400, "invalid_request", f"A turn takes 1 to {MAX_PICTURES} pictures.")
    pictures = []
    for encoded in sent:
        try:
            data = base64.b64decode(encoded, validate=True)
        except (TypeError, ValueError):
            data = b""
        if len(data) > MAX_PICTURE_BYTES or _jpeg_size(data) is None:
            raise _Reply(400, "invalid_request",
                         f"Each picture must be the base64 of a JPEG file of at most {MAX_PICTURE_BYTES} bytes.")
        pictures.append(data)
    return pictures


def _public(meta: dict) -> dict:
    return {**{key: meta[key] for key in ("id", "runtime", "model", "effort", "created_at")},
            "model_name": _model_name(meta["runtime"], meta["model"], meta.get("model_identity"))}


def _thinking(meta: dict, records: list[dict], turns: list[dict]) -> dict[int, list[dict]]:
    """Each turn's blocks of thinking; a local model's turn from before they were recorded has them rebuilt."""
    found = storage.thinking(records)
    earlier = {turn["turn"] for turn in turns
               if turn.get("runtime") == splash.SplashRuntime.name and turn["turn"] not in found}
    if earlier:
        rebuilt = wire.earlier_thinking(records, meta.get("continuations", {}).get("openai"))
        found.update({number: blocks for number, blocks in rebuilt.items() if number in earlier})
    return found


def _model_name(runtime: str | None, model: str | None, identity: str | None) -> str | None:
    """What clients show for a saved model. It needs no catalog, so it is there while one loads or fails
    and for a model no longer listed. A plain name such as "opus" gets a version only from ``identity``,
    what it was recorded to stand for. An ID that states no name stays as it is."""
    if model is None:
        return None
    local = next((entry.label for entry in splash.MODELS if entry.id == model), None)
    plain = model.capitalize() if re.fullmatch("[a-z]+", model) else model
    return local or stated_name(identity or model, runtime) or plain


def _hostname(url: str) -> str | None:
    """The lower-cased host name of ``url`` without its port; None when it has none."""
    try:
        return urlsplit(url).hostname
    except ValueError:
        return None


def _selection(catalogs: Catalogs, runtime, body: dict, current: str | None = None) -> dict:
    """The model and effort a request newly selects, checked against the runtime's catalog.

    Every create and every settings change passes through here and nothing in a
    request can skip it. The model must be exactly an id the catalog offers, or the
    ``current`` model of the chat being changed when the catalog lists it as older, and
    the effort one that model lists; a catalog that cannot be read, or a model whose
    efforts are unknown, refuses the selection rather than being guessed around.
    """
    model, effort = body.get("model"), body.get("effort")
    if not isinstance(model, str) or not model.strip():
        raise _Reply(400, "invalid_request", "A model name is required.")
    catalog = catalogs.get(runtime.name)
    if catalog is None or catalog["status"] != "ok":
        why = (catalog or {}).get("reason") or "this runtime lists no models"
        raise _Reply(503, "catalog_unavailable",
                     f"The runtime's model catalog is not available ({why}), so no model can be selected.")
    choices = catalog["models"] + (catalog["older"] if model == current else [])
    listed = next((entry for entry in choices if entry["id"] == model), None)
    if listed is None:
        raise _Reply(400, "model_not_in_catalog", "The model is not in the runtime's catalog.")
    efforts = listed["efforts"]
    if efforts is None:
        raise _Reply(400, "effort_invalid", "The runtime does not say which efforts this model takes.")
    if not isinstance(effort, str) or effort not in efforts:
        raise _Reply(400, "effort_invalid", f"Effort for this model must be one of: {', '.join(efforts) or '(none)'}.")
    return {"model": model, "effort": effort, "model_family": listed["family"],
            "model_identity": listed["resolved_id"] or model}


class Handler(BaseHTTPRequestHandler):
    server_version = "pa-agent"

    def do_GET(self):
        self._handle("GET")

    def do_POST(self):
        self._handle("POST")

    def do_OPTIONS(self):
        self._handle("OPTIONS")

    def end_headers(self):
        for name, value in RESPONSE_HEADERS:
            self.send_header(name, value)
        super().end_headers()

    def _handle(self, method: str) -> None:
        try:
            self._route(method)
        except _Reply as reply:
            self._json(reply.status, {"error": {"code": reply.code, "message": reply.message}})
        except storage.Missing:  # never there, or deleted while this request waited
            self._late(404, {"error": {"code": "not_found", "message": "No such conversation."}})
        except TodoError as error:
            status, code = TODO_REFUSALS.get(error.code, (503, "reminders_unavailable"))
            self._json(status, {"error": {"code": code, "message": error.message}})

    def _json(self, status: int, body) -> None:
        data = json.dumps(body).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _late(self, status: int, body) -> None:
        """An answer that took a while: whoever asked may have gone, which is no error."""
        try:
            self._json(status, body)
        except OSError:
            pass

    def _body(self, limit: int = MAX_BODY_BYTES) -> dict:
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = -1
        if not 0 <= length <= limit:
            raise _bad_length()
        if length == 0:
            return {}
        try:
            body = json.loads(self.rfile.read(length))
        except ValueError:
            body = None
        if not isinstance(body, dict):
            raise _Reply(400, "invalid_request", "The request body must be a JSON object.")
        return body

    def _audio(self) -> bytes:
        length = self.headers.get("Content-Length") or ""
        if not length.isdecimal() or int(length) == 0:
            raise _Reply(400, "invalid_request", "The request carries no recording.")
        if int(length) > MAX_AUDIO_BYTES:
            raise _Reply(413, "audio_too_large", "The recording is too long to turn into text.")
        audio = self.rfile.read(int(length))
        if len(audio) < int(length):
            raise _Reply(400, "invalid_request", "The recording did not arrive whole.")
        return audio

    def _route(self, method: str) -> None:
        hostnames = self.server.hostnames
        if _hostname("//" + self.headers.get("Host", "")) not in hostnames:
            raise _Reply(403, "host_not_allowed", "This service does not answer requests addressed to that host.")
        origin = self.headers.get("Origin")
        if origin is not None and _hostname(origin) not in hostnames:
            raise _Reply(403, "origin_not_allowed", "This service does not answer requests from that origin.")
        if method == "OPTIONS":
            raise _Reply(403, "cors_not_allowed", "This service grants no cross-origin access.")
        parts = [part for part in urlsplit(self.path).path.split("/") if part]
        wanted = AUDIO_TYPE if parts == ["v1", "transcriptions"] else "application/json"
        if method == "POST" and self.headers.get_content_type() != wanted:
            raise _Reply(415, "content_type_invalid", f"This POST request must be {wanted}.")
        store, turns = self.server.store, self.server.turns
        if method == "GET" and not parts:
            return self._static(WEB_INDEX)
        if method == "GET" and len(parts) == 2 and parts[0] == "ui":
            return self._static(parts[1])
        if (method, parts) == ("GET", ["v1", "runtimes"]):
            return self._json(200, {"runtimes": [
                {"name": runtime.name, "efforts": list(runtime.efforts),
                 "installed": not hasattr(runtime, "executable") or shutil.which(runtime.executable) is not None}
                for runtime in runtimes.available()]})
        if parts[:2] == ["v1", "runtimes"] and parts[3:4] == ["models"] and (
                (method, parts[4:]) in (("GET", []), ("POST", ["refresh"]))):
            catalog = self.server.catalogs.get(parts[2], refresh=method == "POST")
            if catalog is None:
                raise _Reply(404, "not_found", "No such runtime.")
            return self._json(200, catalog)
        if (method, parts) == ("GET", ["v1", "conversations"]):
            listed = []
            for meta in store.all():
                try:
                    listed.append({**_public(meta), "title": self.server.titles.title(meta["id"]),
                                   "preview": store.preview(meta["id"]), "running": turns.events(meta["id"]) is not None})
                except storage.Missing:  # deleted while listing
                    pass
            return self._json(200, {"conversations": listed, "follow": True,
                                    "picture_limits": {"count": MAX_PICTURES, "bytes": MAX_PICTURE_BYTES}})
        if (method, parts) == ("POST", ["v1", "conversations"]):
            return self._create(self._body())
        if method == "GET" and parts[:2] == ["v1", "conversations"] and parts[3:4] == ["pictures"] and len(parts) == 5:
            return self._picture(parts[2], parts[4])
        if (method, parts) == ("POST", ["v1", "titles"]):
            self._body()
            try:
                return self._late(200, self.server.titles.untitled())
            except titles.TitlesOff:
                raise _Reply(503, "titles_off", "The title model is not set up on the Mac.") from None
        if (method, parts) == ("POST", ["v1", "transcriptions"]):
            try:
                return self._json(200, {"text": self.server.transcriber(self._audio(), AUDIO_TYPE)})
            except transcribe.TranscriptionFailed as failure:
                raise _Reply(failure.status, failure.code, failure.message) from None
        if parts[:2] == ["v1", "conversations"] and len(parts) in (3, 4):
            meta = store.meta(parts[2])
            if method == "GET" and len(parts) == 3:
                records = store.records(meta["id"])
                usage, calls = summarize(records), storage.calls(records)
                saved_turns = storage.turns(records, meta.get("dismissed", ()),
                                            default_runtime=meta.get("original_runtime", meta["runtime"]))
                thinking = _thinking(meta, records, saved_turns)
                return self._json(200, {**_public(meta), "title": self.server.titles.title(meta["id"]),
                                        "next_actor": storage.next_actor(records),
                                        "messages": storage.messages(records),
                                        "turns": [{**turn, "model_name": _model_name(
                                                       turn.get("runtime"), turn["model"], turn["model_identity"]),
                                                   "usage": usage.get(turn["turn"]),
                                                   "calls": calls.get(turn["turn"], []),
                                                   "thinking": thinking.get(turn["turn"], [])}
                                                  for turn in saved_turns]})
            if method == "POST" and parts[3:] == ["turns"]:
                return self._turn(meta["id"], self._body(MAX_TURN_BODY_BYTES))
            if method == "GET" and parts[3:] == ["events"]:
                events = turns.events(meta["id"])
                joined = events and events.join()
                if joined is None:
                    raise _not_running()
                return self._stream(events, *joined)
            if method == "POST" and parts[3:] == ["left"]:
                self._body()
                return self._late(200, {"id": meta["id"], "title": self.server.titles.left(meta["id"])})
            if method == "POST" and parts[3:] == ["settings"]:
                return self._settings(meta, self._body())
            if method == "POST" and parts[3:] == ["dismiss"]:
                return self._dismiss(meta["id"], self._body())
            if method == "POST" and parts[3:] == ["delete"]:
                self._body()
                try:
                    turns.when_idle(meta["id"], lambda: store.delete(meta["id"]))
                except Busy:
                    raise _Reply(409, "turn_in_progress",
                                 "A chat cannot be deleted while it has a turn in progress.") from None
                return self._json(200, {"id": meta["id"], "deleted": True})
            if method == "POST" and parts[3:] == ["cancel"]:
                body = self._body()
                number = body.get("turn")
                if "turn" in body and (type(number) is not int or number < 1):
                    raise _Reply(400, "invalid_request", "A turn number must be a positive integer.")
                if not turns.cancel(meta["id"], number):
                    raise _not_running()
                return self._json(200, {"cancelled": True})
        if parts[:2] == ["v1", "reminders"]:
            return self._reminders(method, parts[2:])
        raise _Reply(404, "not_found", "No such route.")

    def _reminders(self, method: str, parts: list[str]) -> None:
        todos = TodoStore()
        if (method, parts) == ("GET", []):
            return self._json(200, reminders.listed(todos.read()))
        if (method, parts) == ("POST", []):
            body = self._body()
            return self._json(201, {"reminder": reminders.add(
                todos, **{name: body.get(name) for name in ("request_id", "text", "due", "timezone")})})
        if method == "POST" and len(parts) == 1:
            return self._json(200, {"reminder": reminders.change(todos, parts[0], self._body())})
        if method == "POST" and parts[1:] == ["delete"]:
            self._body()
            return self._json(200, {"id": reminders.delete(todos, parts[0]), "deleted": True})
        raise _Reply(404, "not_found", "No such route.")

    def _create(self, body: dict) -> None:
        runtime = runtimes.get(body.get("runtime")) if isinstance(body.get("runtime"), str) else None
        if runtime is None:
            raise _Reply(400, "runtime_unknown", "Unknown runtime; see GET /v1/runtimes.")
        selection = _selection(self.server.catalogs, runtime, body)
        self._json(201, _public(self.server.store.create(runtime.name, **selection)))

    def _static(self, name: str) -> None:
        path = WEB_DIR / name
        content_type = WEB_TYPES.get(path.suffix)
        if not _WEB_NAME.fullmatch(name) or content_type is None or not path.is_file():
            raise _Reply(404, "not_found", "No such page.")
        self._file(content_type, path.read_bytes())

    def _picture(self, conversation_id: str, name: str) -> None:
        try:
            path = self.server.store.picture_path(conversation_id, name)
        except storage.Missing:
            raise _Reply(404, "not_found", "No such picture.") from None
        self._file("image/jpeg", path.read_bytes())

    def _file(self, content_type: str, data: bytes) -> None:
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _settings(self, meta: dict, body: dict) -> None:
        if "runtime" in body:
            raise _Reply(400, "runtime_fixed", "A conversation keeps its runtime; start a new one for another runtime.")
        store, conversation_id = self.server.store, meta["id"]

        def change():
            current = store.meta(conversation_id)
            name = current["runtime"]
            runtime = runtimes.get(name) if isinstance(name, str) else None
            if runtime is None:
                raise _Reply(400, "runtime_unknown", "Unknown runtime; see GET /v1/runtimes.")
            selection = _selection(self.server.catalogs, runtime, body, current["model"])
            return store.set_settings(conversation_id, **selection)

        try:
            saved = self.server.turns.when_idle(conversation_id, change)
        except Busy:
            raise _Reply(409, "turn_in_progress",
                         "Settings cannot change while this conversation has a turn in progress.") from None
        except ValueError as error:
            if str(error) not in ("model_family_fixed", "model_family_unknown"):
                raise
            raise _Reply(400, str(error), "A conversation keeps its model family; start a new one for another family.") from None
        self._json(200, _public(saved))

    def _dismiss(self, conversation_id: str, body: dict) -> None:
        turn = body.get("turn")
        if type(turn) is not int:
            raise _Reply(400, "invalid_request", "A turn number is required.")
        status = storage.status(self.server.store.records(conversation_id), turn)
        if status is None:
            raise _Reply(404, "not_found", "No such turn.")
        if status not in storage.DISMISSIBLE:
            raise _Reply(409, "not_dismissible", "Only a failed, cancelled or interrupted turn can be dismissed.")
        self.server.store.dismiss(conversation_id, turn)
        self._json(200, {"turn": turn, "dismissed": True})

    def _turn(self, conversation_id: str, body: dict) -> None:
        if "pictures" not in body and int(self.headers.get("Content-Length") or 0) > MAX_BODY_BYTES:
            raise _bad_length()
        if any(field in body for field in CONFIG_FIELDS):
            raise _Reply(400, "config_immutable",
                         "A turn cannot set runtime, model or effort; it runs with the conversation's saved settings.")
        pictures = _pictures(body)
        if not isinstance(body.get("text"), str) or not (body["text"] or pictures):
            raise _Reply(400, "invalid_request", "A turn needs text, which may be empty only beside pictures.")
        try:
            events = self.server.turns.start(conversation_id, body["text"], pictures, body.get("timezone"),
                                             origin=origin.read(body))
        except Busy:
            raise _Reply(409, "turn_in_progress", "This conversation already has a turn in progress.") from None
        except Refused as refused:
            raise _Reply(409, refused.code, refused.message) from None
        if events.after(0, 0)[0][0][1]["turn"] == 1:   # ``turn_started``
            self.server.titles.first(conversation_id, body["text"])
        self._stream(events)

    def _stream(self, events: Events, opening=(), position: int = 0) -> None:
        """Write ``opening``, then the turn's events from ``position`` until it ends or this client leaves."""
        new, ended = list(opening), False
        try:
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.end_headers()
            while True:
                self.wfile.write("".join(f"event: {name}\ndata: {json.dumps(data)}\n\n"
                                         for name, data in new).encode("utf-8"))
                self.wfile.flush()
                if ended:
                    return
                new, ended = events.after(position, KEEPALIVE_SECONDS)
                position += len(new)
                if not new and not ended:
                    self.wfile.write(b": keepalive\n\n")
        except OSError:  # this client left; the turn runs on
            pass


class Server(ThreadingHTTPServer):
    daemon_threads = True
    # Catalog selections can arrive together while existing streams remain open.
    request_queue_size = 32

    def __init__(self, port: int, store: storage.Store, turns: Turns, allow_host: str | None = None,
                 catalogs: Catalogs | None = None, transcriber: transcribe.Transcriber | None = None,
                 title_service: titles.Titles | None = None):
        self.store, self.turns = store, turns
        self.titles = title_service or titles.Titles(store)   # without a service, no title is made
        self.transcriber = transcriber or transcribe.local()
        # Probed runtimes start where their turns run, so both see the same configuration.
        self.catalogs = catalogs or Catalogs(turns.lookup, turns.cwd)
        # Host names this server answers for, on any port; the listener itself stays on loopback.
        self.hostnames = ALLOWED_HOSTNAMES + ((allow_host.lower(),) if allow_host else ())
        super().__init__((HOST, port), Handler)


def serve(port: int = DEFAULT_PORT, allow_host: str | None = None, *, browser_installation=None,
          transcriber: transcribe.Transcriber | None = None) -> int:
    store = storage.Store(storage.home())
    lock = FileLock(str(store.lock_path), mode=0o600)
    try:
        lock.acquire(timeout=0)
    except Timeout:
        print(f"Another agent server is already using {store.root}.", file=sys.stderr)
        return 1
    try:
        recover(store)
        splash.SERVER.recover()
        title_model = titles.LocalModel(store.root)
        title_model.recover()
        turns = Turns(store, str(SKILL_CHECKOUT), runtimes.get, browser_installation=browser_installation)
        try:
            httpd = Server(port, store, turns, allow_host, transcriber=transcriber,
                           title_service=titles.Titles(store, title_model))
        except OSError as error:
            print(f"Cannot listen on {HOST}:{port}: {error.strerror or error}", file=sys.stderr)
            return 1
        for signum in (signal.SIGTERM, signal.SIGINT):
            signal.signal(signum, lambda *_: threading.Thread(target=httpd.shutdown, daemon=True).start())
        print(f"Agent server listening on http://{HOST}:{httpd.server_address[1]} (storage: {store.root})",
              file=sys.stderr, flush=True)
        if allow_host:
            print(f"Also answering requests a proxy on this Mac forwards for the host name {allow_host.lower()}.",
                  file=sys.stderr, flush=True)
        httpd.serve_forever()
        turns.shutdown()
        splash.SERVER.stop()
        httpd.titles.stop()
        httpd.catalogs.shutdown()
        httpd.server_close()
        return 0
    finally:
        lock.release()
