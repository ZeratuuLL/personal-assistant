"""Private acknowledged task execution for a runner-owned native launch.

The runner supplies an exclusive launch scope and a thread-safe durable ledger. ``lookup(id)``
returns the latest complete record; ``commit(record)`` must append durably before
returning (or raise). The runner converts those facts to its history contract; an
ack here never establishes native history consumption or completeness.

Only one Authority may own a launch at a time. On recovery the runner first stops
its previously owned children, then supplies the prior ledger. A recorded begin
without a result is uncertain and is never executed again. Progress is separate.
"""
import hashlib
import hmac
import json
import os
import select
import socket
import socketserver
import threading
import time

from . import errors, generate, invoke

REQUIRE_CHANNEL_ARGUMENT = "--require-invocation-channel"
ADDRESS_ENV = "PA_INVOCATION_ADDRESS"
TOKEN_ENV = "PA_INVOCATION_TOKEN"
SCOPE_ENV = "PA_INVOCATION_SCOPE"
HOST_CALL_ID = "pa/hostCallId"
NATIVE_IDENTITY = "native"
APP_MCP_IDENTITY = "app_mcp"


class ChannelError(RuntimeError):
    """A private channel refusal; never includes payload, endpoint or credentials."""


def _copy(value):
    return json.loads(json.dumps(value, ensure_ascii=False, allow_nan=False))


def _canonical(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)


def checked_scope(scope):
    if (not isinstance(scope, dict) or set(scope) != {"conversation_id", "turn", "launch_id"}
            or type(scope["turn"]) is not int or scope["turn"] <= 0
            or any(not isinstance(scope[key], str) or not scope[key] for key in ("conversation_id", "launch_id"))):
        raise ChannelError("invalid_binding")
    return dict(scope)


def binding_for(scope, host_call_id):
    scope = checked_scope(scope)
    if not isinstance(host_call_id, str) or not host_call_id:
        raise ChannelError("missing_call_identity")
    return {**scope, "host_call_id": host_call_id}


def execution_id(binding):
    return hashlib.sha256(_canonical(binding).encode("utf-8")).hexdigest()


def _identity_origin(value):
    if value not in (NATIVE_IDENTITY, APP_MCP_IDENTITY):
        raise ChannelError("invalid_identity_origin")
    return value


def _loaded_skills(names):
    if (not isinstance(names, (list, tuple)) or any(not isinstance(name, str) or name not in generate.SKILLS
                                                 for name in names) or len(set(names)) != len(names)):
        raise ChannelError("invalid_discovery")
    return tuple(name for name in generate.SKILLS if name in names)


def _outcome(result):
    if isinstance(result, dict):
        if result.get("uncertain"):
            return "uncertain"
        if result.get("error") in (errors.STOPPED_CODE, errors.NOT_STARTED_CODE):
            return "cancelled"
        if result.get("status") != "ok":
            return "failed"
    return "completed"


def _unknown():
    return {"status": "error", "error": "outcome_unknown", "uncertain": True,
            "message": "The outcome of the earlier request is unknown. It was not repeated.",
            "note": errors.UNCERTAIN_NOTE}


class _Active:
    def __init__(self):
        self.ended = threading.Event()
        self.cancelled = threading.Event()
        self.call = None
        self.not_started = False


