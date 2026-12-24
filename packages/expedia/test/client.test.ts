import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { ExpediaClient } from "../src/client.js";
import { ExpediaError, type ExpediaEndpoint, type ExpediaErrorKind } from "../src/errors.js";
import type { SearchFlightsRequest, SearchStaysRequest } from "../src/types.js";

const BASE = "https://www.expedia.com/product/expedia-in-openclaw";
const CONTACT = "person@example.test";
const CODE = "482913";
const TOKEN = "tok-not-a-real-secret-7f3a";

const STAYS: SearchStaysRequest = {
  destination: "Seattle",
  check_in: "2027-02-10",
  check_out: "2027-02-12",
  adults: 2,
  filters: { free_cancellation: true, star_rating: { min: 3 } },
  sort: "price_asc",
};
const FLIGHTS: SearchFlightsRequest = {
  origin: "SEA",
  destination: "SFO",
  departure_date: "2027-02-10",
  adults: 2,
  cabin_class: "ECONOMY",
  filters: { max_stops: 0 },
};

interface Call {
  url: string;
  init: RequestInit;
}

function respond(status: number, body: unknown): Response {
  return new Response(typeof body === "string" || body === null ? body : JSON.stringify(body), { status });
}

function recording(handler: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const call = { url: String(url), init: init ?? {} };
    calls.push(call);
    return handler(call);
  }) as typeof globalThis.fetch;
  return { calls, client: new ExpediaClient({ fetch }) };
}

const SUCCESS: Record<ExpediaEndpoint, unknown> = {
  signup: { message: "sent", expires_in_seconds: 120 },
  verify: { token: TOKEN, tenant_id: "tenant-1", token_kind: "bearer" },
  tenant: { tenant_id: "tenant-1", status: "active" },
  stays: { results: [] },
  flights: { results: [] },
};

function call(client: ExpediaClient, endpoint: ExpediaEndpoint, signal?: AbortSignal): Promise<unknown> {
  switch (endpoint) {
    case "signup":
      return client.signup(CONTACT, signal);
    case "verify":
      return client.verify(CONTACT, CODE, signal);
    case "tenant":
      return client.tenant(TOKEN, signal);
    case "stays":
      return client.searchStays(TOKEN, STAYS, signal);
    case "flights":
      return client.searchFlights(TOKEN, FLIGHTS, signal);
  }
}

async function failure(promise: Promise<unknown>): Promise<ExpediaError> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof ExpediaError, `expected ExpediaError, got ${String(error)}`);
    return error;
  }
  assert.fail("expected the call to fail");
}

async function classify(endpoint: ExpediaEndpoint, status: number, body: unknown): Promise<ExpediaError> {
  const { calls, client } = recording(() => respond(status, body));
  const error = await failure(call(client, endpoint));
  assert.equal(calls.length, 1);
  return error;
}

const envelope = (code: string, extra: Record<string, unknown> = {}) => ({
  error: { code, message: `provider says ${code}`, ...extra },
});

describe("ExpediaClient protocol", () => {
  it("sends each method to the fixed service with exact method, path, headers and body", async () => {
    const cases: [ExpediaEndpoint, string, string, unknown, boolean][] = [
      ["signup", "POST", "/v1/signup", { contact: CONTACT, contact_method: "email" }, false],
      ["verify", "POST", "/v1/signup/verify", { contact: CONTACT, contact_method: "email", code: CODE }, false],
      ["tenant", "GET", "/v1/tenant/me", undefined, true],
      ["stays", "POST", "/v1/search/stays", STAYS, true],
      ["flights", "POST", "/v1/search/flights", FLIGHTS, true],
    ];
    for (const [endpoint, method, path, body, bearer] of cases) {
      const { calls, client } = recording(() => respond(200, SUCCESS[endpoint]));
      assert.deepEqual(await call(client, endpoint), SUCCESS[endpoint]);
      assert.equal(calls.length, 1, endpoint);
      const [sent] = calls;
      assert.ok(sent);
      assert.equal(sent.url, `${BASE}${path}`);
      assert.equal(sent.init.method, method);
      const expectedHeaders: Record<string, string> = {
        "Content-Type": "application/json",
        Accept: "application/json",
        "User-Agent": "PersonalAssistant-Expedia/1",
      };
      if (bearer) expectedHeaders.Authorization = `Bearer ${TOKEN}`;
      assert.deepEqual(sent.init.headers, expectedHeaders, endpoint);
      if (body === undefined) assert.equal(sent.init.body, undefined);
      else assert.equal(sent.init.body, JSON.stringify(body));
      assert.ok(sent.init.signal instanceof AbortSignal);
      assert.equal(sent.init.signal.aborted, false);
    }
  });
});

