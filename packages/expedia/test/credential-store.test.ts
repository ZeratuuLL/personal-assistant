import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { inspect } from "node:util";

import { projectRoot } from "../../flight-harness/src/config.js";
import {
  profileStoreFor,
  StoreError,
  type ExpediaAccess,
  type ExpediaRecord,
  type HelperRuntime,
  type ProfileTransaction,
  type StoreErrorKind,
} from "../src/credential-store.js";

// Implementation checks only. Every helper here runs against a synthetic
// file-backed store under the checkout's ignored .dev/; nothing reads or
// writes the OS Keychain, and no system temporary directory is used.

const PYTHON = path.join(projectRoot, ".venv", "bin", "python");
const WORK = path.join(projectRoot, ".dev", "expedia-store-tests");
const SERVICE = "personal-assistant.expedia";
const CONTACT = "person@example.test";
const OTHER_CONTACT = "other@example.test";
const TOKEN = "synthetic-token-7f3a";
const ACCESS: ExpediaAccess = {
  token: TOKEN,
  tenant_id: "tenant-synthetic",
  token_kind: "bearer",
  expires_at: "2027-01-01T00:00:00.000Z",
  verified_at: "2026-12-07T21:00:00.000Z",
};
const record = (generation: number, contact = CONTACT, access: ExpediaAccess | null = null): ExpediaRecord => ({
  version: 1,
  generation,
  contact_method: "email",
  contact,
  access,
});

let sequence = 0;

interface Fixture {
  directory: string;
  runtime: HelperRuntime;
  store: ReturnType<typeof profileStoreFor>;
  /** The same store with other limits or another helper program. */
  using(overrides: Partial<HelperRuntime>): ReturnType<typeof profileStoreFor>;
  /** A stand-in helper: a Python program speaking (or breaking) the protocol. */
  fake(body: string): readonly [string, ...string[]];
  saved(profile?: string): unknown;
  put(text: string, profile?: string): void;
  fault(kind?: "hang" | "locked" | "fail"): void;
  calls(): string[];
  lockFile(profile?: string): string;
  owner(profile?: string): number;
}

function fixture(t: TestContext): Fixture {
  const directory = path.join(WORK, `node-${process.pid}-${++sequence}`);
  const storeDirectory = path.join(directory, "store");
  fs.mkdirSync(storeDirectory, { recursive: true });
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const python = (program: string) => [PYTHON, "-I", "-B", "-X", "utf8", "-c", program] as const;
  const runtime: HelperRuntime = {
    command: python(
      `import sys; sys.path.insert(0, ${JSON.stringify(projectRoot)}); ` +
        "from packages.expedia.test_keychain_helper import FileBackend; " +
        "from packages.expedia._keychain_helper import serve; " +
        `raise SystemExit(serve(FileBackend(${JSON.stringify(storeDirectory)})))`,
    ),
    home: directory,
    lockRoot: path.join(directory, "profiles"),
    requestMs: 20_000,
    leaseMs: 60_000,
    closeMs: 5_000,
  };
  const item = (profile: string) => path.join(storeDirectory, `${SERVICE}.${profile}`);
  const lockFile = (profile = "main") => path.join(runtime.lockRoot, ".locks", "expedia", `${profile}.lock`);
  return {
    directory,
    runtime,
    store: profileStoreFor(runtime),
    using: (overrides) => profileStoreFor({ ...runtime, ...overrides }),
    fake: (body) =>
      python(
        "import json, os, sys, time\n" +
          `open(${JSON.stringify(path.join(directory, "fake.pid"))}, 'w').write(str(os.getpid()))\n` +
          "def say(value): sys.stdout.write(json.dumps(value) + '\\n'); sys.stdout.flush()\n" +
          "def hear(): return sys.stdin.readline()\n" +
          body,
      ),
    saved: (profile = "main") => (fs.existsSync(item(profile)) ? JSON.parse(fs.readFileSync(item(profile), "utf8")) : undefined),
    put: (text, profile = "main") => fs.writeFileSync(item(profile), text),
    fault: (kind) =>
      kind ? fs.writeFileSync(path.join(storeDirectory, "fault"), kind) : fs.rmSync(path.join(storeDirectory, "fault"), { force: true }),
    calls: () => {
      const file = path.join(storeDirectory, "calls");
      return fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean) : [];
    },
    lockFile,
    owner: (profile = "main") => JSON.parse(fs.readFileSync(lockFile(profile), "utf8")).ownerPid as number,
  };
}

