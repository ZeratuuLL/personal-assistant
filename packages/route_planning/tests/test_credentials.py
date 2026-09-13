"""No test in this file reads or changes the real Keychain."""
import unittest
from unittest.mock import patch

from packages.route_planning import credentials
from packages.route_planning.models import RouteError


class FakeSecurity:
    def __init__(self, key=b"old-key", allowed=True):
        self.key, self.allowed = key, allowed
        self.events = []
        self.read_status = 0
        self.update_status = 0
        self.add_status = 0
        self.interaction_status = 0
        self.read_exception = None
        self.set_failures = []

    def interaction_allowed(self):
        self.events.append(("interaction_allowed", self.allowed))
        return self.interaction_status, self.allowed

    def set_interaction(self, value):
        self.events.append(("set_interaction", value))
        status = self.set_failures.pop(0) if self.set_failures else 0
        if not status:
            self.allowed = value
        return status

    def read(self):
        self.events.append(("read", self.allowed))
        if self.read_exception:
            raise self.read_exception
        return self.read_status, self.key

    def update(self, key):
        self.events.append(("update", self.allowed))
        if not self.update_status:
            self.key = key.encode()
        return self.update_status

    def add(self, key):
        self.events.append(("add", self.allowed))
        if not self.add_status:
            self.key = key.encode()
        return self.add_status


