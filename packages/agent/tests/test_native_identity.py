"""Private native identity markers never infer identity from user content."""
import json
import unittest
from packages.agent.runtimes.native_identity import account_binding

UUID="12345678-1234-5678-9abc-123456789abc"

class NativeIdentityTests(unittest.TestCase):
    def body(self, account=UUID, **extra):
        return {"metadata":{"user_id":json.dumps({"account_uuid":account, **extra})}}

    def test_normalized_account_origin_excludes_native_machine_and_session_fields(self):
        first=account_binding(self.body(device_id="one",session_id="old"),"https://API.EXAMPLE:443/a")
        second=account_binding(self.body(UUID.upper(),device_id="two",session_id="new"),"https://api.example./b")
        self.assertRegex(first,r"^native-account-v1:sha256:[0-9a-f]{64}$")
        self.assertEqual(first,second)
        self.assertNotEqual(first,account_binding(self.body(),"https://other.example"))
        self.assertNotEqual(first,account_binding(self.body(),"https://api.example:444"))
        self.assertNotIn(UUID,first)

    def test_missing_nil_and_malformed_are_unknown_without_user_text_inference(self):
        for body in ({}, {"messages":[{"role":"user","content":UUID}]},self.body("bad"),
                     self.body("00000000-0000-0000-0000-000000000000"),
                     {"metadata":{"user_id":"not json"}},{"metadata":{"user_id":"[]"}}):
            with self.subTest(body=body):
                self.assertIsNone(account_binding(body,"https://api.example"))
