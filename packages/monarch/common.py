"""Fixed addresses, the one allowed scope, and errors that never carry provider text."""
from urllib.parse import urlsplit

ENDPOINT = 'https://api.monarch.com/mcp'
TOKEN_URL = 'https://api.monarch.com/oauth/token/'
CLIENT_NAME = 'Personal Assistant'
USER_AGENT = 'PersonalAssistant/0.1'
SCOPE = 'mcp:read'
LOGIN_SECONDS = 600


class MonarchError(Exception):
    def __init__(self, code, message):
        self.code, self.message = code, message
        super().__init__(message)


def not_connected():
    return MonarchError('NOT_CONNECTED', 'This Mac is not connected to Monarch Money. Run bin/monarch login and sign in.')


def sign_in_again():
    return MonarchError('LOGIN_REQUIRED', 'Monarch no longer accepts the saved sign-in. Run bin/monarch login and sign in again.')


def refused():
    return MonarchError('REFUSED', 'Monarch refused this client or connection. Nothing was retried.')


def request_not_accepted():
    return MonarchError('REQUEST_NOT_ACCEPTED', 'Monarch did not accept this request. Nothing was retried.')


def unexpected_answer():
    return MonarchError('UNEXPECTED_ANSWER', "Monarch's answer was not in the expected form. Nothing was retried.")


def check_url(url):
    """Keys, codes and the registration go to Monarch's own address only."""
    parsed = urlsplit(str(url))
    if (parsed.scheme != 'https' or parsed.hostname != 'api.monarch.com'
            or parsed.port not in (None, 443) or parsed.username or parsed.password):
        raise MonarchError('UNEXPECTED_ADDRESS', 'Monarch named an address outside https://api.monarch.com; nothing was sent there.')