/** Store calls that change the item; the stand-in store has only `add` and `update`. */
const writes = (f: Fixture) => f.calls().filter((call) => call !== "get");

const fakePid = (f: Fixture) => Number(fs.readFileSync(path.join(f.directory, "fake.pid"), "utf8"));
const fakeStarted = (f: Fixture) => fs.existsSync(path.join(f.directory, "fake.pid")) && fakePid(f) > 0;

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const kind = (expected: StoreErrorKind) => (error: unknown) => {
  assert.ok(error instanceof StoreError, `expected a StoreError, got ${inspect(error)}`);
  assert.equal(error.kind, expected);
  for (const text of [error.message, String(error.stack), inspect(error), JSON.stringify(error)]) {
    for (const value of [TOKEN, CONTACT, OTHER_CONTACT, ACCESS.tenant_id]) assert.equal(text.includes(value), false);
  }
  assert.equal(error.cause, undefined);
  return true;
};

/**
 * Work for a transaction that is expected to end fenced. The fence replaces
 * whatever the work threw, so assertions failing inside it would be hidden;
 * `verify` rethrows them and requires that the work ran to its end.
 */
function fencedWork(body: (tx: ProfileTransaction) => Promise<void>) {
  let completed = false;
  let failure: unknown;
  return {
    work: async (tx: ProfileTransaction) => {
      try {
        await body(tx);
        completed = true;
      } catch (error) {
        failure = error;
        throw error;
      }
      return "the work believes it succeeded";
    },
    verify: () => {
      if (failure !== undefined) throw failure;
      assert.equal(completed, true, "the work did not run to its end");
    },
  };
}

const aborted = (signal: AbortSignal) =>
  new Promise<void>((resolve) => (signal.aborted ? resolve() : signal.addEventListener("abort", () => resolve(), { once: true })));

// The real timer, kept for the tests' own waiting while a test owns the clock.
const realSetTimeout = globalThis.setTimeout;

/** Wait for something that is already under way; the bound only ends a broken run. */
async function until(condition: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (!condition()) {
    assert.ok(Date.now() < deadline, `timed out waiting for ${what}`);
    await new Promise((resolve) => realSetTimeout(resolve, 10));
  }
}

/**
 * Put the store's deadlines on a clock that only this test advances. A
 * deadline is then reached exactly when the test says so, after the state it
 * is meant to interrupt has been observed, however slow the machine is.
 */
function ownClock(t: TestContext): (ms: number) => void {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.after(() => t.mock.timers.reset());
  return (ms) => t.mock.timers.tick(ms);
}

test("a transaction enrolls, saves access under the expected generation, and a later one reads it back", async (t) => {
  const f = fixture(t);
  const first = await f.store("main", async (tx) => {
    assert.equal(tx.signal.aborted, false);
    assert.equal(await tx.read(), undefined);
    assert.deepEqual(await tx.enroll(CONTACT), record(1));
    assert.deepEqual(await tx.read(), record(1));
    return tx.saveAccess({ generation: 1, contact: CONTACT }, ACCESS);
  });
  assert.deepEqual(first, record(2, CONTACT, ACCESS));
  assert.deepEqual(f.saved(), record(2, CONTACT, ACCESS));
  await f.store("main", async (tx) => {
    assert.deepEqual(await tx.read(), record(2, CONTACT, ACCESS));
    assert.deepEqual(await tx.enroll(CONTACT), record(2, CONTACT, ACCESS));
    assert.deepEqual(await tx.enroll(OTHER_CONTACT), record(3, OTHER_CONTACT));
  });
  assert.deepEqual(f.saved(), record(3, OTHER_CONTACT));
  // The first enrollment adds the item; later writes update it in place.
  assert.deepEqual(writes(f), ["add", "update", "update"]);
  assert.equal(fs.statSync(f.lockFile()).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.dirname(f.lockFile())).mode & 0o777, 0o700);
  assert.equal(alive(f.owner()), false);
});

