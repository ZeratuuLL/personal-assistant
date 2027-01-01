"""Requests and answers of the fixed lookups. Every value is made up; nothing is contacted."""
import contextlib
import io
import json
import time
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, patch

import httpx
from mcp.types import CallToolResult, TextContent

from packages.monarch import cli, login, lookups
from packages.monarch.common import MonarchError
from packages.monarch.test_monarch import RECORD, RENEWED, WithFolder

PERIOD = {'start_date': '2001-02-01', 'end_date': '2001-02-28'}
SENTENCE = 'Invalid start_date for Quibblefort.'
CASH_FLOW = {'data': [{'amount': 1111.11, 'formatted_amount': '+$1,111.11'}], 'total_amount': 1111.11,
             'total_income': 4444.444, 'formatted_total_income': '+$4,444.44', 'total_expense': -3333.33,
             'formatted_total_expense': '-$3,333.33', 'net_savings': 1111.11, 'net_savings_rate': 0.25}


def answered(text, *, error=False):
    """An answer as Monarch carries it: the same text in both places."""
    return CallToolResult(content=[TextContent(type='text', text=text)], structuredContent={'result': text}, isError=error)


class LookupTests(unittest.TestCase):
    def test_each_lookup_is_one_of_the_eight(self):
        self.assertLessEqual({tool for tool, _ in lookups.LOOKUPS.values()}, set(cli.WANTED))

    def test_cash_flow_request_and_answer(self):
        self.assertEqual(lookups.arguments_for('cash_flow', PERIOD),
                         ('GetCashFlow', {'intent': 'cash_flow_planning', **PERIOD}))
        answer = lookups.read_answer(answered(json.dumps(CASH_FLOW)))
        self.assertEqual(lookups.shape('cash_flow', PERIOD, answer),
                         {**PERIOD, 'income': 4444.44, 'expenses': 3333.33, 'net': 1111.11})

    def test_amounts_are_rounded_to_cents(self):
        for value, number in [('1234.565', 1234.57), (-5, -5.0), ('-0.001', 0.0), (0, 0.0)]:
            with self.subTest(value=value):
                self.assertEqual(str(lookups.amount(value)), str(number))


class RunsGet(WithFolder):
    """Runs ``get cash_flow`` in this process; Monarch's answer is given."""

    def get(self, connection, fields=PERIOD):
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err), patch('sys.stdin', io.StringIO(json.dumps(fields))):
            code = cli.main(['get', 'cash_flow'], connection)
        self.assertEqual(err.getvalue(), '')
        return code, out.getvalue()

    def asked(self, result):
        """The command's outcome when Monarch gives this result."""
        @contextlib.asynccontextmanager
        async def session(**credentials):
            yield SimpleNamespace(call_tool=AsyncMock(return_value=result))
        with patch.object(cli, 'session', session):
            return self.get(self.connection({**RECORD, 'expires_at': time.time() + 3600}))


class CommandTests(RunsGet, unittest.TestCase):
    def test_refusals_and_strange_answers_give_fixed_errors(self):
        for result, code in [(answered(SENTENCE), 'REQUEST_NOT_ACCEPTED'),
                             (answered(json.dumps(CASH_FLOW), error=True), 'REQUEST_NOT_ACCEPTED'),
                             (answered(json.dumps({'note': SENTENCE})), 'UNEXPECTED_ANSWER'),
                             (answered(json.dumps({**CASH_FLOW, 'total_income': SENTENCE})), 'UNEXPECTED_ANSWER')]:
            with self.subTest(code=code):
                status, text = self.asked(result)
                self.assertEqual((status, json.loads(text)['code']), (1, code))
                self.assertEqual(set(json.loads(text)), {'status', 'code', 'message'})
                self.assertNotIn('Quibblefort', text)

    def test_an_ended_key_is_renewed_before_the_lookup(self):
        ask = AsyncMock(return_value=CASH_FLOW)
        with patch.object(cli, 'ask', ask):
            status, text = self.get(self.connection(RECORD, httpx.Response(200, json=RENEWED)))
        self.assertEqual((status, json.loads(text)['net']), (0, 1111.11))
        self.assertEqual(len(self.sent), 1)
        ask.assert_awaited_once()
        self.assertEqual(ask.await_args.args[0]['access_token'], 'new-key-secret')

    def test_a_refused_renewal_asks_nothing_and_opens_no_sign_in(self):
        ask = AsyncMock()
        refusal = httpx.Response(400, json={'error': 'invalid_grant'})
        with patch.object(cli, 'ask', ask), patch.object(cli, 'Callback') as callback, patch.object(login.webbrowser, 'open') as browser:
            status, text = self.get(self.connection(RECORD, refusal))
        self.assertEqual((status, json.loads(text)['code'], len(self.sent)), (1, 'LOGIN_REQUIRED', 1))
        for unused in (ask, callback, browser):
            unused.assert_not_called()


class RenewWordingTests(WithFolder, unittest.TestCase):
    def test_renew_without_a_refresh_token_does_not_say_the_sign_in_is_lost(self):
        connection = self.connection({**RECORD, 'refresh_token': None, 'expires_at': time.time() + 3600})
        with self.assertRaises(MonarchError) as caught:
            connection.current(renew=True)
        self.assertEqual(caught.exception.code, 'LOGIN_REQUIRED')
        self.assertIn('no way to renew', caught.exception.message)
        self.assertNotIn('no longer accepts', caught.exception.message)


if __name__ == '__main__':
    unittest.main()
