import { spawn, type ChildProcessByStdio } from "node:child_process";
import os from "node:os";
import path from "node:path";
import type { Readable, Writable } from "node:stream";

import { profilesDir, projectRoot } from "../../flight-harness/src/config.js";

// One Expedia profile's saved contact and access, read and written only inside
// a profile transaction. A transaction is one helper process
// (packages/expedia/_keychain_helper.py) that owns the profile's OS lock and
// performs every Keychain call itself. Losing that process for any reason is
// the fence: nothing else can write, so a callback that keeps running after
// the fence cannot save anything.

/** Largest protocol frame in either direction, including its newline. */
const MAX_FRAME = 16 * 1024;

export type StoreErrorKind =
  | "busy"
  | "lock-lost"
  | "invalid-contact"
  | "invalid-record"
  | "conflict"
  | "keychain-locked"
  | "timeout"
  | "cancelled"
  | "closed"
  | "store-unavailable";

const MESSAGES: Record<StoreErrorKind, string> = {
  busy: "Another operation is using this Expedia profile.",
  "lock-lost": "The Expedia profile transaction lost its lock; nothing further was saved.",
  "invalid-contact": "The Expedia contact is not a valid email address.",
  "invalid-record": "The saved Expedia credential record, or the value to save, is invalid; nothing was changed.",
  conflict: "The saved Expedia credential record changed; nothing was saved.",
  "keychain-locked": "The login Keychain is locked.",
  timeout: "Expedia credential storage did not finish in time.",
  cancelled: "The Expedia credential operation was cancelled.",
  closed: "The Expedia profile transaction has ended.",
  "store-unavailable": "Expedia credential storage is unavailable.",
};

/**
 * The part of an access offered to `saveAccess` that was refused, keyed by the
 * helper's closed word for it. A part is named, never shown.
 */
const REFUSED = {
  expected: "expected generation or contact",
  "access-keys": "set of fields",
  "access-kind": "token_kind",
  "access-token": "token",
  "access-tenant": "tenant_id",
  "access-expiry": "expires_at",
  "access-verified": "verified_at",
  "access-size": "size",
} as const;

export type RefusedPart = keyof typeof REFUSED;

const refusedPart = (what: unknown): RefusedPart | undefined =>
  typeof what === "string" && Object.prototype.hasOwnProperty.call(REFUSED, what) ? (what as RefusedPart) : undefined;

/** A fixed kind and message only; never a contact, token, reply body or cause. */
export class StoreError extends Error {
  readonly kind: StoreErrorKind;

  /** `refused` selects the fixed message for an offered access that was not accepted. */
  constructor(kind: StoreErrorKind, refused?: RefusedPart) {
    super(
      refused === undefined
        ? MESSAGES[kind]
        : `The Expedia access offered for saving was refused for its ${REFUSED[refused]}; the saved record was not changed.`,
    );
    this.name = "StoreError";
    this.kind = kind;
  }
}

export interface ExpediaAccess {
  token: string;
  tenant_id: string;
  token_kind: "bearer";
  expires_at: string | null;
  verified_at: string;
}

export interface ExpediaRecord {
  version: 1;
  generation: number;
  contact_method: "email";
  contact: string;
  access: ExpediaAccess | null;
}

export interface ProfileTransaction {
  /** Aborted, with the StoreError as reason, as soon as the transaction is fenced. */
  readonly signal: AbortSignal;
  read(): Promise<ExpediaRecord | undefined>;
  /** Keeps the record when the contact is unchanged; a new contact drops saved access. */
  enroll(contact: string): Promise<ExpediaRecord>;
  /**
   * Saves only while the stored generation and contact still equal `expected`.
   * Saved access is replaced, never cleared: a record has no access only after
   * enrollment or a contact change.
   */
  saveAccess(expected: { generation: number; contact: string }, access: ExpediaAccess): Promise<ExpediaRecord>;
}

/**
 * How a helper is started and bounded. Production uses the fixed values in
 * `productionRuntime`; only this package's tests supply another one. No
 * argument, environment variable or file selects it.
 */