class Authority:
    """Serialize durable facts and reuse the existing invocation/child/cancel path."""

    def __init__(self, *, scope, ledger, registry=None, sink=None, on_child=None, loaded_skills=()):
        self.scope = checked_scope(scope)
        self.ledger = ledger
        self.registry = registry if registry is not None else invoke.Registry()
        self.sink, self.on_child = sink, on_child
        self._lock = threading.RLock()
        self._active = {}
        self._cancelled = {}
        self._stopping = threading.Event()
        self._admission_closed = threading.Event()
        self._admitted = {}
        self._ack_failed = threading.Event()
        self._recovered = False
        # The runner derives this seed from authoritative paired history, never
        # native prompt text. New loads enter only through acknowledged results.
        self._loaded_skills = set(_loaded_skills(loaded_skills))

    def _binding(self, binding):
        if not isinstance(binding, dict) or binding != binding_for(self.scope, binding.get("host_call_id")):
            raise ChannelError("invalid_binding")
        return execution_id(binding)

    def _lookup(self, identity):
        try:
            return _copy(self.ledger.lookup(identity))
        except Exception:
            self._ack_failed.set()
            raise ChannelError("acknowledgment_failed") from None

    def _commit(self, record):
        try:
            self.ledger.commit(_copy(record))
        except Exception:
            self._ack_failed.set()
            raise ChannelError("acknowledgment_failed") from None

    def _answer(self, record):
        arguments = record.get("arguments")
        if (record.get("name") == invoke.EXPAND_SKILL_DETAILS and isinstance(arguments, dict)
                and set(arguments) == {"name"} and isinstance(arguments["name"], str)
                and arguments["name"] in generate.SKILLS and record.get("outcome") == "completed"
                and isinstance(record.get("result"), str)):
            with self._lock:
                self._loaded_skills.add(arguments["name"])
        return {"result": _copy(record["result"]), "outcome": record["outcome"]}

    def discovery(self, scope):
        """Private conversation disclosure state; never permission to execute."""
        if checked_scope(scope) != self.scope:
            raise ChannelError("invalid_binding")
        with self._lock:
            return {"loaded_skills": list(_loaded_skills(tuple(self._loaded_skills)))}

    def invoke(self, binding, name, arguments, *, identity_origin=NATIVE_IDENTITY):
        identity = self._binding(binding)
        identity_origin = _identity_origin(identity_origin)
        if not isinstance(name, str) or not isinstance(arguments, dict):
            raise ChannelError("invalid_call")
        try:
            fact = _copy({"version": 1, "execution_id": identity, "binding": binding,
                          "name": name, "arguments": arguments, "phase": "begin",
                          "identity_origin": identity_origin})
            payload = _canonical({"name": name, "arguments": arguments})
        except (TypeError, ValueError):
            raise ChannelError("invalid_call") from None
        if self._admission_closed.is_set() and identity not in self._admitted:
            raise ChannelError("admission_closed")
        with self._lock:
            if self._admission_closed.is_set() and identity not in self._admitted:
                raise ChannelError("admission_closed")
            if identity in self._cancelled and self._cancelled[identity] != identity_origin:
                raise ChannelError("conflicting_call_identity")
            prior = self._lookup(identity)
            if prior is not None:
                if identity not in self._admitted:
                    self._recovered = True
                if (_identity_origin(prior.get("identity_origin", NATIVE_IDENTITY)) != identity_origin
                        or prior.get("binding") != binding or _canonical({"name": prior.get("name"),
                        "arguments": prior.get("arguments")}) != payload):
                    raise ChannelError("conflicting_call")
                if prior.get("phase") == "result":
                    return self._answer(prior)
                active = self._active.get(identity)
                if active is None:
                    # Earlier ownership is lost. Never turn an incomplete begin into permission to retry.
                    record = {**prior, "phase": "result", "result": _unknown(), "outcome": "uncertain",
                              "identity_origin": identity_origin}
                    self._commit(record)
                    return self._answer(record)
                owner = False
            else:
                if self._admission_closed.is_set():
                    raise ChannelError("admission_closed")
                self._commit(fact)  # acknowledgment MUST precede any utility or skill read
                self._admitted[identity] = fact
                active = self._active[identity] = _Active()
                if self._stopping.is_set() or identity in self._cancelled:
                    active.cancelled.set()
                owner = True
        if not owner:
            active.ended.wait()
            # Re-read durable facts. A missing result after a failed ack is uncertainty, not replay.
            return self.invoke(binding, name, arguments, identity_origin=identity_origin)

        def child(owned):
            if active.cancelled.is_set() or self._stopping.is_set():
                active.not_started = True
                raise ChannelError("cancelled_before_start")
            if self.on_child is None:
                raise ChannelError("child_owner_unavailable")
            self.on_child(_copy({**owned, "call_id": binding["host_call_id"]}))
            if active.cancelled.is_set() or self._stopping.is_set():
                active.not_started = True
                raise ChannelError("cancelled_before_start")

        def progress(event):
            if self.sink is not None:
                self.sink(_copy({**event, "call_id": binding["host_call_id"]}))

        try:
            if active.cancelled.is_set() or self._stopping.is_set():
                result = errors.not_started_summary()
            else:
                call = self.registry.begin(name, fact["arguments"], progress, binding["host_call_id"], on_child=child)
                with self._lock:
                    active.call = call
                    if active.cancelled.is_set() or self._stopping.is_set():
                        call.cancel()
                result = call.wait()
                if active.not_started:
                    result = errors.not_started_summary()
            record = {**fact, "phase": "result", "result": result, "outcome": _outcome(result)}
            self._commit(record)  # exact public result must be durable before returning to a native client
            return self._answer(record)
        finally:
            with self._lock:
                self._active.pop(identity, None)
                active.ended.set()

    def cancel(self, binding, *, identity_origin=NATIVE_IDENTITY):
        """Acknowledge cancellation intent, not task settlement. Future delivery cannot start it."""
        identity = self._binding(binding)
        identity_origin = _identity_origin(identity_origin)
        with self._lock:
            prior = self._lookup(identity)
            admitted = self._admitted.get(identity)
            if ((prior is not None and (prior.get("binding") != binding
                    or _identity_origin(prior.get("identity_origin", NATIVE_IDENTITY)) != identity_origin))
                    or (admitted is not None and admitted.get("identity_origin", NATIVE_IDENTITY) != identity_origin)
                    or (identity in self._cancelled and self._cancelled[identity] != identity_origin)):
                raise ChannelError("conflicting_call_identity")
            self._cancelled[identity] = identity_origin
            active = self._active.get(identity)
            if active is not None:
                active.cancelled.set()
                if active.call is not None:
                    active.call.cancel()
        return {"cancel_requested": True}

    def cancel_all(self):
        with self._lock:
            self._stopping.set()
            for active in self._active.values():
                active.cancelled.set()
                if active.call is not None:
                    active.call.cancel()

    def request_stop(self, timeout=0.0):
        """Close admission immediately; return cancellation delivery, never an outcome.

        No ledger operation or execution wait belongs here. Call.cancel only
        signals the owned process and schedules escalation; it does not await exit.
        A launch already past its child callback may still release before its
        handle is available. That owner cancels the handle and keeps its real result.
        """
        self._admission_closed.set()
        self._stopping.set()
        if not self._lock.acquire(timeout=max(0, timeout)):
            return False
        try:
            for active in self._active.values():
                active.cancelled.set()
                if active.call is not None:
                    active.call.cancel()
            return True
        finally:
            self._lock.release()

    def wait(self, timeout=None):
        """Wait for owned execution and result recording after Stop; True only when all ended."""
        deadline = None if timeout is None else time.monotonic() + max(0, timeout)
        if not self._lock.acquire(timeout=-1 if deadline is None else max(0, deadline - time.monotonic())):
            return False
        try:
            active = list(self._active.values())
        finally:
            self._lock.release()
        return all(item.ended.wait(None if deadline is None else max(0, deadline - time.monotonic()))
                   for item in active)

    def seal(self, timeout):
        """Close admission and certify this owner's acknowledged, terminal ledger facts.

        The timeout is one budget for acquiring ownership and draining executions.
        Ledger operations must themselves return or raise, as for invoke(). A failed
        acknowledgment or recovered ownership cannot establish a complete seal.
        """
        deadline = time.monotonic() + max(0, timeout)
        # Admission checks happen under _lock. A begin already past its check
        # wins; closing never waits behind that begin's durable acknowledgment.
        self._admission_closed.set()
        if not self._lock.acquire(timeout=max(0, deadline - time.monotonic())):
            return None
        try:
            active = list(self._active.values())
        finally:
            self._lock.release()
        for item in active:
            if not item.ended.wait(max(0, deadline - time.monotonic())):
                return None
        if not self._lock.acquire(timeout=max(0, deadline - time.monotonic())):
            return None
        try:
            if self._active or self._ack_failed.is_set() or self._recovered:
                return None
            for identity, begin in self._admitted.items():
                try:
                    terminal = self._lookup(identity)
                except ChannelError:
                    return None
                if (not isinstance(terminal, dict) or terminal.get("phase") != "result"
                        or any(terminal.get(key) != value for key, value in begin.items() if key != "phase")
                        or "result" not in terminal or terminal.get("outcome") != _outcome(terminal["result"])):
                    return None
            return {"scope": dict(self.scope), "drained": True, "admitted": sorted(self._admitted)}
        finally:
            self._lock.release()


