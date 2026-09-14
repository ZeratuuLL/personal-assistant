"""Real loopback callback parsing, timeout and browser-launch regressions."""
import http.client
import socket
import threading
import time
import unittest
from unittest.mock import Mock, patch

from packages.google_workspace.errors import GoogleError
from packages.google_workspace.oauth import ConsentListener, launch_browser


class ConsentListenerTests(unittest.TestCase):
    def start(self, seconds=3):
        listener = ConsentListener(seconds=seconds)
        results = []
        def receive():
            try:
                results.append(listener.wait("correct-state"))
            except GoogleError as error:
                results.append(error)
        thread = threading.Thread(target=receive, daemon=True)
        thread.start()
        return listener, thread, results

    def request(self, listener, path, method="GET", headers=None):
        client = http.client.HTTPConnection(listener.host, timeout=3)
        try:
            client.request(method, path, headers=headers or {})
            response = client.getresponse()
            return response.status, response.read().decode()
        finally:
            client.close()

    def test_stray_wrong_state_duplicate_and_incomplete_callbacks_do_not_end_consent(self):
        listener, thread, results = self.start()
        try:
            for target in ("/favicon.ico", "/other?state=correct-state&code=private", "/oauth2/callback?state=wrong&code=private",
                           "/oauth2/callback?state=correct-state", "/oauth2/callback?state=correct-state&code=a&code=b",
                           "/oauth2/callback?state=correct-state&code=x&error=denied"):
                status, _ = self.request(listener, target)
                self.assertEqual(status, 400)
                self.assertTrue(thread.is_alive())
            status, text = self.request(listener, "/oauth2/callback?state=correct-state&code=private-code")
            thread.join(2)
            self.assertEqual(status, 200)
            self.assertEqual(results, ["private-code"])
            self.assertIn("Callback received", text)
            self.assertNotIn("private-code", text)
            self.assertNotIn("saved", text)
            self.assertEqual(listener.socket.fileno(), -1)
        finally:
            listener.close()

    def test_matching_denial_terminates_and_wrong_denial_does_not(self):
        listener, thread, results = self.start()
        self.assertEqual(self.request(listener, "/oauth2/callback?state=wrong&error=access_denied")[0], 400)
        self.request(listener, "/oauth2/callback?state=correct-state&error=access_denied")
        thread.join(2)
        self.assertEqual(results[0].code, "LOGIN_DENIED")
        self.assertEqual(listener.socket.fileno(), -1)

    def test_absolute_timeout_closes_listener_despite_slow_client(self):
        started = time.monotonic()
        listener, thread, results = self.start(.3)
        client = socket.create_connection(listener.socket.getsockname(), timeout=1)
        try:
            client.sendall(b"GET /oauth2/callback HTTP/1.1\r\nHost:")
            thread.join(2)
        finally:
            client.close()
        self.assertLess(time.monotonic() - started, 1.5)
        self.assertEqual(results[0].code, "LOGIN_TIMEOUT")
        self.assertEqual(listener.socket.fileno(), -1)

    def test_large_headers_and_wrong_host_are_rejected(self):
        listener, thread, results = self.start()
        status, _ = self.request(listener, "/oauth2/callback?state=correct-state&code=private", headers={"Host": "evil.example"})
        self.assertEqual(status, 400)
        status, _ = self.request(listener, "/oauth2/callback", headers={"X-Padding": "x" * 17000})
        self.assertEqual(status, 431)
        self.request(listener, "/oauth2/callback?state=correct-state&code=ok")
        thread.join(2)
        self.assertEqual(results, ["ok"])

    def test_keyboard_cancel_closes_listener(self):
        listener = ConsentListener()
        fake = Mock()
        fake.accept.side_effect = KeyboardInterrupt
        original = listener.socket
        listener.socket = fake
        original.close()
        with self.assertRaises(GoogleError) as caught:
            listener.wait("state")
        self.assertEqual(caught.exception.code, "LOGIN_CANCELLED")
        fake.close.assert_called_once()

    def test_chrome_known_name_launch_and_default_fallback_without_real_browser(self):
        with patch("packages.google_workspace.oauth.sys.platform", "darwin"), patch("packages.google_workspace.oauth.subprocess.run") as launch, patch("packages.google_workspace.oauth.webbrowser.open") as fallback:
            launch.return_value.returncode = 0
            launch_browser("https://accounts.google.com/o/oauth2/auth?state=fixture")
            self.assertEqual(launch.call_args.args[0][:3], ["open", "-a", "Google Chrome"])
            fallback.assert_not_called()
            launch.return_value.returncode = 1
            launch_browser("https://accounts.google.com/o/oauth2/auth?state=fixture")
            fallback.assert_called_once()
        with patch("packages.google_workspace.oauth.sys.platform", "linux"), patch("packages.google_workspace.oauth.subprocess.run") as launch, patch("packages.google_workspace.oauth.webbrowser.open") as fallback:
            launch_browser("https://accounts.google.com/o/oauth2/auth")
            launch.assert_not_called()
            fallback.assert_called_once()


if __name__ == "__main__":
    unittest.main()
