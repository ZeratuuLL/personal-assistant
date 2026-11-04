"""Coordinator for one ``weather.v1`` document: source chains, deadline, selection, assembly.

Audience: ``cli`` (the only production caller), this module's tests, and anyone
adding, removing or replacing a backend.

An agent always runs the same command and reads the same schema. Everything that
depends on where the data comes from lives here or in an adapter: which providers
are asked and in what order (``default_sources``), how long each may take, which
published body becomes a section (``decide``), and how canonical metric bodies are
projected into the requested units (``units``). Adapters implement the frozen
signature ``fetch(client, query) -> ProviderResult`` and are bound lazily, so a
missing or replaced adapter changes an attempt row, never the document shape.

Timing (plan §7). Every attempt runs in its own daemon thread with its own
``httpx.Client`` whose timeouts equal the attempt's remaining budget. ``t0`` is the
first network start; the cutoff is ``t0 + deadline - SERIALIZATION_RESERVE``. A chain's
first fallback starts when the primary publishes a failure or an ineligible body, or
at the primary slot (``PRIMARY_SLOT_FRACTION * deadline``) while the primary is still
pending: a bounded overlap, never a serial wait. Publication is one critical section
under the coordinator condition: inside it the worker takes its completion time from
the coordinator's clock and compares it with the numeric cutoff; at or after the
cutoff it discards its result and closes the snapshot, otherwise it records its
terminal outcome. The coordinator re-reads the clock and closes before every
selection. The snapshot is therefore defined by publication time under the lock,
never by queue order or by when the coordinator happened to be scheduled.

Preparation (plan §2.7, §7 step 2b). Before publishing, a worker prepares a usable
body exactly once (``prepare``): weather and air quality are rendered in the
requested units and every body is checked to serialize with ``allow_nan=False`` and
to encode as UTF-8, which is how ``cli`` writes the document. A preparation failure
is that attempt's ``invalid_payload``, so a fallback remains eligible and other
sections are untouched. Assembly places prepared bodies without another conversion
and has no catch.

Selection (``decide``) is a pure function over the chain's published state: priority
among usable, eligible bodies published before the cutoff, never arrival order. A
usable partial primary beats a complete fallback; fields are never merged across
providers. Alert eligibility follows plan §5.3: an official-role ``none_reported`` is
``usable_not_selected`` and the next source starts at once; a secondary-role body
can never be ``none_active``. ``run`` returns the document and exit code to its
caller and never exits the process; abandoned daemon threads and their clients live
until ``cli``'s ``__main__`` block ends the process.
"""
from dataclasses import dataclass
import importlib
import json
import threading
import time
from typing import Callable

from . import models, transport, units
from .timewindow import local_today, utc_now

PRIMARY_SLOT_FRACTION = 0.625
SERIALIZATION_RESERVE = 0.2
VISUAL_CROSSING_FALLBACK_MAX_DAYS = 7  # plan E13: the first requested day at +8 or later carries an artifact
OFFICIAL, SECONDARY = "official", "secondary"
ROLES = (OFFICIAL, SECONDARY)
OPEN_METEO, VISUAL_CROSSING, NWS = "open-meteo", "visual-crossing", "nws"
SEARCH = "search"
# At most one anonymous Visual Crossing request in flight per process (plan §7 step 2, U3).
VISUAL_CROSSING_LOCK = threading.Lock()


# ---------------------------------------------------------------- sources

@dataclass(frozen=True)
class Source:
    """One backend in a section's priority chain.

    ``fetch`` has the frozen adapter signature. ``role`` matters only for alerts
    (``official`` or ``secondary``). ``lock`` is a single-flight lock shared by every
    source that must not run concurrently (both Visual Crossing sources).
    """
    provider: str
    fetch: Callable
    role: str | None = None
    lock: object | None = None  # a threading.Lock, or None

    def __post_init__(self):
        if not isinstance(self.provider, str) or not self.provider:
            raise ValueError("a source names its provider")
        if self.role is not None and self.role not in ROLES:
            raise ValueError(f"unknown source role {self.role!r}")


