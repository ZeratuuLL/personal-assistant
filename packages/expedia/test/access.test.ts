import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { inspect } from "node:util";

import { projectRoot } from "../../flight-harness/src/config.js";
import { DIALOG_WINDOW_MS, type AccessFailureReason, type AccessTesting } from "../src/access.js";
import {
  profileStoreFor,
  StoreError,
  type ExpediaAccess,
  type ExpediaRecord,
  type ProfileTransaction,
  type StoreErrorKind,
} from "../src/credential-store.js";
import { type ExpediaEndpoint, type ExpediaErrorFields, type ExpediaErrorKind } from "../src/errors.js";
import {
  checkAccess,
  ExpediaAccessError,
  ExpediaError,
  failureKind,
  searchFlights,
  searchStays,
  verificationReadyLine,
  type AccessFailureKind,
  type AccessOptions,
  type AccessStage,
  type SearchFlightsRequest,
  type SearchFlightsResponse,
  type SearchStaysRequest,
  type SearchStaysResponse,
} from "../src/index.js";
import { ExpediaPromptError, type PromptFailureKind, type PromptOptions } from "../src/prompt.js";
import type { SignupResponse, TenantStatusResponse, VerificationResponse } from "../src/types.js";

// Implementation checks only. The provider, the dialog and the clock are
// stand-ins written here, and every identity, token and code is synthetic:
// nothing contacts Expedia, opens a dialog or touches the OS Keychain, and
// nothing here is evidence of live behavior. Most tests use an in-memory store
// that follows the transaction contract; the last three run the real
// lock-owning helper over a synthetic file store under the ignored .dev/.

const CONTACT = "person@example.test";
const OTHER_CONTACT = "other@example.test";
const SAVED_TOKEN = "synthetic-saved-token-7f3a";
const NEW_TOKEN = "synthetic-new-token-c41d";
const TENANT = "tenant-synthetic-a";
const OTHER_TENANT = "tenant-synthetic-b";
const CODE = "135790";
const SECOND_CODE = "246802";
const NOW = Date.parse("2026-12-07T21:00:00.000Z");
const SECRETS = [CONTACT, OTHER_CONTACT, SAVED_TOKEN, NEW_TOKEN, TENANT, OTHER_TENANT, CODE, SECOND_CODE];

const SAVED: ExpediaAccess = {
  token: SAVED_TOKEN,
  tenant_id: TENANT,
  token_kind: "bearer",
  expires_at: "2026-12-01T00:00:00.000Z",
  verified_at: "2026-11-01T00:00:00.000Z",
};
const ISSUED: VerificationResponse = {
  token: NEW_TOKEN,
  tenant_id: TENANT,
  token_kind: "bearer",
  expires_at: "2027-06-01T00:00:00Z",
};
const record = (generation: number, access: ExpediaAccess | null, contact = CONTACT): ExpediaRecord => ({
  version: 1,
  generation,
  contact_method: "email",
  contact,
  access,
});
const identity = (overrides: object = {}): TenantStatusResponse => ({
  tenant_id: TENANT,
  contact: CONTACT,
  contact_type: "email",
  status: "active",
  default_pos: "US",
  quota: { limit_per_hour: 60, remaining: 59, used: 1, reset_at: "2026-12-07T22:00:00Z" },
  price_watches: { active: 0, total_created: 0 },
  ...overrides,
});
const failure = (kind: ExpediaErrorKind, endpoint: ExpediaEndpoint, fields: Partial<ExpediaErrorFields> = {}) =>
  new ExpediaError({ kind, endpoint, ...fields });

const STAYS_REQUEST: SearchStaysRequest = { destination: "Seattle", check_in: "2027-02-10", check_out: "2027-02-12", adults: 2 };
const FLIGHTS_REQUEST: SearchFlightsRequest = { origin: "SEA", destination: "SFO", departure_date: "2027-02-10", adults: 2 };
const STAYS = { request_id: "synthetic-stays", results: [] } as unknown as SearchStaysResponse;
const FLIGHTS = { request_id: "synthetic-flights", results: [] } as unknown as SearchFlightsResponse;

type Step = "read" | "tenant" | "signup" | "ready" | "ask" | "verify" | "save" | "stays" | "flights";
type Answer = string | Error | ((options: PromptOptions) => string | Promise<string>);

/** One profile's store, provider, dialog and clock, with everything that reached them. */
class World {
  record: ExpediaRecord | undefined = record(3, SAVED);
  time = NOW;
  /** Opens that find the profile busy before one succeeds. */
  busyOpens = 0;
  saveFailure: StoreErrorKind | undefined;
  answers: Answer[] = [];
  readonly caller = new AbortController();

  /** Every store operation, provider call, readiness callback and dialog, in order. */
  readonly steps: Step[] = [];
  readonly stages: AccessStage[] = [];
  /** Things no search or connection check may ever do. */
  readonly violations: string[] = [];
  readonly sleeps: number[] = [];
  readonly asked: PromptOptions[] = [];
  readonly saves: { expected: { generation: number; contact: string }; access: ExpediaAccess | null }[] = [];
  readonly calls = {
    tenant: [] as string[],
    signup: [] as string[],
    verify: [] as [contact: string, code: string][],
    stays: [] as [token: string, request: SearchStaysRequest][],
    flights: [] as [token: string, request: SearchFlightsRequest][],
  };
  opens = 0;
  /** Runs when a step is reached, before it answers; `count` is that step's position. */
  onStep: (step: Step, count: number) => void = () => {};
  /** Fences the open transaction as the store does when it loses its helper. */
  fence: (kind: StoreErrorKind) => void = () => {};

