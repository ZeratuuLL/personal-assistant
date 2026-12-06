"""Bounded Google Maps requests and conservative endpoint resolution."""
from collections import Counter
from datetime import datetime
from email.utils import parsedate_to_datetime
from importlib.metadata import PackageNotFoundError, version
import ipaddress
import json
import math
import subprocess
import sys
import time
import unicodedata
from urllib.parse import quote, urlsplit

import httpx

from .models import RouteError, utc_iso, utc_now, validate_coordinates

ROUTES_URL = "https://routes.googleapis.com/directions/v2:computeRoutes"
GEOCODE_URL = "https://geocode.googleapis.com/v4/geocode/"
PLACES_URL = "https://places.googleapis.com/v1/places:searchText"
MAX_RESPONSE_BYTES = 2 * 1024 * 1024
_GOOGLE_HOSTS = {"routes.googleapis.com", "geocode.googleapis.com", "places.googleapis.com"}
# Only a fixed public hostname and port enter this isolated, short-lived child.
# It never receives request paths, private locations, or the API key.
_DNS_PROGRAM = """import json, socket, sys
addresses = list(dict.fromkeys(row[4][0] for row in socket.getaddrinfo(
    sys.argv[1], int(sys.argv[2]), type=socket.SOCK_STREAM, proto=socket.IPPROTO_TCP)))[:16]
sys.stdout.write(json.dumps(addresses))
"""
SKUS = {"drive": "Compute Routes Pro", "transit": "Compute Routes Essentials",
        "geocoding": "Geocoding", "places": "Text Search Pro"}
GEOCODE_FIELDS = ("location", "formattedAddress", "placeId", "granularity", "types")
BASE_ROUTE_FIELDS = ("routes.distanceMeters", "routes.duration", "routes.staticDuration", "fallbackInfo")
STEP = "routes.legs.steps."
TRANSIT_FIELDS = (STEP + "travelMode", STEP + "staticDuration") + tuple(
    STEP + "transitDetails." + leaf for leaf in (
        "stopDetails.departureTime", "stopDetails.arrivalTime",
        "stopDetails.departureStop.name", "stopDetails.arrivalStop.name",
        "transitLine.name", "transitLine.nameShort", "transitLine.vehicle.type"))
COARSE_TYPES = {"political", "country", "locality", "route", "intersection", "postal_code",
                "postal_code_prefix", "postal_code_suffix", "postal_town", "neighborhood",
                "sublocality", "administrative_area", "continent", "natural_feature"}


class Budget:
    """One invocation's limits; attempts include unsuccessful calls and retries."""
    def __init__(self, max_attempts: int = 18, max_retries: int = 2, deadline_seconds: float = 60,
                 *, clock=time.monotonic, sleep=time.sleep):
        if not 0 < max_attempts <= 18 or not 0 <= max_retries <= 2 or not 0 < deadline_seconds <= 60:
            raise ValueError("Budget may only reduce the standard limits.")
        self.max_attempts, self.max_retries = max_attempts, max_retries
        self.clock, self.sleep = clock, sleep
        self.started = clock()
        self.deadline = self.started + deadline_seconds
        self.counts = Counter()
        self.retries = 0

    def attempts_for(self, category: str) -> int:
        return self.counts[category]

    def check(self) -> None:
        if self.clock() >= self.deadline:
            raise RouteError("deadline_exceeded", "The 60-second route request deadline was reached; try a simpler request.")

    def remaining(self) -> float:
        self.check()
        return self.deadline - self.clock()

    def reserve(self, category: str, *, retry=False, attempt_limit=None) -> None:
        self.check()
        if sum(self.counts.values()) >= self.max_attempts:
            raise RouteError("request_budget_exceeded", "The shared HTTP attempt limit was reached.")
        if category == "drive" and self.counts[category] >= min(10, attempt_limit if attempt_limit is not None else 10):
            raise RouteError("request_budget_exceeded", "The driving HTTP attempt limit was reached.")
        if retry and self.retries >= self.max_retries:
            raise RouteError("retry_budget_exceeded", "The shared retry limit was reached; retry the request later.")
        self.counts[category] += 1
        if retry:
            self.retries += 1

    def summary(self) -> dict:
        return {"total_attempts": sum(self.counts.values()),
                "by_category": {name: {"attempts": self.counts[name], "expected_sku": sku}
                                for name, sku in SKUS.items()},
                "retries": self.retries, "elapsed_seconds": round(max(0, self.clock() - self.started), 3)}