def _adapter(module_name: str, attribute: str, provider: str) -> Callable:
    """Bind an adapter function lazily; a missing adapter is a failed attempt, not a crash."""
    try:
        module = importlib.import_module(f"{__package__}.{module_name}")
        return getattr(module, attribute)
    except (ImportError, AttributeError) as exc:
        detail = f"adapter {module_name}.{attribute} unavailable: {type(exc).__name__}"

        def missing(client, query):
            return models.ProviderResult.failure(provider, "provider_error", detail)
        return missing


def visual_crossing_weather_eligible(query: models.Query) -> bool:
    """Visual Crossing may back up weather for past days, today and the next seven days."""
    today = local_today(query.now, query.day.tz)
    return (query.day.local_date - today).days <= VISUAL_CROSSING_FALLBACK_MAX_DAYS


def alert_sources(country: str | None) -> list:
    """Plan §5.3: NWS first unless the country is known to be outside its authority set."""
    nws = Source(NWS, _adapter("nws", "alerts", NWS), role=OFFICIAL)
    vc = Source(VISUAL_CROSSING, _adapter("visual_crossing", "alerts", VISUAL_CROSSING), role=SECONDARY,
                lock=VISUAL_CROSSING_LOCK)
    if country is None or country in models.NWS_AUTHORITY_COUNTRIES:
        return [nws, vc]
    return [vc]


def default_sources(query: models.Query) -> dict:
    """The production chains for a ``get`` request, in priority order per section."""
    weather = [Source(OPEN_METEO, _adapter("open_meteo", "weather", OPEN_METEO))]
    if visual_crossing_weather_eligible(query):
        weather.append(Source(VISUAL_CROSSING, _adapter("visual_crossing", "weather", VISUAL_CROSSING),
                              lock=VISUAL_CROSSING_LOCK))
    return {"weather": weather,
            "air_quality": [Source(OPEN_METEO, _adapter("open_meteo", "air_quality", OPEN_METEO))],
            "alerts": alert_sources(query.country)}


def default_search_sources() -> list:
    return [Source(OPEN_METEO, _adapter("open_meteo", "search", OPEN_METEO))]


# ---------------------------------------------------------------- selection

@dataclass
class AttemptState:
    """What the coordinator knows about one source of one chain."""
    kind: str
    source: Source
    started_at: float | None = None
    published: models.ProviderResult | None = None
    completed_at: float | None = None

    @property
    def started(self) -> bool:
        return self.started_at is not None


@dataclass(frozen=True)
class Decision:
    """``selected`` indexes the chain, ``outcomes`` has one entry per source, ``reason`` is set when nothing was selected."""
    selected: int | None
    outcomes: tuple
    reason: str | None


def eligible(kind: str, role: str | None, body: dict, country: str | None = None) -> bool:
    """May a usable body become the section? Weather, air quality and search: always.

    Alerts follow the plan §5.3 table. ``none_active`` is an official all-clear and
    needs an official-role source and a country in the NWS authority set; a
    secondary-role source can only report ``active`` or ``none_reported``; an
    official-role ``none_reported`` is never selected because the official source
    did not verify its coverage of the point.
    """
    if kind != "alerts":
        return True
    status = body.get("status")
    if status == "active":
        return True
    if status == "none_active":
        return role == OFFICIAL and country in models.NWS_AUTHORITY_COUNTRIES
    if status == "none_reported":
        return role == SECONDARY
    return False


def _outcome_of(state: AttemptState) -> str:
    if state.published is None:
        return "pending_at_deadline" if state.started else "not_started"
    return "usable_not_selected" if state.published.usable else "failed"


