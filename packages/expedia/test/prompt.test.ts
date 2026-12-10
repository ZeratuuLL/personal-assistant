import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { after, before, describe, it } from "node:test";
import { inspect } from "node:util";

import { ExpediaPromptError, runDialog, type DialogLauncher, type PromptFailureKind } from "../src/prompt.js";

// Stub children stand in for /usr/bin/osascript; no real dialog is ever opened.
const WORK_ROOT = new URL(`../../../.dev/test-work/expedia-prompt/${randomUUID()}/`, import.meta.url);
const STUB = new URL("stub-dialog.mjs", WORK_ROOT);

const STUB_SOURCE = `
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
const [behavior, dir, ...args] = process.argv.slice(2);
const record = (extra) => {
  writeFileSync(dir + "/record.tmp", JSON.stringify({ args, env: process.env, script, pid: process.pid, ...extra }));
  renameSync(dir + "/record.tmp", dir + "/record.json");
};
const hang = () => setInterval(() => {}, 1000);
let script = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => { script += chunk; });
process.stdin.on("end", () => {
  if (behavior === "reply") {
    record({});
    process.stdout.write(readFileSync(dir + "/reply"));
  } else if (behavior === "fail") {
    record({});
    process.stderr.write("execution error: STDERR_SENTINEL (-1700)\\n");
    process.stdout.write("answer:STDOUT_SENTINEL\\n");
    process.exitCode = 1;
  } else if (behavior === "hang") {
    const grandchild = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
    record({ grandchildPid: grandchild.pid });
    hang();
  } else if (behavior === "answer-then-hang") {
    process.stdout.write("answer:LATE_SENTINEL\\n", () => { record({}); hang(); });
  } else if (behavior === "flood") {
    record({});
    process.stdout.write("x".repeat(64 * 1024));
    hang();
  }
});
`;

before(() => {
  mkdirSync(WORK_ROOT, { recursive: true });
  writeFileSync(STUB, STUB_SOURCE);
});
after(() => rmSync(WORK_ROOT, { recursive: true, force: true }));

interface Case {
  dir: URL;
  launcher: DialogLauncher;
  record: () => Record<string, unknown>;
  recorded: () => boolean;
}

function stubCase(behavior: string, reply?: string): Case {
  const dir = new URL(`${randomUUID()}/`, WORK_ROOT);
  mkdirSync(dir);
  if (reply !== undefined) writeFileSync(new URL("reply", dir), reply);
  const recordUrl = new URL("record.json", dir);
  return {
    dir,
    launcher: { command: process.execPath, prefixArgs: [STUB.pathname, behavior, dir.pathname.replace(/\/$/, "")] },
    record: () => JSON.parse(readFileSync(recordUrl, "utf8")),
    recorded: () => existsSync(recordUrl),
  };
}

const later = (ms: number) => Date.now() + ms;
const options = (overrides: Partial<{ profile: string; signal: AbortSignal; deadlineMs: number }> = {}) => ({
  profile: "travel-1",
  signal: new AbortController().signal,
  deadlineMs: later(30_000),
  ...overrides,
});

async function waitFor(condition: () => boolean, limitMs = 5000): Promise<void> {
  const end = Date.now() + limitMs;
  while (!condition()) {
    if (Date.now() > end) throw new Error("condition not reached");
    await new Promise((r) => setTimeout(r, 10));
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    assert.equal((error as NodeJS.ErrnoException).code, "ESRCH");
    return false;
  }
}

async function rejectsWith(promise: Promise<unknown>, kind: PromptFailureKind, ...secrets: string[]) {
  const error = await promise.then(
    (value) => assert.fail(`resolved instead of rejecting with ${kind}`),
    (e: unknown) => e,
  );
  assert.ok(error instanceof ExpediaPromptError, inspect(error));
  assert.equal(error.kind, kind);
  const text = inspect(error) + JSON.stringify(error) + error.message;
  for (const secret of secrets) assert.ok(!text.includes(secret), `error exposes ${secret}`);
  return error;
}