export interface HelperRuntime {
  readonly command: readonly [string, ...string[]];
  readonly home: string;
  readonly lockRoot: string;
  readonly requestMs: number;
  readonly leaseMs: number;
  readonly closeMs: number;
}

function productionRuntime(): HelperRuntime {
  // -I ignores ambient Python paths and user site packages; the only added
  // import root is this repository. The interpreter is never found through PATH.
  const program =
    `import sys; sys.path.insert(0, ${JSON.stringify(projectRoot)}); ` +
    "from packages.expedia._keychain_helper import main; raise SystemExit(main())";
  return {
    command: [path.join(projectRoot, ".venv", "bin", "python"), "-I", "-B", "-X", "utf8", "-c", program],
    home: os.userInfo().homedir,
    lockRoot: profilesDir,
    requestMs: 30_000,
    leaseMs: 900_000,
    closeMs: 5_000,
  };
}

type Operation = "open" | "read" | "enroll" | "save_access";

interface Reply {
  status: string;
  record?: unknown;
  what?: unknown;
}

interface Pending {
  operation: Operation;
  resolve(reply: Reply): void;
  reject(error: StoreError): void;
  timer: NodeJS.Timeout;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  if (!isObject(value)) return false;
  const actual = Object.keys(value);
  return actual.length === keys.length && keys.every((key) => actual.includes(key));
}

function isAccess(value: unknown): value is ExpediaAccess {
  return (
    hasExactKeys(value, ["token", "tenant_id", "token_kind", "expires_at", "verified_at"]) &&
    typeof value.token === "string" &&
    typeof value.tenant_id === "string" &&
    value.token_kind === "bearer" &&
    (value.expires_at === null || typeof value.expires_at === "string") &&
    typeof value.verified_at === "string"
  );
}

// Shape only: the helper is the authority for bounds and formats.
function isRecord(value: unknown): value is ExpediaRecord {
  return (
    hasExactKeys(value, ["version", "generation", "contact_method", "contact", "access"]) &&
    value.version === 1 &&
    Number.isSafeInteger(value.generation) &&
    value.contact_method === "email" &&
    typeof value.contact === "string" &&
    (value.access === null || isAccess(value.access))
  );
}

/** One helper process: the lock owner and only Keychain writer of a transaction. */
class Helper {
  readonly fenced = new AbortController();
  private readonly child: ChildProcessByStdio<Writable, Readable, null>;
  private readonly exited: Promise<void>;
  private readonly lease: NodeJS.Timeout;
  private gone = false;
  private holdsLock = false;
  private finished = false;
  private ended = false;
  private failure: StoreError | undefined;
  private pending: Pending | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  private received: Buffer = Buffer.alloc(0);

  constructor(private readonly runtime: HelperRuntime) {
    const [executable, ...args] = runtime.command;
    // Own session and process group, so the whole group can be killed. The
    // parent's environment, working directory and stderr do not reach it.
    this.child = spawn(executable, args, {
      cwd: "/",
      env: { HOME: runtime.home },
      stdio: ["pipe", "pipe", "ignore"],
      detached: true,
      shell: false,
    });
    this.exited = new Promise((resolve) => {
      const reaped = () => {
        this.gone = true;
        resolve();
      };
      this.child.once("exit", reaped);
      this.child.once("error", () => {
        if (this.child.pid !== undefined) return;
        reaped();
        this.unowned();
      });
    });
    this.child.stdin.on("error", () => this.unowned());
    this.child.stdout.on("error", () => this.unowned());
    this.child.stdout.on("data", (chunk: Buffer) => this.receive(chunk));
    // End of output is the helper's death as seen after its last reply.
    this.child.stdout.on("end", () => this.unowned());
    this.lease = setTimeout(() => this.fence("timeout"), runtime.leaseMs);
  }

  /**
   * End this transaction's ability to write, synchronously: no later frame is
   * sent, the helper's process group is killed, the pending operation rejects
   * and the transaction signal aborts. The first cause wins.
   */
  fence(kind: StoreErrorKind): void {
    if (this.failure || this.finished) return;
    const error = new StoreError(kind);
    this.failure = error;
    clearTimeout(this.lease);
    this.child.stdin.destroy();
    this.child.stdout.destroy();
    this.kill();
    const pending = this.pending;
    this.pending = undefined;
    if (pending) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.fenced.abort(error);
  }

