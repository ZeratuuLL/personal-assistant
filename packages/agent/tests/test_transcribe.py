"""The speech step's one request and what each answer becomes, and the server's request for it.
No test here reaches a network: the step gets a made-up transport, the server a made-up step."""
import http.client
import json
import shutil
import socket
import threading
import unittest
import uuid
from email.parser import BytesParser
from email.policy import HTTP
from pathlib import Path
from unittest import mock

import httpx

from packages.agent import transcribe
from packages.agent.credentials import ApiKey, ApiKeyRequired, CredentialError
from packages.agent.runner import Turns
from packages.agent.server import MAX_AUDIO_BYTES, MAX_BODY_BYTES, MAX_TURN_BODY_BYTES, Server
from packages.agent.store import Store

WORK = Path(__file__).resolve().parents[3] / ".dev" / "test-work"


def fields(request):
    """The request's form as (name, file name, type, bytes), in order."""
    head = f"Content-Type: {request.headers['content-type']}\r\n\r\n".encode()
    form = BytesParser(policy=HTTP).parsebytes(head + request.content)
    return [(part.get_param("name", header="content-disposition"), part.get_filename(),
             part.get_content_type(), part.get_payload(decode=True)) for part in form.iter_parts()]


class LocalTests(unittest.TestCase):
    def ask(self, answer):
        self.requests = []

        def handler(request):
            self.requests.append(request)
            if isinstance(answer, Exception):
                raise answer
            return answer

        return transcribe.local(http_transport=httpx.MockTransport(handler))(b"\x00sound\xff", "audio/mp4")

    def test_the_recording_goes_only_to_this_mac_and_without_a_key(self):
        self.assertEqual(self.ask(httpx.Response(200, json={"text": " 查一下 weather\n", "seconds": 0.1})), "查一下 weather")
        [request] = self.requests
        self.assertEqual((request.method, str(request.url)),
                         ("POST", "http://127.0.0.1:18392/v1/audio/transcriptions"))
        self.assertNotIn("authorization", request.headers)
        self.assertEqual(fields(request), [("file", "recording.m4a", "audio/mp4", b"\x00sound\xff")])

    def test_each_answer_without_words_has_its_own_code(self):
        for answer, expected in [
            (httpx.Response(200, json={"text": ""}), ("no_speech", 422)),
            (httpx.Response(200, text="not json"), ("transcription_failed", 502)),
            (httpx.Response(422, json={"detail": "private"}), ("transcription_failed", 502)),
            (httpx.ConnectError("private"), ("speech_service_unavailable", 503)),
            (httpx.ReadTimeout("private"), ("transcription_timeout", 504)),
            (httpx.ReadError("private"), ("transcription_failed", 502)),
        ]:
            with self.subTest(answer=answer):
                with self.assertRaises(transcribe.TranscriptionFailed) as caught:
                    self.ask(answer)
                error = caught.exception
                self.assertEqual((error.code, error.status), expected)
                self.assertIsNone(error.__context__)
                self.assertNotIn("private", error.message)
                self.assertEqual(len(self.requests), 1)

    def test_the_server_uses_it_unless_told_otherwise(self):
        root = WORK / uuid.uuid4().hex
        self.addCleanup(shutil.rmtree, root)
        store = Store(root)
        with mock.patch.object(transcribe, "local", return_value="the local step"):
            server = Server(0, store, Turns(store, "", None))
        self.addCleanup(server.server_close)
        self.assertEqual(server.transcriber, "the local step")