describe("dialog transport", () => {
  it("passes the script on stdin, fixed arguments and environment, and returns the trimmed stdout answer", async () => {
    const stub = stubCase("reply", "answer:  123456 \n");
    const answer = await runDialog("code", options(), stub.launcher);
    assert.equal(answer, "123456");
    const record = stub.record();
    assert.deepEqual(record.args, ["-", "travel-1"]);
    const env = record.env as Record<string, string>;
    assert.equal(env.PATH, "/usr/bin:/bin");
    assert.equal(env.LANG, "en_US.UTF-8");
    for (const key of Object.keys(process.env)) {
      if (key !== "PATH" && key !== "LANG" && key !== "__CF_USER_TEXT_ENCODING") assert.ok(!(key in env), key);
    }
    const sent = JSON.stringify(record.args) + JSON.stringify(env);
    assert.ok(!sent.includes("123456"));
    const script = record.script as string;
    assert.match(script, /display dialog/);
    assert.match(script, /verification code/);
    assert.match(script, /item 1 of argv/);
    assert.doesNotMatch(script, /System Events|tell application|do shell script/i);
    assert.doesNotMatch(script, /travel-1/);
  });

  it("asks for the email with its own text and accepts an address", async () => {
    const stub = stubCase("reply", "answer:owner@example.test\n");
    assert.equal(await runDialog("email", options({ profile: "p_2" }), stub.launcher), "owner@example.test");
    assert.deepEqual(stub.record().args, ["-", "p_2"]);
    assert.match(stub.record().script as string, /email address/);
  });

  it("passes a dotted profile name as the one argument, never in the script", async () => {
    const stub = stubCase("reply", "answer:123456\n");
    assert.equal(await runDialog("code", options({ profile: "lifeng.wei" }), stub.launcher), "123456");
    assert.deepEqual(stub.record().args, ["-", "lifeng.wei"]);
    assert.doesNotMatch(stub.record().script as string, /lifeng/);
  });

  it("bounds the dialog's own give-up time by the remaining shared window", async () => {
    const stub = stubCase("reply", "answer:1\n");
    await runDialog("code", options({ deadlineMs: later(4_500) }), stub.launcher);
    const seconds = Number(/giving up after (\d+)/.exec(stub.record().script as string)?.[1]);
    assert.ok(seconds >= 1 && seconds <= 5, String(seconds));
  });
});

describe("dialog outcomes", () => {
  it("maps the Cancel button to cancelled", async () => {
    await rejectsWith(runDialog("code", options(), stubCase("reply", "cancelled\n").launcher), "cancelled");
  });

  it("maps the dialog giving up to login-timeout", async () => {
    await rejectsWith(runDialog("code", options(), stubCase("reply", "timeout\n").launcher), "login-timeout");
  });

  for (const [name, reply] of [
    ["empty", "answer:   \n"],
    ["too long", `answer:${"9".repeat(33)}\n`],
    ["control characters", "answer:12\u000734\n"],
  ] as const) {
    it(`rejects a ${name} code as invalid-answer without echoing it`, async () => {
      const entered = reply.slice("answer:".length, -1).trim();
      const secrets = entered ? [entered] : [];
      await rejectsWith(runDialog("code", options(), stubCase("reply", reply).launcher), "invalid-answer", ...secrets);
    });
  }

  it("allows a longer email than a code but still bounds it", async () => {
    const email = `${"a".repeat(64)}@${"b".repeat(60)}.test`;
    assert.equal(await runDialog("email", options(), stubCase("reply", `answer:${email}\n`).launcher), email);
    await rejectsWith(
      runDialog("email", options(), stubCase("reply", `answer:${"a".repeat(250)}@b.test\n`).launcher),
      "invalid-answer",
    );
  });

  for (const [name, reply] of [
    ["unprefixed output", "123456\n"],
    ["invalid UTF-8", Buffer.from([0x61, 0x6e, 0x73, 0x77, 0x65, 0x72, 0x3a, 0xff, 0x0a]).toString("latin1")],
  ] as const) {
    it(`reports ${name} as failed`, async () => {
      const stub = stubCase("reply");
      writeFileSync(new URL("reply", stub.dir), Buffer.from(reply, "latin1"));
      await rejectsWith(runDialog("code", options(), stub.launcher), "failed", "123456");
    });
  }

  it("reports an abnormal exit as failed without stdout or stderr content", async () => {
    await rejectsWith(
      runDialog("code", options(), stubCase("fail").launcher),
      "failed",
      "STDERR_SENTINEL",
      "STDOUT_SENTINEL",
    );
  });

  it("reports a launch failure as failed", async () => {
    const missing = new URL("missing-osascript", WORK_ROOT).pathname;
    await rejectsWith(runDialog("code", options(), { command: missing, prefixArgs: [] }), "failed");
  });

  it("stops and reaps a child whose output exceeds the bound", async () => {
    const stub = stubCase("flood");
    // Without the bound the child would hang until this deadline instead.
    await rejectsWith(runDialog("code", options({ deadlineMs: later(3000) }), stub.launcher), "failed", "xxxx");
    assert.equal(alive(stub.record().pid as number), false);
  });
});

