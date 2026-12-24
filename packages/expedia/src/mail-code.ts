import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";

import { projectRoot } from "../../flight-harness/src/config.js";

// The Expedia verification email, reached only through one private helper
// process per request (packages/google_workspace/_expedia_code.py). The helper
// owns every Google and Keychain call; this module only frames one request,
// bounds the run, validates the single reply and makes sure the helper is gone
// before the call settles.
//
// Protocol: one newline-terminated JSON request on the helper's input, one
// newline-terminated JSON reply on its output, then the helper exits with
// status 0 and its output ends. The input pipe stays open until then: end of
// input after the request is the cancellation.

/** Largest request frame, including its newline. */
const MAX_REQUEST = 4 * 1024;
/** Largest reply line, including its newline. */
const MAX_REPLY = 1024;
/** Once a stopped helper is gone, how long its output is given to end before the pipe counts as still held. */
const DRAIN_MS = 1_000;

const MAX_CANDIDATES = 5;
const MAX_MIME_TYPES = 16;
const MAX_SUBJECT_LENGTH = 998;
const MAX_DIGIT_RUNS = 256;
/** A digit run is reported by its length; a value this large is not a length. */
const MAX_DIGIT_RUN_LENGTH = 256;
/** The only sender address a reply may name; any other sender is `other`. */
const PROVIDER_SENDER = "expedia@eg.expedia.com";
const MIME_TYPE = /^[a-z][a-z0-9.+-]{0,31}\/[a-z0-9][a-z0-9.+-]{0,63}$/;
const CODE = /^[0-9]{6}$/;

export type MailCodeErrorKind = "cancelled" | "timeout" | "helper-failed" | "invalid-request" | "cleanup-unconfirmed";

const MESSAGES: Record<MailCodeErrorKind, string> = {
  cancelled: "The Expedia verification email lookup was cancelled.",
  timeout: "The Expedia verification email lookup did not finish in time.",
  "helper-failed": "The Expedia verification email helper could not be run or did not answer as specified.",
  "invalid-request": "The Expedia verification email request is invalid.",
  "cleanup-unconfirmed": "The Expedia verification email helper did not end cleanly; its cleanup is unconfirmed.",
};

/**
 * What this wrapper concluded itself, as opposed to a status the helper
 * reported. A fixed kind and message only; never a contact, code, reply body
 * or cause.
 *
 * `cleanup-unconfirmed` is terminal: the helper had to be signalled, ended
 * with a failing status or a signal, or left its output open, so what it left
 * behind is unknown. It is never a "no email found" answer, whatever the
 * helper wrote first.
 */
export class MailCodeError extends Error {
  readonly kind: MailCodeErrorKind;

  constructor(kind: MailCodeErrorKind) {
    super(MESSAGES[kind]);
    this.name = "MailCodeError";
    this.kind = kind;
  }
}

export interface MailCodeOptions {
  /** Cancels the request. The helper is stopped and reaped before the call settles. */
  signal: AbortSignal;
  /** Absolute time, in epoch milliseconds, after which no reply is accepted. */
  deadline: number;
}

const FAILURES = ["no-mailbox", "ambiguous-mailbox", "mailbox-mismatch", "login-required", "unavailable", "cancelled"] as const;
const SEARCH_MISSES = ["not-yet", "ambiguous-message", "unreadable"] as const;

/**
 * A failure the helper reported. `cancelled` here is the helper saying it was
 * interrupted; the caller's own abort is a thrown `MailCodeError`.
 */
export type MailFailureStatus = (typeof FAILURES)[number];
export interface MailFailure {
  status: MailFailureStatus;
}

/** `bound`: the contact is exactly the mailbox the saved Google account reads. */
export type MailProof = { status: "bound" } | MailFailure;

/** The shape of one candidate message. Digit runs are lengths, never digits. */
export interface MailCandidate {
  recipient_matches: boolean;
  sender: typeof PROVIDER_SENDER | "other";
  mime_types: string[];
  subject_length: number;
  subject_digit_runs: number[];
  body_digit_runs: number[];
}

export type MailDescription =
  | { status: "described"; candidate_count: number; has_more: boolean; candidates: MailCandidate[] }
  | MailFailure;

export type MailSearchMissStatus = (typeof SEARCH_MISSES)[number];

/** `found` carries the code for the caller to submit; it belongs in no message, log or result. */
export type MailCodeSearch = { status: "found"; code: string } | { status: MailSearchMissStatus } | MailFailure;

/** Message arrival window, in epoch milliseconds, both ends included. */
export interface MailWindow {
  startMs: number;
  endMs: number;
}