def _send(connection, value):
    connection.sendall((_canonical(value) + "\n").encode("utf-8"))


class Server:
    """Runner-owned loopback listener. No tokens, bindings or ownership enter public results."""

    def __init__(self, authority, token):
        if not isinstance(token, str) or not token:
            raise ValueError("invocation token required")
        self.authority, self.token = authority, token
        self._closing = threading.Event()
        self._shutdown_requested = threading.Event()
        self._shutdown_complete = threading.Event()
        parent = self

        class Handler(socketserver.StreamRequestHandler):
            def handle(self):
                self.connection.settimeout(5)
                try:
                    request = json.loads(self.rfile.readline())
                    if parent._closing.is_set():
                        return
                    supplied = request.get("token")
                    if (request.get("version") != 1 or not isinstance(supplied, str)
                            or not hmac.compare_digest(supplied, parent.token)):
                        raise ChannelError("unauthorized")
                    if request.get("method") == "discovery":
                        reply = {"ok": True, **parent.authority.discovery(request.get("scope"))}
                        if not parent._closing.is_set():
                            _send(self.connection, reply)
                        return
                    binding = request.get("binding")
                    parent.authority._binding(binding)
                    identity_origin = _identity_origin(request.get("identity_origin", NATIVE_IDENTITY))
                    if request.get("method") == "cancel":
                        reply = {"ok": True, **parent.authority.cancel(binding, identity_origin=identity_origin)}
                        if not parent._closing.is_set():
                            _send(self.connection, reply)
                        return
                    if request.get("method") != "invoke":
                        raise ChannelError("invalid_request")
                    ended, reply = threading.Event(), {}

                    def work():
                        try:
                            reply.update(ok=True, **parent.authority.invoke(binding, request.get("name"),
                                                                          request.get("arguments"),
                                                                          identity_origin=identity_origin))
                        except ChannelError as error:
                            reply.update(ok=False, error=str(error))
                        except Exception:
                            reply.update(ok=False, error="execution_unavailable")
                        finally:
                            ended.set()
                    worker = threading.Thread(target=work, daemon=True)
                    worker.start()
                    disconnected = False
                    self.connection.settimeout(None)
                    while not ended.wait(0.05):
                        if parent._closing.is_set():
                            return
                        if not disconnected and select.select([self.connection], [], [], 0)[0]:
                            # No further bytes belong to this request. EOF or extra input closes its owner.
                            parent.authority.cancel(binding, identity_origin=identity_origin)
                            disconnected = True
                    if not disconnected and not parent._closing.is_set():
                        _send(self.connection, reply)
                except ChannelError as error:
                    try:
                        if not parent._closing.is_set():
                            _send(self.connection, {"ok": False, "error": str(error)})
                    except OSError:
                        pass
                except (OSError, ValueError, TypeError, AttributeError):
                    pass  # a malformed or closed private connection cannot cause an invocation

        class Listener(socketserver.ThreadingTCPServer):
            daemon_threads = False
        self._server = Listener(("127.0.0.1", 0), Handler)
        self.address = "127.0.0.1:%d" % self._server.server_address[1]
        self._thread = threading.Thread(target=lambda: self._server.serve_forever(poll_interval=0.05), daemon=True)
        self._thread.start()

        def shutdown():
            self._shutdown_requested.wait()
            self._server.shutdown()
            self._server.server_close()  # joins handlers, including a blocked cancel handler
            self._shutdown_complete.set()
        self._closer = threading.Thread(target=shutdown, daemon=True)
        self._closer.start()

    def close(self, timeout=None):
        """Drain owned work, or return False within one explicit timeout budget.

        A timed-out handler/worker may finish later; this does not claim to kill
        it. Synchronous ledger callbacks still must return or raise. The legacy
        no-timeout path retains its cancellation and complete-drain behavior.
        """
        deadline = None if timeout is None else time.monotonic() + max(0, timeout)
        remaining = lambda: None if deadline is None else max(0, deadline - time.monotonic())
        if deadline is None:
            self.authority.cancel_all()
            delivered = True
        else:
            delivered = self.authority.request_stop(remaining())
            self._closing.set()
        self._shutdown_requested.set()
        handlers = self._shutdown_complete.wait(remaining())
        drained = self.authority.wait(remaining())
        self._thread.join(remaining())
        return delivered and handlers and drained and not self._thread.is_alive()


