"""A conversation being created is never listed half-made.

Listing reads each conversation's metadata and then its transcript for the
preview, so a conversation must not be visible before both files exist. The test
runs the real server in this process, holds a create request on either side of
the moment its metadata is published, and lists while it is held. Run from the
repository root:

    uv run --frozen python -m unittest discover -s packages/agent/tests -p test_create_publication.py -v
"""
import threading
import unittest
from unittest.mock import patch

import httpx

from kit import NEUTRAL, WAIT_SECONDS, Workspace

from packages.agent import runtimes, server, store as storage
from packages.agent.runner import Turns

NEW = {"runtime": "stub-one", "model": "model-new", "effort": "high"}


class CreatePublicationTests(unittest.TestCase):
    def setUp(self):
        self.ws = Workspace()
        self.addCleanup(self.ws.remove)
        for patcher in (patch.object(runtimes, "_replaced", {runtime.name: runtime for runtime in NEUTRAL}),
                        patch.object(server.Handler, "log_message", lambda *args: None)):
            patcher.start()
            self.addCleanup(patcher.stop)
        self.store = storage.Store(self.ws.home)
        self.httpd = server.Server(0, self.store, Turns(self.store, str(self.ws.root), runtimes.get))
        self.addCleanup(self.httpd.server_close)
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()
        self.addCleanup(self.httpd.shutdown)
        self.url = f"http://127.0.0.1:{self.httpd.server_address[1]}"
        self.client = httpx.Client(base_url=self.url, trust_env=False, timeout=WAIT_SECONDS)
        self.addCleanup(self.client.close)

        # Holds a metadata write just before and just after it replaces ``meta.json``, once armed.
        self.armed = False
        self.before, self.after = threading.Event(), threading.Event()
        self.pass_before, self.pass_after = threading.Event(), threading.Event()
        self.addCleanup(self.pass_before.set)
        self.addCleanup(self.pass_after.set)
        write = storage._write_private

        def held_write(path, text):
            if not (self.armed and path.name == "meta.json"):
                return write(path, text)
            self.before.set()
            self.pass_before.wait(WAIT_SECONDS)
            write(path, text)
            self.after.set()
            self.pass_after.wait(WAIT_SECONDS)

        patcher = patch.object(storage, "_write_private", held_write)
        patcher.start()
        self.addCleanup(patcher.stop)

    def listed(self) -> list[dict]:
        try:
            response = self.client.get("/v1/conversations")
        except httpx.TransportError as error:
            self.fail(f"the list request got no answer while a conversation was being created: {error!r}")
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()["conversations"]

    def published_without_transcript(self) -> list[str]:
        return [folder.name for folder in self.store.conversations.iterdir()
                if (folder / "meta.json").exists() and not (folder / "turns.jsonl").exists()]

    def test_list_during_create_is_clean_on_both_sides_of_publication(self):
        earlier = self.client.post("/v1/conversations", json={"runtime": "stub-two", "model": "model-old",
                                                               "effort": "low"}).json()
        self.assertEqual(self.listed(), [{**earlier, "preview": ""}])

        self.armed = True
        created = {}

        def create():
            with httpx.Client(base_url=self.url, trust_env=False, timeout=WAIT_SECONDS) as client:
                created["response"] = client.post("/v1/conversations", json=NEW)

        request = threading.Thread(target=create, daemon=True)
        request.start()

        # Held before its metadata is published: not listed, and the list still answers.
        self.assertTrue(self.before.wait(WAIT_SECONDS), "the create request never reached its metadata write")
        self.assertEqual(self.published_without_transcript(), [])
        self.assertEqual(self.listed(), [{**earlier, "preview": ""}])
        self.assertEqual(len(list(self.store.conversations.iterdir())), 2)  # its folder is already there

        # Held right after publication, before the create request returns: listed whole and readable.
        self.pass_before.set()
        self.assertTrue(self.after.wait(WAIT_SECONDS), "the metadata write never finished")
        self.assertNotIn("response", created)
        during = self.listed()
        self.assertEqual(self.published_without_transcript(), [])
        self.assertEqual(during[0], {**earlier, "preview": ""})
        [new] = during[1:]
        self.assertEqual({key: new[key] for key in ("runtime", "model", "effort", "preview")}, {**NEW, "preview": ""})
        read = self.client.get(f"/v1/conversations/{new['id']}")
        self.assertEqual(read.status_code, 200, read.text)
        self.assertEqual((read.json()["messages"], read.json()["turns"], read.json()["next_actor"]), ([], [], "user"))

        # Released: the request answers with the conversation that was listed, and nothing else changed.
        self.pass_after.set()
        request.join(WAIT_SECONDS)
        self.assertFalse(request.is_alive(), "the create request never returned")
        self.assertEqual(created["response"].status_code, 201, created["response"].text)
        self.assertEqual({**created["response"].json(), "preview": ""}, new)
        self.assertEqual(self.listed(), during)


if __name__ == "__main__":
    unittest.main()
