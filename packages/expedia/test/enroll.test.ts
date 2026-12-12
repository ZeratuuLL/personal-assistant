import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { inspect } from "node:util";

import { projectRoot } from "../../flight-harness/src/config.js";
import type { AccessTesting } from "../src/access.js";
import { profileStoreFor, StoreError, type ExpediaAccess, type ExpediaRecord } from "../src/credential-store.js";
import { enrollContact, ExpediaAccessError, failureKind, type AccessFailureKind } from "../src/index.js";
import { ExpediaPromptError, type PromptOptions } from "../src/prompt.js";

// Implementation checks only. The email dialog is a stand-in and the contact is
// synthetic; the store is the real lock-owning helper over a synthetic file
// store under the ignored .dev/. Nothing opens a dialog, touches the OS
// Keychain or contacts Expedia.

const PYTHON = path.join(projectRoot, ".venv", "bin", "python");
const WORK = path.join(projectRoot, ".dev", "test-work", "expedia-access");
const CONTACT = "person@example.test";
const OTHER_CONTACT = "other@example.test";
const NOW = Date.parse("2026-12-07T21:00:00.000Z");
const ACCESS: ExpediaAccess = {
  token: "synthetic-token-7f3a",
  tenant_id: "tenant-synthetic",
  token_kind: "bearer",
  expires_at: null,
  verified_at: "2026-12-07T20:00:00.000Z",
};
const record = (generation: number, contact: string, access: ExpediaAccess | null = null): ExpediaRecord => ({
  version: 1,
  generation,
  contact_method: "email",
  contact,
  access,
});

type Answer = string | Error | ((options: PromptOptions) => string | Promise<string>);
let sequence = 0;

