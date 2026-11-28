"""Stand-in runtime executable for deterministic tests.

Invoked as ``<name> --model M --effort E [--resume SESSION]`` with the prompt on
stdin. It appends its arguments, its session and environment facts to
``$STUB_DIR/invocations.jsonl``, keeps its own session file under
``$STUB_DIR/sessions/`` and then plays the prompt as a script of space-separated
steps, printing one JSON line per output. A word that is no step is ignored, so a
prompt may carry ordinary text and a unique marker beside its steps:

- ``say:WORD``      reply text ``WORD``
- ``text:WORDS``    reply text ``WORDS``, underscores as spaces
- ``nl``            reply text of one line break
- ``echo``          reply text of the whole prompt, unchanged
- ``count``         reply text ``turns=N``, N being the earlier turns of this session
- ``remember:WORD`` keep ``WORD`` in this session's own file
- ``recall``        reply text of the words this session kept, comma-separated, or ``nothing``
- ``hold:NAME``     write ``hold-NAME.pid`` and wait for ``release-NAME`` in ``$STUB_DIR``
- ``final``         the end-of-turn line for a successful turn
- ``fail:CODE``     the end-of-turn line for a failed turn
- ``stderr:MSG``    write MSG to stderr, underscores as spaces
- ``exit:N``        exit at once with status N

The session file is the stub's whole context: ``recall`` and ``count`` answer only
from the session the launch resumed, so a reply that needs an earlier turn shows
which native session was continued. A resumed session whose file is gone prints
``session not found`` and exits 3. Only the names of environment variables are
recorded, plus any values of ``OPENAI_API_KEY`` and ``ANTHROPIC_API_KEY``, so a
test can show that neither arrived.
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
    resumed = "--resume" in args
    session = args[args.index("--resume") + 1] if resumed else uuid.uuid4().hex
    with open(stub_dir / "invocations.jsonl", "a", encoding="utf-8") as log:
        log.write(json.dumps({
            "name": name, "argv": args, "prompt": prompt, "session": session, "pid": os.getpid(),
            "cwd": os.getcwd(), "env_names": sorted(os.environ),
            "api_key_env": {key: os.environ[key] for key in ("OPENAI_API_KEY", "ANTHROPIC_API_KEY")
                            if key in os.environ},
        }) + "\n")

    sessions = stub_dir / "sessions"
    sessions.mkdir(exist_ok=True)
    saved = sessions / f"{session}.json"
    if resumed:
        if not saved.exists():
            print("session not found", file=sys.stderr)
            return 3
        context = json.loads(saved.read_text())
    else:
        context = {"turns": 0}
        emit(session=session)
    earlier, memory = context["turns"], list(context.get("memory", []))

    def save() -> None:
        saved.write_text(json.dumps({"turns": earlier + 1, "memory": memory}))

    save()
    for step in prompt.split():
        kind, _, value = step.partition(":")
        if kind == "say":
            emit(text=value)
        elif kind == "text":
            emit(text=value.replace("_", " "))
        elif step == "nl":
            emit(text="\n")
        elif step == "echo":
            emit(text=prompt)
        elif kind == "count":
            emit(text=f"turns={earlier}")
        elif kind == "remember":
            memory.append(value)
            save()
        elif step == "recall":
            emit(text=",".join(memory) or "nothing")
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