def decide(kind: str, states, *, closed: bool, country: str | None = None) -> Decision | None:
    """Pure selection over a chain's published state.

    Returns None while the section must keep waiting: before the cutoff, an
    unpublished attempt ahead of every usable eligible body keeps priority, however
    early a fallback was published. Otherwise the highest-priority usable eligible
    body is selected and every other source gets its outcome. With nothing
    selectable the section is unavailable: ``provider_timeout`` when the chain's
    first source was still pending at the cutoff (its slot had passed),
    ``deadline_exceeded`` when only a later-started source was pending, else the
    reason of the last adapter failure in priority order (plan §7.1). A usable but
    ineligible body neither creates nor overwrites a reason, and a chain with no
    failure at all (empty, absent, or only ineligible bodies) is ``provider_error``:
    configuration and eligibility establish no geographic fact, so
    ``out_of_coverage`` appears only when an adapter reported it.
    """
    states = list(states)
    outcomes = []
    last_reason = None
    pending_first = pending_later = False
    for index, state in enumerate(states):
        result = state.published
        if result is None:
            if not closed:
                return None
            outcomes.append(_outcome_of(state))
            if state.started:
                if index == 0:
                    pending_first = True
                else:
                    pending_later = True
            continue
        if result.usable and eligible(kind, state.source.role, result.body, country):
            outcomes.append("selected")
            outcomes.extend(_outcome_of(later) for later in states[index + 1:])
            return Decision(index, tuple(outcomes), None)
        if result.usable:
            outcomes.append("usable_not_selected")
        else:
            outcomes.append("failed")
            last_reason = result.reason
    if pending_first:
        reason = "provider_timeout"
    elif pending_later:
        reason = "deadline_exceeded"
    else:
        reason = last_reason or "provider_error"
    return Decision(None, tuple(outcomes), reason)


# ---------------------------------------------------------------- preparation

def prepare(kind: str, result: models.ProviderResult, unit_system: str | None) -> models.ProviderResult:
    """Project a usable body into the requested units and prove it serializes, once, inside the attempt.

    Weather bodies go through ``units.render_weather_body`` (unrenderable cells become
    ``invalid_value`` holes and the status ``partial``; an unrenderable aggregate
    raises), air-quality bodies through ``units.render_air_quality_body``; alert and
    search bodies are already JSON-ready. Every prepared body must serialize with
    ``allow_nan=False`` and encode as UTF-8 exactly as ``cli`` emits it, so provider
    text that JSON accepts but UTF-8 cannot carry (an unpaired surrogate escape) is
    rejected here; ordinary non-ASCII text passes unchanged. Any failure, including
    a malformed body from an adapter bug, is this attempt's ``invalid_payload`` with
    the cause kept as the diagnostic detail: the chain can still select a fallback
    and no other section is affected. Unusable results pass through unchanged.
    """
    if not result.usable:
        return result
    try:
        if kind == "weather":
            if unit_system not in units.UNIT_SYSTEMS:
                raise ValueError(f"unknown unit system {unit_system!r}")
            body = units.render_weather_body(result.body, unit_system)
        elif kind == "air_quality":
            body = units.render_air_quality_body(result.body)
        else:
            body = result.body
        json.dumps(body, ensure_ascii=False, allow_nan=False).encode("utf-8")
    except Exception as exc:  # a body that cannot be presented costs this attempt, never the document
        return models.ProviderResult.failure(
            result.provider, "invalid_payload", f"preparation raised {type(exc).__name__}: {exc}"[:200])
    return models.ProviderResult.success(result.provider, body)


# ---------------------------------------------------------------- coordinator

@dataclass(frozen=True)
class SectionOutcome:
    decision: Decision
    attempts: tuple
    selected: models.ProviderResult | None
    diagnostics: tuple


