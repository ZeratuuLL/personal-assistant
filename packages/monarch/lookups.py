"""The fixed Monarch lookups: what each operation asks, and the small answer it gives."""
from decimal import ROUND_HALF_UP, Decimal
import json

from .common import request_not_accepted, unexpected_answer

# Operation: Monarch's tool name, and the purpose Monarch requires with every call.
LOOKUPS = {
    'cash_flow': ('GetCashFlow', 'cash_flow_planning'),
}


def arguments_for(operation, fields):
    """Monarch's tool name and arguments for one validated request."""
    tool, intent = LOOKUPS[operation]
    return tool, {'intent': intent, 'start_date': fields['start_date'], 'end_date': fields['end_date']}


def read_answer(result):
    """Monarch's JSON document. A refusal is a plain sentence, and is not marked as an error."""
    try:
        answer = json.loads(result.structuredContent['result'], parse_float=Decimal)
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


def cash_flow(fields, answer):
    return {'start_date': fields['start_date'], 'end_date': fields['end_date'],
            'income': amount(answer['total_income']),
            'expenses': amount(-answer['total_expense']),  # Monarch gives expenses as a negative number.
            'net': amount(answer['net_savings'])}


SHAPES = {'cash_flow': cash_flow}
