"""Private equality marker from recognized native body metadata, never credentials."""
import hashlib
import json
import uuid
from urllib.parse import urlsplit


def account_binding(body, upstream):
    metadata = body.get("metadata")
    if not isinstance(metadata, dict) or not isinstance(metadata.get("user_id"), str):
        return None
    try:
        identity = json.loads(metadata["user_id"])
        if not isinstance(identity, dict) or not isinstance(identity.get("account_uuid"), str):
            return None
        account = uuid.UUID(identity["account_uuid"])
        if account.int == 0:
            return None
        origin = urlsplit(upstream)
        if origin.scheme.lower() not in ("https", "http") or not origin.hostname:
            return None
        hostname = origin.hostname.rstrip(".").lower().encode("idna").decode("ascii")
        port = origin.port or (443 if origin.scheme.lower() == "https" else 80)
        source = ["personal-assistant/native-account/v1", str(account), origin.scheme.lower(), hostname, port]
        encoded = json.dumps(source, ensure_ascii=False, separators=(",", ":")).encode()
    except (ValueError, TypeError, UnicodeError):
        return None
    return "native-account-v1:sha256:" + hashlib.sha256(encoded).hexdigest()
