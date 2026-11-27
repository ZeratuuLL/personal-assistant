"""The installed Claude Code CLI, described for the shared turn driver.

Claude Code stays the agent: it finds and runs the repository's skills itself and
decides every tool call under its own policy. This module only says how to start
it, what its output lines mean and how a failure is named.

Launch (the driver prepends the resolved ``claude`` and runs it in the skill
checkout; the prompt arrives on stdin)::

    -p --model M --effort E --permission-mode auto --permission-prompts none
       --disallowedTools 'mcp__*' --output-format stream-json --verbose

A later turn adds ``--resume SESSION`` after ``-p`` and never starts a fresh
session. ``auto`` is Claude Code's own permission mode in which its classifier
decides which actions run; with ``--permission-prompts none`` whatever would ask
is denied while the turn goes on. ``--disallowedTools 'mcp__*'`` takes the account
connector tools away; the generic MCP resource tools, named otherwise, stay.
Nothing here adds an allow rule, a skill or another policy, and a turn Claude Code
denies or fails is reported as it ended.

Output is one JSON event per stdout line (shapes observed with Claude Code 2.1.325):

- ``system``/``init`` carries the session id, saved as ``native["session_id"]``;
- the ``text`` blocks of an ``assistant`` event are reply text, a whole message at
  a time. Claude Code's notice of a failed request arrives the same way and is
  passed on as given; the event's ``error`` then names the failure (``FAILURES``);
- ``result`` completes a turn only as ``subtype: success`` with ``is_error: false``
  and ``terminal_reason: completed``.

``subtype: success`` alone means nothing: a failed request carries it too, and so
does the empty ``result`` that can come before the real one when the resumed
session had a stopped background task. A ``result`` that is not a completion
decides nothing here, so that turn fails by its named failure or else by how the
process ended (``exit_error``). ``result.result`` repeats the last message and is
never read. Everything else is progress and decides nothing: thinking, tool calls
and their results, denied tools, skill text and task notices.
"""
import json

from .base import Final, Native, Text

# A turn may hold several whole messages, such as a note before a tool call and the
# answer after it. The driver joins text as given, so each message ends its own paragraph.
MESSAGE_END = "\n\n"
# ``error`` on the assistant event that carries Claude Code's notice of a failed request.
FAILURES = {"authentication_failed": "runtime_not_logged_in", "model_not_found": "model_or_effort_rejected"}
# Claude Code's stderr when the session to resume is missing from its own storage.
SESSION_LOST = "No conversation found with session ID:"


class ClaudeCodeLocal:
    name = "claude-code-local"
    executable = "claude"
    # Checked when a conversation is created, because Claude Code would not refuse another
    # value: it warns on stderr, runs the turn at its default effort and reports success.
    efforts = ("low", "medium", "high", "xhigh", "max")

    def argv(self, model: str, effort: str, native: dict) -> list[str]:
        session = ["--resume", native["session_id"]] if native else []
        return ["-p", *session, "--model", model, "--effort", effort,
                "--permission-mode", "auto", "--permission-prompts", "none",
                "--disallowedTools", "mcp__*", "--output-format", "stream-json", "--verbose"]

    def parse(self, line: str) -> list[Text | Native | Final]:
        event = json.loads(line)
        kind = event.get("type")
        if kind == "system" and event.get("subtype") == "init":
            return [Native({"session_id": event["session_id"]})]
        if kind == "assistant":
            said = [Text(block["text"] + MESSAGE_END) for block in event["message"]["content"]
                    if block["type"] == "text"]
            failure = FAILURES.get(event.get("error"))
            return [*said, Final(False, failure)] if failure else said
        if kind == "result":
            completed = (event.get("subtype") == "success" and event.get("is_error") is False
                         and event.get("terminal_reason") == "completed")
            return [Final(True)] if completed else []
        return []

    def exit_error(self, exit_code: int, stderr: str) -> str:
        return "session_unavailable" if SESSION_LOST in stderr else "runtime_failed"


RUNTIME = ClaudeCodeLocal()