  tenant = (_token: string): TenantStatusResponse => identity();
  signup = (): SignupResponse => ({ message: "synthetic", expires_in_seconds: 120 });
  verify = (_code: string): VerificationResponse => ISSUED;
  stays = (): SearchStaysResponse => STAYS;
  flights = (): SearchFlightsResponse => FLIGHTS;

  private tx: ProfileTransaction | undefined;

  private step(step: Step, signal?: AbortSignal): void {
    if (signal !== this.tx?.signal) this.violations.push(`${step} did not receive the transaction's signal`);
    this.steps.push(step);
    this.onStep(step, this.steps.length);
  }

  private readonly client: NonNullable<AccessTesting["client"]> = {
    tenant: async (token, signal) => {
      this.step("tenant", signal);
      this.calls.tenant.push(token);
      return this.tenant(token);
    },
    signup: async (contact, signal) => {
      this.step("signup", signal);
      this.calls.signup.push(contact);
      return this.signup();
    },
    verify: async (contact, code, signal) => {
      this.step("verify", signal);
      this.calls.verify.push([contact, code]);
      return this.verify(code);
    },
    searchStays: async (token, request, signal) => {
      this.step("stays", signal);
      this.calls.stays.push([token, request]);
      return this.stays();
    },
    searchFlights: async (token, request, signal) => {
      this.step("flights", signal);
      this.calls.flights.push([token, request]);
      return this.flights();
    },
  };

  /** The transaction contract of withExpediaProfile, in memory. */
  private readonly store: NonNullable<AccessTesting["store"]> = async (_profile, work, options) => {
    this.opens += 1;
    const caller = options?.signal;
    if (caller?.aborted) throw new StoreError("cancelled");
    if (this.busyOpens > 0) {
      this.busyOpens -= 1;
      throw new StoreError("busy");
    }
    const fenced = new AbortController();
    const fence = (kind: StoreErrorKind) => fenced.abort(new StoreError(kind));
    const cancel = () => fence("cancelled");
    caller?.addEventListener("abort", cancel, { once: true });
    this.fence = fence;
    const operation = (step: Step) => {
      if (fenced.signal.aborted) throw fenced.signal.reason;
      this.step(step, fenced.signal);
    };
    const tx: ProfileTransaction = {
      signal: fenced.signal,
      read: async () => {
        operation("read");
        return this.record && structuredClone(this.record);
      },
      enroll: async () => {
        this.violations.push("enrolled a contact");
        throw new StoreError("store-unavailable");
      },
      saveAccess: async (expected, access) => {
        operation("save");
        this.saves.push({ expected, access });
        if (access === null) this.violations.push("cleared saved access");
        if (this.saveFailure) throw new StoreError(this.saveFailure);
        const current = this.record;
        if (!current || current.generation !== expected.generation || current.contact !== expected.contact) {
          throw new StoreError("conflict");
        }
        this.record = { ...current, generation: current.generation + 1, access };
        return structuredClone(this.record);
      },
    };
    this.tx = tx;
    let outcome: { value: Awaited<ReturnType<typeof work>> } | { error: unknown };
    try {
      outcome = { value: await work(tx) };
    } catch (error) {
      outcome = { error };
    }
    caller?.removeEventListener("abort", cancel);
    this.tx = undefined;
    // As in the real store, a fence wins over whatever the work produced.
    if (fenced.signal.aborted) throw fenced.signal.reason;
    if ("error" in outcome) throw outcome.error;
    return outcome.value;
  };

  options(testing: AccessTesting = {}): AccessOptions {
    return {
      signal: this.caller.signal,
      onVerificationReady: () => this.step("ready", this.tx?.signal),
      onStage: (stage) => void this.stages.push(stage),
      testing: {
        client: this.client,
        store: this.store,
        clock: {
          now: () => this.time,
          sleep: async (ms) => {
            this.sleeps.push(ms);
            this.time += ms;
          },
        },
        askCode: async (options) => {
          this.step("ask", options.signal);
          this.asked.push(options);
          const answer = this.answers.shift();
          if (answer === undefined) throw new assert.AssertionError({ message: "a code dialog opened without an answer" });
          if (answer instanceof Error) throw answer;
          return typeof answer === "function" ? answer(options) : answer;
        },
        askEmail: async () => {
          this.violations.push("asked for a contact email");
          throw new ExpediaPromptError("failed");
        },
        ...testing,
      },
    };
  }
}

/** A test over one World that also holds every search and check to the rules below. */
function scenario(name: string, body: (world: World, t: TestContext) => Promise<void>): void {
  test(name, async (t) => {
    const world = new World();
    await body(world, t);
    // No search or check enrolls, asks for an email or clears access, and every
    // provider call and dialog runs under the transaction's own signal.
    assert.deepEqual(world.violations, []);
  });
}

