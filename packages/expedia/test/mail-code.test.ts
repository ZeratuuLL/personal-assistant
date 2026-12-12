import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { inspect } from "node:util";

import { projectRoot } from "../../flight-harness/src/config.js";
import { MailCodeError, mailCodeFor, type MailCode, type MailCodeErrorKind, type MailCodeOptions, type MailRuntime } from "../src/mail-code.js";

// Implementation checks only. Every helper here is a stand-in program started
// from the checkout's ignored .dev/; nothing reads mail, Google or the OS
// Keychain, and no system temporary directory is used. A synthetic reply says
// nothing about the real mailbox or the real email.

const PYTHON = path.join(projectRoot, ".venv", "bin", "python");
const WORK = path.join(projectRoot, ".dev", "expedia-mail-code-tests");
const CONTACT = "person@example.test";
const CODE = "480215";
const SENDER = "expedia@eg.expedia.com";
const FAILURES = ["no-mailbox", "ambiguous-mailbox", "mailbox-mismatch", "login-required", "unavailable", "cancelled"];

const candidate = (overrides: object = {}) => ({
  recipient_matches: true,
  sender: SENDER,
  mime_types: ["multipart/alternative", "text/plain", "text/html"],
  subject_length: 31,
  subject_digit_runs: [],
  body_digit_runs: [6, 4],
  ...overrides,
});
const described = (candidates: object[], overrides: object = {}) => ({
  status: "described",
  candidate_count: candidates.length,
  has_more: false,
  candidates,
  ...overrides,
});

let sequence = 0;

interface Fixture {
  directory: string;
  /** Limits generous enough that only the behaviour under test ends a run. */
  runtime(body: string, limits?: Partial<MailRuntime>): MailRuntime;
  /** The wrapper over a stand-in helper: a Python program speaking (or breaking) the protocol. */
  mail(body: string, limits?: Partial<MailRuntime>): MailCode;
  /** What the stand-in recorded under `name`, one entry per line. */
  noted(name: string): string[];
  /** The exact bytes the answering stand-in writes as its output. */
  reply(text: string): void;
  /** The last request frame the stand-in read, parsed. */
  frame(): unknown;
}

function fixture(t: TestContext): Fixture {
  const directory = path.join(WORK, `node-${process.pid}-${++sequence}`);
  fs.mkdirSync(directory, { recursive: true });
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const noted = (name: string) => {
    const file = path.join(directory, name);
    return fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean) : [];
  };
  const runtime = (body: string, limits: Partial<MailRuntime> = {}): MailRuntime => ({
    command: [
      PYTHON,
      "-I",
      "-B",
      "-X",
      "utf8",
      "-c",
      "import json, os, select, signal, sys, time\n" +
        `D = ${JSON.stringify(directory)}\n` +
        "def note(name, text='x'):\n" +
        "    with open(os.path.join(D, name), 'a') as f: f.write(text + '\\n')\n" +
        "def say(value): sys.stdout.write(json.dumps(value) + '\\n'); sys.stdout.flush()\n" +
        "def hear(): return sys.stdin.readline()\n" +
        "note('pid', str(os.getpid()))\n" +
        body,
    ],
    home: directory,
    budgetMs: 20_000,
    cooperativeMs: 20_000,
    terminateMs: 20_000,
    ...limits,
  });
  return {
    directory,
    runtime,
    mail: (body, limits) => mailCodeFor(runtime(body, limits)),
    noted,
    reply: (text) => fs.writeFileSync(path.join(directory, "reply"), text),
    frame: () => {
      const raw = JSON.parse(noted("frame").at(-1) ?? "null") as string;
      // One line and nothing after it.
      assert.equal(raw.indexOf("\n"), raw.length - 1);
      assert.ok(Buffer.byteLength(raw) <= 4096);
      return JSON.parse(raw);
    },
  };
}

/** Records the request, then writes the prepared reply bytes and exits. */
const ANSWER =
  "note('frame', json.dumps(hear()))\n" +
  "sys.stdout.buffer.write(open(os.path.join(D, 'reply'), 'rb').read())\n" +
  "sys.stdout.buffer.flush()\n";
/** Never answers; ends itself when its input ends. */
const WAIT_FOR_END = "hear()\nnote('ready')\nhear()\nnote('ended')\n";
/** Stays after its input ends, and records each SIGTERM. */
const stays = (onTerm: string) =>
  `def on_term(*_):\n    note('term')\n    ${onTerm}\n` +
  "signal.signal(signal.SIGTERM, on_term)\n" +
  "hear()\nnote('ready')\n" +
  "while True: time.sleep(1)\n";