class Coordinator:
    """Runs every chain's attempts in daemon threads and finalizes each section once.

    ``chains`` maps a section kind to its sources in priority order. ``clock`` is a
    monotonic clock read by the coordinator and, under the lock, by every publishing
    worker; waiting uses real time, so an injected clock must advance with it. A
    query with ``units`` has its weather bodies prepared in that system. ``run``
    returns one ``SectionOutcome`` per chain, every selected body prepared, and never
    exits.
    """

    def __init__(self, query, chains: dict, *, deadline: float, country: str | None = None,
                 clock=time.monotonic):
        if not deadline > SERIALIZATION_RESERVE:
            raise ValueError("deadline must exceed the serialization reserve")
        self._query = query
        self._units = getattr(query, "units", None)
        self._states = {kind: [AttemptState(kind, source) for source in sources] for kind, sources in chains.items()}
        self._deadline = float(deadline)
        self._country = country
        self._clock = clock
        self._condition = threading.Condition()
        self._closed = False
        self._finalized = {}
        self._t0 = self._cutoff = self._slot = None

    def _remaining(self) -> float:
        return self._cutoff - self._clock()

    # -- main thread

    def run(self) -> dict:
        with self._condition:
            self._t0 = self._clock()
            self._cutoff = self._t0 + self._deadline - SERIALIZATION_RESERVE
            self._slot = self._t0 + PRIMARY_SLOT_FRACTION * self._deadline
            while True:
                # Close before deciding: at the cutoff everything published so far is the
                # snapshot, and ``_publish`` discards anything that arrives later. A worker
                # whose publication time reached the cutoff first has closed already.
                now = self._clock()
                if now >= self._cutoff:
                    self._closed = True
                for kind, states in self._states.items():
                    if kind not in self._finalized:
                        decision = decide(kind, states, closed=self._closed, country=self._country)
                        if decision is not None:
                            self._finalized[kind] = self._outcome(states, decision, now)
                if len(self._finalized) == len(self._states):
                    return dict(self._finalized)
                self._start_due(now)
                self._condition.wait(max(self._next_wake(now) - now, 0.0))

    def _start_due(self, now: float) -> None:
        for kind, states in self._states.items():
            if kind in self._finalized:
                continue
            for index, state in enumerate(states):
                if state.started:
                    continue
                if index == 0:
                    self._start(state)
                    break
                previous = states[index - 1]
                if previous.published is not None or (index == 1 and now >= self._slot):
                    self._start(state)
                break

    def _next_wake(self, now: float) -> float:
        wake = self._cutoff
        if now < self._slot:
            for kind, states in self._states.items():
                if kind not in self._finalized and len(states) > 1 and not states[1].started:
                    wake = min(wake, self._slot)
        return wake

    def _start(self, state: AttemptState) -> None:
        state.started_at = self._clock()
        threading.Thread(target=self._work, args=(state,), daemon=True,
                         name=f"weather-{state.kind}-{state.source.provider}").start()

    def _outcome(self, states, decision: Decision, now: float) -> SectionOutcome:
        attempts, diagnostics = [], []
        for state, outcome in zip(states, decision.outcomes):
            elapsed = None
            if state.started:
                end = state.completed_at if state.completed_at is not None else now
                elapsed = int(round((end - state.started_at) * 1000))
            reason = state.published.reason if outcome == "failed" else None
            attempts.append(models.Attempt(state.source.provider, outcome, elapsed, reason))
            if outcome == "failed" and state.published.detail:
                diagnostics.append(f"{state.kind}: {state.source.provider} {reason}: {state.published.detail}")
            elif outcome == "pending_at_deadline":
                diagnostics.append(f"{state.kind}: {state.source.provider} pending after {elapsed} ms")
        selected = states[decision.selected].published if decision.selected is not None else None
        return SectionOutcome(decision, tuple(attempts), selected, tuple(diagnostics))

    # -- worker threads

    def _work(self, state: AttemptState) -> None:
        source = state.source
        try:
            result = self._fetch(source)
            if not isinstance(result, models.ProviderResult):
                result = models.ProviderResult.failure(
                    source.provider, "provider_error", f"adapter returned {type(result).__name__}")
        except Exception as exc:  # an adapter bug must cost one attempt, never the document
            result = models.ProviderResult.failure(
                source.provider, "provider_error", f"adapter raised {type(exc).__name__}: {exc}"[:200])
        self._publish(state, prepare(state.kind, result, self._units))

    def _fetch(self, source: Source) -> models.ProviderResult:
        if source.lock is not None and not source.lock.acquire(timeout=max(self._remaining(), 0.0)):
            return models.ProviderResult.failure(source.provider, "deadline_exceeded",
                                                 "single-flight lock not acquired before the cutoff")
        try:
            client = transport.make_client(max(self._remaining(), 0.001))
            try:
                return source.fetch(client, self._query)
            finally:
                client.close()
        finally:
            if source.lock is not None:
                source.lock.release()

    def _publish(self, state: AttemptState, result: models.ProviderResult) -> None:
        """The critical section: admit the result only if its publication time is before the cutoff."""
        with self._condition:
            completed_at = self._clock()
            if completed_at >= self._cutoff and not self._closed:
                self._closed = True  # the numeric cutoff has passed, whether or not the coordinator has noticed
                self._condition.notify_all()
            if self._closed or state.kind in self._finalized:
                return
            state.published = result
            state.completed_at = completed_at
            self._condition.notify_all()