test("saved access cannot be cleared: a null access is invalid-record, sends no frame and keeps the saved token", async (t) => {
  const f = fixture(t);
  const cleared = null as unknown as ExpediaAccess;
  await f.store("main", async (tx) => {
    await tx.enroll(CONTACT);
    await tx.saveAccess({ generation: 1, contact: CONTACT }, ACCESS);
    const before = f.calls();
    await assert.rejects(tx.saveAccess({ generation: 2, contact: CONTACT }, cleared), kind("invalid-record"));
    await assert.rejects(tx.saveAccess({ generation: 2, contact: CONTACT }, undefined as unknown as ExpediaAccess), kind("invalid-record"));
    assert.deepEqual(f.calls(), before);
    assert.equal(tx.signal.aborted, false);
    assert.deepEqual(await tx.read(), record(2, CONTACT, ACCESS));
  });
  assert.deepEqual(f.saved(), record(2, CONTACT, ACCESS));

  // A stand-in helper that records every frame after `open`: only `close` arrives.
  const frames = path.join(f.directory, "frames");
  const body =
    "hear(); say({'status': 'opened'})\n" +
    "while True:\n" +
    "    line = hear()\n" +
    `    open(${JSON.stringify(frames)}, 'a').write(line)\n` +
    "    if not line or json.loads(line)['op'] == 'close': break\n" +
    "    say({'status': 'error'})\n";
  await f.using({ command: f.fake(body) })("main", async (tx) => {
    await assert.rejects(tx.saveAccess({ generation: 2, contact: CONTACT }, cleared), kind("invalid-record"));
    assert.equal(tx.signal.aborted, false);
  });
  assert.equal(fs.readFileSync(frames, "utf8"), '{"op":"close"}\n');
});

test("ordinary failures keep their meaning, carry no values and leave the transaction usable", async (t) => {
  const f = fixture(t);
  await f.store("main", async (tx) => {
    await assert.rejects(tx.enroll("not-an-address"), kind("invalid-contact"));
    await assert.rejects(tx.saveAccess({ generation: 1, contact: CONTACT }, ACCESS), kind("conflict"));
    await tx.enroll(CONTACT);
    await assert.rejects(tx.saveAccess({ generation: 2, contact: CONTACT }, ACCESS), kind("conflict"));
    await assert.rejects(tx.saveAccess({ generation: 1, contact: OTHER_CONTACT }, ACCESS), kind("conflict"));
    // A refused offer names its part in a fixed word, so it is not mistaken for a corrupt saved record.
    const refused = (part: string) => (error: unknown) => {
      kind("invalid-record")(error);
      assert.equal(
        (error as StoreError).message,
        `The Expedia access offered for saving was refused for its ${part}; the saved record was not changed.`,
      );
      return true;
    };
    const offer = (access: object) => tx.saveAccess({ generation: 1, contact: CONTACT }, access as ExpediaAccess);
    await assert.rejects(offer({ ...ACCESS, token: "" }), refused("token"));
    await assert.rejects(offer({ ...ACCESS, password: "never" }), refused("set of fields"));
    // A field the provider left out is dropped from the frame, so the helper sees four fields.
    await assert.rejects(offer({ ...ACCESS, token_kind: undefined }), refused("set of fields"));
    await assert.rejects(offer({ ...ACCESS, token_kind: "Bearer" }), refused("token_kind"));
    await assert.rejects(offer({ ...ACCESS, expires_at: "2027-01-01T00:00:00" }), refused("expires_at"));
    await assert.rejects(offer({ ...ACCESS, token: TOKEN.repeat(2000) }), refused("size"));
    await assert.rejects(tx.saveAccess({ generation: 0, contact: CONTACT }, ACCESS), refused("expected generation or contact"));
    await assert.rejects(tx.enroll(`${"a".repeat(20_000)}@example.test`), kind("invalid-contact"));
    f.fault("locked");
    await assert.rejects(tx.read(), kind("keychain-locked"));
    await assert.rejects(tx.saveAccess({ generation: 1, contact: CONTACT }, ACCESS), kind("keychain-locked"));
    f.fault("fail");
    await assert.rejects(tx.read(), kind("store-unavailable"));
    await assert.rejects(tx.enroll(OTHER_CONTACT), kind("store-unavailable"));
    f.fault();
    assert.equal(tx.signal.aborted, false);
    assert.deepEqual(await tx.read(), record(1));
  });
  assert.deepEqual(f.saved(), record(1));
  assert.deepEqual(writes(f), ["add"]);
});

