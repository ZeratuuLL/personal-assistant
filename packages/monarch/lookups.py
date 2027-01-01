"""The fixed Monarch lookups: what each operation asks, and the small answer it gives."""
from decimal import ROUND_HALF_UP, Decimal
import json

from .common import request_not_accepted, unexpected_answer

# Operation: Monarch's tool name, and the purpose Monarch requires with every call.
LOOKUPS = {
    'spending': ('GetSpendingByCategory', 'spending_analysis'),
    'transactions': ('GetTransactions', 'spending_analysis'),
    'cash_flow': ('GetCashFlow', 'cash_flow_planning'),
    'recurring': ('GetRecurring', 'bills_and_subscriptions'),
    'budget': ('GetBudget', 'budgeting'),
    'merchants': ('GetMerchants', 'spending_analysis'),
    'categories': ('GetCategories', 'spending_analysis'),
    'tags': ('GetTags', 'spending_analysis'),
}
MERCHANTS_SHOWN = 100
# GetCashFlow's whole answer for a period without transactions: a sentence, but not a refusal.
NO_TRANSACTIONS = 'No transactions found.'
NO_CASH_FLOW = {'total_income': 0, 'total_expense': 0, 'net_savings': 0}


def arguments_for(operation, fields):
    """Monarch's tool name and arguments for one validated request."""
    tool, intent = LOOKUPS[operation]
    arguments = {'intent': intent, **given(fields, 'start_date', 'end_date', 'limit', 'offset', 'search')}
    if operation == 'transactions' and (ids := given(fields, 'merchant_ids', 'category_ids', 'tag_ids')):
        arguments['filters'] = json.dumps({'transaction_type': 'All', **ids})
    elif operation == 'budget':
        first = f"{fields['month']}-01"
        arguments |= {'start_date': first, 'end_date': first, 'include_actuals': True}
    elif operation == 'merchants':
        arguments['limit'] = MERCHANTS_SHOWN
    return tool, arguments


def given(source, *names):
    return {name: source[name] for name in names if name in source}


def read_answer(tool, result):
    """Monarch's JSON document. A refusal is another plain sentence, and is not marked as an error."""
    try:
        text = result.structuredContent['result']
        empty = tool == 'GetCashFlow' and text == NO_TRANSACTIONS
        answer = NO_CASH_FLOW if empty else json.loads(text, parse_float=Decimal)
    except (KeyError, TypeError, ValueError):
        answer = None
    if result.isError or not isinstance(answer, dict):
        raise request_not_accepted()
    return answer


def amount(value):
    """A number, or a number written as text, rounded to cents."""
    # Adding zero turns a rounded -0.00 into 0.00.
    return float(Decimal(value).quantize(Decimal('0.01'), ROUND_HALF_UP) + 0)


def shape(operation, fields, answer):
    """The answer the assistant gets. Keys not named here are dropped."""
    try:
        return SHAPES[operation](fields, answer)
    except Exception:  # The message may quote the answer.
        raise unexpected_answer() from None


def spending(fields, answer):
    total = answer['total_spending']
    spent = amount(total['absolute'])
    # In all_categories, and only there, money spent is negative.
    categories = [{'name': name, 'spent': amount(-number)} for name, number in answer['all_categories'].items()]
    return {**given(fields, 'start_date', 'end_date'), 'total_spent': -spent if total['is_net_inflow'] else spent,
            'categories': sorted(categories, key=lambda category: -category['spent'])}


def transactions(fields, answer):
    rows = [{**given(row, 'date', 'merchant'), 'amount': amount(row['amount']), **given(row, 'category', 'account'),
             **({'pending': True} if row['pending'] else {})} for row in answer['transactions']]
    total, offset, following = answer['transaction_count'], fields.get('offset', 0), answer.get('next_offset')
    shaped = {**given(fields, 'start_date', 'end_date'), 'total': total, 'offset': offset, 'shown': len(rows),
              'truncated': answer['truncated'], 'transactions': rows}
    again = '' if following is None else f' Call again with offset {following} for the next ones.'
    if following is not None:
        shaped['next_offset'] = following
    if offset:
        shaped['more'] = f'This page starts at offset {offset} of {total} matching transactions; the earlier ones are not in it.{again}'
    elif answer['truncated']:
        shaped['more'] = f'Only the first {len(rows)} of {total} matching transactions are shown.{again}'
    return shaped