/** Rejects with the closed kind and with nothing of the identity, token or code. */
async function rejects(
  operation: Promise<unknown>,
  kind: AccessFailureKind,
  reason?: AccessFailureReason,
): Promise<unknown> {
  let caught: unknown;
  await assert.rejects(operation, (error: unknown) => {
    caught = error;
    return true;
  });
  assert.equal(failureKind(caught), kind, `expected ${kind}, got ${inspect(caught)}`);
  assert.ok(
    caught instanceof ExpediaAccessError ||
      caught instanceof ExpediaError ||
      caught instanceof StoreError ||
      caught instanceof ExpediaPromptError,
    `not one of the value-free error classes: ${inspect(caught)}`,
  );
  if (reason !== undefined) {
    assert.ok(caught instanceof ExpediaAccessError, `expected a coordinator decision, got ${inspect(caught)}`);
    assert.equal(caught.reason, reason);
  }
  for (const text of [caught.message, String(caught.stack), inspect(caught), JSON.stringify(caught)]) {
    for (const secret of SECRETS) assert.equal(text.includes(secret), false, "the error carries a private value");
  }
  assert.equal(caught.cause, undefined);
  return caught;
}

const EXPIRED = () => failure("auth-expired", "tenant", { status: 401, providerCode: "token_expired" });
/** A provider whose saved token is expired and whose newly issued one is good. */
const expireSavedToken = (world: World) => {
  world.tenant = (token) => {
    if (token === SAVED_TOKEN) throw EXPIRED();
    return identity();
  };
};

// --- Saved access ---

scenario("saved access that proves the enrolled identity is used for exactly one search, and the provider's response is returned as it is", async (world) => {
  const before = structuredClone(world.record);
  assert.equal(await searchStays("main", STAYS_REQUEST, world.options()), STAYS);
  assert.deepEqual(world.steps, ["read", "tenant", "stays"]);
  assert.deepEqual(world.calls.tenant, [SAVED_TOKEN]);
  assert.deepEqual(world.calls.stays, [[SAVED_TOKEN, STAYS_REQUEST]]);
  assert.deepEqual(world.stages, ["saved-access-verified", "content-dispatched", "content-returned"]);

  assert.equal(await searchFlights("main", FLIGHTS_REQUEST, world.options()), FLIGHTS);
  assert.deepEqual(world.steps.slice(3), ["read", "tenant", "flights"]);
  assert.deepEqual(world.calls.flights, [[SAVED_TOKEN, FLIGHTS_REQUEST]]);
  assert.deepEqual(world.record, before);
  assert.equal(world.opens, 2);
});

scenario("the enrolled contact matches the provider's after trimming and ignoring case", async (world) => {
  world.record = record(3, SAVED, "Person@Example.test");
  world.tenant = () => identity({ contact: "  person@EXAMPLE.TEST " });
  assert.equal(await searchStays("main", STAYS_REQUEST, world.options()), STAYS);
  await checkAccess("main", world.options());
});

scenario("a profile without an enrolled record is setup-required and Expedia is never contacted", async (world) => {
  world.record = undefined;
  await rejects(searchStays("main", STAYS_REQUEST, world.options()), "setup-required", "not-enrolled");
  await rejects(searchFlights("main", FLIGHTS_REQUEST, world.options()), "setup-required", "not-enrolled");
  await rejects(checkAccess("main", world.options()), "setup-required", "not-enrolled");
  assert.deepEqual(world.steps, ["read", "read", "read"]);
  assert.equal(world.record, undefined);
});

const UNPROVEN: [name: string, tenant: object, kind: AccessFailureKind, reason: AccessFailureReason][] = [
  ["another tenant", { tenant_id: OTHER_TENANT }, "identity-mismatch", "tenant-mismatch"],
  ["another contact", { contact: OTHER_CONTACT }, "identity-mismatch", "contact-mismatch"],
  ["a contact that is not an email", { contact_type: "phone" }, "identity-mismatch", "contact-type-mismatch"],
  ["a suspended tenant", { status: "suspended" }, "refused", "tenant-inactive"],
  ["a revoked tenant", { status: "revoked" }, "refused", "tenant-inactive"],
  ["no contact at all", { contact: undefined }, "unexpected", "identity-unreadable"],
];

for (const [name, tenant, kind, reason] of UNPROVEN) {
  scenario(`saved access answering with ${name} is ${kind}: no code is requested, nothing is saved and nothing is searched`, async (world) => {
    const before = structuredClone(world.record);
    world.tenant = () => identity(tenant);
    await rejects(searchStays("main", STAYS_REQUEST, world.options()), kind, reason);
    await rejects(checkAccess("main", world.options()), kind, reason);
    assert.deepEqual(world.steps, ["read", "tenant", "read", "tenant"]);
    assert.deepEqual(world.record, before);
  });
}

const NOT_EXPIRY: [kind: ExpediaErrorKind, fields: Partial<ExpediaErrorFields>, expected: AccessFailureKind][] = [
  ["rate-limited", { status: 429, retryAfterSeconds: 30 }, "rate-limited"],
  ["refused", { status: 403 }, "refused"],
  ["unavailable", { status: 503 }, "unavailable"],
  ["network", {}, "network"],
  ["unexpected", { status: 401, providerCode: "code_invalid" }, "unexpected"],
];

for (const [kind, fields, expected] of NOT_EXPIRY) {
  scenario(`a ${kind} answer to the saved-access proof is ${expected}, never a reason to verify again`, async (world) => {
    const before = structuredClone(world.record);
    const thrown = failure(kind, "tenant", fields);
    world.tenant = () => {
      throw thrown;
    };
    assert.equal(await rejects(searchFlights("main", FLIGHTS_REQUEST, world.options()), expected), thrown);
    assert.equal(await rejects(checkAccess("main", world.options()), expected), thrown);
    assert.deepEqual(world.steps, ["read", "tenant", "read", "tenant"]);
    assert.deepEqual(world.record, before);
  });
}

// --- Recovery ---

