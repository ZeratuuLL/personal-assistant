"""NWS point alerts normalized to the shared alerts contract.

Audience: the report coordinator. ``alerts`` (also exposed as ``fetch``) makes
one bounded request; selection and fallback belong to the coordinator. An empty
point response establishes official absence only with an authority-set country.
Links are inert provider data: no alert, reference or zone URL is followed.
"""
import httpx

from . import models, timewindow, transport

PROVIDER = "nws"
PRODUCT = "alerts-active"
URL = "https://api.weather.gov/alerts/active"
ATTRIBUTION = "National Weather Service (api.weather.gov); no endorsement implied"

_TEXT_FIELDS = {
    "id": "id", "event": "event", "headline": "headline", "description": "description",
    "instruction": "instruction", "issuer": "senderName", "severity": "severity",
    "urgency": "urgency", "certainty": "certainty", "message_type": "messageType",
    "language": "language",
}


def _field(properties, key, output_key, missing, *, timestamp=False):
    """Keep text verbatim; missing, null and invalid values are separate facts."""
    if key not in properties:
        missing[output_key] = "provider_field_absent"
        return None
    value = properties[key]
    if value is None:
        missing[output_key] = "provider_null"
        return None
    parsed = timewindow.instant_from_iso(value) if timestamp else value
    if (timestamp and parsed is None) or (not timestamp and not isinstance(value, str)):
        missing[output_key] = "invalid_value"
        return None
    return parsed


def _item(feature, query, as_of):
    properties = feature["properties"]
    missing = {}
    fields = {key: _field(properties, raw_key, key, missing)
              for key, raw_key in _TEXT_FIELDS.items()}
    for key in models.ALERT_TIME_KEYS:
        fields[key] = _field(properties, key, key, missing, timestamp=True)

    # GeoJSON's feature ID is the API URL, while properties.id is the CAP ID.
    # Use only a supplied link; never construct one from an ID or an issuer.
    if "id" in feature:
        fields["link"] = _field(feature, "id", "link", missing)
    elif "@id" in properties:
        fields["link"] = _field(properties, "@id", "link", missing)
    else:
        fields["link"] = _field(properties, "web", "link", missing)

    # Message validity is effective/sent .. expires. Event flags instead use
    # onset ?? effective ?? sent .. ends ?? expires, including unknown or
    # contradictory bounds. N1's builder performs the fold-safe comparisons.
    return models.alert_item(as_of=as_of, window=query.day,
                             unavailable_fields=missing, **fields)


def _out_of_bounds(result):
    body = result.body
    media_type = (result.content_type or "").split(";", 1)[0].strip().lower()
    return (result.status_code == 400 and media_type == "application/problem+json"
            and isinstance(body, dict) and isinstance(body.get("type"), str)
            and body["type"].endswith("/problems/InvalidParameter")
            and isinstance(body.get("detail"), str) and "out of bounds" in body["detail"])


def alerts(client: httpx.Client, query: models.Query) -> models.ProviderResult:
    """Return active messages as of retrieval, never predictions for the date.

    A direct past-date call fails without a request: only the coordinator emits
    the determinate ``not_applicable`` section. Malformed structures fail the
    attempt rather than silently dropping an item. Repeated items and references
    are preserved, without reference-based deduplication or supersession guesses.
    """
    if query.day.relation == "past":
        return models.ProviderResult.failure(PROVIDER, "past_date")
    # Respect both the caller's total budget and its per-attempt remaining read
    # timeout; get_json owns the request and response-size/time bounds.
    budget = query.deadline
    if client.timeout.read is not None:
        budget = min(budget, client.timeout.read)
    result = transport.get_json(
        client, URL,
        params={"point": f"{query.latitude:.4f},{query.longitude:.4f}",
                "status": "actual", "message_type": "alert,update"},
        headers={"Accept": "application/geo+json", "User-Agent": transport.USER_AGENT},
        budget_seconds=budget)
    if not result.ok:
        reason = "out_of_coverage" if _out_of_bounds(result) else result.reason
        return models.ProviderResult.failure(PROVIDER, reason, result.detail)
    if result.status_code != 200:
        return models.ProviderResult.failure(PROVIDER, "provider_error", "expected HTTP 200")

    body = result.body
    if (not isinstance(body, dict) or body.get("type") != "FeatureCollection"
            or not isinstance(body.get("features"), list)):
        return models.ProviderResult.failure(PROVIDER, "invalid_payload", "invalid alert collection")
    features = body["features"]
    if any(not isinstance(feature, dict) or feature.get("type") != "Feature"
           or not isinstance(feature.get("properties"), dict) for feature in features):
        return models.ProviderResult.failure(PROVIDER, "invalid_payload", "invalid alert feature")

    as_of = result.retrieved_at
    items = [_item(feature, query, as_of) for feature in features]
    authority_country = query.country in models.NWS_AUTHORITY_COUNTRIES
    status = "active" if items else "none_active" if authority_country else "none_reported"
    coverage = models.coverage_block(
        "official" if items or authority_country else "none", PROVIDER,
        "country_and_point" if authority_country else None)
    source = models.alerts_source_block(
        PROVIDER, PRODUCT, retrieved_at=as_of,
        issued_at=timewindow.instant_from_iso(body.get("updated")))
    return models.ProviderResult.success(PROVIDER, models.alerts_body(
        status=status, as_of=as_of, coverage=coverage, source=source, items=items,
        attribution=ATTRIBUTION))


fetch = alerts