class OpenAITests(unittest.TestCase):
    def ask(self, answer, key_loader=lambda provider: ApiKey(f"made-up-{provider}")):
        self.requests = []

        def handler(request):
            self.requests.append(request)
            if isinstance(answer, Exception):
                raise answer
            return answer

        step = transcribe.openai(key_loader=key_loader, http_transport=httpx.MockTransport(handler))
        return step(b"\x00sound\xff", "audio/mp4")

    def failure(self, *args):
        with self.assertRaises(transcribe.TranscriptionFailed) as caught:
            self.ask(*args)
        error = caught.exception
        self.assertIsNone(error.__context__)
        self.assertNotIn("private", error.message)
        return error.code, error.status

    def test_one_request_carries_the_recording_and_both_languages(self):
        self.assertEqual(self.ask(httpx.Response(200, json={"text": " 查一下 weather\n", "languages": ["zh"]})),
                         "查一下 weather")
        [request] = self.requests
        self.assertEqual((request.method, str(request.url)),
                         ("POST", "https://api.openai.com/v1/audio/transcriptions"))
        self.assertEqual(request.headers["authorization"], "Bearer made-up-openai")
        sent = fields(request)
        self.assertEqual([(name, value.decode()) for name, file, _, value in sent if file is None and name != "prompt"],
                         [("model", "gpt-transcribe"), ("languages[]", "zh-cn"), ("languages[]", "en")])
        self.assertEqual([part for part in sent if part[1]],
                         [("file", "recording.m4a", "audio/mp4", b"\x00sound\xff")])
        self.assertEqual(len(sent), 5)

    def test_each_answer_without_words_has_its_own_code(self):
        private = {"error": {"message": "private-provider-body"}}
        for answer, expected in [
            (httpx.Response(200, json={"text": " \n"}), ("no_speech", 422)),
            (httpx.Response(200, text="not json"), ("transcription_failed", 502)),
            (httpx.Response(200, json=["text"]), ("transcription_failed", 502)),
            (httpx.Response(401, json=private), ("api_key_rejected", 502)),
            (httpx.Response(403, json=private), ("api_key_rejected", 502)),
            (httpx.Response(429, json=private), ("transcription_limit", 502)),
            (httpx.Response(400, json=private), ("transcription_failed", 502)),
            (httpx.Response(500, json=private), ("transcription_failed", 502)),
            (httpx.ReadTimeout("private"), ("transcription_timeout", 504)),
            (httpx.ConnectError("private"), ("transcription_failed", 502)),
        ]:
            with self.subTest(answer=answer):
                self.assertEqual(self.failure(answer), expected)
                self.assertEqual(len(self.requests), 1)

    def test_without_a_usable_key_nothing_is_sent(self):
        for error, expected in [(ApiKeyRequired(), ("api_key_required", 503)),
                                (CredentialError(), ("transcription_failed", 502))]:
            def key_loader(provider):
                raise error

            with self.subTest(error=error):
                self.assertEqual(self.failure(httpx.Response(200, json={"text": "never"}), key_loader), expected)
                self.assertEqual(self.requests, [])


