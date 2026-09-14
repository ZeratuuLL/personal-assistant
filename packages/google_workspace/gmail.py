"""Gmail search filters and normalized message/thread reading; no mail writes."""
import base64
from datetime import datetime, timezone
from email.header import decode_header, make_header
from email.message import Message
from html.parser import HTMLParser
import re

from .common import clean, cursor, email_address, interval, limit_value, next_cursor, page_items, text_input, utc, invalid
from .errors import GoogleError

MAX_BODY = 40000
MAX_THREAD_BODY = 160000


class _HTMLText(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.pieces, self.hidden = [], []
        self.malformed_hidden = False

    def handle_starttag(self, tag, attrs):
        if tag in {'script', 'style', 'head', 'template'}:
            self.hidden.append(tag)
        if not self.hidden and tag in {'br', 'p', 'div', 'li', 'tr', 'h1', 'h2', 'h3', 'blockquote'}:
            self.pieces.append('\n')

    def handle_endtag(self, tag):
        if self.hidden:
            if tag == self.hidden[-1]:
                self.hidden.pop()
            elif tag in {'script', 'style', 'head', 'template'}:
                self.malformed_hidden = True
        elif tag in {'p', 'div', 'li', 'tr', 'h1', 'h2', 'h3', 'blockquote'}:
            self.pieces.append('\n')

    def handle_data(self, data):
        if not self.hidden:
            self.pieces.append(data)


def html_text(value, warnings):
    parser = _HTMLText()
    parser.feed(value)
    parser.close()
    if parser.hidden or parser.malformed_hidden:
        warnings.append('Malformed HTML may have hidden part of this message; the readable text may be incomplete.')
    return re.sub(r'\n[ \t]*\n(?:[ \t]*\n)+', '\n\n', ''.join(parser.pieces)).strip()


def headers(payload):
    result = {}
    raw = payload.get('headers', [])
    if not isinstance(raw, list):
        raise GoogleError('INVALID_RESPONSE', 'Gmail returned malformed message headers.')
    for item in raw:
        if not isinstance(item, dict) or not isinstance(item.get('name'), str) or not isinstance(item.get('value'), str):
            raise GoogleError('INVALID_RESPONSE', 'Gmail returned malformed message headers.')
        name = item['name'].lower()
        try:
            decoded = str(make_header(decode_header(item['value'])))
        except (LookupError, ValueError, UnicodeError):
            decoded = item['value']
        result[name] = clean(decoded)
    return result


def _text_part(part, part_headers, warnings):
    body = part.get('body', {})
    if not isinstance(body, dict):
        warnings.append('A message body part is malformed.')
        return ''
    data = body.get('data')
    if data is None:
        if body.get('attachmentId') or body.get('size', 0):
            warnings.append('A text body part is stored separately and was not downloaded.')
        return ''
    if not isinstance(data, str) or len(data) > 16 * 1024 * 1024:
        warnings.append('A message body part is unavailable or exceeds the supported size.')
        return ''
    try:
        raw = base64.b64decode(data + '=' * (-len(data) % 4), altchars=b'-_', validate=True)
    except (ValueError, TypeError):
        warnings.append('A message body part has invalid base64url encoding.')
        return ''
    content = Message()
    content['Content-Type'] = part_headers.get('content-type', part.get('mimeType', 'text/plain'))
    charset = content.get_content_charset() or 'utf-8'
    try:
        return raw.decode(charset, errors='strict')
    except (UnicodeError, LookupError):
        warnings.append(f'A text part could not be decoded exactly; replacement text is shown ({clean(charset, 60)}).')
        return raw.decode('utf-8', errors='replace')


def body_text(payload):
    warnings, attachments = [], []
    count = 0

    def visit(part, depth=0):
        nonlocal count
        count += 1
        if depth > 25 or count > 500 or not isinstance(part, dict):
            warnings.append('Message MIME structure exceeds the supported depth or part count.')
            return '', False
        ph = headers(part)
        if not isinstance(part.get('mimeType', ''), str):
            warnings.append('A MIME part has an invalid content type.')
            return '', False
        mime = part.get('mimeType', '').lower()
        filename = clean(part.get('filename', ''), 1000)
        disposition = ph.get('content-disposition', '').lower()
        if filename or disposition.startswith('attachment') or mime == 'message/rfc822' or (mime and not mime.startswith('multipart/') and mime not in {'text/plain', 'text/html'}):
            body = part.get('body') or {}
            attachments.append({'filename': filename or '(unnamed attachment)', 'mimeType': mime,
                                'size': body.get('size') if isinstance(body, dict) else None})
            return '', False
        if mime in {'text/plain', 'text/html'}:
            value = _text_part(part, ph, warnings)
            return (html_text(value, warnings) if mime == 'text/html' else value), mime == 'text/plain'
        parts = part.get('parts', [])
        if not isinstance(parts, list):
            warnings.append('A multipart message body is malformed.')
            return '', False
        values = [visit(p, depth + 1) for p in parts[:500]]
        if len(parts) > 500:
            warnings.append('Additional MIME parts were omitted at the part limit.')
        nonempty = [(v, plain) for v, plain in values if v.strip()]
        if mime == 'multipart/alternative':
            preferred = next(((v, plain) for v, plain in nonempty if plain), None)
            return preferred or (nonempty[0] if nonempty else ('', False))
        if not parts and mime and mime not in {'multipart/mixed', 'multipart/related'}:
            warnings.append(f'Unsupported inline body type: {clean(mime, 100)}.')
        return '\n\n'.join(v for v, _ in nonempty), any(plain for _, plain in nonempty)

    value, _ = visit(payload)
    truncated = len(value) > MAX_BODY
    if truncated:
        warnings.append(f'Message text is truncated at {MAX_BODY} characters.')
    if not value.strip() and not warnings:
        warnings.append('No readable inline text body was returned.')
    return clean(value, MAX_BODY).strip(), attachments, list(dict.fromkeys(warnings)), truncated


def normalize_message(message, *, full=False):
    if not isinstance(message, dict) or not isinstance(message.get('payload'), dict):
        raise GoogleError('INVALID_RESPONSE', 'Gmail returned an incomplete message.')
    for field in ('id', 'threadId'):
        if not isinstance(message.get(field), str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,256}', message[field]):
            raise GoogleError('INVALID_RESPONSE', 'Gmail returned an invalid message identifier.')
    stamp = message.get('internalDate')
    try:
        if not isinstance(stamp, str) or not stamp.isdecimal():
            raise ValueError()
        milliseconds = int(stamp)
        received = datetime.fromtimestamp(milliseconds / 1000, timezone.utc)
    except (ValueError, OverflowError, OSError):
        raise GoogleError('INVALID_RESPONSE', 'Gmail returned an invalid internal message date.') from None
    h = headers(message['payload'])
    labels = message.get('labelIds', [])
    if not isinstance(labels, list) or any(not isinstance(x, str) for x in labels):
        raise GoogleError('INVALID_RESPONSE', 'Gmail returned invalid labels.')
    result = {'messageId': message['id'], 'threadId': message['threadId'], 'receivedAt': utc(received),
              'internalDateMs': milliseconds, 'from': h.get('from', ''), 'to': h.get('to', ''),
              'cc': h.get('cc', ''), 'subject': h.get('subject', '(no subject)'), 'dateHeader': h.get('date', ''),
              'snippet': clean(message.get('snippet', ''), 1500), 'labels': [clean(x, 200) for x in labels]}
    if full:
        body, attachments, warnings, truncated = body_text(message['payload'])
        result.update(body=body, attachments=attachments, warnings=warnings, truncated=truncated)
    return result


def validate_search(options):
    start, end = interval(options.get('after'), options.get('before'), options.get('timezone'))
    limit_value(options.get('limit', 20))
    terms = []
    if start:
        terms.append(f'after:{int(start.timestamp()) - 1}')
    if end:
        terms.append(f'before:{int(end.timestamp()) + 1}')
    for flag in ('from', 'to'):
        if options.get(flag):
            terms.append(f'{flag}:{email_address(options[flag])}')
    if options.get('keyword') is not None:
        phrase = text_input(options['keyword'], '--keyword', limit=500)
        if any(c in phrase for c in ('"', '\\')):
            invalid('--keyword is a literal phrase; quotes and backslashes are not supported.')
        terms.append('"' + phrase + '"')
    labels = options.get('label') or []
    if len(labels) > 50:
        invalid('At most 50 label IDs may be selected.')
    for label in labels:
        if not re.fullmatch(r'[A-Za-z0-9_-]{1,256}', label):
            invalid('--label takes a Gmail label ID, such as INBOX or UNREAD.')
    return {'query': ' '.join(terms), 'after': utc(start), 'before': utc(end),
            'timezone': options.get('timezone'), 'labels': sorted(set(labels)),
            'afterMs': start.timestamp() * 1000 if start else None,
            'beforeMs': end.timestamp() * 1000 if end else None}


def search(session, options):
    filters = validate_search(options)
    maximum = limit_value(options.get('limit', 20))
    context = {'operation': 'gmail.search', 'source': session.source, 'profile': session.profile,
               'account': session.account, 'filters': filters, 'limit': maximum}
    token = cursor(options.get('page_token'), context)
    messages, warnings, seen = [], [], set()
    pages = 0
    while pages < 10 and len(messages) < maximum:
        requested = maximum - len(messages)
        params = {'userId': 'me', 'maxResults': requested, 'q': filters['query']}
        if filters['labels']:
            params['labelIds'] = filters['labels']
        if token:
            params['pageToken'] = token
        response = session.executor.read(session.gmail.users().messages().list(**params))
        pages += 1
        for item in page_items(response, 'messages', requested):
            mid = text_input(item.get('id'), 'Returned message ID', limit=256)
            try:
                raw = session.executor.read(session.gmail.users().messages().get(
                    userId='me', id=mid, format='metadata',
                    metadataHeaders=['From', 'To', 'Cc', 'Subject', 'Date'],
                ))
                value = normalize_message(raw)
            except GoogleError as error:
                if error.code == 'NOT_FOUND':
                    warnings.append('A matching message disappeared before it could be read.')
                    continue
                raise
            if value['messageId'] != mid:
                raise GoogleError('INVALID_RESPONSE', 'Gmail returned a different message than requested.')
            stamp = value['internalDateMs']
            if (filters['afterMs'] is None or stamp >= filters['afterMs']) and (filters['beforeMs'] is None or stamp < filters['beforeMs']):
                if mid not in seen:
                    messages.append(value)
                    seen.add(mid)
        next_token = response.get('nextPageToken')
        if next_token and next_token == token:
            raise GoogleError('INVALID_RESPONSE', 'Gmail pagination did not advance.')
        token = next_token
        if not token:
            break
    return {'operation': 'gmail.search', 'filters': {k: v for k, v in filters.items() if not k.endswith('Ms')},
            'messages': messages, 'warnings': list(dict.fromkeys(warnings)),
            'coverage': {'returned': len(messages), 'pages': pages, 'complete': not bool(token) and not warnings,
                         'nextPageToken': next_cursor(token, context)}}


def labels(session, _options=None):
    response = session.executor.read(session.gmail.users().labels().list(userId='me'))
    if not isinstance(response, dict) or not isinstance(response.get('labels', []), list):
        raise GoogleError('INVALID_RESPONSE', 'Gmail returned malformed label data.')
    raw = response.get('labels', [])
    if len(raw) > 10000:
        raise GoogleError('RESPONSE_TOO_LARGE', 'Gmail returned more labels than the supported limit.')
    values = []
    for item in raw:
        if not isinstance(item, dict) or not isinstance(item.get('id'), str) or not isinstance(item.get('name'), str):
            raise GoogleError('INVALID_RESPONSE', 'Gmail returned an incomplete label.')
        value = {'labelId': clean(item['id'], 256), 'name': clean(item['name'], 1000),
                 'type': clean(item.get('type', ''), 100)}
        for field in ('messagesTotal', 'messagesUnread', 'threadsTotal', 'threadsUnread'):
            if field in item:
                if type(item[field]) is not int or item[field] < 0:
                    raise GoogleError('INVALID_RESPONSE', 'Gmail returned invalid label counts.')
                value[field] = item[field]
        values.append(value)
    return {'operation': 'gmail.labels', 'labels': values,
            'coverage': {'returned': len(values), 'complete': True}}


def read(session, message_id):
    text_input(message_id, '--message', limit=256)
    raw = session.executor.read(session.gmail.users().messages().get(userId='me', id=message_id, format='full'))
    message = normalize_message(raw, full=True)
    if message['messageId'] != message_id:
        raise GoogleError('INVALID_RESPONSE', 'Gmail returned a different message than requested.')
    return {'operation': 'gmail.read', 'message': message}


def thread(session, thread_id):
    text_input(thread_id, '--thread', limit=256)
    response = session.executor.read(session.gmail.users().threads().get(userId='me', id=thread_id, format='full'))
    if not isinstance(response, dict) or response.get('id') != thread_id or not isinstance(response.get('messages'), list):
        raise GoogleError('INVALID_RESPONSE', 'Gmail returned an incomplete or different thread.')
    raw = response['messages']
    if len(raw) > 500:
        raise GoogleError('RESPONSE_TOO_LARGE', 'The thread exceeds 500 messages. Read selected message IDs separately.')
    messages = sorted((normalize_message(x, full=True) for x in raw), key=lambda x: (x['internalDateMs'], x['messageId']))
    remaining, truncated = MAX_THREAD_BODY, False
    for message in messages:
        if message['threadId'] != thread_id:
            raise GoogleError('INVALID_RESPONSE', 'Gmail returned a message from a different thread.')
        if len(message['body']) > remaining:
            message['body'] = message['body'][:remaining]
            message['warnings'].append('Thread output text limit reached; read this message separately.')
            message['truncated'] = True
        remaining -= len(message['body'])
        truncated |= message['truncated']
    return {'operation': 'gmail.thread', 'threadId': thread_id, 'messages': messages,
            'coverage': {'returned': len(messages), 'complete': not truncated and not any(x['warnings'] for x in messages),
                         'truncated': truncated, 'context': 'Whole thread; replies may fall outside the original search filters.'}}