test("a stored value that is not one exact record is invalid-record and is never replaced", async (t) => {
  const f = fixture(t);
  for (const text of ["{", JSON.stringify({ ...record(1), password: "never" }), JSON.stringify({ ...record(1), version: 2 })]) {
    f.put(text);
    await f.store("main", async (tx) => {
      await assert.rejects(tx.read(), kind("invalid-record"));
      await assert.rejects(tx.enroll(CONTACT), kind("invalid-record"));
      await assert.rejects(tx.saveAccess({ generation: 1, contact: CONTACT }, ACCESS), kind("invalid-record"));
    });
    assert.equal(fs.readFileSync(path.join(f.directory, "store", `${SERVICE}.main`), "utf8"), text);
  }
  assert.deepEqual(writes(f), []);
});

test("a held profile is busy at once without running the work or touching the store; other profiles stay free", async (t) => {
  const f = fixture(t);
  await f.store("main", async () => {
    const holder = f.owner();
    const calls = f.calls();
    let ran = false;
    // Answered while the holder still holds the lock, so it did not wait for it.
    await assert.rejects(
      f.store("main", async () => {
        ran = true;
      }),
      kind("busy"),
    );
    assert.equal(ran, false);
    assert.deepEqual(f.calls(), calls);
    assert.equal(f.owner(), holder);
    assert.deepEqual(await f.store("other", (tx) => tx.enroll(OTHER_CONTACT)), record(1, OTHER_CONTACT));
  });
  assert.equal(f.saved(), undefined);
  assert.deepEqual(f.saved("other"), record(1, OTHER_CONTACT));
});

test("killing the lock holder fences the old transaction: pending and late calls reject, a new transaction owns the profile, and the old work cannot save even when it resolves", async (t) => {
  const f = fixture(t);
  await f.store("main", (tx) => tx.enroll(CONTACT));
  let late: ProfileTransaction | undefined;
  const old = fencedWork(async (tx) => {
    late = tx;
    assert.deepEqual(await tx.read(), record(1));
    const holder = f.owner();
    f.fault("hang");
    const before = f.calls().length;
    const pending = tx.saveAccess({ generation: 1, contact: CONTACT }, ACCESS);
    await until(() => f.calls().length > before, "the save to reach the store");
    process.kill(holder, "SIGKILL");
    await assert.rejects(pending, kind("lock-lost"));
    assert.equal(tx.signal.aborted, true);
    assert.ok(tx.signal.reason instanceof StoreError && tx.signal.reason.kind === "lock-lost");
    await until(() => !alive(holder), "the killed holder to be reaped");
    f.fault();

    const next = await f.store("main", async (second) => {
      assert.notEqual(f.owner(), holder);
      assert.deepEqual(await second.read(), record(1));
      return second.saveAccess({ generation: 1, contact: CONTACT }, { ...ACCESS, tenant_id: "tenant-second" });
    });
    assert.deepEqual(next, record(2, CONTACT, { ...ACCESS, tenant_id: "tenant-second" }));

    // The old work ignores its aborted signal and keeps trying to save.
    await assert.rejects(tx.saveAccess({ generation: 1, contact: CONTACT }, ACCESS), kind("lock-lost"));
    await assert.rejects(tx.saveAccess({ generation: 2, contact: CONTACT }, ACCESS), kind("lock-lost"));
    await assert.rejects(tx.enroll(OTHER_CONTACT), kind("lock-lost"));
    await assert.rejects(tx.read(), kind("lock-lost"));
  });
  await assert.rejects(f.store("main", old.work), kind("lock-lost"));
  old.verify();
  await assert.rejects(late!.saveAccess({ generation: 2, contact: CONTACT }, ACCESS), kind("lock-lost"));
  assert.deepEqual(f.saved(), record(2, CONTACT, { ...ACCESS, tenant_id: "tenant-second" }));
  assert.deepEqual(writes(f), ["add", "update"]);
});