# ---------------------------------------------------------------- assembly

@dataclass(frozen=True)
class Report:
    """What a caller needs: the document, the exit code and short diagnostics that never enter the document."""
    document: dict
    exit_code: int
    diagnostics: tuple


def _not_applicable_alerts(as_of) -> dict:
    return models.section_from_body("alerts", models.alerts_body(
        status="not_applicable", reason="past_date", as_of=as_of,
        coverage=models.coverage_block("none", None, "not_requested"), source=None, items=[],
        attribution=None), [])


def _section(kind: str, outcome: SectionOutcome, as_of) -> dict:
    """Place the selected body, already prepared inside its attempt, or the unavailable skeleton."""
    if outcome.selected is None:
        body = models.unavailable_body(kind, outcome.decision.reason, as_of=as_of)
    else:
        body = outcome.selected.body
    return models.section_from_body(kind, body, outcome.attempts)


def run(query: models.Query, *, sources: dict | None = None, clock=time.monotonic, now=utc_now) -> Report:
    """Produce the ``weather.v1`` document for a validated query; returns, never exits.

    ``sources`` replaces the production chains (tests, replacement backends); a
    section with no chain is ``unavailable``. Alerts for a past day are
    ``not_applicable`` before any request, whatever chain was supplied. Every
    selected body was prepared and JSON-checked inside its attempt, so assembly only
    places bodies and derives the top status; nothing here can fail for a provider
    value.
    """
    chains = default_sources(query) if sources is None else {kind: list(chain) for kind, chain in sources.items()}
    for kind in models.SECTIONS:
        chains.setdefault(kind, [])
    past = query.day.relation == "past"
    if past:
        chains.pop("alerts")
    outcomes = Coordinator(query, chains, deadline=query.deadline, country=query.country, clock=clock).run()
    as_of = now()
    document = models.document_skeleton(query)
    for kind in models.SECTIONS:
        if kind == "alerts" and past:
            document[kind] = _not_applicable_alerts(as_of)
        else:
            document[kind] = _section(kind, outcomes[kind], as_of)
    document["status"] = models.top_status(document["weather"]["status"], document["air_quality"]["status"],
                                           document["air_quality"]["reason"], document["alerts"]["status"])
    diagnostics = tuple(line for kind in outcomes for line in outcomes[kind].diagnostics)
    return Report(document, models.exit_code(document["weather"]["status"]), diagnostics)


def run_search(query: models.SearchQuery, *, deadline: float = models.DEFAULT_DEADLINE, sources=None,
               clock=time.monotonic) -> Report:
    """Produce the ``weather.search.v1`` document through the same bounded coordinator.

    The adapter's usable body, JSON-checked inside the attempt, is the document.
    Without one, the document keeps the same keys with ``status: unavailable`` and
    the chain's reason.
    """
    chain = default_search_sources() if sources is None else list(sources)
    outcome = Coordinator(query, {SEARCH: chain}, deadline=deadline, clock=clock).run()[SEARCH]
    if outcome.selected is not None:
        return Report(outcome.selected.body, 0, outcome.diagnostics)
    document = {"schema_version": models.SEARCH_SCHEMA_VERSION, "status": "unavailable",
                "reason": outcome.decision.reason, "query": {"text": query.text, "country": query.country},
                "candidates": [], "retrieved_at": None, "attribution": None}
    return Report(document, 1, outcome.diagnostics)
