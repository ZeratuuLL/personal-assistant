"""Stand-in runtime executable for deterministic tests.

Invoked as ``<name> --model M --effort E [--resume SESSION]`` with the prompt on
stdin. It appends its arguments and environment facts to
``$STUB_DIR/invocations.jsonl``, keeps its own session file under
``$STUB_DIR/sessions/`` and then plays the prompt as a script of space-separated
steps, printing one JSON line per output:

- ``say:WORD``   reply text ``WORD``
- ``count``      reply text ``turns=N``, N being the earlier turns of this session
- ``hold:NAME``  write ``hold-NAME.pid`` and wait for ``release-NAME`` in ``$STUB_DIR``
- ``final``      the end-of-turn line for a successful turn
- ``fail:CODE``  the end-of-turn line for a failed turn
- ``stderr:MSG`` write MSG to stderr, underscores as spaces
- ``exit:N``     exit at once with status N

A resumed session whose file is gone prints ``session not found`` and exits 3.
Only the names of environment variables are recorded, plus any values of
``OPENAI_API_KEY`` and ``ANTHROPIC_API_KEY``, so a test can show that neither arrived.
"""
import json
import os
import sys
import time
import uuid
from pathlib import Path


def emit(**line) -> None:
    print(json.dumps(line), flush=True)


def main() -> int:
    stub_dir = Path(os.environ["STUB_DIR"])
    name, args = sys.argv[1], sys.argv[2:]
    prompt = sys.stdin.read()
    with open(stub_dir / "invocations.jsonl", "a", encoding="utf-8") as log:
        log.write(json.dumps({
            "name": name, "argv": args, "prompt": prompt, "pid": os.getpid(), "cwd": os.getcwd(),
            "env_names": sorted(os.environ),
            "api_key_env": {key: os.environ[key] for key in ("OPENAI_API_KEY", "ANTHROPIC_API_KEY")
                            if key in os.environ},
        }) + "\n")

    sessions = stub_dir / "sessions"
    sessions.mkdir(exist_ok=True)
    if "--resume" in args:
        session = args[args.index("--resume") + 1]
        if not (sessions / f"{session}.json").exists():
            print("session not found", file=sys.stderr)
            return 3
        earlier = json.loads((sessions / f"{session}.json").read_text())["turns"]
    else:
        session, earlier = uuid.uuid4().hex, 0
        emit(session=session)
    (sessions / f"{session}.json").write_text(json.dumps({"turns": earlier + 1}))

    for step in prompt.split():
        kind, _, value = step.partition(":")
        if kind == "say":
            emit(text=value)
        elif kind == "count":
            emit(text=f"turns={earlier}")
        elif kind == "hold":
            (stub_dir / f"hold-{value}.pid").write_text(str(os.getpid()))
            while not (stub_dir / f"release-{value}").exists():
                time.sleep(0.02)
        elif kind == "final":
            emit(final=True)
        elif kind == "fail":
            emit(final=False, error=value)
        elif kind == "stderr":
            print(value.replace("_", " "), file=sys.stderr, flush=True)
        elif kind == "exit":
            return int(value)
    return 0


if __name__ == "__main__":
    sys.exit(main())