test("a request deadline fences with timeout, kills the blocked helper and frees the profile", async (t) => {
  const f = fixture(t);
  await f.store("main", (tx) => tx.enroll(CONTACT));
  f.fault("hang");
  const advance = ownClock(t);
  let holder = 0;
  let signal: AbortSignal | undefined;
  const slow = fencedWork(async (tx) => {
    holder = f.owner();
    signal = tx.signal;
    const before = f.calls().length;
    const pending = tx.enroll(OTHER_CONTACT);
    await until(() => f.calls().length > before, "the enrollment to reach the store");
    // The request is blocked inside the store. Its deadline, not the lease, ends it.
    advance(f.runtime.requestMs - 1);
    assert.equal(tx.signal.aborted, false);
    advance(1);
    assert.equal(tx.signal.aborted, true);
    await assert.rejects(pending, kind("timeout"));
    await assert.rejects(tx.read(), kind("timeout"));
    // The only writer is already dead while this work is still running.
    await until(() => !alive(holder), "the fenced holder to be killed");
  });
  await assert.rejects(f.store("main", slow.work), kind("timeout"));
  slow.verify();
  assert.equal(signal?.aborted, true);
  assert.equal(alive(holder), false);
  f.fault();
  assert.deepEqual(await f.store("main", (tx) => tx.read()), record(1));
});

test("the lease fences a transaction whose work is only waiting, and the outer call rejects with timeout", async (t) => {
  const f = fixture(t);
  const advance = ownClock(t);
  let holder = 0;
  const waiting = fencedWork(async (tx) => {
    await tx.enroll(CONTACT);
    holder = f.owner();
    // No request is pending: only the lease is running.
    advance(f.runtime.leaseMs - 1);
    assert.equal(tx.signal.aborted, false);
    advance(1);
    assert.equal(tx.signal.aborted, true);
    assert.ok(tx.signal.reason instanceof StoreError && tx.signal.reason.kind === "timeout");
    await until(() => !alive(holder), "the fenced holder to be killed");
    await assert.rejects(tx.saveAccess({ generation: 1, contact: CONTACT }, ACCESS), kind("timeout"));
  });
  await assert.rejects(f.store("main", waiting.work), kind("timeout"));
  waiting.verify();
  assert.equal(alive(holder), false);
  assert.deepEqual(f.saved(), record(1));
  await f.store("main", async () => {});
});

test("a caller abort cancels the pending operation, the signal and the outer call, and reaps the helper", async (t) => {
  const f = fixture(t);
  await f.store("main", (tx) => tx.enroll(CONTACT));
  const controller = new AbortController();
  let holder = 0;
  f.fault("hang");
  const cancelled = fencedWork(async (tx) => {
    holder = f.owner();
    const before = f.calls().length;
    const pending = tx.saveAccess({ generation: 1, contact: CONTACT }, ACCESS);
    await until(() => f.calls().length > before, "the save to reach the store");
    controller.abort();
    assert.equal(tx.signal.aborted, true);
    await assert.rejects(pending, kind("cancelled"));
    await assert.rejects(tx.read(), kind("cancelled"));
    await until(() => !alive(holder), "the fenced holder to be killed");
  });
  await assert.rejects(f.store("main", cancelled.work, { signal: controller.signal }), kind("cancelled"));
  cancelled.verify();
  assert.equal(alive(holder), false);
  f.fault();
  assert.deepEqual(f.saved(), record(1));

  let ran = false;
  const before = f.calls();
  await assert.rejects(
    f.store(
      "main",
      async () => {
        ran = true;
      },
      { signal: controller.signal },
    ),
    kind("cancelled"),
  );
  assert.equal(ran, false);
  assert.deepEqual(f.calls(), before);
});

test("after the work settles the transaction is closed: late and never-awaited calls reject and save nothing", async (t) => {
  const f = fixture(t);
  let late: ProfileTransaction | undefined;
  let holder = 0;
  assert.equal(
    await f.store("main", async (tx) => {
      late = tx;
      await tx.enroll(CONTACT);
      holder = f.owner();
      return "done";
    }),
    "done",
  );
  assert.equal(alive(holder), false);
  await assert.rejects(late!.read(), kind("closed"));
  await assert.rejects(late!.enroll(OTHER_CONTACT), kind("closed"));
  await assert.rejects(late!.saveAccess({ generation: 1, contact: CONTACT }, ACCESS), kind("closed"));
  assert.equal(late!.signal.aborted, false);

  f.fault("hang");
  let floating: Promise<ExpediaRecord> | undefined;
  let queued: Promise<ExpediaRecord | undefined> | undefined;
  await f.store("main", async (tx) => {
    holder = f.owner();
    const before = f.calls().length;
    floating = tx.saveAccess({ generation: 1, contact: CONTACT }, ACCESS);
    queued = tx.read();
    floating.catch(() => undefined);
    queued.catch(() => undefined);
    await until(() => f.calls().length > before, "the save to reach the store");
  });
  await assert.rejects(floating!, kind("closed"));
  await assert.rejects(queued!, kind("closed"));
  assert.equal(alive(holder), false);
  f.fault();
  assert.deepEqual(f.saved(), record(1));
  assert.deepEqual(writes(f), ["add"]);
});