class _DeadlineNetworkStream:
    """Recompute the timeout before each socket operation, including headers."""
    def __init__(self, stream, budget):
        self.stream, self.budget = stream, budget

    def _timeout(self, timeout):
        return min(10, self.budget.remaining(), timeout if timeout is not None else 10)

    def read(self, max_bytes, timeout=None):
        data = self.stream.read(max_bytes, timeout=self._timeout(timeout))
        self.budget.check()
        return data

    def write(self, buffer, timeout=None):
        self.stream.write(buffer, timeout=self._timeout(timeout))
        self.budget.check()

    def start_tls(self, ssl_context, server_hostname=None, timeout=None):
        stream = self.stream.start_tls(ssl_context, server_hostname=server_hostname, timeout=self._timeout(timeout))
        self.budget.check()
        return _DeadlineNetworkStream(stream, self.budget)

    def get_extra_info(self, info):
        return self.stream.get_extra_info(info)

    def close(self):
        self.stream.close()


class _DeadlineNetworkBackend:
    def __init__(self, backend, budget):
        self.backend, self.budget = backend, budget
        self._dns_cache = {}

    def _connect(self, operation, **kwargs):
        kwargs["timeout"] = min(10, self.budget.remaining(), kwargs.get("timeout") or 10)
        stream = operation(**kwargs)
        try:
            self.budget.check()
        except RouteError:
            stream.close()
            raise
        return _DeadlineNetworkStream(stream, self.budget)

    def _resolve(self, host, port, timeout):
        try:
            ipaddress.ip_address(host)
            return [host]
        except ValueError:
            pass
        if host not in _GOOGLE_HOSTS:
            raise RouteError("provider_error", "The route client only resolves its fixed Google API hosts.")
        if host in self._dns_cache:
            return self._dns_cache[host]
        self.budget.check()
        try:
            process = subprocess.Popen([sys.executable, "-I", "-c", _DNS_PROGRAM, host, str(port)],
                                       stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                       close_fds=True)
        except OSError:
            raise httpx.ConnectError("Could not start the bounded DNS resolver.") from None
        try:
            try:
                raw, _ = process.communicate(timeout=min(timeout, self.budget.remaining()))
            except (subprocess.TimeoutExpired, RouteError) as failure:
                process.kill()
                process.communicate()
                self.budget.check()
                if isinstance(failure, RouteError):
                    raise failure
                raise httpx.ConnectTimeout("DNS resolution exceeded the connection timeout.") from None
            self.budget.check()
            if process.returncode != 0 or len(raw) > 4096:
                raise ValueError("Resolver failure")
            addresses = json.loads(raw)
            if (not isinstance(addresses, list) or not 0 < len(addresses) <= 16
                    or any(not isinstance(value, str) for value in addresses)):
                raise ValueError("Invalid resolver addresses")
            addresses = list(dict.fromkeys(str(ipaddress.ip_address(value)) for value in addresses))
        except (ValueError, UnicodeError):
            raise httpx.ConnectError("DNS resolution did not return usable addresses.") from None
        finally:
            if process.poll() is None:
                process.kill()
                process.wait()
            if process.stdout:
                process.stdout.close()
        self._dns_cache[host] = addresses
        return addresses

    def connect_tcp(self, **kwargs):
        import httpcore
        expires = min(self.budget.deadline, self.budget.clock() + min(10, kwargs.get("timeout") or 10))
        addresses = self._resolve(kwargs["host"], kwargs["port"], expires - self.budget.clock())
        # httpcore retains the original origin separately and supplies its host
        # to start_tls(), so using these addresses changes no TLS/SNI identity.
        for address in addresses:
            self.budget.check()
            remaining = expires - self.budget.clock()
            if remaining <= 0:
                raise httpx.ConnectTimeout("The connection timeout was reached.")
            try:
                return self._connect(self.backend.connect_tcp, **{**kwargs, "host": address, "timeout": remaining})
            except (httpcore.ConnectError, httpcore.ConnectTimeout):
                continue
        self.budget.check()
        raise httpx.ConnectError("Could not connect to the resolved Google API addresses.")

    def connect_unix_socket(self, **kwargs):
        return self._connect(self.backend.connect_unix_socket, **kwargs)

    def sleep(self, seconds):
        if seconds >= self.budget.remaining():
            raise RouteError("deadline_exceeded", "There is not enough time left to retry the connection.")
        self.backend.sleep(seconds)
        self.budget.check()