function fixture(t: TestContext) {
  const directory = path.join(WORK, `enroll-${process.pid}-${++sequence}`);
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
  const store = profileStoreFor({
    command: [PYTHON, "-I", "-B", "-X", "utf8", "-c", program],
    home: directory,
    lockRoot,
    requestMs: 20_000,
    leaseMs: 60_000,
    closeMs: 5_000,
  });
  const caller = new AbortController();
  const asked: PromptOptions[] = [];
  const providerCalls: string[] = [];
  const state = { time: NOW, sleeps: 0 };
  // Enrollment must work without Expedia: every provider method only records that it was reached.
  const client = new Proxy({} as NonNullable<AccessTesting["client"]>, {
    get: (_target, name) => async () => {
      providerCalls.push(String(name));
      throw new Error("enrollment contacted the provider");
    },
  });
  return {
    store,
    caller,
    asked,
    providerCalls,
    state,
    saved: (): unknown => (fs.existsSync(item) ? JSON.parse(fs.readFileSync(item, "utf8")) : undefined),
    owner: () => JSON.parse(fs.readFileSync(lockFile, "utf8")).ownerPid as number,
    /** Options whose email dialog gives `answer`. */
    answering: (answer?: Answer) => ({
      signal: caller.signal,
      testing: {
        store,
        client,
        clock: {
          now: () => state.time,
          sleep: async (ms: number) => {
            state.sleeps += 1;
            state.time += ms;
          },
        },
        askEmail: async (options: PromptOptions) => {
          asked.push(options);
          if (answer === undefined) throw new assert.AssertionError({ message: "an email dialog opened without an answer" });
          if (answer instanceof Error) throw answer;
          return typeof answer === "function" ? answer(options) : answer;
        },
        askCode: async () => {
          throw new assert.AssertionError({ message: "enrollment asked for a verification code" });
        },
      } satisfies AccessTesting,
    }),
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

async function rejects(operation: Promise<unknown>, kind: AccessFailureKind): Promise<unknown> {
  let caught: unknown;
  await assert.rejects(operation, (error: unknown) => {
    caught = error;
    return true;
  });
  assert.equal(failureKind(caught), kind, `expected ${kind}, got ${inspect(caught)}`);
  assert.ok(caught instanceof ExpediaAccessError || caught instanceof StoreError || caught instanceof ExpediaPromptError);
  for (const text of [caught.message, String(caught.stack), inspect(caught), JSON.stringify(caught)]) {
    for (const value of [CONTACT, OTHER_CONTACT, ACCESS.token, "not-an-address"]) assert.equal(text.includes(value), false);
  }
  assert.equal(caught.cause, undefined);
  return caught;
}

test("enrollment asks for the email while holding the profile's lock, saves it, and never contacts Expedia", async (t) => {
  const f = fixture(t);
  const options = f.answering((asked) => {
    assert.equal(alive(f.owner()), true, "the profile lock is held while the dialog waits");
    assert.equal(asked.signal.aborted, false);
    assert.notEqual(asked.signal, f.caller.signal, "the dialog runs under the transaction's signal");
    return CONTACT;
  });
  assert.equal(await enrollContact("main", options), undefined);
  assert.deepEqual(f.asked.map(({ profile, deadlineMs }) => ({ profile, deadlineMs })), [{ profile: "main", deadlineMs: NOW + 600_000 }]);
  assert.deepEqual(f.saved(), record(1, CONTACT));
  assert.equal(alive(f.owner()), false);
  assert.deepEqual(f.providerCalls, []);
});

test("entering the enrolled contact again keeps its verified access; a different contact replaces it without that access", async (t) => {
  const f = fixture(t);
  await f.store("main", async (tx) => {
    await tx.enroll(CONTACT);
    await tx.saveAccess({ generation: 1, contact: CONTACT }, ACCESS);
  });
  await enrollContact("main", f.answering(CONTACT));
  assert.deepEqual(f.saved(), record(2, CONTACT, ACCESS));
  await enrollContact("main", f.answering(OTHER_CONTACT));
  assert.deepEqual(f.saved(), record(3, OTHER_CONTACT));
  assert.deepEqual(f.providerCalls, []);
});

test("an entry that is not an email address is invalid-request and the enrolled record survives", async (t) => {
  const f = fixture(t);
  await f.store("main", async (tx) => {
    await tx.enroll(CONTACT);
    await tx.saveAccess({ generation: 1, contact: CONTACT }, ACCESS);
  });
  // Refused by the store's own contact rule.
  assert.ok((await rejects(enrollContact("main", f.answering("not-an-address")), "invalid-request")) instanceof StoreError);
  // Refused by the dialog before anything reaches the store.
  const error = await rejects(enrollContact("main", f.answering(new ExpediaPromptError("invalid-answer"))), "invalid-request");
  assert.ok(error instanceof ExpediaAccessError);
  assert.equal(error.reason, "invalid-email");
  assert.deepEqual(f.saved(), record(2, CONTACT, ACCESS));
  assert.deepEqual(f.providerCalls, []);
});

test("a dialog that is cancelled, times out or fails saves nothing", async (t) => {
  const f = fixture(t);
  await rejects(enrollContact("main", f.answering(new ExpediaPromptError("cancelled"))), "cancelled");
  await rejects(enrollContact("main", f.answering(new ExpediaPromptError("login-timeout"))), "login-timeout");
  await rejects(enrollContact("main", f.answering(new ExpediaPromptError("failed"))), "unexpected");
  assert.equal(f.saved(), undefined);
  assert.equal(f.asked.length, 3);
});

test("cancelling while the email dialog waits ends the lock holder, and an email entered afterwards is not saved", async (t) => {
  const f = fixture(t);
  await f.store("main", (tx) => tx.enroll(CONTACT));
  let owner = 0;
  const options = f.answering(async (asked) => {
    owner = f.owner();
    f.caller.abort();
    await aborted(asked.signal);
    return OTHER_CONTACT;
  });
  assert.ok((await rejects(enrollContact("main", options), "cancelled")) instanceof StoreError);
  assert.deepEqual(f.saved(), record(1, CONTACT));
  assert.equal(alive(owner), false);
});

test("a profile held by another operation is waited for: the dialog opens only once the lock is free", async (t) => {
  const f = fixture(t);
  let release = () => {};
  let held = () => {};
  const holding = new Promise<void>((resolve) => (held = resolve));
  const holder = f.store("main", () => {
    held();
    return new Promise<void>((resolve) => (release = resolve));
  });
  await holding;
  const options = f.answering(CONTACT);
  const clock = options.testing.clock;
  let waits = 0;
  const waiting = {
    ...options,
    testing: {
      ...options.testing,
      clock: {
        now: clock.now,
        // The other operation ends during the second one-second wait.
        sleep: async (ms: number) => {
          assert.equal(ms, 1000);
          assert.deepEqual(f.asked, [], "the dialog opened while another operation held the profile");
          if (++waits < 2) return;
          release();
          await holder;
        },
      },
    },
  };
  await enrollContact("main", waiting);
  assert.equal(waits, 2);
  assert.equal(f.asked.length, 1);
  assert.deepEqual(f.saved(), record(1, CONTACT));
});

test("an invalid profile name is invalid-request before any dialog or store", async (t) => {
  const f = fixture(t);
  for (const profile of ["", "Main", "a/b", "a".repeat(33)]) {
    const error = await rejects(enrollContact(profile, f.answering(CONTACT)), "invalid-request");
    assert.ok(error instanceof ExpediaAccessError);
    assert.equal(error.reason, "invalid-profile");
  }
  assert.deepEqual(f.asked, []);
  assert.equal(f.saved(), undefined);
});