describe("no dialog without a valid live request", () => {
  for (const [name, overrides, kind] of [
    ["an invalid profile", { profile: "../Owner" }, "invalid-input"],
    ["an uppercase profile", { profile: "Travel" }, "invalid-input"],
    ["a profile with a doubled dot", { profile: "lifeng..wei" }, "invalid-input"],
    ["a profile ending in a dot", { profile: "lifeng." }, "invalid-input"],
    ["a profile ending in a newline", { profile: "lifeng.wei\n" }, "invalid-input"],
    ["a non-finite deadline", { deadlineMs: Number.NaN }, "invalid-input"],
    ["an already-aborted signal", { signal: AbortSignal.abort() }, "aborted"],
    ["an expired shared deadline", { deadlineMs: Date.now() - 1 }, "login-timeout"],
  ] as const) {
    it(`rejects ${name} before starting a child`, async () => {
      const stub = stubCase("reply", "answer:1\n");
      let launches = 0;
      const launcher = {
        get command() {
          launches += 1;
          return stub.launcher.command;
        },
        prefixArgs: stub.launcher.prefixArgs,
      };
      await rejectsWith(runDialog("code", options(overrides), launcher), kind);
      assert.equal(launches, 0);
      await new Promise((r) => setTimeout(r, 200));
      assert.equal(stub.recorded(), false);
    });
  }
});

describe("cancellation and deadline", () => {
  it("kills and reaps the dialog process group before rejecting on abort", async () => {
    const stub = stubCase("hang");
    const controller = new AbortController();
    const pending = runDialog("code", options({ signal: controller.signal }), stub.launcher);
    await waitFor(stub.recorded);
    const { pid, grandchildPid } = stub.record() as { pid: number; grandchildPid: number };
    assert.ok(alive(pid) && alive(grandchildPid));
    controller.abort();
    await rejectsWith(pending, "aborted");
    assert.equal(alive(pid), false, "dialog process still present at rejection");
    // The orphaned grandchild is reaped by the system, not by this process.
    await waitFor(() => !alive(grandchildPid), 2000);
  });

  it("kills and reaps the dialog at the absolute deadline", async () => {
    const stub = stubCase("hang");
    const started = Date.now();
    const deadlineMs = started + 400;
    const pending = runDialog("code", options({ deadlineMs }), stub.launcher);
    await waitFor(stub.recorded);
    const { pid, grandchildPid } = stub.record() as { pid: number; grandchildPid: number };
    await rejectsWith(pending, "login-timeout");
    assert.ok(Date.now() >= deadlineMs, "timed out before the deadline");
    assert.equal(alive(pid), false);
    await waitFor(() => !alive(grandchildPid), 2000);
  });

  it("a retry within the same window gets only the remaining time", async () => {
    const deadlineMs = later(300);
    await rejectsWith(runDialog("code", options({ deadlineMs }), stubCase("hang").launcher), "login-timeout");
    const retry = stubCase("reply", "answer:1\n");
    await rejectsWith(runDialog("code", options({ deadlineMs }), retry.launcher), "login-timeout");
    assert.equal(retry.recorded(), false);
  });

  it("discards an answer already written when the request aborts before the dialog exits", async () => {
    const stub = stubCase("answer-then-hang");
    const controller = new AbortController();
    const pending = runDialog("code", options({ signal: controller.signal }), stub.launcher);
    await waitFor(stub.recorded);
    await new Promise((r) => setTimeout(r, 100));
    controller.abort();
    await rejectsWith(pending, "aborted", "LATE_SENTINEL");
    assert.equal(alive(stub.record().pid as number), false);
  });
});