class _DeadlineTransport(httpx.HTTPTransport):
    def __init__(self, budget):
        # This hook is deliberately tied to the versions tested in uv.lock.
        # Upgrades must re-verify real socket/DNS deadlines before changing it.
        try:
            compatible = version("httpx") == "0.28.1" and version("httpcore") == "1.0.9"
        except PackageNotFoundError:
            compatible = False
        if not compatible:
            raise RouteError("dependency_incompatible", "Route planning needs the repository's locked HTTP dependencies. Run uv sync --frozen, then retry.")
        super().__init__(trust_env=False, retries=0)
        # httpx 0.28/httpcore 1.0 (uv.lock) expose no transport constructor
        # argument for this documented httpcore backend hook. Keep the one
        # private integration here and cover it through the real HTTP parser.
        self._pool._network_backend = _DeadlineNetworkBackend(self._pool._network_backend, budget)


class _DeadlineByteStream(httpx.SyncByteStream):
    def __init__(self, stream, budget):
        self.stream, self.budget = stream, budget

    def __iter__(self):
        iterator = iter(self.stream)
        while True:
            self.budget.check()
            try:
                chunk = next(iterator)
            except StopIteration:
                return
            self.budget.check()
            yield chunk

    def close(self):
        self.stream.close()


def _invalid() -> RouteError:
    return RouteError("provider_invalid_response", "Google returned incomplete or malformed location or route data; try again.")


def _text(value, *, required=False, limit=1000) -> str:
    if value is None and not required:
        return ""
    if not isinstance(value, str) or len(value) > limit:
        raise _invalid()
    clean = " ".join("".join(c if not unicodedata.category(c).startswith("C") else " " for c in value).split())
    if required and not clean:
        raise _invalid()
    return clean


def _attributions(value) -> list[dict]:
    if value is None:
        return []
    if not isinstance(value, list) or len(value) > 100:
        raise _invalid()
    result = []
    for item in value:
        if not isinstance(item, dict):
            raise _invalid()
        entry = {}
        if name := _text(item.get("displayName")):
            entry["displayName"] = name
        uri = item.get("uri")
        if uri is not None:
            if not isinstance(uri, str) or len(uri) > 4096:
                raise _invalid()
            try:
                parsed = urlsplit(uri)
                safe = (parsed.scheme == "https" and parsed.hostname and not parsed.username and not parsed.password
                        and not any(c.isspace() or unicodedata.category(c).startswith("C") for c in uri))
            except ValueError:
                safe = False
            if safe:
                entry["uri"] = uri
        if entry:
            result.append(entry)
    return result


def _candidate(item: dict, places: bool, *, allow_center: bool = True) -> dict:
    if not isinstance(item, dict):
        raise _invalid()
    try:
        coords = validate_coordinates(item.get("location"))
    except RouteError:
        raise _invalid() from None
    raw_id = item.get("id" if places else "placeId")
    place_id = _text(raw_id, required=True)
    if place_id != raw_id or any(c.isspace() for c in place_id):
        raise _invalid()
    address = _text(item.get("formattedAddress"), required=True)
    display = item.get("displayName", {}) if places else {}
    if not isinstance(display, dict):
        raise _invalid()
    name = _text(display.get("text"))
    types = item.get("types")
    if not isinstance(types, list) or not types or any(not isinstance(t, str) or not t for t in types):
        raise _invalid()
    coarse = all(t in COARSE_TYPES or t.startswith(("administrative_area_level_", "sublocality_level_")) for t in types)
    granularity = item.get("granularity")
    if not places and not isinstance(granularity, str):
        raise _invalid()
    # An address is precise at ROOFTOP or RANGE_INTERPOLATED, or at the centre of a match typed
    # street_address (the building of that number). A premise-only centre, an approximate match
    # and any coarse type are not. A place ID or named venue may also be a venue's centre.
    exact = granularity in {"ROOFTOP", "RANGE_INTERPOLATED"}
    centre = granularity == "GEOMETRIC_CENTER"
    venue_centre = centre and bool(set(types) & {"point_of_interest", "establishment", "premise"})
    address_centre = centre and "street_address" in types
    by_place_id = not coarse and (places or exact or venue_centre or address_centre)
    precise = by_place_id if allow_center else not coarse and (exact or address_centre)
    return {"label": f"{name} — {address}" if name and name != address else address,
            **coords, "place_id": place_id, "attributions": _attributions(item.get("attributions")),
            "_precise": precise, "_coarse": coarse, "_choosable": by_place_id,
            "_building_centre": not places and address_centre and not exact}