def cash_flow(fields, answer):
    return {**given(fields, 'start_date', 'end_date'),
            'income': amount(answer['total_income']),
            'expenses': amount(-answer['total_expense']),  # Monarch gives expenses as a negative number.
            'net': amount(answer['net_savings'])}


def recurring(fields, answer):
    first, last = fields.get('due_from', ''), fields.get('due_to', '9999-12-31')
    windowed = 'due_from' in fields or 'due_to' in fields

    def items(bucket):
        streams = answer[bucket]['recurring_transaction_streams']
        if windowed:  # Dates are YYYY-MM-DD, so text order is date order.
            streams = [item for item in streams if item['next_forecasted_date'] and first <= item['next_forecasted_date'] <= last]
        return [{'name': item['name'], 'amount': amount(item['amount']), 'frequency': item['frequency'],
                 'next_date': item['next_forecasted_date'], 'last_paid': item['last_paid_date'], **given(item, 'category', 'account')}
                for item in sorted(streams, key=lambda item: item['next_forecasted_date'] or '9999-12-31')]
    return {**given(fields, 'due_from', 'due_to'),
            'bills_and_subscriptions': items('recurring_expense_streams'),
            'credit_card_payments': items('recurring_credit_card_streams'),
            'income': items('recurring_income_streams'),
            'transfers': items('recurring_transfer_streams')}


def budget(fields, answer):
    """Money left is budget plus rollover minus actual, as in Monarch: negative means over."""
    lines, group_budgets = [], []
    for row in answer['data']:
        if row.get('is_group_budget'):
            group_budgets.append({'name': row['category_group'], **budget_item(row)})
        elif row.get('is_flex_budget'):  # It has no category or group of its own.
            lines.append({'name': 'Flex Budget', 'type': 'expense', **budget_item(row)})
        else:
            lines.append({'name': row['category'], 'group': row['category_group'], **budget_item(row)})
    # Monarch gives no overall result. Its totals count the flex budget once; adding rows might not.
    totals, rollover = answer['totals_overall'], answer['totals_by_month'][0].get('expense_rollover', 0)
    budgeted, actual = totals['budgeted_expenses'], totals['actual_expenses']
    return {'month': fields['month'],
            'overall': {'budgeted': amount(budgeted), **({'rollover': amount(rollover)} if rollover else {}),
                        'actual': amount(actual), 'remaining': amount(budgeted + rollover - actual)},
            'lines': lines, 'group_budgets': group_budgets,
            'group_subtotals': [{'name': row['category_group'], **figures(row, row['planned_amount'])} for row in answer['totals_by_group']]}


def budget_item(row):
    return {**({'type': row['category_type']} if 'category_type' in row else {}), **figures(row, row['budget_amount']), 'status': row['status'],
            **{name: True for name in ('flex_budget', 'flex_allocation') if row.get(f'is_{name}')}}


def figures(row, budgeted):
    extra = {name: amount(row[f'{name}_amount']) for name in ('rollover', 'available') if row.get(f'{name}_amount') is not None}
    return {'budgeted': amount(budgeted), **extra, 'actual': amount(row['actual_amount']), 'remaining': amount(row['difference'])}


def merchants(fields, answer):
    found = [{'id': str(row['merchant_id']), 'name': row['name'], 'transactions': row['transaction_count']} for row in answer['merchants']]
    more = f'More merchants match than the {MERCHANTS_SHOWN} shown. Search with a longer part of the name.'
    return {'merchants': found, **({'more': more} if answer['is_truncated'] else {})}


def categories(fields, answer):
    return {'groups': [{**given(group, 'name', 'type'), 'categories': named(group['categories'])} for group in answer['category_groups']]}


def tags(fields, answer):
    more = "More tags exist than the ones shown. Search with part of the tag's name."
    return {'tags': named(answer['tags']), **({'more': more} if answer['is_truncated'] else {})}


def named(rows):
    return [{'id': str(row['id']), 'name': row['name']} for row in rows]


SHAPES = {'spending': spending, 'transactions': transactions, 'cash_flow': cash_flow, 'recurring': recurring,
          'budget': budget, 'merchants': merchants, 'categories': categories, 'tags': tags}
