"""The speech step's one request and what each answer becomes. No test here reaches a network."""
import unittest
from email.parser import BytesParser
from email.policy import HTTP

import httpx

from packages.agent import transcribe
from packages.agent.credentials import ApiKey, ApiKeyRequired, CredentialError


def fields(request):
    """The request's form as (name, file name, type, bytes), in order."""
    head = f"Content-Type: {request.headers['content-type']}\r\n\r\n".encode()
    form = BytesParser(policy=HTTP).parsebytes(head + request.content)
    return [(part.get_param("name", header="content-disposition"), part.get_filename(),
             part.get_content_type(), part.get_payload(decode=True)) for part in form.iter_parts()]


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


if __name__ == "__main__":
    unittest.main()