scenario("absent access is recovered once: one code request, readiness, one code, proof of the new access, its save, then the one search; the next call reuses it", async (world) => {
  world.record = record(1, null);
  world.answers = [CODE];
  // The first verification may establish the tenant.
  world.verify = () => ({ ...ISSUED, tenant_id: OTHER_TENANT });
  world.tenant = () => identity({ tenant_id: OTHER_TENANT });

  assert.equal(await searchStays("main", STAYS_REQUEST, world.options()), STAYS);
  assert.deepEqual(world.steps, ["read", "signup", "ready", "ask", "verify", "tenant", "save", "stays"]);
  assert.deepEqual(world.stages, [
    "saved-access-absent",
    "verification-requested",
    "code-submitted",
    "new-access-verified",
    "access-saved",
    "content-dispatched",
    "content-returned",
  ]);
  assert.deepEqual(world.calls.signup, [CONTACT]);
  assert.deepEqual(world.calls.verify, [[CONTACT, CODE]]);
  assert.deepEqual(world.calls.tenant, [NEW_TOKEN]);
  assert.deepEqual(world.calls.stays, [[NEW_TOKEN, STAYS_REQUEST]]);
  assert.equal(DIALOG_WINDOW_MS, 600_000);
  assert.deepEqual(
    world.asked.map(({ profile, deadlineMs }) => ({ profile, deadlineMs })),
    [{ profile: "main", deadlineMs: NOW + 600_000 }],
  );
  const access: ExpediaAccess = {
    token: NEW_TOKEN,
    tenant_id: OTHER_TENANT,
    token_kind: "bearer",
    expires_at: "2027-06-01T00:00:00Z",
    verified_at: "2026-12-07T21:00:00.000Z",
  };
  assert.deepEqual(world.saves, [{ expected: { generation: 1, contact: CONTACT }, access }]);
  assert.deepEqual(world.record, record(2, access));

  assert.equal(await searchFlights("main", FLIGHTS_REQUEST, world.options()), FLIGHTS);
  assert.deepEqual(world.steps.slice(8), ["read", "tenant", "flights"]);
  assert.deepEqual(world.calls.signup, [CONTACT]);
  assert.deepEqual(world.calls.flights, [[NEW_TOKEN, FLIGHTS_REQUEST]]);
});

scenario("saved access that Expedia calls expired is recovered the same way, tried first and kept to its tenant", async (world) => {
  expireSavedToken(world);
  world.answers = [CODE];
  // Time passes while the person finds the code; the save is stamped when it happens.
  world.onStep = (step) => {
    if (step === "ask") world.time += 45_000;
  };
  assert.equal(await searchFlights("main", FLIGHTS_REQUEST, world.options()), FLIGHTS);
  assert.deepEqual(world.steps, ["read", "tenant", "signup", "ready", "ask", "verify", "tenant", "save", "flights"]);
  assert.deepEqual(world.stages.slice(0, 2), ["saved-access-expired", "verification-requested"]);
  assert.deepEqual(world.calls.tenant, [SAVED_TOKEN, NEW_TOKEN]);
  assert.deepEqual(world.calls.flights, [[NEW_TOKEN, FLIGHTS_REQUEST]]);
  assert.deepEqual(world.saves[0]?.expected, { generation: 3, contact: CONTACT });
  assert.equal(world.record?.access?.verified_at, "2026-12-07T21:00:45.000Z");
  assert.equal(world.asked[0]?.deadlineMs, NOW + 600_000);
});

scenario("an expiry is saved only when Expedia returned one", async (world) => {
  world.record = record(1, null);
  world.answers = [CODE];
  world.verify = () => ({ token: NEW_TOKEN, tenant_id: TENANT, token_kind: "bearer" });
  await searchStays("main", STAYS_REQUEST, world.options());
  assert.equal(world.record?.access?.expires_at, null);
});

for (const [wording, named] of [["omits the token kind", undefined], ["names it in another case", "Bearer"]] as const) {
  scenario(`the saved kind is the Bearer scheme the tenant proof used when Expedia ${wording}`, async (world) => {
    world.record = record(1, null);
    world.answers = [CODE];
    world.verify = () =>
      ({ token: NEW_TOKEN, tenant_id: TENANT, ...(named === undefined ? {} : { token_kind: named }) }) as unknown as VerificationResponse;
    await searchStays("main", STAYS_REQUEST, world.options());
    assert.deepEqual(world.calls.tenant, [NEW_TOKEN]);
    assert.equal(world.saves[0]?.access?.token_kind, "bearer");
  });
}

scenario("a profile once verified for one tenant refuses new access for another, even after its access expired; the prior record survives", async (world) => {
  const before = structuredClone(world.record);
  world.answers = [CODE];
  world.verify = () => ({ ...ISSUED, tenant_id: OTHER_TENANT });
  world.tenant = (token) => {
    if (token === SAVED_TOKEN) throw EXPIRED();
    return identity({ tenant_id: OTHER_TENANT });
  };
  await rejects(searchStays("main", STAYS_REQUEST, world.options()), "identity-mismatch", "tenant-mismatch");
  assert.deepEqual(world.steps, ["read", "tenant", "signup", "ready", "ask", "verify"]);
  assert.deepEqual(world.saves, []);
  assert.deepEqual(world.record, before);
});

