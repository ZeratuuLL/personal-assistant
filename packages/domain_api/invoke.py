"""Private invocation shared by native connectors and the app-owned API loop.

The registry is execution authority, never a model-facing tool catalog. Skill reads
are independent of execution: they neither grant nor remove permission to call a
registered tool. Sinks carry app/person events, not model progress.
"""
from collections.abc import Iterable

from . import dispatch, errors, generate, results, trace

EXPAND_SKILL_DETAILS = "expand_skill_details"


def loader_definition() -> dict:
    """The direct skill-loading declaration, in provider-neutral form."""
    return {"name": EXPAND_SKILL_DETAILS,
            "description": "Return the full authored instructions for a canonical skill.",
            "input_schema": {"type": "object", "additionalProperties": False, "required": ["name"],
                             "properties": {"name": {"type": "string", "enum": list(generate.SKILLS)}}}}


def visible_definitions(loaded_skills: Iterable[str], *, definitions=None) -> list[dict]:
    """Fresh model declarations for authoritative loaded skills, never execution permission.

    The loader comes first; functional entries retain tools_document canonical order
    and their complete maintained schemas. Tools no skill names are always visible.
    No history is parsed or visibility state retained here.
    """
    loaded = set(loaded_skills)
    for skill in loaded:
        if skill not in generate.SKILL_TOOLS:
            raise generate.UnknownSkill(skill)
    associated = {name for names in generate.SKILL_TOOLS.values() for name in names}
    selected = {name for skill in loaded for name in generate.SKILL_TOOLS[skill]}
    return [loader_definition(), *(entry for entry in generate.tools_document(definitions)["tools"]
                                   if entry["name"] not in associated or entry["name"] in selected)]


def expand_skill_details(arguments) -> str | dict:
    if not isinstance(arguments, dict):
        return results.invalid_parameter(None)
    extras = [key for key in arguments if key != "name"]
    if extras:
        extra = extras[0]
        return results.invalid_parameter(extra if isinstance(extra, str) and extra.isidentifier() else None)
    try:
        return generate.skill_text(arguments.get("name"))
    except generate.UnknownSkill:
        return results.invalid_parameter("name")
    except (OSError, ValueError):
        return {"status": "error", "error": errors.UNKNOWN_CODE, "message": errors.UNKNOWN_MESSAGE}


class Registry:
    """The task tools of the maintained definitions and the skill loader, by exact name."""

    def __init__(self, *, definitions=None, root=None, browser_installation=None):
        from .browser_installation import checked
        self.browser_installation = checked(browser_installation)
        self.definitions = dispatch._definitions() if definitions is None else definitions
        self.root = root

    def begin(self, name, arguments, sink=None, call_id=None, *, on_child=None):
        """Return a cancellable call; only ``wait()``'s value belongs in model context.

        ``on_child({pid, pgid, call_id})`` must durably record ownership before
        returning. A raised exception prevents utility work. The runner may obtain
        OS start identity while the child is blocked at its launch barrier.
        """
        if name == EXPAND_SKILL_DETAILS:
            return dispatch.Dispatched(trace.call_id_for(call_id), settled=expand_skill_details(arguments))
        return dispatch.begin(name, arguments, sink, call_id,
                              definitions=self.definitions, root=self.root, on_child=on_child,
                              browser_installation=self.browser_installation)
