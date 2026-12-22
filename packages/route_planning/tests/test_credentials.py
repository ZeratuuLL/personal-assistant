"""Google key validation before storage; the Keychain is never opened."""
import unittest
from unittest.mock import patch

from packages.route_planning import credentials
from packages.route_planning.models import RouteError


class CredentialsTests(unittest.TestCase):
    def assert_error(self, code, fn, *args):
        with self.assertRaises(RouteError) as caught:
            fn(*args)
        self.assertEqual(code, caught.exception.code)

    def test_invalid_enrollment_does_not_open_keychain(self):
        with patch.object(credentials, "_binding") as binding:
            for key in ("", "has spaces", "\n", "é", "\x7f", "x" * 4097, None):
                self.assert_error("invalid_key", credentials.store_key, key)
            binding.assert_not_called()


if __name__ == "__main__":
    unittest.main()