const NEW_ACCESS_UNPROVEN: [name: string, tenant: () => TenantStatusResponse, kind: AccessFailureKind][] = [
  ["a tenant other than the one just issued", () => identity({ tenant_id: OTHER_TENANT }), "identity-mismatch"],
  ["another contact", () => identity({ contact: OTHER_CONTACT }), "identity-mismatch"],
  ["a contact that is not an email", () => identity({ contact_type: "phone" }), "identity-mismatch"],
  ["a suspended tenant", () => identity({ status: "suspended" }), "refused"],
  ["an expired-access answer", () => { throw EXPIRED(); }, "verification-failed"],
  ["a rate limit", () => { throw failure("rate-limited", "tenant", { status: 429 }); }, "rate-limited"],
];

for (const [name, tenant, kind] of NEW_ACCESS_UNPROVEN) {
  scenario(`newly issued access proving ${name} is ${kind}: it is not saved, not used and no second code is requested`, async (world) => {
    world.record = record(1, null);
    world.answers = [CODE];
    world.tenant = tenant;
    await rejects(searchStays("main", STAYS_REQUEST, world.options()), kind);
    assert.deepEqual(world.steps, ["read", "signup", "ready", "ask", "verify", "tenant"]);
    assert.deepEqual(world.record, record(1, null));
  });
}

// --- Codes ---

scenario("a rejected code with attempts left reopens the dialog in the same window: each entry is submitted once and no second code is requested", async (world) => {
  expireSavedToken(world);
  world.answers = [
    () => {
      world.time += 200_000;
      return CODE;
    },
    SECOND_CODE,
  ];
  world.verify = (code) => {
    if (code === CODE) throw failure("verification-rejected", "verify", { status: 400, attemptsRemaining: 2 });
    return ISSUED;
  };
  assert.equal(await searchStays("main", STAYS_REQUEST, world.options()), STAYS);
  assert.deepEqual(world.steps, ["read", "tenant", "signup", "ready", "ask", "verify", "ask", "verify", "tenant", "save", "stays"]);
  assert.deepEqual(world.calls.signup, [CONTACT]);
  assert.deepEqual(world.calls.verify, [
    [CONTACT, CODE],
    [CONTACT, SECOND_CODE],
  ]);
  assert.deepEqual(world.asked.map((options) => options.deadlineMs), [NOW + 600_000, NOW + 600_000]);
  assert.deepEqual(world.stages.slice(1, 6), ["verification-requested", "code-submitted", "code-rejected", "code-submitted", "new-access-verified"]);
});

const CODE_FAILURES: [name: string, error: ExpediaError][] = [
  ["rejected with no attempts left", failure("verification-rejected", "verify", { status: 400, attemptsRemaining: 0 })],
  ["rejected without an attempt count", failure("verification-rejected", "verify", { status: 400 })],
  ["expired", failure("verification-expired", "verify", { status: 400, attemptsRemaining: 2 })],
  ["locked", failure("verification-locked", "verify", { status: 400 })],
];

for (const [name, error] of CODE_FAILURES) {
  scenario(`a code ${name} is verification-failed: no other dialog, no resend and the prior record survives`, async (world) => {
    const before = structuredClone(world.record);
    expireSavedToken(world);
    world.answers = [CODE, SECOND_CODE];
    world.verify = () => {
      throw error;
    };
    assert.equal(await rejects(searchStays("main", STAYS_REQUEST, world.options()), "verification-failed"), error);
    assert.deepEqual(world.steps, ["read", "tenant", "signup", "ready", "ask", "verify"]);
    assert.deepEqual(world.record, before);
  });
}

const UNCERTAIN_SUBMISSIONS: [kind: ExpediaErrorKind, fields: Partial<ExpediaErrorFields>, expected: AccessFailureKind][] = [
  ["network", {}, "network"],
  ["rate-limited", { status: 429 }, "rate-limited"],
  ["refused", { status: 403 }, "refused"],
  ["unexpected", { status: 200 }, "unexpected"],
  ["signup-rejected", { status: 400 }, "setup-required"],
];

for (const [kind, fields, expected] of UNCERTAIN_SUBMISSIONS) {
  scenario(`a ${kind} answer to a submitted code is ${expected}: the code is not submitted again and nothing is requested again`, async (world) => {
    world.record = record(1, null);
    world.answers = [CODE, SECOND_CODE];
    world.verify = () => {
      throw failure(kind, "verify", fields);
    };
    await rejects(searchStays("main", STAYS_REQUEST, world.options()), expected);
    assert.deepEqual(world.steps, ["read", "signup", "ready", "ask", "verify"]);
    assert.deepEqual(world.record, record(1, null));
  });

  scenario(`a ${kind} answer to the code request is ${expected}: no readiness, no dialog and no second request`, async (world) => {
    world.record = record(1, null);
    world.signup = () => {
      throw failure(kind, "signup", fields);
    };
    await rejects(searchFlights("main", FLIGHTS_REQUEST, world.options()), expected);
    assert.deepEqual(world.steps, ["read", "signup"]);
    assert.deepEqual(world.stages, ["saved-access-absent"]);
  });
}

const DIALOG_FAILURES: [kind: PromptFailureKind, expected: AccessFailureKind][] = [
  ["cancelled", "cancelled"],
  ["login-timeout", "login-timeout"],
  ["invalid-answer", "verification-failed"],
  ["failed", "unexpected"],
];

