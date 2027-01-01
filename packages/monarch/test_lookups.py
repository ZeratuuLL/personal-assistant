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


ROW = {'id': '901', 'date': '2001-02-03', 'pending': False, 'merchant': 'Made-up Grocer', 'merchant_id': '31', 'amount': -45.67,
       'formatted_amount': '-$45.67', 'category': 'Made-up Food', 'category_id': '45', 'account': 'Made-up Card', 'account_id': '77'}
SHOWN = {'date': '2001-02-03', 'merchant': 'Made-up Grocer', 'amount': -45.67, 'category': 'Made-up Food', 'account': 'Made-up Card'}


def answered(text, *, error=False):
    """An answer as Monarch carries it: the same text in both places."""
    return CallToolResult(content=[TextContent(type='text', text=text)], structuredContent={'result': text}, isError=error)


class LookupTests(unittest.TestCase):
    def test_each_lookup_is_one_of_the_eight(self):
        self.assertEqual(sorted(tool for tool, _ in lookups.LOOKUPS.values()), sorted(cli.WANTED))

    def shaped(self, operation, fields, answer):
        """The document for an answer that came as Monarch's JSON text."""
        return lookups.shape(operation, fields, lookups.read_answer(lookups.LOOKUPS[operation][0], answered(json.dumps(answer))))

    def test_requests(self):
        spending, page = {'intent': 'spending_analysis'}, {'limit': 50, 'offset': 0}
        ids = {'merchant_ids': ['31'], 'category_ids': ['45', '46'], 'tag_ids': ['7']}
        for operation, fields, tool, arguments in [
                ('spending', PERIOD, 'GetSpendingByCategory', {**spending, **PERIOD}),
                ('transactions', {**PERIOD, **page}, 'GetTransactions', {**spending, **PERIOD, **page}),
                ('transactions', {**PERIOD, **page, 'tag_ids': ['7']}, 'GetTransactions',
                 {**spending, **PERIOD, **page, 'filters': '{"transaction_type": "All", "tag_ids": ["7"]}'}),
                ('transactions', {**PERIOD, **page, **ids}, 'GetTransactions',
                 {**spending, **PERIOD, **page, 'filters': json.dumps({'transaction_type': 'All', **ids})}),
                ('cash_flow', PERIOD, 'GetCashFlow', {'intent': 'cash_flow_planning', **PERIOD}),
                ('recurring', {'due_from': '2001-02-01'}, 'GetRecurring', {'intent': 'bills_and_subscriptions'}),
                ('budget', {'month': '2001-02'}, 'GetBudget',
                 {'intent': 'budgeting', 'start_date': '2001-02-01', 'end_date': '2001-02-01', 'include_actuals': True}),
                ('merchants', {'search': 'made'}, 'GetMerchants', {**spending, 'search': 'made', 'limit': 100}),
                ('categories', {}, 'GetCategories', spending),
                ('tags', {}, 'GetTags', spending),
                ('tags', {'search': 'trip'}, 'GetTags', {**spending, 'search': 'trip'})]:
            with self.subTest(operation=operation, fields=fields):
                self.assertEqual(lookups.arguments_for(operation, fields), (tool, arguments))

    def test_cash_flow(self):
        self.assertEqual(self.shaped('cash_flow', PERIOD, CASH_FLOW),
                         {**PERIOD, 'income': 4444.44, 'expenses': 3333.33, 'net': 1111.11})

    def test_a_period_without_transactions_has_no_cash_flow(self):
        sentence = 'No transactions found.'
        answer = lookups.read_answer('GetCashFlow', answered(sentence))
        self.assertEqual(lookups.shape('cash_flow', PERIOD, answer), {**PERIOD, 'income': 0.0, 'expenses': 0.0, 'net': 0.0})
        for tool, result in [('GetCashFlow', answered(sentence, error=True)), ('GetCashFlow', answered('No transactions allowed.')),
                             ('GetTransactions', answered(sentence))]:
            with self.subTest(tool=tool, result=result), self.assertRaises(MonarchError) as caught:
                lookups.read_answer(tool, result)
            self.assertEqual(caught.exception.code, 'REQUEST_NOT_ACCEPTED')

    def test_spending_is_positive_and_money_back_is_negative(self):
        answer = {**PERIOD, 'total_spending': {'raw': '-380.5', 'absolute': '380.50', 'display': '$380.50', 'is_net_inflow': False},
                  'top_categories': [{'category_id': 45, 'category_name': 'Made-up Food'}],
                  'all_categories': {'Made-up Refunds': 19.5, 'Made-up Travel': -100, 'Made-up Food': -300.0}}
        document = {**PERIOD, 'total_spent': 380.5, 'categories': [
            {'name': 'Made-up Food', 'spent': 300.0}, {'name': 'Made-up Travel', 'spent': 100.0}, {'name': 'Made-up Refunds', 'spent': -19.5}]}
        self.assertEqual(self.shaped('spending', PERIOD, answer), document)
        answer['total_spending']['is_net_inflow'] = True
        self.assertEqual(self.shaped('spending', PERIOD, answer)['total_spent'], -380.5)

    def page(self, offset, rows, truncated, **rest):
        answer = {'transactions': rows, 'transaction_count': 3, 'truncated': truncated, 'more_results': SENTENCE, **rest}
        return self.shaped('transactions', {**PERIOD, 'limit': 1, 'offset': offset}, answer)

    def test_transactions_say_when_they_are_not_all(self):
        head = {**PERIOD, 'total': 3, 'shown': 1, 'transactions': [SHOWN]}
        self.assertEqual(self.page(0, [ROW], True, next_offset=1), {
            **head, 'offset': 0, 'truncated': True, 'next_offset': 1,
            'more': 'Only the first 1 of 3 matching transactions are shown. Call again with offset 1 for the next ones.'})
        later = 'This page starts at offset {} of 3 matching transactions; the earlier ones are not in it.'
        self.assertEqual(self.page(1, [ROW], True, next_offset=2), {
            **head, 'offset': 1, 'truncated': True, 'next_offset': 2, 'more': later.format(1) + ' Call again with offset 2 for the next ones.'})
        self.assertEqual(self.page(2, [ROW], False, next_offset=None), {**head, 'offset': 2, 'truncated': False, 'more': later.format(2)})

    def test_a_complete_or_empty_list_of_transactions_has_no_more(self):
        rows = [ROW, {**ROW, 'amount': 12.5}, {**ROW, 'pending': True}]
        self.assertEqual(self.page(0, rows, False), {
            **PERIOD, 'total': 3, 'offset': 0, 'shown': 3, 'truncated': False,
            'transactions': [SHOWN, {**SHOWN, 'amount': 12.5}, {**SHOWN, 'pending': True}]})
        empty = {'transactions': [], 'transaction_count': 0, 'truncated': False}
        self.assertEqual(self.shaped('transactions', {**PERIOD, 'limit': 50, 'offset': 0}, empty),
                         {**PERIOD, 'total': 0, 'offset': 0, 'shown': 0, 'truncated': False, 'transactions': []})

    def test_recurring_keeps_items_due_in_the_window_in_date_order(self):
        def bucket(*dates):
            return {'total': -99.9, 'recurring_transaction_streams': [
                {'stream_id': '5', 'recurring_version': 'x', 'name': f'Item {date}', 'frequency': 'monthly', 'next_forecasted_date': date,
                 'last_paid_date': '2001-01-15', 'account': 'Made-up Card', 'category': 'Made-up Bills', 'amount': -15.99, 'merchant': 'x'}
                for date in dates]}
        answer = {'recurring_expense_streams': bucket('2001-03-02', '2001-02-28', None, '2001-02-01', '2001-01-31', '2001-03-01'),
                  'recurring_credit_card_streams': bucket(), 'recurring_income_streams': bucket('2001-02-10'),
                  'recurring_transfer_streams': bucket('2001-03-02'), 'has_credit_report_liabilities': False}

        def dates(fields):
            document = self.shaped('recurring', fields, answer)
            return [item['next_date'] for item in document['bills_and_subscriptions']], len(document['income']), len(document['transfers'])
        self.assertEqual(dates({'due_from': '2001-02-01', 'due_to': '2001-03-01'}), (['2001-02-01', '2001-02-28', '2001-03-01'], 1, 0))
        self.assertEqual(dates({'due_from': '2001-03-01'}), (['2001-03-01', '2001-03-02'], 0, 1))
        self.assertEqual(dates({'due_to': '2001-02-01'}), (['2001-01-31', '2001-02-01'], 0, 0))
        self.assertEqual(dates({}), (['2001-01-31', '2001-02-01', '2001-02-28', '2001-03-01', '2001-03-02', None], 1, 1))
        window = {'due_from': '2001-02-10', 'due_to': '2001-02-10'}
        self.assertEqual(self.shaped('recurring', window, answer), {
            **window, 'bills_and_subscriptions': [], 'credit_card_payments': [], 'transfers': [],
            'income': [{'name': 'Item 2001-02-10', 'amount': -15.99, 'frequency': 'monthly', 'next_date': '2001-02-10',
                        'last_paid': '2001-01-15', 'category': 'Made-up Bills', 'account': 'Made-up Card'}]})

    def test_budget_items_are_listed_once_with_subtotals_apart(self):
        row = {'month': '2001-02-01', 'budget_amount': 100.0, 'formatted_budget_amount': '$100.00', 'actual_amount': 130.0, 'difference': -30.0,
               'status': 'Over made-up', 'is_flex_budget': False, 'is_group_budget': False, 'variability': 'fixed'}
        over = {'budgeted': 100.0, 'actual': 130.0, 'remaining': -30.0, 'status': 'Over made-up'}
        food = {**row, 'category': 'Made-up Food', 'category_group': 'Made-up Needs', 'category_type': 'expense'}
        answer = {'budget_system': 'x', 'data': [
            food, {**food, 'category': 'Made-up Trip', 'rollover_amount': 50.0, 'available_amount': 150.0, 'difference': 20.0, 'status': 'Under made-up'},
            {**food, 'category': 'Made-up Fun', 'is_flex_allocation': True}, {**food, 'category': 'Made-up Games', 'is_flex_allocation': True},
            {**row, 'is_flex_budget': True},
            {**row, 'category_group': 'Made-up Home', 'category_type': 'expense', 'is_group_budget': True}],
            'totals_by_month': [{'month': '2001-02-01', 'expense_rollover': 50.0}],
            'totals_by_group': [{'category_group': 'Made-up Needs', 'category_type': 'expense', 'planned_amount': 200.0, 'rollover_amount': 50.0,
                                 'actual_amount': 260.0, 'difference': -10.0, 'status': 'Over made-up'},
                                {'category_group': 'Made-up Rest', 'planned_amount': 0, 'actual_amount': 0, 'difference': 0, 'status': 'x'}],
            'totals_overall': {'budgeted_income': 900, 'budgeted_expenses': 400.0, 'unallocated': 500.0, 'actual_income': 901, 'actual_expenses': 520.25}}
        needs = {'group': 'Made-up Needs', 'type': 'expense'}

        def overall(**changed):
            return self.shaped('budget', {'month': '2001-02'}, {**answer, **changed})['overall']
        self.assertEqual(overall(data=[item for item in answer['data'] if 'is_flex_allocation' not in item]), overall())
        # Monarch leaves the rollover out of a month in which nothing rolls over.
        for month in ({'month': '2001-02-01'}, {'month': '2001-02-01', 'expense_rollover': 0}):
            self.assertEqual(overall(totals_by_month=[month]), {'budgeted': 400.0, 'actual': 520.25, 'remaining': -120.25})
        self.assertEqual(self.shaped('budget', {'month': '2001-02'}, answer), {
            'month': '2001-02', 'overall': {'budgeted': 400.0, 'rollover': 50.0, 'actual': 520.25, 'remaining': -70.25},
            'lines': [{'name': 'Made-up Food', **needs, **over},
                      {'name': 'Made-up Trip', **needs, 'budgeted': 100.0, 'rollover': 50.0, 'available': 150.0, 'actual': 130.0,
                       'remaining': 20.0, 'status': 'Under made-up'},
                      {'name': 'Made-up Fun', **needs, **over, 'flex_allocation': True},
                      {'name': 'Made-up Games', **needs, **over, 'flex_allocation': True},
                      {'name': 'Flex Budget', 'type': 'expense', **over, 'flex_budget': True}],
            'group_budgets': [{'name': 'Made-up Home', 'type': 'expense', **over}],
            'group_subtotals': [{'name': 'Made-up Needs', 'budgeted': 200.0, 'rollover': 50.0, 'actual': 260.0, 'remaining': -10.0},
                                {'name': 'Made-up Rest', 'budgeted': 0.0, 'actual': 0.0, 'remaining': 0.0}]})

    def test_names_come_with_ids_as_text_and_say_when_cut(self):
        answer = {'merchants': [{'merchant_id': 123, 'name': 'Made-up Grocer', 'transaction_count': 14}], 'merchant_count': 1, 'is_truncated': False}
        found = {'merchants': [{'id': '123', 'name': 'Made-up Grocer', 'transactions': 14}]}
        self.assertEqual(self.shaped('merchants', {'search': 'made'}, answer), found)
        self.assertEqual(self.shaped('merchants', {'search': 'made'}, {**answer, 'is_truncated': True}),
                         {**found, 'more': 'More merchants match than the 100 shown. Search with a longer part of the name.'})
        answer = {'tags': [{'id': '7', 'name': 'Made-up Trip', 'color': '#000000', 'transaction_count': 0}], 'original_tag_count': 1, 'is_truncated': False}
        found = {'tags': [{'id': '7', 'name': 'Made-up Trip'}]}
        self.assertEqual(self.shaped('tags', {}, answer), found)
        self.assertEqual(self.shaped('tags', {}, {**answer, 'is_truncated': True}),
                         {**found, 'more': "More tags exist than the ones shown. Search with part of the tag's name."})
        answer = {'category_groups': [{'id': '4', 'name': 'Made-up Needs', 'type': 'expense', 'budget_variability': None, 'categories': [
            {'id': '45', 'name': 'Made-up Food', 'icon': 'x', 'is_disabled': False}]}], 'total_groups': 1, 'total_categories': 1}
        self.assertEqual(self.shaped('categories', {}, answer), {'groups': [
            {'name': 'Made-up Needs', 'type': 'expense', 'categories': [{'id': '45', 'name': 'Made-up Food'}]}]})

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