ERROR_REASONS = {
    "API_KEY_INVALID": "invalid_key", "API_KEY_EXPIRED": "invalid_key",
    "API_KEY_NOT_FOUND": "invalid_key", "SERVICE_DISABLED": "api_not_enabled",
    "API_DISABLED": "api_not_enabled", "API_KEY_SERVICE_BLOCKED": "key_restricted",
    "API_KEY_IP_ADDRESS_BLOCKED": "key_restricted", "API_KEY_HTTP_REFERRER_BLOCKED": "key_restricted",
    "API_KEY_ANDROID_APP_BLOCKED": "key_restricted", "API_KEY_IOS_APP_BLOCKED": "key_restricted",
    "BILLING_DISABLED": "billing_required", "BILLING_NOT_ACTIVE": "billing_required",
    "QUOTA_EXCEEDED": "quota_exceeded", "DAILY_LIMIT_EXCEEDED": "quota_exceeded",
    "RATE_LIMIT_EXCEEDED": "quota_exceeded", "CONSUMER_INVALID": "access_denied",
}
ERROR_MESSAGES = {
    "invalid_key": "Google rejected the saved API key; replace it with bin/route-plan auth enroll.",
    "api_not_enabled": "Enable the requested Google Maps API in the key's Cloud project, then retry.",
    "key_restricted": "The API key restrictions do not permit this request; review its Google Cloud API and application restrictions.",
    "billing_required": "Google reports that billing is required or inactive for this project; review the Cloud project billing setup.",
    "quota_exceeded": "Google's request quota was exceeded; review the project quotas or try again later.",
    "access_denied": "Google denied access; review the API key and project permissions.",
    "provider_error": "Google could not complete this request; try again later.",
}


def _finite_float(value: str) -> float:
    result = float(value)
    if not math.isfinite(result):
        raise ValueError("Nonfinite provider number")
    return result


def _reject_constant(value: str):
    raise ValueError("Invalid provider number")


def _http_error(status: int, payload) -> tuple[RouteError, bool]:
    error = payload.get("error", {}) if isinstance(payload, dict) else {}
    error = error if isinstance(error, dict) else {}
    details = error.get("details", [])
    reasons = []
    if isinstance(details, list):
        reasons = [d.get("reason") for d in details if isinstance(d, dict)
                   and d.get("@type") == "type.googleapis.com/google.rpc.ErrorInfo" and isinstance(d.get("reason"), str)]
    known = next((reason for reason in reasons if reason in ERROR_REASONS), None)
    code = ERROR_REASONS.get(known)
    if code is None:
        code = "quota_exceeded" if status == 429 else "access_denied" if status in (401, 403) else "provider_error"
    permanent = known is not None and known != "RATE_LIMIT_EXCEEDED"
    return RouteError(code, ERROR_MESSAGES[code]), permanent


