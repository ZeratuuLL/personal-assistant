"""Google HTTP errors and the public code each one becomes."""
import unittest

import httpx

from packages.google_workspace.errors import GoogleError
from packages.google_workspace.transport import ApiClient


class SdkGuardTests(unittest.TestCase):
    def perform(self, handler):
        with ApiClient('synthetic-token', transport=httpx.MockTransport(handler)) as api:
            return api.read(api.gmail.users().getProfile(userId='me'))

    def test_provider_errors_remain_actionable_and_redacted(self):
        for status, reason, code in [
            (401, '', 'TOKEN_REJECTED'),
            (403, 'insufficientPermissions', 'SCOPE_REQUIRED'),
            (403, 'accessNotConfigured', 'API_DISABLED'),
            (403, '', 'ACCESS_DENIED'),
            (404, '', 'NOT_FOUND'),
            (429, '', 'RATE_LIMITED'),
            (500, '', 'PROVIDER_ERROR'),
        ]:
            calls = []

            def handler(request):
                calls.append(request)
                return httpx.Response(status, json={'error': {'message': 'private-provider-body', 'errors': [{'reason': reason}]}}, request=request)

            with self.subTest(status=status, reason=reason), self.assertRaises(GoogleError) as caught:
                self.perform(handler)
            self.assertEqual(caught.exception.code, code)
            self.assertEqual(len(calls), 1)
            self.assertNotIn('private-provider-body', str(caught.exception))
            self.assertNotIn('synthetic-token', str(caught.exception))


if __name__ == '__main__':
    unittest.main()