class Client:
    def __init__(self, address, token, scope):
        host, _, port = (address or "").rpartition(":")
        if (host != "127.0.0.1" or not port.isdigit() or not 0 < int(port) < 65536
                or not isinstance(token, str) or not token):
            raise ChannelError("channel_unavailable")
        self.address, self.token, self.scope = (host, int(port)), token, checked_scope(scope)

    @classmethod
    def from_environment(cls):
        # Partial configuration must never fall back to unacknowledged local execution.
        if not any(key in os.environ for key in (ADDRESS_ENV, TOKEN_ENV, SCOPE_ENV)):
            return None
        try:
            return cls(os.environ.get(ADDRESS_ENV), os.environ.get(TOKEN_ENV),
                       json.loads(os.environ.get(SCOPE_ENV, "null")))
        except (TypeError, ValueError):
            raise ChannelError("channel_unavailable") from None

    def exchange(self, method, binding, **fields):
        try:
            with socket.create_connection(self.address, timeout=5) as connection:
                connection.settimeout(None if method == "invoke" else 5)
                _send(connection, {"version": 1, "token": self.token, "method": method, "binding": binding, **fields})
                with connection.makefile("rb") as stream:
                    reply = json.loads(stream.readline())
        except (OSError, ValueError):
            raise ChannelError("channel_unavailable") from None
        if not isinstance(reply, dict) or reply.get("ok") is not True:
            raise ChannelError("invocation_not_acknowledged")
        if method == "invoke" and (not isinstance(reply.get("result"), (dict, str))
                                   or not isinstance(reply.get("outcome"), str)
                                   or reply["outcome"] not in {"completed", "failed", "cancelled", "uncertain"}):
            raise ChannelError("invocation_not_acknowledged")
        if method == "cancel" and reply.get("cancel_requested") is not True:
            raise ChannelError("invocation_not_acknowledged")
        if method == "discovery":
            _loaded_skills(reply.get("loaded_skills"))
        return reply

    def discovery(self):
        """Read runner-authoritative loads, including the seed supplied after restart."""
        return tuple(self.exchange("discovery", None, scope=self.scope)["loaded_skills"])

    def begin(self, name, arguments, host_call_id, *, identity_origin=NATIVE_IDENTITY):
        binding = binding_for(self.scope, host_call_id)
        identity_origin = _identity_origin(identity_origin)
        try:
            arguments = _copy(arguments)
        except (TypeError, ValueError):
            raise ChannelError("invalid_call") from None
        return RemoteCall(self, binding, name, arguments, identity_origin=identity_origin)


class RemoteCall:
    def __init__(self, client, binding, name, arguments, *, identity_origin=NATIVE_IDENTITY):
        self.client, self.binding, self.name, self.arguments = client, binding, name, arguments
        self.identity_origin = _identity_origin(identity_origin)
        self.call_id = binding["host_call_id"]
        self._answer = None

    def wait(self):
        if self._answer is None:
            self._answer = self.client.exchange("invoke", self.binding, name=self.name, arguments=self.arguments,
                                                identity_origin=self.identity_origin)
        return self._answer["result"]

    def cancel(self):
        return self.client.exchange("cancel", self.binding, identity_origin=self.identity_origin)