describe("ExpediaClient success shapes", () => {
  const unexpected: [ExpediaEndpoint, number, unknown][] = [
    ["signup", 200, "<html>ok</html>"],
    ["verify", 200, { tenant_id: "tenant-1" }],
  ];
  for (const [endpoint, status, body] of unexpected) {
    it(`rejects ${endpoint} ${status} ${JSON.stringify(body)} as unexpected`, async () => {
      const error = await classify(endpoint, status, body);
      assert.equal(error.kind, "unexpected");
      assert.equal(error.status, status);
      assert.equal(error.endpoint, endpoint);
    });
  }

  it("returns stay prices exactly as supplied, including zero, null and absent amounts", async () => {
    const response = {
      request_id: "r1",
      currency: null,
      results: [
        {
          property_id: "p-positive",
          name: "Positive",
          price: {
            amount_per_night: 210.5,
            amount_total: 421,
            amount_total_inclusive: 489.37,
            currency: "USD",
            taxes_included: false,
            fees_estimate: 31.2,
          },
          deeplink_url: "https://www.expedia.com/h1",
        },
        { property_id: "p-zero", name: "Zero", price: { amount_total: 0, amount_total_inclusive: 0, currency: "USD" } },
        { property_id: "p-null-inclusive", name: "Null", price: { amount_total: 300, amount_total_inclusive: null } },
        { property_id: "p-no-inclusive", name: "Absent", price: { amount_total: 300 } },
        { property_id: "p-null-price", name: "Null price", price: null, deeplink_url: null },
        { property_id: "p-no-price", name: "No price" },
      ],
      provider_extension: { kept: true },
    };
    const original = structuredClone(response);
    const { client } = recording(() => respond(200, response));
    assert.deepStrictEqual(await client.searchStays(TOKEN, STAYS), original);
  });

  it("returns flights without prices or links exactly as supplied", async () => {
    const response = {
      request_id: "r2",
      results: [
        { offer_id: "o-priced", price: { amount_total: 412.4, amount_per_person: 206.2, currency: "USD" } },
        { offer_id: "o-null", price: { amount_total: null, currency: null, taxes_included: null }, deeplink_url: null },
        { offer_id: "o-no-price", outbound: { stops: 0, segments: [] } },
      ],
    };
    const original = structuredClone(response);
    const { client } = recording(() => respond(200, response));
    assert.deepStrictEqual(await client.searchFlights(TOKEN, FLIGHTS), original);
  });
});

describe("ExpediaClient failure classification", () => {
  const cases: [string, ExpediaEndpoint, number, unknown, ExpediaErrorKind][] = [
    ["429 without JSON", "flights", 429, "Too Many Requests", "rate-limited"],
    ["429 on signup", "signup", 429, envelope("signup_rate_limited"), "rate-limited"],
    ["403 without a body", "stays", 403, "", "refused"],
    ["500 without JSON", "stays", 500, "<html>", "unavailable"],
    ["401 with tenant quota", "stays", 401, envelope("tenant_quota_exceeded"), "rate-limited"],
    ["global quota", "flights", 400, envelope("global_quota_exceeded"), "rate-limited"],
    ["401 with forbidden", "flights", 401, envelope("forbidden"), "refused"],
    ["suspended tenant", "tenant", 400, envelope("tenant_suspended"), "refused"],
    ["upstream error", "stays", 400, envelope("upstream_error"), "unavailable"],
    ["upstream unavailable", "flights", 409, envelope("upstream_unavailable"), "unavailable"],
    ["wrong code", "verify", 400, envelope("code_invalid"), "verification-rejected"],
    ["expired code", "verify", 400, envelope("code_expired"), "verification-expired"],
    ["locked code", "verify", 400, envelope("code_attempts_exceeded"), "verification-locked"],
    ["invalid email", "signup", 400, envelope("invalid_email"), "signup-rejected"],
    ["invalid request", "stays", 400, envelope("invalid_request"), "invalid-request"],
    ["missing field", "flights", 400, envelope("missing_field"), "invalid-request"],
    ["destination not found", "stays", 404, envelope("destination_not_found"), "invalid-request"],
    ["ambiguous stay destination", "stays", 400, envelope("destination_ambiguous"), "ambiguous-destination"],
    ["bare 401 on tenant", "tenant", 401, "", "auth-expired"],
    ["token expired", "tenant", 400, envelope("token_expired"), "auth-expired"],
    ["token invalid", "flights", 400, envelope("token_invalid"), "auth-expired"],
    ["unknown code", "stays", 400, envelope("something_new"), "unexpected"],
    ["404 without JSON", "tenant", 404, "Not Found", "unexpected"],
  ];
  for (const [name, endpoint, status, body, kind] of cases) {
    it(`${name} -> ${kind}`, async () => {
      const error = await classify(endpoint, status, body);
      assert.equal(error.kind, kind);
      assert.equal(error.endpoint, endpoint);
      assert.equal(error.status, status);
    });
  }

  it("keeps the provider code, the retry delay and the attempts left", async () => {
    const valid = await classify(
      "verify",
      400,
      envelope("code_invalid", { retry_after_seconds: 30, details: { attempts_remaining: 2 } }),
    );
    assert.equal(valid.providerCode, "code_invalid");
    assert.equal(valid.retryAfterSeconds, 30);
    assert.equal(valid.attemptsRemaining, 2);
  });
});