export interface MailCode {
  proveMailbox(contact: string, options: MailCodeOptions): Promise<MailProof>;
  describeCodeMail(contact: string, window: MailWindow, options: MailCodeOptions): Promise<MailDescription>;
  findCode(contact: string, notBeforeMs: number, options: MailCodeOptions): Promise<MailCodeSearch>;
  renewMailbox(contact: string, options: MailCodeOptions): Promise<MailProof>;
}

/**
 * How the helper is started and bounded. Production uses the fixed values in
 * `productionRuntime`; only this package's tests supply another one. No
 * argument, environment variable or file selects it.
 */
export interface MailRuntime {
  readonly command: readonly [string, ...string[]];
  readonly home: string;
  /** Longest single helper run; a request's budget is this or the time left, whichever is less. */
  readonly budgetMs: number;
  /** Longest renewal run, which includes the person's Google sign-in; bounded the same way. */
  readonly renewBudgetMs: number;
  /** After the input is closed, how long the helper may take to end itself. */
  readonly cooperativeMs: number;
  /** How long SIGTERM is given before SIGKILL, and SIGKILL before the helper is given up on. */
  readonly terminateMs: number;
}

function productionRuntime(): MailRuntime {
  // -I ignores ambient Python paths and user site packages; the only added
  // import root is this repository. The interpreter is never found through PATH.
  const program =
    `import sys; sys.path.insert(0, ${JSON.stringify(projectRoot)}); ` +
    "from packages.google_workspace._expedia_code import main; raise SystemExit(main())";
  return {
    command: [path.join(projectRoot, ".venv", "bin", "python"), "-I", "-B", "-X", "utf8", "-c", program],
    home: os.userInfo().homedir,
    budgetMs: 20_000,
    renewBudgetMs: 120_000,
    cooperativeMs: 5_000,
    terminateMs: 5_000,
  };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  if (!isObject(value)) return false;
  const actual = Object.keys(value);
  return actual.length === keys.length && keys.every((key) => actual.includes(key));
}

function isCount(value: unknown, most: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= most;
}

function isDigitRuns(value: unknown): value is number[] {
  return (
    Array.isArray(value) && value.length <= MAX_DIGIT_RUNS && value.every((run) => isCount(run, MAX_DIGIT_RUN_LENGTH) && run > 0)
  );
}

function isCandidate(value: unknown): value is MailCandidate {
  return (
    hasExactKeys(value, ["recipient_matches", "sender", "mime_types", "subject_length", "subject_digit_runs", "body_digit_runs"]) &&
    typeof value.recipient_matches === "boolean" &&
    (value.sender === PROVIDER_SENDER || value.sender === "other") &&
    Array.isArray(value.mime_types) &&
    value.mime_types.length <= MAX_MIME_TYPES &&
    value.mime_types.every((type) => typeof type === "string" && MIME_TYPE.test(type)) &&
    isCount(value.subject_length, MAX_SUBJECT_LENGTH) &&
    isDigitRuns(value.subject_digit_runs) &&
    isDigitRuns(value.body_digit_runs)
  );
}

/** A reply that is only one of the given statuses. */
function statusOnly<S extends string>(reply: unknown, statuses: readonly S[]): { status: S } | undefined {
  if (!hasExactKeys(reply, ["status"])) return undefined;
  const status = statuses.find((known) => known === reply.status);
  return status === undefined ? undefined : { status };
}

// Each reader returns a rebuilt value for exactly the replies its operation
// may give, and undefined for everything else.

function readProof(reply: unknown): MailProof | undefined {
  return statusOnly(reply, ["bound"] as const) ?? statusOnly(reply, FAILURES);
}

function readDescription(reply: unknown): MailDescription | undefined {
  if (!isObject(reply) || reply.status !== "described") return statusOnly(reply, FAILURES);
  if (!hasExactKeys(reply, ["status", "candidate_count", "has_more", "candidates"])) return undefined;
  const { candidate_count: count, has_more: more, candidates: listed } = reply;
  if (
    !isCount(count, Number.MAX_SAFE_INTEGER) ||
    typeof more !== "boolean" ||
    !Array.isArray(listed) ||
    listed.length > Math.min(MAX_CANDIDATES, count)
  ) {
    return undefined;
  }
  const candidates: MailCandidate[] = [];
  for (const candidate of listed as unknown[]) {
    if (!isCandidate(candidate)) return undefined;
    candidates.push({
      recipient_matches: candidate.recipient_matches,
      sender: candidate.sender,
      mime_types: [...candidate.mime_types],
      subject_length: candidate.subject_length,
      subject_digit_runs: [...candidate.subject_digit_runs],
      body_digit_runs: [...candidate.body_digit_runs],
    });
  }
  return { status: "described", candidate_count: count, has_more: more, candidates };
}