for (const [kind, expected] of DIALOG_FAILURES) {
  scenario(`a code dialog ending as ${kind} is ${expected}: nothing is submitted and no other dialog opens`, async (world) => {
    const before = structuredClone(world.record);
    expireSavedToken(world);
    world.answers = [new ExpediaPromptError(kind), CODE];
    await rejects(searchStays("main", STAYS_REQUEST, world.options()), expected);
    assert.deepEqual(world.steps, ["read", "tenant", "signup", "ready", "ask"]);
    assert.deepEqual(world.record, before);
  });
}

// --- Save and search failures ---

for (const kind of ["conflict", "keychain-locked", "invalid-record", "store-unavailable", "busy"] as const) {
  scenario(`a ${kind} save of the new access ends the search: nothing is searched, saved again or requested again`, async (world) => {
    expireSavedToken(world);
    world.answers = [CODE];
    world.saveFailure = kind;
    await rejects(searchStays("main", STAYS_REQUEST, world.options()), kind);
    assert.deepEqual(world.steps, ["read", "tenant", "signup", "ready", "ask", "verify", "tenant", "save"]);
    assert.equal(world.opens, 1);
    assert.deepEqual(world.record, record(3, SAVED));
  });
}

scenario("a search that Expedia answers as expired right after the proof is access-expired: no second search, no code request, saved access untouched", async (world) => {
  const before = structuredClone(world.record);
  world.stays = () => {
    throw failure("auth-expired", "stays", { status: 401 });
  };
  await rejects(searchStays("main", STAYS_REQUEST, world.options()), "access-expired", "access-expired");
  assert.deepEqual(world.steps, ["read", "tenant", "stays"]);
  assert.deepEqual(world.record, before);

  world.record = record(1, null);
  world.answers = [CODE];
  world.flights = () => {
    throw failure("auth-expired", "flights", { status: 401 });
  };
  await rejects(searchFlights("main", FLIGHTS_REQUEST, world.options()), "access-expired", "access-expired");
  assert.deepEqual(world.steps.slice(3), ["read", "signup", "ready", "ask", "verify", "tenant", "save", "flights"]);
  assert.equal(world.record?.access?.token, NEW_TOKEN);
});

scenario("search failures keep their meaning and their safe details, and the search is sent once", async (world) => {
  const limited = failure("rate-limited", "stays", { status: 429, retryAfterSeconds: 120 });
  const ambiguous = failure("ambiguous-destination", "stays", { status: 400, candidates: ["Springfield, IL", "Springfield, MO"] });
  const answers: [ExpediaError, AccessFailureKind][] = [
    [limited, "rate-limited"],
    [ambiguous, "ambiguous-destination"],
    [failure("invalid-request", "stays", { status: 400 }), "invalid-request"],
    [failure("refused", "stays", { status: 403 }), "refused"],
    [failure("unavailable", "stays", { status: 502 }), "unavailable"],
    [failure("network", "stays"), "network"],
    [failure("unexpected", "stays", { status: 200 }), "unexpected"],
  ];
  for (const [error, expected] of answers) {
    world.stays = () => {
      throw error;
    };
    assert.equal(await rejects(searchStays("main", STAYS_REQUEST, world.options()), expected), error);
  }
  assert.deepEqual(world.steps, answers.flatMap(() => ["read", "tenant", "stays"]));
  assert.equal(limited.retryAfterSeconds, 120);
  assert.deepEqual(ambiguous.candidates, ["Springfield, IL", "Springfield, MO"]);
});

scenario("a failure that is not one of the known kinds is unexpected and carries nothing of its cause", async (world) => {
  world.tenant = () => {
    throw new Error(`raw provider text with ${SAVED_TOKEN} for ${CONTACT}`);
  };
  await rejects(searchStays("main", STAYS_REQUEST, world.options()), "unexpected", "unexpected");
  assert.deepEqual(world.steps, ["read", "tenant"]);
});

// --- Cancellation and fencing ---

const RECOVERY_STEPS: Step[] = ["read", "tenant", "signup", "ready", "ask", "verify", "tenant", "save", "stays"];

for (const [at, step] of RECOVERY_STEPS.entries()) {
  scenario(`cancelling during step ${at + 1} (${step}) stops there even when that step still answers: nothing later is verified, saved or searched`, async (world) => {
    expireSavedToken(world);
    world.answers = [CODE];
    world.onStep = (_step, count) => {
      if (count === at + 1) world.caller.abort();
    };
    const error = await rejects(searchStays("main", STAYS_REQUEST, world.options()), "cancelled");
    assert.ok(error instanceof StoreError);
    assert.deepEqual(world.steps, RECOVERY_STEPS.slice(0, at + 1));
    if (step !== "save" && step !== "stays") assert.deepEqual(world.record, record(3, SAVED));
  });
}

scenario("a request cancelled before it starts opens no dialog and contacts nothing", async (world) => {
  world.caller.abort();
  await rejects(searchStays("main", STAYS_REQUEST, world.options()), "cancelled");
  await rejects(checkAccess("main", world.options()), "cancelled");
  assert.deepEqual(world.steps, []);
});

for (const at of [2, 5, 6, 7]) {
  scenario(`a transaction that loses its lock during step ${at} is lock-lost and does nothing afterwards`, async (world) => {
    expireSavedToken(world);
    world.answers = [CODE];
    world.onStep = (_step, count) => {
      if (count === at) world.fence("lock-lost");
    };
    await rejects(searchStays("main", STAYS_REQUEST, world.options()), "lock-lost");
    assert.deepEqual(world.steps, RECOVERY_STEPS.slice(0, at));
    assert.deepEqual(world.record, record(3, SAVED));
  });
}

// --- A busy profile ---