/** Reads the request and writes one complete, valid reply; what follows decides whether it counts. */
const SAY_FOUND = `hear()\nsay({'status': 'found', 'code': '${CODE}'})\n`;
/**
 * Replies and exits with status 0 at once, while a child of its own keeps the
 * output pipe open for `seconds`, runs `last`, and ends.
 */
const holdsOutput = (seconds: number, last = "pass") =>
  SAY_FOUND +
  "holder = os.fork()\n" +
  "if holder == 0:\n" +
  `    time.sleep(${seconds})\n` +
  `    ${last}\n` +
  "    os._exit(0)\n" +
  "note('holder', str(holder))\n";

const soon = (signal: AbortSignal = new AbortController().signal): MailCodeOptions => ({ signal, deadline: Date.now() + 60_000 });

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const helperPid = (f: Fixture) => Number(f.noted("pid").at(-1));

/** Ends the stand-in's own child now; left alone it ends by itself a few seconds later. */
function endHolders(f: Fixture): void {
  for (const pid of f.noted("holder")) {
    try {
      process.kill(Number(pid), "SIGKILL");
    } catch {
      // Already gone.
    }
  }
}

const failed = (expected: MailCodeErrorKind) => (error: unknown) => {
  assert.ok(error instanceof MailCodeError, `expected a MailCodeError, got ${inspect(error)}`);
  assert.equal(error.kind, expected);
  for (const text of [error.message, String(error.stack), inspect(error), JSON.stringify(error)]) {
    for (const value of [CONTACT, CODE]) assert.equal(text.includes(value), false);
  }
  assert.equal(error.cause, undefined);
  return true;
};

