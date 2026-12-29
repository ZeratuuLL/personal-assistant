"""Speech to text: one finished recording in, its words out. The server's only speech step.

A ``Transcriber`` takes the recording's bytes and media type and returns non-empty text, or
raises ``TranscriptionFailed`` with a sentence for the person who spoke. Another service or a
local model is another function of that type, made the default in ``server.Server``.
"""
from collections.abc import Callable

import httpx

from . import credentials

ENDPOINT = "https://api.openai.com/v1/audio/transcriptions"
# Form fields as documented at developers.openai.com/api/docs/guides/speech-to-text, checked
# 2026-12-29: this model takes several expected languages, and a prompt may ask for a writing system.
FIELDS = {"model": "gpt-transcribe", "languages[]": ["zh-cn", "en"],
          "prompt": "The speaker mixes Mandarin Chinese and English, often within one sentence. "
                    "Write Chinese in simplified characters and keep English words in English."}


class TranscriptionFailed(Exception):
    def __init__(self, code: str, message: str, status: int):
        super().__init__(message)
        self.code, self.message, self.status = code, message, status


Transcriber = Callable[[bytes, str], str]


def openai(*, key_loader=credentials.get_api_key, http_transport=None) -> Transcriber:
    """OpenAI's transcription with the enrolled key, read anew for each recording. Never retried."""

    def transcribe(audio: bytes, media_type: str) -> str:
        failure = None
        try:
            headers = {"authorization": "Bearer " + key_loader("openai").reveal()}
            with httpx.Client(trust_env=False, follow_redirects=False, timeout=httpx.Timeout(120, connect=15),
                              transport=http_transport) as client:
                response = client.post(ENDPOINT, headers=headers, data=FIELDS,
                                       files={"file": ("recording.m4a", audio, media_type)})
        except credentials.ApiKeyRequired:
            failure = ("api_key_required", "No OpenAI API key is saved on the Mac. "
                       "Add one there with bin/agent auth enroll openai.", 503)
        except credentials.CredentialError:
            failure = ("transcription_failed", "The OpenAI API key could not be read on the Mac.", 502)
        except httpx.TimeoutException:
            failure = ("transcription_timeout", "OpenAI did not answer in time.", 504)
        except httpx.HTTPError:
            failure = ("transcription_failed", "The connection from the Mac to OpenAI failed.", 502)
        if failure:  # raised out here so that no request, with its key and audio, travels along
            raise TranscriptionFailed(*failure)
        if response.status_code in (401, 403):
            raise TranscriptionFailed("api_key_rejected", "OpenAI did not accept the API key saved on the Mac.", 502)
        if response.status_code == 429:
            raise TranscriptionFailed("transcription_limit", "OpenAI refused it: no credit is left, "
                                      "or there were too many requests.", 502)
        try:
            text = response.json()["text"].strip() if response.status_code == 200 else None
        except (ValueError, KeyError, TypeError, AttributeError):
            text = None
        if text is None:
            raise TranscriptionFailed("transcription_failed", "OpenAI could not turn this recording into text "
                                      f"({response.status_code}).", 502)
        if not text:
            raise TranscriptionFailed("no_speech", "No speech was heard in it.", 422)
        return text

    return transcribe