scenario("a busy profile is retried once a second, and only the open is retried", async (world) => {
  world.busyOpens = 3;
  assert.equal(await searchStays("main", STAYS_REQUEST, world.options()), STAYS);
  assert.equal(world.opens, 4);
  assert.deepEqual(world.sleeps, [1000, 1000, 1000]);
  assert.deepEqual(world.steps, ["read", "tenant", "stays"]);
});

scenario("a profile still busy after thirty seconds is busy, and Expedia was never contacted", async (world) => {
  world.busyOpens = Infinity;
  await rejects(searchFlights("main", FLIGHTS_REQUEST, world.options()), "busy");
  assert.equal(world.time, NOW + 30_000);
  assert.equal(world.opens, 31);
  assert.equal(world.sleeps.every((ms) => ms === 1000), true);
  assert.deepEqual(world.steps, []);
});

scenario("cancelling while waiting for a busy profile is cancelled without another wait", async (world) => {
  world.busyOpens = Infinity;
  const options = world.options();
  const clock = options.testing!.clock!;
  options.testing!.clock = {
    now: clock.now,
    sleep: async (ms, signal) => {
      await clock.sleep(ms, signal);
      if (world.sleeps.length === 2) world.caller.abort();
    },
  };
  await rejects(searchStays("main", STAYS_REQUEST, options), "cancelled");
  assert.equal(world.sleeps.length, 2);
  assert.deepEqual(world.steps, []);
});

// --- Connection check ---

scenario("the connection check only reads the record and proves the saved access", async (world) => {
  const before = structuredClone(world.record);
  assert.equal(await checkAccess("main", world.options()), undefined);
  assert.deepEqual(world.steps, ["read", "tenant"]);
  assert.deepEqual(world.stages, ["saved-access-verified"]);
  assert.deepEqual(world.record, before);
});

scenario("the connection check reports absent or expired access as verification-required and never requests a code, opens a dialog or saves", async (world) => {
  world.answers = [CODE];
  world.record = record(1, null);
  await rejects(checkAccess("main", world.options()), "verification-required", "verification-required");
  assert.deepEqual(world.steps, ["read"]);
  assert.deepEqual(world.stages, ["saved-access-absent"]);

  world.record = record(3, SAVED);
  expireSavedToken(world);
  await rejects(checkAccess("main", world.options()), "verification-required", "verification-required");
  assert.deepEqual(world.steps, ["read", "read", "tenant"]);
  assert.deepEqual(world.stages, ["saved-access-absent", "saved-access-expired"]);
  assert.deepEqual(world.record, record(3, SAVED));
  assert.deepEqual(world.answers, [CODE]);
});

// --- Names and kinds ---

test("the readiness line is fixed text and the validated profile name; an invalid name is refused before any store, dialog or provider", async () => {
  assert.equal(
    verificationReadyLine("main"),
    "Enter the Expedia verification code for profile 'main' in the dialog on this Mac. This request will resume automatically; press Cancel in the dialog to cancel.",
  );
  assert.equal(verificationReadyLine("work_2-b").startsWith("Enter the Expedia verification code for profile 'work_2-b' "), true);
  assert.equal(verificationReadyLine("lifeng.wei").startsWith("Enter the Expedia verification code for profile 'lifeng.wei' "), true);
  for (const profile of ["", "Main", "a b", "x'; rm", "a".repeat(33), "main\n", ".", "..", ".main", "main.", "a..b", "lifeng.wei\n", "a".repeat(16) + "." + "b".repeat(16), undefined as unknown as string]) {
    assert.throws(() => verificationReadyLine(profile), (error) => failureKind(error) === "invalid-request");
    const world = new World();
    await rejects(searchStays(profile, STAYS_REQUEST, world.options()), "invalid-request", "invalid-profile");
    await rejects(searchFlights(profile, FLIGHTS_REQUEST, world.options()), "invalid-request", "invalid-profile");
    await rejects(checkAccess(profile, world.options()), "invalid-request", "invalid-profile");
    assert.equal(world.opens, 0);
  }
});

test("every provider, store and dialog failure has one closed kind", () => {
  const provider: Record<ExpediaErrorKind, AccessFailureKind> = {
    cancelled: "cancelled",
    network: "network",
    unexpected: "unexpected",
    "rate-limited": "rate-limited",
    refused: "refused",
    unavailable: "unavailable",
    "verification-rejected": "verification-failed",
    "verification-expired": "verification-failed",
    "verification-locked": "verification-failed",
    "signup-rejected": "setup-required",
    "invalid-request": "invalid-request",
    "ambiguous-destination": "ambiguous-destination",
    "auth-expired": "access-expired",
  };
  for (const [kind, expected] of Object.entries(provider)) {
    assert.equal(failureKind(failure(kind as ExpediaErrorKind, "stays")), expected, kind);
  }
  const store: Record<StoreErrorKind, AccessFailureKind> = {
    busy: "busy",
    "lock-lost": "lock-lost",
    "invalid-contact": "invalid-request",
    "invalid-record": "invalid-record",
    conflict: "conflict",
    "keychain-locked": "keychain-locked",
    timeout: "timeout",
    cancelled: "cancelled",
    closed: "closed",
    "store-unavailable": "store-unavailable",
  };
  for (const [kind, expected] of Object.entries(store)) {
    assert.equal(failureKind(new StoreError(kind as StoreErrorKind)), expected, kind);
  }
  const dialog: Record<PromptFailureKind, AccessFailureKind> = {
    "invalid-input": "invalid-request",
    aborted: "cancelled",
    cancelled: "cancelled",
    "login-timeout": "login-timeout",
    "invalid-answer": "invalid-request",
    failed: "unexpected",
  };
  for (const [kind, expected] of Object.entries(dialog)) {
    assert.equal(failureKind(new ExpediaPromptError(kind as PromptFailureKind)), expected, kind);
  }
  for (const other of [new Error("anything"), undefined, null, "text", { kind: "busy" }]) {
    assert.equal(failureKind(other), "unexpected");
  }
});