class GoogleClient:
    def __init__(self, api_key: str, *, transport: httpx.BaseTransport | None = None, budget: Budget | None = None):
        if not isinstance(api_key, str) or not api_key or not api_key.isascii() or any(c.isspace() or ord(c) < 32 or ord(c) == 127 for c in api_key):
            raise RouteError("invalid_key", "The saved API key is malformed; replace it with bin/route-plan auth enroll.")
        self.budget = budget or Budget()
        self._http = httpx.Client(transport=transport if transport is not None else _DeadlineTransport(self.budget),
                                  follow_redirects=False, trust_env=False,
                                  headers={"X-Goog-Api-Key": api_key, "Accept": "application/json"})

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.close()

    def close(self):
        self._http.close()

    def _retry_delay(self, value: str | None) -> float | None:
        if value is None:
            return 0.2
        try:
            delay = float(value)
        except ValueError:
            try:
                delay = (parsedate_to_datetime(value) - utc_now()).total_seconds()
            except (ValueError, TypeError, OverflowError):
                return None
        return max(0, delay) if math.isfinite(delay) and delay <= 2 else None

    def _request(self, method, url, category, fields, *, body=None, attempt_limit=None, before_dispatch=None,
                 status_errors=None, reject_duplicate_keys=False):
        attempts = 0
        for retry in (False, True):
            self.budget.check()
            queried_at = utc_now()
            if before_dispatch:
                before_dispatch(queried_at)
            self.budget.reserve(category, retry=retry, attempt_limit=attempt_limit)
            attempts += 1
            delay = 0.2
            retryable = False
            try:
                with self._http.stream(method, url, json=body,
                                       headers={"X-Goog-FieldMask": ",".join(fields)},
                                       timeout=min(10, self.budget.remaining())) as response:
                    content_length = response.headers.get("content-length")
                    if content_length and content_length.isdigit() and (len(content_length) > 10 or int(content_length) > MAX_RESPONSE_BYTES):
                        raise _invalid()
                    response.stream = _DeadlineByteStream(response.stream, self.budget)
                    chunks, size = [], 0
                    for chunk in response.iter_bytes():
                        self.budget.check()
                        size += len(chunk)
                        if size > MAX_RESPONSE_BYTES:
                            raise _invalid()
                        chunks.append(chunk)
                    self.budget.check()
                    try:
                        def unique(pairs):
                            value = {}
                            for key, item in pairs:
                                if key in value:
                                    raise ValueError("Duplicate provider field")
                                value[key] = item
                            return value
                        data = json.loads(b"".join(chunks), parse_constant=_reject_constant, parse_float=_finite_float,
                                          object_pairs_hook=unique if reject_duplicate_keys else None)
                    except (ValueError, UnicodeError, RecursionError):
                        if response.is_success:
                            raise _invalid() from None
                        data = {}
                    if response.is_success:
                        if not isinstance(data, dict):
                            raise _invalid()
                        return {"data": data, "queried_at": queried_at, "completed_at": utc_now(), "attempts": attempts}
                    if response.is_redirect:
                        raise RouteError("provider_error", "Google returned an unexpected redirect; no redirect was followed.")
                    failure, permanent = _http_error(response.status_code, data)
                    if status_errors and response.status_code in status_errors and failure.code == "provider_error":
                        failure = RouteError(*status_errors[response.status_code])
                        permanent = True
                    retryable = (response.status_code in (408, 429) or 500 <= response.status_code <= 599) and not permanent
                    delay = self._retry_delay(response.headers.get("retry-after"))
            except httpx.DecodingError:
                raise _invalid() from None
            except httpx.TransportError:
                failure = RouteError("transport_error", "Could not reach Google Maps; check connectivity and retry.")
                retryable = True
            self.budget.check()
            if retry or not retryable or delay is None:
                raise failure from None
            if self.budget.retries >= self.budget.max_retries:
                raise RouteError("retry_budget_exceeded", "The shared retry limit was reached; retry the request later.") from None
            if delay >= self.budget.remaining():
                raise RouteError("deadline_exceeded", "There is not enough time left to retry the Google request.")
            self.budget.sleep(delay)
        raise AssertionError("Unreachable retry state")

    def resolve(self, location: dict) -> dict:
        if "lat_lng" in location:
            coords = validate_coordinates(location["lat_lng"])
            return {"label": f"{coords['latitude']}, {coords['longitude']}", **coords,
                    "place_id": None, "attributions": []}
        places = "query" in location
        if places:
            fields = ("places.id", "places.displayName", "places.formattedAddress", "places.location",
                      "places.types", "places.attributions", "nextPageToken")
            data = self._request("POST", PLACES_URL, "places", fields,
                                 body={"textQuery": location["query"], "pageSize": 3})["data"]
            rows = data.get("places", [])
            more = data.get("nextPageToken", "")
            if not isinstance(more, str):
                raise _invalid()
        else:
            is_place = "place_id" in location
            value = location["place_id" if is_place else "address"]
            url = GEOCODE_URL + ("places/" if is_place else "address/") + quote(value, safe="")
            if len(url) > 4096:
                raise RouteError("invalid_input", "The encoded location is too long; use a shorter full address or place ID.")
            fields = GEOCODE_FIELDS if is_place else tuple("results." + f for f in GEOCODE_FIELDS)
            data = self._request("GET", url, "geocoding", fields)["data"]
            rows, more = ([data] if data else []) if is_place else data.get("results", []), False
        if not isinstance(rows, list) or len(rows) > 100:
            raise _invalid()
        candidates = [_candidate(row, places, allow_center="address" not in location) for row in rows[:3]]
        if len(rows) != 1 or more or (candidates and not candidates[0]["_precise"]):
            # A candidate is resubmitted by its place ID, so the place-ID rule decides which are
            # offered; an area would be refused again by place ID and is not. One imprecise match says why.
            details = {"candidates": [{"label": c["label"], "place_id": c["place_id"],
                                       "attributions": c["attributions"]} for c in candidates if c["_choosable"]]}
            if len(rows) == 1 and not more and candidates:
                details["clarification"] = "area" if candidates[0]["_coarse"] else "approximate_location"
                details["matched"] = candidates[0]["label"]
            message = {"area": "This place is an area such as a neighborhood or city, not one location; give a street "
                               "address with a building number, a specific venue, or coordinates.",
                       "approximate_location": "Google locates this only approximately; give entrance coordinates, "
                                               "a specific venue, or a listed candidate's place ID."}.get(details.get("clarification"),
                                                                        "Provide a precise full address, entrance coordinates, "
                                                                        "or choose a labeled place ID.")
            raise RouteError("needs_clarification", message, details)
        result = candidates[0]
        building_centre = result.pop("_building_centre")
        for key in ("_precise", "_coarse", "_choosable"):
            result.pop(key)
        if building_centre:
            result["precision"] = "building_centre"
        return result

    def search_places(self, fields: tuple[str, ...], body: dict) -> dict:
        """Run a fixed-host Places text search for a caller-owned parser."""
        return self._request("POST", PLACES_URL, "places_search", fields, body=body, reject_duplicate_keys=True)

    def place_details(self, place_id: str, fields: tuple[str, ...], *, language_code: str | None = None) -> dict:
        """Fetch one Places resource; callers own field selection and parsing."""
        url = "https://places.googleapis.com/v1/places/" + quote(place_id, safe="")
        if language_code:
            url += "?languageCode=" + quote(language_code, safe="")
        if len(url) > 4096:
            raise RouteError("invalid_input", "The encoded place ID is too long.")
        return self._request("GET", url, "place_details", fields, reject_duplicate_keys=True, status_errors={
            400: ("provider_request_rejected", "Google rejected this place-details request; check the place ID and options."),
            404: ("not_found", "Google did not return a place for this place ID."),
        })

    def compute(self, origin: dict, destination: dict, mode: str, *, departure: datetime | None = None,
                arrival: datetime | None = None, prefer_rail: bool = False, attempt_limit: int | None = None) -> dict:
        if mode not in ("drive", "transit") or (departure is not None and arrival is not None) or (mode == "drive" and arrival is not None):
            raise RouteError("invalid_input", "Use drive or transit, with either departure or transit arrival time.")
        if attempt_limit is not None and (isinstance(attempt_limit, bool) or not isinstance(attempt_limit, int) or not 1 <= attempt_limit <= 10):
            raise ValueError("Driving attempt limit must be between 1 and 10.")
        def waypoint(endpoint):
            return {"placeId": endpoint["place_id"]} if endpoint.get("place_id") else {
                "location": {"latLng": {k: endpoint[k] for k in ("latitude", "longitude")}}}
        body = {"origin": waypoint(origin), "destination": waypoint(destination), "travelMode": mode.upper()}
        if departure is not None:
            body["departureTime"] = utc_iso(departure)
        if arrival is not None:
            body["arrivalTime"] = utc_iso(arrival)
        if mode == "drive":
            body["routingPreference"] = "TRAFFIC_AWARE_OPTIMAL"
        elif prefer_rail:
            body["transitPreferences"] = {"allowedTravelModes": ["RAIL"]}
            body["computeAlternativeRoutes"] = True
        def check_departure(now):
            if mode == "drive" and departure is not None and departure <= now:
                raise RouteError("stale_departure", "Driving departure expired before dispatch; select a future time or now.")
        result = self._request("POST", ROUTES_URL, mode,
                               BASE_ROUTE_FIELDS + (TRANSIT_FIELDS if mode == "transit" else ()),
                               body=body, attempt_limit=attempt_limit, before_dispatch=check_departure)
        data = result["data"]
        if ("routes" in data and (not isinstance(data["routes"], list) or any(not isinstance(r, dict) for r in data["routes"]))) or ("fallbackInfo" in data and not isinstance(data["fallbackInfo"], dict)):
            raise _invalid()
        return result