test("the work's own error passes through after an orderly close", async (t) => {
  const f = fixture(t);
  const failure = new Error("work failed");
  await assert.rejects(
    f.store("main", async (tx) => {
      await tx.enroll(CONTACT);
      throw failure;
    }),
    (error) => error === failure,
  );
  assert.deepEqual(await f.store("main", (tx) => tx.read()), record(1));
});

const OPENED = "hear(); say({'status': 'opened'}); hear()\n";
const brokenAfterOpen: Record<string, string> = {
  "exits without a reply": OPENED,
  "sends a line that is not JSON": OPENED + "sys.stdout.write('not json\\n'); sys.stdout.flush(); time.sleep(60)\n",
  "sends a reply that is not an object": OPENED + "say(['found']); time.sleep(60)\n",
  "sends a reply without a status": OPENED + "say({'record': None}); time.sleep(60)\n",
  "sends an unknown status": OPENED + "say({'status': 'maybe'}); time.sleep(60)\n",
  "sends a found reply with a malformed record": OPENED + "say({'status': 'found', 'record': {'version': 1}}); time.sleep(60)\n",
  "sends an oversized frame": OPENED + "say({'status': 'found', 'pad': 'x' * 17000}); time.sleep(60)\n",
  "sends an unterminated oversized frame": OPENED + "sys.stdout.write('x' * 20000); sys.stdout.flush(); time.sleep(60)\n",
  "reports that it lost the lock": OPENED + "say({'status': 'lost'}); time.sleep(60)\n",
};
for (const [name, body] of Object.entries(brokenAfterOpen)) {
  test(`a lock holder that ${name} fences the transaction as lock-lost and is reaped`, async (t) => {
    const f = fixture(t);
    let late: ProfileTransaction | undefined;
    const broken = fencedWork(async (tx) => {
      late = tx;
      await assert.rejects(tx.read(), kind("lock-lost"));
      assert.equal(tx.signal.aborted, true);
      await assert.rejects(tx.enroll(CONTACT), kind("lock-lost"));
      await until(() => !alive(fakePid(f)), "the fenced holder to be killed");
    });
    await assert.rejects(f.using({ command: f.fake(body) })("main", broken.work), kind("lock-lost"));
    broken.verify();
    assert.equal(alive(fakePid(f)), false);
    await assert.rejects(late!.read(), kind("lock-lost"));
  });
}

test("a lock holder that sends an unrequested frame fences the waiting work as lock-lost", async (t) => {
  const f = fixture(t);
  const body = "hear(); say({'status': 'opened'}); say({'status': 'found'}); time.sleep(60)\n";
  const broken = fencedWork(async (tx) => {
    await aborted(tx.signal);
    await assert.rejects(tx.read(), kind("lock-lost"));
  });
  await assert.rejects(f.using({ command: f.fake(body) })("main", broken.work), kind("lock-lost"));
  broken.verify();
  assert.equal(alive(fakePid(f)), false);
});

const brokenBeforeOpen: Record<string, readonly [string, ...string[]] | string> = {
  "cannot be started": [path.join(WORK, "no-such-python")],
  "exits before replying": "hear()\n",
  "answers open with error": "hear(); say({'status': 'error'})\n",
  "answers open with an unknown status and lingers": "hear(); say({'status': 'found'}); time.sleep(60)\n",
  "answers open with a line that is not JSON": "hear(); sys.stdout.write('Traceback\\n'); sys.stdout.flush(); time.sleep(60)\n",
};
for (const [name, helper] of Object.entries(brokenBeforeOpen)) {
  test(`a helper that ${name} is store-unavailable and the work never runs`, async (t) => {
    const f = fixture(t);
    let ran = false;
    const command = typeof helper === "string" ? f.fake(helper) : helper;
    await assert.rejects(
      f.using({ command })("main", async () => {
        ran = true;
      }),
      kind("store-unavailable"),
    );
    assert.equal(ran, false);
    if (typeof helper === "string") assert.equal(alive(fakePid(f)), false);
  });
}

