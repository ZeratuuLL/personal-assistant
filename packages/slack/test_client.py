import io
from pathlib import Path
import unittest
from unittest.mock import patch

import client

CONFIG = {'client_id': '123.456', 'redirect_uri': client.DEFAULT_CALLBACK}


class CallbackTests(unittest.TestCase):
    def test_callback_requires_exact_path_and_state(self):
        path = '/callback/slack'
        for target in (path, path + '?code=c', path + '?state=wrong&code=c',
                       '/callback/other?state=s&code=c', path + '?state=s&state=s&code=c'):
            self.assertIsNone(client.callback_result(target, path, 's'))
        self.assertEqual(client.callback_result(path + '?state=s&code=c', path, 's'), ('c', 's'))
        with self.assertRaises(client.SlackError):
            client.callback_result(path + '?state=s&error=access_denied', path, 's')

    def test_config_rejects_missing_id_and_non_loopback(self):
        for config in ({}, {**CONFIG, 'client_id': None}, {**CONFIG, 'redirect_uri': 'https://example.com/callback/slack'}):
            with self.assertRaises(client.SlackError):
                client.validate_config(config)


class LocalInterfaceTests(unittest.TestCase):
    def test_arguments_file_dash_reads_json_object_from_stdin(self):
        with patch.object(client.sys, 'stdin', io.StringIO('{"synthetic": true}')):
            self.assertEqual(client.read_arguments(Path('-')), {'synthetic': True})
        for text in ('[1]', 'not-json'):
            with patch.object(client.sys, 'stdin', io.StringIO(text)), self.assertRaises(client.SlackError) as caught:
                client.read_arguments(Path('-'))
            self.assertIn('standard input', str(caught.exception))
            self.assertNotIn('not-json', str(caught.exception))
        args = client.build_parser().parse_args(['call', 'tool', '--arguments-file', '-'])
        self.assertEqual(str(args.arguments_file), '-')


if __name__ == '__main__':
    unittest.main()
