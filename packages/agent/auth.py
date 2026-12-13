"""Hidden terminal enrollment; CLI registration belongs to the command layer."""
import getpass
import sys
import warnings

from .credentials import CredentialError, EnrollmentStatus, _store_api_key, validate_provider


class EnrollmentError(CredentialError):
    code = "api_key_enrollment_unavailable"
    message = "API key enrollment requires a terminal with hidden input"


def enroll_api_key(provider: str) -> EnrollmentStatus:
    """Enroll or replace one key; accept neither a key argument nor piped input."""
    validate_provider(provider)
    if not sys.stdin.isatty() or not sys.stderr.isatty():
        raise EnrollmentError()
    try:
        with warnings.catch_warnings():
            # getpass warns *before* its echoed fallback reads stdin. Turning
            # that warning into an error prevents any fallback input or echo.
            warnings.simplefilter("error", getpass.GetPassWarning)
            value = getpass.getpass(f"{provider} API key: ")
    except (Exception, KeyboardInterrupt):
        pass
    else:
        return _store_api_key(provider, value)
    raise EnrollmentError()
