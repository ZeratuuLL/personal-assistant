import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { inspect } from "node:util";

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

  it("makes exactly one attempt for failures and does not retry", async () => {
    for (const status of [401, 429, 500, 503]) {
      for (const endpoint of ["signup", "verify", "tenant", "stays", "flights"] as const) {
        await classify(endpoint, status, envelope("upstream_timeout", { retry_after_seconds: 0 }));
      }
    }
    const thrown = { count: 0 };
    const client = new ExpediaClient({
      fetch: (async () => {
        thrown.count += 1;
        throw new TypeError("connect ECONNREFUSED");
      }) as typeof globalThis.fetch,
    });
    assert.equal((await failure(client.searchStays(TOKEN, STAYS))).kind, "network");
    assert.equal(thrown.count, 1);
  });

  it("does not call the service when the caller already cancelled", async () => {
    const { calls, client } = recording(() => respond(200, SUCCESS.stays));
    const controller = new AbortController();
    controller.abort();
    const error = await failure(client.searchStays(TOKEN, STAYS, controller.signal));
    assert.equal(error.kind, "cancelled");
    assert.equal(calls.length, 0);
  });

  it("reports cancellation during the request and after a successful response", async () => {
    const during = new AbortController();
    const pending = recording(
      ({ init }) =>
        new Promise<Response>((_, reject) => {
          init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
          during.abort();
        }),
    );
    assert.equal((await failure(pending.client.verify(CONTACT, CODE, during.signal))).kind, "cancelled");

    const after = new AbortController();
    const late = recording(() => {
      after.abort();
      return respond(200, SUCCESS.verify);
    });
    const error = await failure(late.client.verify(CONTACT, CODE, after.signal));
    assert.equal(error.kind, "cancelled");
    assert.equal(late.calls.length, 1);
  });

  it("times out a request that does not respond", async () => {
    // AbortSignal.timeout does not keep the process alive; a real pending socket does.
    const fetch = ((_url: string, init: RequestInit) =>
      new Promise<Response>((_, reject) => {
        const socket = setInterval(() => {}, 1_000);
        init.signal?.addEventListener("abort", () => {
          clearInterval(socket);
          reject(init.signal?.reason);
        });
      })) as unknown as typeof globalThis.fetch;
    const client = new ExpediaClient({ fetch, timeoutMs: 20 });
    const started = Date.now();
    const error = await failure(client.tenant(TOKEN, new AbortController().signal));
    assert.equal(error.kind, "network");
    assert.ok(Date.now() - started < 2_000);
  });

  it("treats a body that fails to arrive as a network failure", async () => {
    const { client } = recording(
      () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.error(new Error("socket hang up"));
            },
          }),
          { status: 200 },
        ),
    );
    assert.equal((await failure(client.searchFlights(TOKEN, FLIGHTS))).kind, "network");
  });
});