  /** One request, then its reply. Requests never overlap on the pipe. */
  request(operation: Operation, fields: object, unsendable: StoreErrorKind, refused?: RefusedPart): Promise<Reply> {
    const turn = this.queue.then(() => this.exchange(operation, fields, unsendable, refused));
    this.queue = turn.catch(() => undefined);
    return turn;
  }

  /**
   * End the transaction after its work settled: nothing more is sent except
   * `close`, and the helper is reaped. Returns the fence that happened before
   * the work settled, if any.
   */
  async finish(): Promise<StoreError | undefined> {
    this.ended = true;
    clearTimeout(this.lease);
    if (this.failure) {
      await this.reap(0);
      return this.failure;
    }
    this.finished = true;
    const pending = this.pending;
    this.pending = undefined;
    if (pending) {
      // The work settled without awaiting this operation. Kill the helper now
      // so the operation cannot save after the transaction ended.
      clearTimeout(pending.timer);
      this.kill();
      pending.reject(new StoreError("closed"));
      await this.reap(0);
      return undefined;
    }
    this.child.stdin.end('{"op":"close"}\n');
    await this.reap(this.runtime.closeMs);
    return undefined;
  }

  /** Reap a helper that ended itself after its final reply, or kill it. */
  async dismiss(): Promise<void> {
    clearTimeout(this.lease);
    this.finished = true;
    await this.reap(this.runtime.closeMs);
  }

  /** The reply broke the protocol: fence and return the error to throw. */
  violation(): StoreError {
    this.unowned();
    return this.failure ?? new StoreError("lock-lost");
  }

  private unowned(): void {
    this.fence(this.holdsLock ? "lock-lost" : "store-unavailable");
  }

  private exchange(
    operation: Operation,
    fields: object,
    unsendable: StoreErrorKind,
    refused?: RefusedPart,
  ): Promise<Reply> {
    return new Promise((resolve, reject) => {
      if (this.failure) return reject(this.failure);
      if (this.ended) return reject(new StoreError("closed"));
      let frame: string | undefined;
      try {
        frame = JSON.stringify({ op: operation, ...fields }) + "\n";
      } catch {
        frame = undefined;
      }
      if (frame === undefined || Buffer.byteLength(frame) > MAX_FRAME) {
        return reject(new StoreError(unsendable, refused));
      }
      const timer = setTimeout(() => this.fence("timeout"), this.runtime.requestMs);
      this.pending = { operation, resolve, reject, timer };
      this.child.stdin.write(frame);
    });
  }

  private receive(chunk: Buffer): void {
    if (this.failure || this.finished) return;
    this.received = Buffer.concat([this.received, chunk]);
    while (true) {
      const end = this.received.indexOf(0x0a);
      if (end < 0 ? this.received.length >= MAX_FRAME : end >= MAX_FRAME) return this.unowned();
      if (end < 0) return;
      const line = this.received.subarray(0, end).toString("utf8");
      this.received = this.received.subarray(end + 1);
      let reply: unknown;
      try {
        reply = JSON.parse(line);
      } catch {
        return this.unowned();
      }
      const pending = this.pending;
      if (!pending || !isObject(reply) || typeof reply.status !== "string") return this.unowned();
      // State that the helper's own exit depends on is settled here, before
      // its end of output can be observed.
      if (reply.status === "lost") return this.fence("lock-lost");
      if (pending.operation === "open") {
        if (reply.status === "opened") this.holdsLock = true;
        else if (reply.status === "busy" || reply.status === "error") this.finished = true;
      }
      this.pending = undefined;
      clearTimeout(pending.timer);
      pending.resolve({ status: reply.status, record: reply.record, what: reply.what });
      if (this.finished) return;
    }
  }

  private kill(): void {
    if (this.gone || this.child.pid === undefined) return;
    try {
      process.kill(-this.child.pid, "SIGKILL");
    } catch {
      this.child.kill("SIGKILL");
    }
  }

