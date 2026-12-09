"""Exact model payloads in protected app storage, never HTTP headers or keys."""
import json
import os
import re
import stat
import uuid

from .. import store


def capture(request, payload):
    from ...domain_api.trace import refused_location
    root = store.home()
    if not re.fullmatch(r"[a-f0-9]{32}", request.conversation_id):
        raise ValueError("model evidence storage unavailable")
    folder = root / "evidence" / request.conversation_id
    if refused_location(folder):
        raise ValueError("model evidence storage unavailable")
    for path in reversed((folder, *folder.parents)):
        if path.is_symlink():
            raise ValueError("model evidence storage unavailable")
        if not path.exists():
            path.mkdir(mode=0o700)
        if path in (root, root / "evidence", folder):
            info = path.stat()
            if info.st_uid != os.getuid() or not stat.S_ISDIR(info.st_mode):
                raise ValueError("model evidence storage unavailable")
            os.chmod(path, 0o700)
    path = folder / f"{request.turn}-{uuid.uuid4().hex}.json"
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as handle:
        json.dump(payload, handle, ensure_ascii=False, allow_nan=False)
        handle.flush()
        os.fsync(handle.fileno())