/** Wait for something that is already under way; the bound only ends a broken run. */
async function until(condition: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (!condition()) {
    assert.ok(Date.now() < deadline, `timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

test("the contact reaches the helper only as one line on its input", async (t) => {
  const f = fixture(t);
  process.env.MAIL_CODE_TEST_MARKER = "parent-only";
  t.after(() => {
    delete process.env.MAIL_CODE_TEST_MARKER;
  });
  f.reply('{"status":"bound"}\n');
  const mail = f.mail("note('seen', json.dumps({'argv': sys.argv, 'home': os.environ.get('HOME'), 'names': sorted(os.environ)}))\n" + ANSWER);

  assert.deepEqual(await mail.proveMailbox(CONTACT, soon()), { status: "bound" });

  assert.deepEqual(f.frame(), { op: "prove", contact: CONTACT, budget_ms: 20_000 });
  const seen = f.noted("seen").at(-1) ?? "";
  assert.equal(seen.includes(CONTACT), false);
  const { argv, home, names } = JSON.parse(seen) as { argv: string[]; home: string; names: string[] };
  // Nothing was appended to the fixed command, and the parent's environment was not inherited.
  assert.deepEqual(argv, ["-c"]);
  assert.equal(home, f.directory);
  assert.equal(names.includes("MAIL_CODE_TEST_MARKER"), false);
  assert.equal(names.includes("PATH"), false);
  assert.equal(alive(helperPid(f)), false);
});

test("the helper's input stays open until it has replied and exited", async (t) => {
  const f = fixture(t);
  const mail = f.mail(
    "hear()\nsay({'status': 'bound'})\n" + "note('input', 'ended' if select.select([sys.stdin], [], [], 0.5)[0] else 'open')\n",
  );

  assert.deepEqual(await mail.proveMailbox(CONTACT, soon()), { status: "bound" });

  assert.deepEqual(f.noted("input"), ["open"]);
});

test("describe and find send their own fields and return the validated reply", async (t) => {
  const f = fixture(t);
  const mail = f.mail(ANSWER);

  const description = described([candidate(), candidate({ recipient_matches: false, sender: "other", mime_types: [], body_digit_runs: [] })]);
  f.reply(JSON.stringify(description) + "\n");
  assert.deepEqual(await mail.describeCodeMail(CONTACT, { startMs: 1_000, endMs: 2_000 }, soon()), description);
  assert.deepEqual(f.frame(), { op: "describe", contact: CONTACT, budget_ms: 20_000, window_start_ms: 1_000, window_end_ms: 2_000 });

  f.reply(JSON.stringify({ status: "found", code: CODE }) + "\n");
  assert.deepEqual(await mail.findCode(CONTACT, 3_000, soon()), { status: "found", code: CODE });
  assert.deepEqual(f.frame(), { op: "find", contact: CONTACT, budget_ms: 20_000, not_before_ms: 3_000 });
});

test("the helper's budget is the time left when that is less than a full run", async (t) => {
  const f = fixture(t);
  f.reply('{"status":"bound"}\n');
  const mail = f.mail(ANSWER);

  await mail.proveMailbox(CONTACT, { signal: new AbortController().signal, deadline: Date.now() + 5_000 });

  const { budget_ms: budget } = f.frame() as { budget_ms: number };
  assert.ok(Number.isSafeInteger(budget) && budget > 0 && budget <= 5_000, `budget was ${budget}`);
});

test("a request that cannot be sent starts no helper", async (t) => {
  const f = fixture(t);
  const mail = f.mail(ANSWER);
  const gone = new AbortController();
  gone.abort();
  const past: MailCodeOptions = { signal: new AbortController().signal, deadline: Date.now() - 1 };

  await assert.rejects(mail.proveMailbox("", soon()), failed("invalid-request"));
  await assert.rejects(mail.proveMailbox(`${"a".repeat(5_000)}@example.test`, soon()), failed("invalid-request"));
  await assert.rejects(mail.describeCodeMail(CONTACT, { startMs: 2_000, endMs: 1_000 }, soon()), failed("invalid-request"));
  await assert.rejects(mail.describeCodeMail(CONTACT, { startMs: -1, endMs: 1_000 }, soon()), failed("invalid-request"));
  await assert.rejects(mail.findCode(CONTACT, 1.5, soon()), failed("invalid-request"));
  await assert.rejects(
    mail.findCode(CONTACT, 1_000, { signal: new AbortController().signal, deadline: Number.NaN }),
    failed("invalid-request"),
  );
  await assert.rejects(mail.findCode(CONTACT, 1_000, past), failed("timeout"));
  await assert.rejects(mail.findCode(CONTACT, 1_000, soon(gone.signal)), failed("cancelled"));

  assert.deepEqual(f.noted("pid"), []);
});

test("each operation returns exactly the statuses the helper may give it", async (t) => {
  const f = fixture(t);
  const mail = f.mail(ANSWER);
  const answers = async (ask: () => Promise<unknown>, reply: object) => {
    f.reply(JSON.stringify(reply) + "\n");
    assert.deepEqual(await ask(), reply);
  };

  for (const status of ["bound", ...FAILURES]) await answers(() => mail.proveMailbox(CONTACT, soon()), { status });
  const describe = () => mail.describeCodeMail(CONTACT, { startMs: 1_000, endMs: 2_000 }, soon());
  // More candidates may exist than the five a reply lists.
  await answers(describe, described([candidate()], { candidate_count: 9, has_more: true }));
  await answers(describe, described([]));
  await answers(describe, { status: "mailbox-mismatch" });
  for (const status of ["not-yet", "ambiguous-message", "unreadable", "login-required"]) {
    await answers(() => mail.findCode(CONTACT, 1_000, soon()), { status });
  }
});

test("a reply outside the closed shapes is a failure and is never passed on", async (t) => {
  const f = fixture(t);
  const mail = f.mail(ANSWER);
  const line = (value: unknown) => JSON.stringify(value) + "\n";
  const refuses = async (what: string, ask: () => Promise<unknown>, output: string) => {
    f.reply(output);
    await assert.rejects(ask(), failed("helper-failed"), what);
  };
  const prove = () => mail.proveMailbox(CONTACT, soon());
  const describe = () => mail.describeCodeMail(CONTACT, { startMs: 1_000, endMs: 2_000 }, soon());
  const find = () => mail.findCode(CONTACT, 1_000, soon());

  await refuses("an extra field", prove, line({ status: "bound", contact: CONTACT }));
  await refuses("another operation's success", prove, line({ status: "found", code: CODE }));
  await refuses("another operation's status", prove, line({ status: "not-yet" }));
  await refuses("an unknown status with free text", prove, line({ status: "error", detail: `no mailbox for ${CONTACT}` }));
  await refuses("a bare string", prove, line("bound"));
  await refuses("an array", prove, line([{ status: "bound" }]));
  await refuses("text that is not JSON", prove, `Traceback: ${CONTACT}\n`);
  await refuses("two lines", prove, line({ status: "bound" }) + line({ status: "bound" }));
  await refuses("a line without its newline", prove, '{"status":"bound"}');
  await refuses("no output", prove, "");
  await refuses("an empty line", prove, "\n");
  await refuses("a line over 1 KiB", prove, `{"status":"bound"${" ".repeat(1_100)}}\n`);

  // Small enough to stay under the size limit, so only the count refuses them.
  const small = () => candidate({ sender: "other", mime_types: [], body_digit_runs: [] });
  f.reply(line(described(Array.from({ length: 5 }, small))));
  assert.equal((await describe()).status, "described");
  await refuses("six candidates", describe, line(described(Array.from({ length: 6 }, small))));
  await refuses("more candidates than counted", describe, line(described([candidate()], { candidate_count: 0 })));
  await refuses("a sender address other than the provider's", describe, line(described([candidate({ sender: "someone@example.test" })])));
  await refuses("digits where a run length belongs", describe, line(described([candidate({ body_digit_runs: [Number(CODE)] })])));
  await refuses("an empty digit run", describe, line(described([candidate({ subject_digit_runs: [0] })])));
  await refuses("subject text", describe, line(described([candidate({ subject: `Your code is ${CODE}` })])));
  await refuses("a content type with parameters", describe, line(described([candidate({ mime_types: ["text/plain; charset=utf-8"] })])));
  await refuses("a count that is not a number", describe, line(described([candidate()], { candidate_count: "1" })));
  await refuses("a missing field", describe, line({ status: "described" }));
  await refuses("a find status", describe, line({ status: "not-yet" }));

  await refuses("a five-digit code", find, line({ status: "found", code: CODE.slice(1) }));
  await refuses("a seven-digit code", find, line({ status: "found", code: `${CODE}7` }));
  await refuses("a code with other characters", find, line({ status: "found", code: ` ${CODE.slice(1)}` }));
  await refuses("a numeric code", find, line({ status: "found", code: Number(CODE) }));
  await refuses("a code with message text", find, line({ status: "found", code: CODE, subject: "Your code" }));
  await refuses("found without a code", find, line({ status: "found" }));
  await refuses("a prove status", find, line({ status: "bound" }));
});

test("a helper that cannot be started is a failure", async (t) => {
  const f = fixture(t);
  const mail = mailCodeFor({ ...f.runtime(ANSWER), command: [path.join(f.directory, "no-such-interpreter")] });

  await assert.rejects(mail.proveMailbox(CONTACT, soon()), failed("helper-failed"));
});

test("the budget ends a helper that does not answer, by closing its input", async (t) => {
  const f = fixture(t);
  const mail = f.mail(`signal.signal(signal.SIGTERM, lambda *_: note('term'))\n${WAIT_FOR_END}`, { budgetMs: 400 });

  await assert.rejects(mail.findCode(CONTACT, 1_000, soon()), failed("timeout"));

  assert.deepEqual(f.noted("ended"), ["x"]);
  assert.deepEqual(f.noted("term"), []);
  assert.equal(alive(helperPid(f)), false);
});

test("a reply from a helper that then does not exit is not used", async (t) => {
  const f = fixture(t);
  const mail = f.mail(`hear()\nsay({'status': 'found', 'code': '${CODE}'})\nhear()\nnote('ended')\n`, { budgetMs: 400 });

  await assert.rejects(mail.findCode(CONTACT, 1_000, soon()), failed("timeout"));

  assert.deepEqual(f.noted("ended"), ["x"]);
  assert.equal(alive(helperPid(f)), false);
});

test("an abort closes the helper's input, waits for it to end and uses no late answer", async (t) => {
  const f = fixture(t);
  const mail = f.mail(
    `signal.signal(signal.SIGTERM, lambda *_: note('term'))\n${WAIT_FOR_END}say({'status': 'found', 'code': '${CODE}'})\n`,
  );
  const controller = new AbortController();

  const pending = mail.findCode(CONTACT, 1_000, soon(controller.signal));
  await until(() => f.noted("ready").length > 0, "the helper to read its request");
  assert.equal(alive(helperPid(f)), true);
  controller.abort();

  await assert.rejects(pending, failed("cancelled"));
  assert.deepEqual(f.noted("ended"), ["x"]);
  assert.deepEqual(f.noted("term"), []);
  assert.equal(alive(helperPid(f)), false);
});

test("a helper that must be told to terminate is a terminal failure, not a cancellation", async (t) => {
  const f = fixture(t);
  const mail = f.mail(stays("os._exit(0)"), { cooperativeMs: 300 });
  const controller = new AbortController();

  const pending = mail.findCode(CONTACT, 1_000, soon(controller.signal));
  await until(() => f.noted("ready").length > 0, "the helper to read its request");
  controller.abort();

  await assert.rejects(pending, failed("cleanup-unconfirmed"));
  assert.deepEqual(f.noted("term"), ["x"]);
  assert.equal(alive(helperPid(f)), false);
});

test("a helper that ignores termination is signalled once, then killed and reaped", async (t) => {
  const f = fixture(t);
  const mail = f.mail(stays("pass"), { cooperativeMs: 300, terminateMs: 1_000 });
  const controller = new AbortController();

  const pending = mail.proveMailbox(CONTACT, soon(controller.signal));
  await until(() => f.noted("ready").length > 0, "the helper to read its request");
  controller.abort();

  await assert.rejects(pending, failed("cleanup-unconfirmed"));
  assert.deepEqual(f.noted("term"), ["x"]);
  assert.equal(alive(helperPid(f)), false);
});

test("a budget that ends in a forced stop is the terminal failure, not a timeout", async (t) => {
  const f = fixture(t);
  const mail = f.mail(stays("os._exit(0)"), { budgetMs: 400, cooperativeMs: 300 });

  await assert.rejects(mail.findCode(CONTACT, 1_000, soon()), failed("cleanup-unconfirmed"));
});

// A complete, valid reply is on the output in each of these. Only how the
// helper and its output then end decides whether it is used.

test("a reply from a helper that then exits with a failing status is not used", async (t) => {
  const f = fixture(t);
  const mail = f.mail(`${SAY_FOUND}sys.exit(7)\n`);

  await assert.rejects(mail.findCode(CONTACT, 1_000, soon()), failed("cleanup-unconfirmed"));

  assert.equal(alive(helperPid(f)), false);
});

test("a reply from a helper that then dies of a signal is not used", async (t) => {
  const f = fixture(t);
  // The stand-in signals itself; the wrapper has stopped nothing.
  const mail = f.mail(`${SAY_FOUND}os.kill(os.getpid(), signal.SIGTERM)\n`);

  await assert.rejects(mail.findCode(CONTACT, 1_000, soon()), failed("cleanup-unconfirmed"));

  assert.equal(alive(helperPid(f)), false);
});

test("a reply is not used while the helper's output is still held open at the end of the budget", async (t) => {
  const f = fixture(t);
  // The helper itself exits with status 0 straight after replying.
  const mail = f.mail(holdsOutput(5), { budgetMs: 400 });

  try {
    await assert.rejects(mail.findCode(CONTACT, 1_000, soon()), failed("cleanup-unconfirmed"));
    assert.equal(alive(helperPid(f)), false);
  } finally {
    endHolders(f);
  }
});

test("nothing may follow the reply line, however late it is written", async (t) => {
  const f = fixture(t);
  const late = f.mail(`${SAY_FOUND}time.sleep(0.3)\nsys.stdout.write('x')\nsys.stdout.flush()\n`);
  // A second frame on the same pipe, well after the helper has exited with status 0.
  const afterExit = f.mail(holdsOutput(1.3, "os.write(1, b'{\"status\":\"not-yet\"}\\n')"));

  try {
    await assert.rejects(late.findCode(CONTACT, 1_000, soon()), failed("helper-failed"));
    await assert.rejects(afterExit.findCode(CONTACT, 1_000, soon()), failed("helper-failed"));
  } finally {
    endHolders(f);
  }
});

test("a stop that the helper answers with a failing exit is the terminal failure, not a timeout", async (t) => {
  const f = fixture(t);
  // Ends by itself when its input closes, so it is never signalled.
  const mail = f.mail(`signal.signal(signal.SIGTERM, lambda *_: note('term'))\n${WAIT_FOR_END}sys.exit(3)\n`, { budgetMs: 400 });

  await assert.rejects(mail.findCode(CONTACT, 1_000, soon()), failed("cleanup-unconfirmed"));

  assert.deepEqual(f.noted("ended"), ["x"]);
  assert.deepEqual(f.noted("term"), []);
  assert.equal(alive(helperPid(f)), false);
});