// --- The real lock-owning helper over a synthetic file store ---

const PYTHON = path.join(projectRoot, ".venv", "bin", "python");
const WORK = path.join(projectRoot, ".dev", "test-work", "expedia-access");
let sequence = 0;

function helperStore(t: TestContext) {
  const directory = path.join(WORK, `access-${process.pid}-${++sequence}`);
  const storeDirectory = path.join(directory, "store");
  const lockRoot = path.join(directory, "profiles");
  fs.mkdirSync(storeDirectory, { recursive: true });
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const program =
    `import sys; sys.path.insert(0, ${JSON.stringify(projectRoot)}); ` +
    "from packages.expedia.test_keychain_helper import FileBackend; " +
    "from packages.expedia._keychain_helper import serve; " +
    `raise SystemExit(serve(FileBackend(${JSON.stringify(storeDirectory)})))`;
  const item = path.join(storeDirectory, "personal-assistant.expedia.main");
  const lockFile = path.join(lockRoot, ".locks", "expedia", "main.lock");
  return {
    store: profileStoreFor({
      command: [PYTHON, "-I", "-B", "-X", "utf8", "-c", program],
      home: directory,
      lockRoot,
      requestMs: 20_000,
      leaseMs: 60_000,
      closeMs: 5_000,
    }),
    saved: (): unknown => JSON.parse(fs.readFileSync(item, "utf8")),
    owner: () => JSON.parse(fs.readFileSync(lockFile, "utf8")).ownerPid as number,
  };
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const aborted = (signal: AbortSignal) =>
  new Promise<void>((resolve) => (signal.aborted ? resolve() : signal.addEventListener("abort", () => resolve(), { once: true })));

test("with the real helper, recovery saves a record the helper accepts and the next search reuses it under the same lock discipline", async (t) => {
  const helper = helperStore(t);
  await helper.store("main", (tx) => tx.enroll(CONTACT));
  const world = new World();
  world.answers = [
    (options) => {
      assert.equal(alive(helper.owner()), true, "the profile lock is held while the dialog waits");
      assert.equal(options.signal.aborted, false);
      return CODE;
    },
  ];
  const options = world.options({ store: helper.store });
  assert.equal(await searchStays("main", STAYS_REQUEST, options), STAYS);
  const access = { token: NEW_TOKEN, tenant_id: TENANT, token_kind: "bearer", expires_at: "2027-06-01T00:00:00Z", verified_at: "2026-12-07T21:00:00.000Z" };
  assert.deepEqual(helper.saved(), record(2, access as ExpediaAccess));
  assert.equal(alive(helper.owner()), false);

  assert.equal(await searchFlights("main", FLIGHTS_REQUEST, options), FLIGHTS);
  await checkAccess("main", options);
  assert.deepEqual(world.calls.signup, [CONTACT]);
  assert.deepEqual(world.calls.tenant, [NEW_TOKEN, NEW_TOKEN, NEW_TOKEN]);
  assert.deepEqual(world.calls.flights, [[NEW_TOKEN, FLIGHTS_REQUEST]]);
  assert.deepEqual(helper.saved(), record(2, access as ExpediaAccess));
});

test("with the real helper, cancelling while the dialog waits ends the lock holder, and a code entered afterwards is never submitted or saved", async (t) => {
  const helper = helperStore(t);
  await helper.store("main", async (tx) => {
    await tx.enroll(CONTACT);
    await tx.saveAccess({ generation: 1, contact: CONTACT }, SAVED);
  });
  const world = new World();
  expireSavedToken(world);
  let owner = 0;
  world.answers = [
    async (options) => {
      owner = helper.owner();
      world.caller.abort();
      await aborted(options.signal);
      return CODE;
    },
  ];
  const error = await rejects(searchStays("main", STAYS_REQUEST, world.options({ store: helper.store })), "cancelled");
  assert.ok(error instanceof StoreError);
  assert.deepEqual(world.calls.verify, []);
  assert.deepEqual(world.calls.stays, []);
  assert.deepEqual(helper.saved(), record(2, SAVED));
  assert.equal(alive(owner), false);
});

test("with the real helper, losing the lock holder while the dialog waits is lock-lost, and the entered code is never submitted or saved", async (t) => {
  const helper = helperStore(t);
  await helper.store("main", async (tx) => {
    await tx.enroll(CONTACT);
    await tx.saveAccess({ generation: 1, contact: CONTACT }, SAVED);
  });
  const world = new World();
  expireSavedToken(world);
  world.answers = [
    async (options) => {
      process.kill(helper.owner(), "SIGKILL");
      await aborted(options.signal);
      return CODE;
    },
  ];
  await rejects(searchFlights("main", FLIGHTS_REQUEST, world.options({ store: helper.store })), "lock-lost");
  assert.deepEqual(world.calls.verify, []);
  assert.deepEqual(world.calls.flights, []);
  assert.deepEqual(helper.saved(), record(2, SAVED));
});