function readSearch(reply: unknown): MailCodeSearch | undefined {
  if (!isObject(reply) || reply.status !== "found") return statusOnly(reply, SEARCH_MISSES) ?? statusOnly(reply, FAILURES);
  if (!hasExactKeys(reply, ["status", "code"])) return undefined;
  const code = reply.code;
  if (typeof code !== "string" || !CODE.test(code)) return undefined;
  return { status: "found", code };
}

/** Whether `done` settled within `ms`. */
async function within(done: Promise<void>, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), ms);
  });
  const settled = await Promise.race([done.then(() => true as const), late]);
  clearTimeout(timer);
  return settled;
}

type Stopped = "cancelled" | "timeout" | "helper-failed";

/**
 * One helper run: the request frame in, the reply line out. The line counts
 * only once the helper has ended by itself, with its input still open, exit
 * status 0 and no signal, and its output has been read to its end: one line
 * and nothing after it. The budget runs until both have happened. Anything
 * else stops the helper, and the stop, not a late reply, is the outcome.
 *
 * A helper that started and did not end that cleanly leaves its cleanup
 * unknown. That is `cleanup-unconfirmed`, whatever it wrote and whether or not
 * it was being stopped.
 */
async function run(runtime: MailRuntime, frame: string, waitMs: number, signal: AbortSignal): Promise<string> {
  const [executable, ...args] = runtime.command;
  // Own session and process group, so the whole group can be killed. The
  // parent's environment, working directory and stderr do not reach it.
  const child = spawn(executable, args, {
    cwd: "/",
    env: { HOME: runtime.home },
    stdio: ["pipe", "pipe", "ignore"],
    detached: true,
    shell: false,
  });
  // How the helper ended, once it is reaped. A helper that never started has no ending.
  let ending: { code: number | null; signal: NodeJS.Signals | null } | undefined;
  let gone = false;
  const exited = new Promise<void>((resolve) => {
    child.once("exit", (code, killedBy) => {
      ending = { code, signal: killedBy };
      gone = true;
      resolve();
    });
    child.on("error", () => {
      if (child.pid !== undefined) return;
      gone = true;
      resolve();
    });
  });
  // The output has ended once it was read to its end: every process that held
  // the pipe has let go of it. A pipe closed any other way has not ended.
  let outputEnded = false;
  let outputFailed = false;
  const drained = new Promise<void>((resolve) => {
    child.stdout.once("end", () => {
      outputEnded = true;
      resolve();
    });
    child.stdout.once("close", () => resolve());
  });
  // A write to a dead helper is seen through its exit; a failed read leaves the output unconfirmed.
  child.stdin.on("error", () => undefined);
  child.stdout.on("error", () => {
    outputFailed = true;
  });
  const endedCleanly = (): boolean =>
    ending !== undefined && ending.code === 0 && ending.signal === null && outputEnded && !outputFailed;

  let stop!: (reason: Stopped) => void;
  const stopped = new Promise<Stopped>((resolve) => {
    stop = resolve;
  });
  let received: Buffer = Buffer.alloc(0);
  let overflowed = false;
  // Output keeps being read after an overflow so the helper never blocks on a full pipe.
  child.stdout.on("data", (chunk: Buffer) => {
    if (overflowed) return;
    received = Buffer.concat([received, chunk]);
    if (received.length > MAX_REPLY) {
      overflowed = true;
      received = Buffer.alloc(0);
      stop("helper-failed");
    }
  });
  const cancel = () => stop("cancelled");
  signal.addEventListener("abort", cancel, { once: true });
  if (signal.aborted) cancel();
  const budget = setTimeout(() => stop("timeout"), waitMs);
  // Written without ending the pipe: end of input is the cancellation.
  child.stdin.write(frame);

  // Finished is the helper reaped and, if it ever started, its output at its
  // end. The budget and the abort stay armed until then, not just until the exit.
  const finished = exited.then(() => (child.pid === undefined ? undefined : drained));
  const reason = await Promise.race([finished.then(() => undefined), stopped]);
  clearTimeout(budget);
  signal.removeEventListener("abort", cancel);
  try {
    if (reason !== undefined) {
      // Ask once, by closing the input, and let the helper clean up after
      // itself. Only a helper that stays is signalled: SIGTERM to it alone, so
      // its own handler can still run, then SIGKILL to its group.
      child.stdin.end();
      let signalled = false;
      if (!(await within(exited, runtime.cooperativeMs))) {
        signalled = true;
        if (!gone) child.kill("SIGTERM");
        if (!(await within(exited, runtime.terminateMs))) {
          if (!gone && child.pid !== undefined) {
            try {
              process.kill(-child.pid, "SIGKILL");
            } catch {
              child.kill("SIGKILL");
            }
          }
          await within(exited, runtime.terminateMs);
        }
      }
      // A helper that never started has nothing to confirm. One that did must
      // have ended cleanly without being signalled; its exit is seen before
      // the end of its output, so the output is given a moment to end.
      const confirmed = child.pid === undefined || (!signalled && (await within(drained, DRAIN_MS)) && endedCleanly());
      throw new MailCodeError(confirmed ? reason : "cleanup-unconfirmed");
    }
    if (child.pid === undefined) throw new MailCodeError("helper-failed");
    if (!endedCleanly()) throw new MailCodeError("cleanup-unconfirmed");
    const end = received.indexOf(0x0a);
    if (overflowed || end < 1 || end !== received.length - 1) throw new MailCodeError("helper-failed");
    return received.subarray(0, end).toString("utf8");
  } finally {
    child.stdin.destroy();
    child.stdout.destroy();
  }
}