class RequestTests(unittest.TestCase):
    """The real HTTP server with a step that returns fixed words."""

    def setUp(self):
        self.root = WORK / uuid.uuid4().hex
        self.addCleanup(shutil.rmtree, self.root)
        self.heard = []
        self.failure = None

        def step(audio, media_type):
            self.heard.append((audio, media_type))
            if self.failure:
                raise self.failure
            return "查一下 weather"

        self.store = Store(self.root)
        self.server = Server(0, self.store, Turns(self.store, "", None), transcriber=step)
        self.addCleanup(self.server.server_close)
        thread = threading.Thread(target=self.server.serve_forever)
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(self.server.shutdown)

    def ask(self, method="POST", path="/v1/transcriptions", body=b"sound", **headers):
        connection = http.client.HTTPConnection(*self.server.server_address, timeout=10)
        self.addCleanup(connection.close)
        names = {"Content-Type": "audio/mp4", **{name.replace("_", "-"): value for name, value in headers.items()}}
        connection.request(method, path, body, names)
        response = connection.getresponse()
        answer = json.loads(response.read())
        self.message = answer.get("error", {}).get("message")
        return response.status, answer.get("error", {}).get("code") or answer

    def test_a_recording_comes_back_as_text_and_leaves_nothing_behind(self):
        before = sorted(self.root.rglob("*"))
        self.assertEqual(self.ask(), (200, {"text": "查一下 weather"}))
        self.assertEqual(self.heard, [(b"sound", "audio/mp4")])
        self.assertEqual(sorted(self.root.rglob("*")), before)

    def test_the_steps_failure_is_the_answer(self):
        self.failure = transcribe.TranscriptionFailed("no_speech", "No speech.", 422)
        self.assertEqual(self.ask(), (422, "no_speech"))

    def test_a_recording_cut_off_on_the_way_never_reaches_the_step(self):
        with socket.create_connection(self.server.server_address, timeout=10) as connection:
            connection.sendall(b"POST /v1/transcriptions HTTP/1.1\r\nHost: 127.0.0.1\r\n"
                               b"Content-Type: audio/mp4\r\nContent-Length: 10\r\n\r\nsound")
            connection.shutdown(socket.SHUT_WR)
            answer = connection.makefile("rb").read()
        self.assertIn(b" 400 ", answer.splitlines()[0])
        self.assertEqual(self.heard, [])

    def test_other_requests_never_reach_the_step(self):
        for expected, request in [
            ((400, "invalid_request"), {"body": b""}),
            ((413, "audio_too_large"), {"body": None, "Content_Length": str(MAX_AUDIO_BYTES + 1)}),
            ((415, "content_type_invalid"), {"Content_Type": "application/json", "body": b"{}"}),
            ((415, "content_type_invalid"), {"Content_Type": "multipart/form-data; boundary=x"}),
            ((415, "content_type_invalid"), {"path": "/v1/conversations"}),
            ((403, "cors_not_allowed"), {"method": "OPTIONS", "body": None}),
            ((403, "origin_not_allowed"), {"Origin": "https://elsewhere.example"}),
            ((403, "host_not_allowed"), {"Host": "elsewhere.example"}),
            ((404, "not_found"), {"method": "GET", "body": None}),
        ]:
            with self.subTest(request=request):
                self.assertEqual(self.ask(**request), expected)
        self.assertEqual(self.heard, [])

    def test_recordings_picture_turns_and_other_requests_keep_their_own_limits(self):
        self.assertEqual(self.ask(body=bytes(MAX_TURN_BODY_BYTES + 1))[0], 200)
        chat = self.store.create("none", "m", "low")["id"]
        turn = f"/v1/conversations/{chat}/turns"
        # Not a picture, so that it is refused after the length was accepted, and no turn starts.
        body = b'{"text": "", "pictures": ["x"]}'.ljust(MAX_TURN_BODY_BYTES)
        self.assertEqual(self.ask(path=turn, body=body, Content_Type="application/json"), (400, "invalid_request"))
        self.assertIn("base64 of a JPEG", self.message)
        body = b'{"text": "hi"}'.ljust(MAX_BODY_BYTES + 1)
        self.assertEqual(self.ask(path=turn, body=body, Content_Type="application/json"), (400, "invalid_request"))
        self.assertIn("length", self.message)
        # These are refused before the body is read, so only its length is sent.
        for path, length, content_type, reason in [
            (turn, MAX_TURN_BODY_BYTES + 1, "application/json", "length"),
            ("/v1/conversations", MAX_BODY_BYTES + 1, "application/json", "length"),
            (turn, MAX_BODY_BYTES, "audio/mp4", "must be application/json"),
            ("/v1/transcriptions", MAX_BODY_BYTES, "application/json", "must be audio/mp4"),
        ]:
            with self.subTest(path=path, length=length, content_type=content_type):
                self.assertIn(self.ask(path=path, body=None, Content_Length=str(length), Content_Type=content_type)[0], (400, 415))
                self.assertIn(reason, self.message)
        self.assertEqual(len(self.heard), 1)
        self.assertEqual(self.store.records(chat), [])


if __name__ == "__main__":
    unittest.main()
