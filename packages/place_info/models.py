"""Validated public inputs for place information."""
from dataclasses import dataclass
import re
from packages.route_planning.models import RouteError

GROUPS = ("hours", "rating", "reviews", "website")


@dataclass(frozen=True)
class Request:
    place_id: str | None
    query: str | None
    include: tuple[str, ...]
    language_code: str | None

    def as_dict(self):
        place = {"place_id": self.place_id} if self.place_id else {"query": self.query}
        return {"place": place, "include": list(self.include), "language_code": self.language_code}


def parse_request(*, place_id=None, query=None, include=None, language_code=None, json_output=False) -> Request:
    if (place_id is None) == (query is None):
        raise RouteError("invalid_input", "Use exactly one of --place-id or --query.")
    include = include or []
    if not include or any(value not in GROUPS for value in include) or len(set(include)) != len(include):
        raise RouteError("invalid_input", "Repeat --include with unique values: hours, rating, reviews or website.")
    if "reviews" in include and not json_output:
        raise RouteError("invalid_input", "Review retrieval requires --json so attribution metadata is preserved; no API request was made.")
    if place_id is not None:
        if not isinstance(place_id, str) or not place_id or len(place_id) > 1000 or \
                any(c.isspace() or ord(c) < 32 for c in place_id) or any(c in place_id for c in "/\\?#") or place_id in (".", ".."):
            raise RouteError("invalid_input", "Place ID must be one bounded opaque ID, not a URL or resource name.")
    if query is not None:
        if not isinstance(query, str) or not query.strip() or len(query) > 1000 or any(ord(c) < 32 for c in query):
            raise RouteError("invalid_input", "Query must be nonempty, at most 1000 characters, and contain no control characters.")
        query = query.strip()
    if language_code is not None and (not isinstance(language_code, str) or
            not re.fullmatch(r"[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*", language_code)):
        raise RouteError("invalid_input", "language-code must be a bounded BCP-47-style language tag.")
    ordered = tuple(group for group in GROUPS if group in include)
    return Request(place_id, query, ordered, language_code)