const isTime = (value: number): boolean => Number.isSafeInteger(value) && value >= 0;

async function ask<T>(
  runtime: MailRuntime,
  request: { op: "prove" | "describe" | "find" | "renew"; contact: string; [field: string]: unknown },
  valid: boolean,
  options: MailCodeOptions,
  read: (reply: unknown) => T | undefined,
): Promise<T> {
  const { signal, deadline } = options;
  if (signal.aborted) throw new MailCodeError("cancelled");
  if (!valid || typeof request.contact !== "string" || request.contact.length === 0 || !Number.isFinite(deadline)) {
    throw new MailCodeError("invalid-request");
  }
  const { op, contact, ...fields } = request;
  const budget = Math.min(op === "renew" ? runtime.renewBudgetMs : runtime.budgetMs, Math.floor(deadline - Date.now()));
  if (budget < 1) throw new MailCodeError("timeout");
  const frame = JSON.stringify({ op, contact, budget_ms: budget, ...fields }) + "\n";
  if (Buffer.byteLength(frame) > MAX_REQUEST) throw new MailCodeError("invalid-request");
  // The helper is told the budget; this side enforces it whatever the helper does.
  const line = await run(runtime, frame, budget, signal);
  // An answer that arrives with the abort is not used.
  if (signal.aborted) throw new MailCodeError("cancelled");
  let reply: unknown;
  try {
    reply = JSON.parse(line);
  } catch {
    throw new MailCodeError("helper-failed");
  }
  const result = read(reply);
  if (result === undefined) throw new MailCodeError("helper-failed");
  // The deadline is absolute: an answer that was complete only after it is not used.
  if (Date.now() > deadline) throw new MailCodeError("timeout");
  return result;
}

/** The three requests over a given helper runtime. Only tests supply one. */
export function mailCodeFor(runtime: MailRuntime): MailCode {
  return {
    proveMailbox: (contact, options) => ask(runtime, { op: "prove", contact }, true, options, readProof),
    describeCodeMail: (contact, window, options) =>
      ask(
        runtime,
        { op: "describe", contact, window_start_ms: window.startMs, window_end_ms: window.endMs },
        isTime(window.startMs) && isTime(window.endMs) && window.startMs <= window.endMs,
        options,
        readDescription,
      ),
    findCode: (contact, notBeforeMs, options) =>
      ask(runtime, { op: "find", contact, not_before_ms: notBeforeMs }, isTime(notBeforeMs), options, readSearch),
    renewMailbox: (contact, options) => ask(runtime, { op: "renew", contact }, true, options, readProof),
  };
}

/**
 * Whether the saved Google account reads exactly the mailbox `contact` names.
 * Never signs in to Google and never infers a mailbox from an alias; a search
 * asks this before Expedia is asked for a code.
 */
export function proveMailbox(contact: string, options: MailCodeOptions): Promise<MailProof> {
  return mailCodeFor(productionRuntime()).proveMailbox(contact, options);
}

/** The value-free structure of the verification emails that arrived in `window`. */
export function describeCodeMail(contact: string, window: MailWindow, options: MailCodeOptions): Promise<MailDescription> {
  return mailCodeFor(productionRuntime()).describeCodeMail(contact, window, options);
}

/**
 * One look for the verification code in the single eligible email that arrived
 * at or after `notBeforeMs`. `not-yet` means no such email has arrived so far;
 * asking again is the caller's decision.
 */
export function findCode(contact: string, notBeforeMs: number, options: MailCodeOptions): Promise<MailCodeSearch> {
  return mailCodeFor(productionRuntime()).findCode(contact, notBeforeMs, options);
}

/**
 * Renews the saved Google login of the one binding `contact` already selects,
 * as an ordinary Gmail call does when its login has expired: the person signs
 * in through that profile's own login, and the account must be the bound one.
 * It never creates a binding or switches accounts. `bound` means the mailbox
 * can be read again; anything else ends the search without a code request.
 */
export function renewMailbox(contact: string, options: MailCodeOptions): Promise<MailProof> {
  return mailCodeFor(productionRuntime()).renewMailbox(contact, options);
}