describe("ExpediaClient success shapes", () => {
  const unexpected: [ExpediaEndpoint, number, unknown][] = [
    ["signup", 200, "<html>ok</html>"],
    ["signup", 200, ["sent"]],
    ["verify", 200, { tenant_id: "tenant-1" }],
    ["verify", 200, { token: "", tenant_id: "tenant-1" }],
    ["verify", 200, { token: TOKEN, tenant_id: 7 }],
    ["tenant", 200, { tenant: "tenant-1" }],
    ["tenant", 204, null],
    ["stays", 200, { results: { items: [] } }],
    ["flights", 201, { result_count: 0 }],
    ["stays", 200, "not json"],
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
    ["429 beats an expiry code", "stays", 429, envelope("token_expired"), "rate-limited"],
    ["429 without JSON", "flights", 429, "Too Many Requests", "rate-limited"],
    ["429 on signup", "signup", 429, envelope("signup_rate_limited"), "rate-limited"],
    ["403 beats an expiry code", "tenant", 403, envelope("token_expired"), "refused"],
    ["403 without a body", "stays", 403, "", "refused"],
    ["403 on verify", "verify", 403, envelope("code_invalid"), "refused"],
    ["500 without JSON", "stays", 500, "<html>", "unavailable"],
    ["503 beats an expiry code", "tenant", 503, envelope("unauthorized"), "unavailable"],
    ["401 with tenant quota", "stays", 401, envelope("tenant_quota_exceeded"), "rate-limited"],
    ["global quota", "flights", 400, envelope("global_quota_exceeded"), "rate-limited"],
    ["signup quota", "signup", 400, envelope("signup_rate_limited"), "rate-limited"],
    ["401 with forbidden", "flights", 401, envelope("forbidden"), "refused"],
    ["suspended tenant", "tenant", 400, envelope("tenant_suspended"), "refused"],
    ["upstream error", "stays", 400, envelope("upstream_error"), "unavailable"],
    ["upstream unavailable", "flights", 409, envelope("upstream_unavailable"), "unavailable"],
    ["401 with upstream timeout", "tenant", 401, envelope("upstream_timeout"), "unavailable"],
    ["internal error on signup", "signup", 400, envelope("internal_error"), "unavailable"],
    ["wrong code", "verify", 400, envelope("code_invalid"), "verification-rejected"],
    ["401 with wrong code on verify", "verify", 401, envelope("code_invalid"), "verification-rejected"],
    ["expired code", "verify", 400, envelope("code_expired"), "verification-expired"],
    ["locked code", "verify", 400, envelope("code_attempts_exceeded"), "verification-locked"],
    ["code_invalid on search", "stays", 400, envelope("code_invalid"), "unexpected"],
    ["code_expired on signup", "signup", 400, envelope("code_expired"), "unexpected"],
    ["invalid email", "signup", 400, envelope("invalid_email"), "signup-rejected"],
    ["invalid phone", "signup", 422, envelope("invalid_phone"), "signup-rejected"],
    ["disposable email on verify", "verify", 400, envelope("disposable_email"), "signup-rejected"],
    ["invalid email on search", "flights", 400, envelope("invalid_email"), "unexpected"],
    ["invalid request", "stays", 400, envelope("invalid_request"), "invalid-request"],
    ["missing field", "flights", 400, envelope("missing_field"), "invalid-request"],
    ["destination not found", "stays", 404, envelope("destination_not_found"), "invalid-request"],
    ["invalid request on signup", "signup", 400, envelope("invalid_request"), "unexpected"],
    ["invalid request on tenant", "tenant", 400, envelope("invalid_request"), "unexpected"],
    ["ambiguous stay destination", "stays", 400, envelope("destination_ambiguous"), "ambiguous-destination"],
    ["ambiguous flight destination", "flights", 400, envelope("destination_ambiguous"), "unexpected"],
    ["bare 401 on tenant", "tenant", 401, "", "auth-expired"],
    ["401 unknown code on search", "flights", 401, envelope("something_new"), "auth-expired"],
    ["unauthorized", "stays", 400, envelope("unauthorized"), "auth-expired"],
    ["token expired", "tenant", 400, envelope("token_expired"), "auth-expired"],
    ["token invalid", "flights", 400, envelope("token_invalid"), "auth-expired"],
    ["token missing", "stays", 400, envelope("token_missing"), "auth-expired"],
    ["authentication required", "tenant", 400, envelope("authentication_required"), "auth-expired"],
    ["auth failed", "flights", 400, envelope("auth_failed"), "auth-expired"],
    ["401 on verify", "verify", 401, "", "unexpected"],
    ["401 expiry code on signup", "signup", 401, envelope("token_expired"), "unexpected"],
    ["expiry code on verify", "verify", 400, envelope("unauthorized"), "unexpected"],
    ["unknown code", "stays", 400, envelope("something_new"), "unexpected"],
    ["404 without JSON", "tenant", 404, "Not Found", "unexpected"],
    ["error without code", "stays", 400, { error: { message: "bad" } }, "unexpected"],
    ...(["stays", "flights"] as const).flatMap((endpoint) =>
      ["code_invalid", "code_expired", "code_attempts_exceeded"].map(
        (code): [string, ExpediaEndpoint, number, unknown, ExpediaErrorKind] => [
          `401 with ${code} on ${endpoint}`,
          endpoint,
          401,
          envelope(code),
          "unexpected",
        ],
      ),
    ),
    ["401 with verification code on tenant", "tenant", 401, envelope("code_expired"), "unexpected"],
    ["401 with signup code on search", "stays", 401, envelope("invalid_email"), "unexpected"],
    ["401 with search code on tenant", "tenant", 401, envelope("invalid_request"), "unexpected"],
    ["401 with ambiguous flight destination", "flights", 401, envelope("destination_ambiguous"), "unexpected"],
    ["429 beats a verification code on search", "flights", 429, envelope("code_invalid"), "rate-limited"],
    ["403 beats a verification code on search", "stays", 403, envelope("code_expired"), "refused"],
  ];
  for (const [name, endpoint, status, body, kind] of cases) {
    it(`${name} -> ${kind}`, async () => {
      const error = await classify(endpoint, status, body);
      assert.equal(error.kind, kind);
      assert.equal(error.endpoint, endpoint);
      assert.equal(error.status, status);
    });
  }

  it("keeps only safe provider codes and bounded numeric details", async () => {
    const valid = await classify(
      "verify",
      400,
      envelope("code_invalid", { retry_after_seconds: 30, details: { attempts_remaining: 2 } }),
    );
    assert.equal(valid.providerCode, "code_invalid");
    assert.equal(valid.retryAfterSeconds, 30);
    assert.equal(valid.attemptsRemaining, 2);

    for (const [code, retry, attempts] of [
      ["Token-Expired", -1, 2.5],
      ["token expired", "30", -1],
      ["a".repeat(65), null, 1_000_000],
    ] as const) {
      const error = await classify("verify", 400, envelope(code, { retry_after_seconds: retry, details: { attempts_remaining: attempts } }));
      assert.equal(error.kind, "unexpected");
      assert.equal(error.providerCode, undefined);
      assert.equal(error.retryAfterSeconds, undefined);
      assert.equal(error.attemptsRemaining, undefined);
    }
  });

  it("returns bounded, control-stripped candidates only for ambiguous stay destinations", async () => {
    const candidates = [
      "Portland,\u0000 OR",
      "‮Portland, ME\u001b[31m",
      42,
      "   ",
      "x".repeat(500),
      ...Array.from({ length: 20 }, (_, i) => `City ${i}`),
    ];
    const error = await classify("stays", 400, envelope("destination_ambiguous", { details: { candidates } }));
    assert.equal(error.kind, "ambiguous-destination");
    assert.ok(error.candidates);
    assert.equal(error.candidates.length, 10);
    assert.equal(error.candidates[0], "Portland, OR");
    assert.equal(error.candidates[1], "Portland, ME[31m");
    assert.equal(error.candidates[2], "x".repeat(200));
    for (const candidate of error.candidates) assert.doesNotMatch(candidate, /[\p{Cc}\p{Cf}]/u);

    const other = await classify("stays", 400, envelope("invalid_request", { details: { candidates } }));
    assert.equal(other.candidates, undefined);
  });

  it("never exposes provider text or request values in any serialized form", async () => {
    const body = {
      error: {
        code: "token_expired",
        message: `provider-text-marker ${TOKEN} for ${CONTACT} with code ${CODE}`,
        request_id: "req-123",
        details: { contact: CONTACT, code: CODE, attempts_remaining: 1 },
      },
    };
    const errors = [
      await classify("tenant", 401, body),
      await classify("verify", 400, body),
      await classify("stays", 500, `raw-marker ${TOKEN} ${CONTACT}`),
      await classify("signup", 200, `<p>${CONTACT}</p>`),
    ];
    for (const error of errors) {
      const surfaces = [JSON.stringify(error), String(error), error.message, error.stack ?? "", inspect(error, { depth: 5 })];
      for (const text of surfaces) {
        for (const secret of [TOKEN, CONTACT, CODE, "provider-text-marker", "req-123", "raw-marker"]) {
          assert.ok(!text.includes(secret), `${error.kind} leaked ${secret}`);
        }
      }
      const allowed = ["name", "kind", "endpoint", "status", "providerCode", "retryAfterSeconds", "attemptsRemaining", "candidates"];
      for (const key of Object.keys(JSON.parse(JSON.stringify(error)))) assert.ok(allowed.includes(key), key);
    }
  });
});

describe("package boundary", () => {
  it("imports nothing from OpenClaw", () => {
    const dir = new URL("../src/", import.meta.url);
    for (const file of readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith(".ts"))) {
      const source = readFileSync(new URL(file, dir), "utf8");
      const specifiers = [...source.matchAll(/(?:from|import|require)\s*\(?\s*["']([^"']+)["']/g)].map((m) => m[1]);
      for (const specifier of specifiers) {
        assert.doesNotMatch(specifier ?? "", /openclaw/i, `${file} imports ${specifier}`);
      }
    }
    const manifest = JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8"));
    for (const field of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) {
      for (const name of Object.keys(manifest[field] ?? {})) assert.doesNotMatch(name, /openclaw/i, `${field} ${name}`);
    }
  });

  it("client files do not log", () => {
    for (const file of ["client.ts", "errors.ts", "types.ts"]) {
      const source = readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");
      assert.doesNotMatch(source, /\bconsole\./, file);
    }
  });
});