  private async reap(graceMs: number): Promise<void> {
    if (!this.gone && graceMs > 0) {
      let timer: NodeJS.Timeout | undefined;
      const grace = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, graceMs);
      });
      await Promise.race([this.exited, grace]);
      clearTimeout(timer);
    }
    this.kill();
    await this.exited;
  }
}

function transaction(helper: Helper): ProfileTransaction {
  const failed = (reply: Reply): StoreError => {
    switch (reply.status) {
      case "invalid":
        if (reply.what === "contact") return new StoreError("invalid-contact");
        return new StoreError("invalid-record", refusedPart(reply.what));
      case "conflict":
        return new StoreError("conflict");
      case "locked":
        return new StoreError("keychain-locked");
      case "error":
        return new StoreError("store-unavailable");
      default:
        return helper.violation();
    }
  };
  const written = (reply: Reply): ExpediaRecord => {
    if (reply.status !== "written") throw failed(reply);
    if (!isRecord(reply.record)) throw helper.violation();
    return reply.record;
  };
  return {
    signal: helper.fenced.signal,
    async read() {
      const reply = await helper.request("read", {}, "store-unavailable");
      if (reply.status === "missing") return undefined;
      if (reply.status !== "found") throw failed(reply);
      if (!isRecord(reply.record)) throw helper.violation();
      return reply.record;
    },
    async enroll(contact) {
      return written(await helper.request("enroll", { contact }, "invalid-contact"));
    },
    async saveAccess(expected, access) {
      // Checked here as well as in the helper, so no frame is sent for it.
      if (typeof access !== "object" || access === null) throw new StoreError("invalid-record", "access-keys");
      const fields = { expected: { generation: expected.generation, contact: expected.contact }, access };
      return written(await helper.request("save_access", fields, "invalid-record", "access-size"));
    },
  };
}

async function runTransaction<T>(
  runtime: HelperRuntime,
  profile: string,
  work: (tx: ProfileTransaction) => Promise<T>,
  options: { signal?: AbortSignal } = {},
): Promise<T> {
  const caller = options.signal;
  if (caller?.aborted) throw new StoreError("cancelled");
  const helper = new Helper(runtime);
  const cancel = () => helper.fence("cancelled");
  caller?.addEventListener("abort", cancel, { once: true });
  try {
    let opened: Reply;
    try {
      opened = await helper.request("open", { profile, lock_root: runtime.lockRoot }, "store-unavailable");
    } catch (error) {
      await helper.finish();
      throw error;
    }
    if (opened.status !== "opened") {
      // The helper ended itself without a lock; the work never starts.
      if (opened.status !== "busy" && opened.status !== "error") helper.violation();
      await helper.dismiss();
      throw new StoreError(opened.status === "busy" ? "busy" : "store-unavailable");
    }
    let outcome: { value: T } | { error: unknown };
    try {
      outcome = { value: await work(transaction(helper)) };
    } catch (error) {
      outcome = { error };
    }
    // A fence before the work settled wins over whatever the work produced.
    const fence = await helper.finish();
    if (fence) throw fence;
    if ("error" in outcome) throw outcome.error;
    return outcome.value;
  } finally {
    caller?.removeEventListener("abort", cancel);
  }
}

/** Test seam: the same transaction over another helper runtime. Not for product code. */
export function profileStoreFor(runtime: HelperRuntime): typeof withExpediaProfile {
  return (profile, work, options) => runTransaction(runtime, profile, work, options);
}

/**
 * Run `work` while holding the profile's lock, including any wait inside it.
 * `work` starts only after the lock is held; a busy profile rejects at once
 * without calling it. Every `tx` call is a fresh Keychain operation by the lock
 * owner. After `work` settles, `tx` is closed and nothing more is saved. If the
 * transaction was fenced first, this rejects with that fence even when `work`
 * returned a value.
 */
export function withExpediaProfile<T>(
  profile: string,
  work: (tx: ProfileTransaction) => Promise<T>,
  options?: { signal?: AbortSignal },
): Promise<T> {
  return runTransaction(productionRuntime(), profile, work, options);
}