class CredentialsTests(unittest.TestCase):
    def fake(self, *args, **kwargs):
        binding = FakeSecurity(*args, **kwargs)
        patcher = patch.object(credentials, "_binding", return_value=binding)
        patcher.start()
        self.addCleanup(patcher.stop)
        return binding

    def assert_error(self, code, fn, *args):
        with self.assertRaises(RouteError) as caught:
            fn(*args)
        self.assertEqual(code, caught.exception.code)
        self.assertNotIn("old-key", str(caught.exception))
        self.assertNotIn("new-key", str(caught.exception))
        return caught.exception

    def test_read_disables_and_restores_interaction(self):
        binding = self.fake()
        self.assertEqual("old-key", credentials.get_key())
        self.assertEqual([("interaction_allowed", True), ("set_interaction", False),
                          ("read", False), ("set_interaction", True)], binding.events)

    def test_read_preserves_already_disabled_setting(self):
        binding = self.fake(allowed=False)
        credentials.get_key()
        self.assertFalse(binding.allowed)
        self.assertEqual(("set_interaction", False), binding.events[-1])

    def test_missing_key_action_and_restore(self):
        binding = self.fake()
        binding.read_status = credentials.ERR_NOT_FOUND
        error = self.assert_error("setup_required", credentials.get_key)
        self.assertIn("bin/route-plan auth enroll", error.message)
        self.assertTrue(binding.allowed)

    def test_distinct_native_denials(self):
        for status, code in ((-25308, "keychain_interaction_required"), (-25293, "keychain_access_denied"),
                             (-128, "keychain_cancelled"), (-25291, "keychain_unavailable"),
                             (-26275, "keychain_invalid_item"), (-11111, "keychain_error")):
            binding = self.fake()
            binding.read_status = status
            error = self.assert_error(code, credentials.get_key)
            if status in (-25308, -25293):
                self.assertIn("Keychain Access", error.message)
                self.assertNotIn("auth enroll", error.message)
            self.assertTrue(binding.allowed)

    def test_restore_after_unexpected_exception(self):
        binding = self.fake()
        binding.read_exception = RuntimeError("Synthetic native failure")
        with self.assertRaises(RuntimeError):
            credentials.get_key()
        self.assertTrue(binding.allowed)

    def test_disable_failure_does_not_read_and_attempts_restore(self):
        binding = self.fake()
        binding.set_failures = [-25293, 0]
        self.assert_error("keychain_access_denied", credentials.get_key)
        self.assertNotIn(("read", True), binding.events)
        self.assertTrue(binding.allowed)
        self.assertEqual(("set_interaction", True), binding.events[-1])

    def test_cannot_read_interaction_state_does_not_access_item(self):
        binding = self.fake()
        binding.interaction_status = -25291
        self.assert_error("keychain_unavailable", credentials.get_key)
        self.assertEqual(1, len(binding.events))

    def test_restore_failure_is_reported(self):
        binding = self.fake()
        binding.set_failures = [0, -25293]
        self.assert_error("keychain_access_denied", credentials.get_key)

    def test_invalid_stored_values_are_safe(self):
        for key in (None, b"", b"with spaces", b"line\nbreak", b"\xff", b"x" * 4097):
            binding = self.fake(key=key)
            self.assert_error("keychain_invalid_item", credentials.get_key)
            self.assertTrue(binding.allowed)

    def test_existing_key_updated_without_add_and_normal_authorization(self):
        binding = self.fake(allowed=False)
        credentials.store_key("new-key")
        self.assertEqual(b"new-key", binding.key)
        self.assertEqual([("interaction_allowed", False), ("set_interaction", True),
                          ("update", True), ("set_interaction", False)], binding.events)

    def test_missing_item_added(self):
        binding = self.fake(key=None)
        binding.update_status = credentials.ERR_NOT_FOUND
        credentials.store_key("new-key")
        self.assertEqual(b"new-key", binding.key)
        self.assertIn(("add", True), binding.events)

    def test_failed_update_preserves_old_value_and_never_adds(self):
        binding = self.fake()
        binding.update_status = -25293
        self.assert_error("keychain_access_denied", credentials.store_key, "new-key")
        self.assertEqual(b"old-key", binding.key)
        self.assertNotIn(("add", True), binding.events)
        self.assertTrue(binding.allowed)

    def test_add_failure_is_reported(self):
        binding = self.fake(key=None)
        binding.update_status = credentials.ERR_NOT_FOUND
        binding.add_status = -25299
        self.assert_error("keychain_conflict", credentials.store_key, "new-key")
        self.assertIsNone(binding.key)

    def test_invalid_enrollment_does_not_open_keychain(self):
        with patch.object(credentials, "_binding") as binding:
            for key in ("", "has spaces", "\n", "é", "\x7f", "x" * 4097, None):
                self.assert_error("invalid_key", credentials.store_key, key)
            binding.assert_not_called()

    def test_unsupported_platform_is_actionable(self):
        with patch.object(credentials.sys, "platform", "linux"):
            self.assert_error("unsupported_platform", credentials._Security)

    def test_native_replacement_uses_no_delete_and_only_value_update(self):
        # Exercise the native method's dictionary construction without loading a framework.
        binding = object.__new__(credentials._Security)
        with patch.object(binding, "_objects") as owned, patch.object(binding, "_query_values", return_value={"service": "query"}), \
             patch.object(binding, "_dictionary", side_effect=lambda values, _: values), \
             patch.object(binding, "_data", return_value="opaque-data"):
            from unittest.mock import Mock
            binding.sec = Mock()
            binding.sec.SecItemUpdate.return_value = -25293
            self.assertEqual(-25293, binding.update("new-key"))
            binding.sec.SecItemUpdate.assert_called_once_with({"service": "query"}, {"kSecValueData": "opaque-data"})
            binding.sec.SecItemAdd.assert_not_called()
            binding.sec.SecItemDelete.assert_not_called()

    def test_native_query_is_one_nonsync_generic_password(self):
        binding = object.__new__(credentials._Security)
        binding._keys = {"kSecClassGenericPassword": "generic"}
        binding._false = "false-cf"
        with patch.object(binding, "_string", side_effect=lambda value, _: value):
            query = binding._query_values([])
        self.assertEqual({"kSecClass": "generic", "kSecAttrService": "personal-assistant.routes.google",
                          "kSecAttrAccount": "default", "kSecAttrSynchronizable": "false-cf"}, query)


if __name__ == "__main__":
    unittest.main()