test("an invalid profile name is refused before any lock or store call", async (t) => {
  const f = fixture(t);
  for (const profile of ["", "Main", "../main", "a".repeat(33), "a".repeat(40_000)]) {
    await assert.rejects(
      f.store(profile, async () => assert.fail("the work must not run")),
      kind("store-unavailable"),
    );
  }
  assert.equal(fs.existsSync(f.runtime.lockRoot), false);
  assert.deepEqual(f.calls(), []);
});

// Left alone, the stand-in helpers of the next two tests outlive the 60 s test
// timeout, so a test passes only because the store killed its helper. They
// still end by themselves after 90 s, so a failing run ends too.
test("a helper that has not answered open at the request deadline is a timeout and is killed; the work never runs", { timeout: 60_000 }, async (t) => {
  const f = fixture(t);
  const advance = ownClock(t);
  const silent = f.using({ command: f.fake("time.sleep(90)\n") });
  const outcome = assert.rejects(
    silent("main", async () => assert.fail("the work must not run")),
    kind("timeout"),
  );
  await until(() => fakeStarted(f), "the helper to start");
  const helper = fakePid(f);
  assert.equal(alive(helper), true);
  advance(f.runtime.requestMs);
  await outcome;
  assert.equal(alive(helper), false);
});

test("a helper that ignores close is killed when the close grace period ends", { timeout: 60_000 }, async (t) => {
  const f = fixture(t);
  const advance = ownClock(t);
  const closing = path.join(f.directory, "closing");
  const body = `hear(); say({'status': 'opened'}); open(${JSON.stringify(closing)}, 'w').write(hear()); time.sleep(90)\n`;
  const outcome = f.using({ command: f.fake(body) })("main", async () => "done");
  await until(() => fs.existsSync(closing) && fs.readFileSync(closing, "utf8") !== "", "close to reach the helper");
  assert.equal(fs.readFileSync(closing, "utf8"), '{"op":"close"}\n');
  const helper = fakePid(f);
  assert.equal(alive(helper), true);
  advance(f.runtime.closeMs);
  assert.equal(await outcome, "done");
  assert.equal(alive(helper), false);
});

test("the helper sees only HOME, a neutral working directory and no inherited secrets or descriptors", async (t) => {
  const f = fixture(t);
  const report = path.join(f.directory, "environment.json");
  const body =
    `json.dump({'env': dict(os.environ), 'cwd': os.getcwd(), 'argv': sys.argv, 'group': os.getpgid(0) == os.getpid(), ` +
    `'session': os.getsid(0) == os.getpid(), 'fds': sorted(int(n) for n in os.listdir('/dev/fd'))}, open(${JSON.stringify(report)}, 'w'))\n` +
    "hear(); say({'status': 'opened'}); hear()\n";
  process.env.EXPEDIA_STORE_TEST_SECRET = TOKEN;
  t.after(() => delete process.env.EXPEDIA_STORE_TEST_SECRET);
  await f.using({ command: f.fake(body) })("main", async () => {});
  const seen = JSON.parse(fs.readFileSync(report, "utf8"));
  // The started process adds these two itself: the interpreter's locale
  // coercion when no locale variable was passed, and macOS CoreFoundation.
  const { LC_CTYPE, __CF_USER_TEXT_ENCODING, ...passed } = seen.env;
  assert.equal(LC_CTYPE, "C.UTF-8");
  assert.deepEqual(passed, { HOME: f.directory });
  assert.equal(seen.cwd, "/");
  assert.deepEqual(seen.argv, ["-c"]);
  assert.equal(seen.group, true);
  assert.equal(seen.session, true);
  // stdin, stdout, stderr and the descriptor of the listing itself.
  assert.deepEqual(seen.fds.slice(0, 3), [0, 1, 2]);
  assert.ok(seen.fds.length <= 4, `unexpected descriptors ${seen.fds}`);
  assert.equal(JSON.stringify(seen).includes(TOKEN), false);
});
