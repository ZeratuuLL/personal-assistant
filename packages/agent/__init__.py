"""Mac-local conversation service around the installed Codex and Claude Code runtimes.

Module map: ``store`` (owner-only metadata and append-only turn logs), ``procs``
(runtime child processes and their identity), ``runtimes`` (pluggable runtime
descriptions), ``runner`` (one turn at a time per conversation, outcome rules,
cancel and restart recovery), ``server`` (loopback HTTP and event stream) and
``cli`` (``bin/agent serve`` and the lazily loaded ``chat``).

The service launches a runtime and records what it says. Skills, tools and model
behaviour belong to the runtime; nothing here loads or interprets them.
"""
