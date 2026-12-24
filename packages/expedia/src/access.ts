
import { ExpediaClient } from "./client.js";
import { trace, type TraceRecord } from "../../domain_api/request-trace.js";
import {
  StoreError,
  withExpediaProfile,
  type ExpediaRecord,
  type ProfileTransaction,
  type StoreErrorKind,
} from "./credential-store.js";
import { ExpediaError, type ExpediaErrorKind } from "./errors.js";
import { attemptFiles, noAttempts, overlapped, type AttemptOutcome, type AttemptStore } from "./attempt.js";
import { profilesDir } from "../../flight-harness/src/config.js";
import {
  findCode,
  MailCodeError,
  proveMailbox,
  renewMailbox,
  type MailCodeErrorKind,
  type MailCodeSearch,
  type MailProof,
} from "./mail-code.js";
import { ExpediaPromptError, type PromptFailureKind, type PromptOptions } from "./prompt.js";
import { Sessions } from "../../hotel-harness/src/session.js";
import type {
  SearchFlightsRequest,
  SearchFlightsResponse,
  SearchStaysRequest,
  SearchStaysResponse,
  TenantStatusResponse,
  VerificationResponse,
} from "./types.js";

// Access coordinator for one Expedia profile. A search is one profile
// transaction: read the enrolled record, prove the saved access against the
// provider's tenant endpoint, recover only absent or expired access through one
// emailed code, save the newly proven access, then send the search once. The
// code is read from the owner's own mailbox, never typed by a person: the
// mailbox is checked first (and its expired Google login renewed with the
// person), and only then is the code requested. Nothing here enrolls or changes
// a contact, and nothing clears saved access.

/** At enrollment, the device owner's window to type the profile's contact email. */
export const DIALOG_WINDOW_MS = 600_000;
/** How long the person has for the Google sign-in that renews the mailbox's expired login. */
export const MAIL_RENEW_MS = 120_000;
/** How long the mailbox is watched for the code, from Expedia's acceptance of the code request. */
const MAIL_WINDOW_MS = 45_000;
/**
 * One search's whole verification, from the mailbox check to the saved access:
 * the check (at most 20 s), a Google renewal (120 s), the code request and the
 * 45 s of looks, then the code's submission, the new access's proof and its
 * save (about 12 s each at most). Four minutes covers them all; a call waiting
 * on the profile trusts another call's pending attempt to this end.
 */
export const VERIFY_WINDOW_MS = 240_000;
/** The pause before another look when the email has not arrived yet. */
const MAIL_RETRY_MS = 5_000;
const BUSY_RETRY_MS = 1_000;
const BUSY_WAIT_MS = 30_000;
// 1-32 characters: segments of a-z, 0-9, _ or -, joined by single dots (never leading, trailing or doubled).
const PROFILE_PATTERN = /^(?=.{1,32}$)[a-z0-9_-]+(?:\.[a-z0-9_-]+)*$/;

/** Every failure of this package's access functions is one of these; see `failureKind`. */
export type AccessFailureKind =
  | "setup-required"
  | "keychain-locked"
  | "invalid-record"
  | "busy"
  | "lock-lost"
  | "timeout"
  | "conflict"
  | "store-unavailable"
  | "closed"
  | "cancelled"
  | "login-timeout"
  | "verification-failed"
  | "verification-pending"
  | "email-check-required"
  | "verification-required"
  | "mail-sign-in-unfinished"
  | "mailbox-required"
  | "mailbox-unreadable"
  | "code-email-missing"
  | "code-email-unread"
  | "access-expired"
  | "identity-mismatch"
  | "rate-limited"
  | "refused"
  | "unavailable"
  | "network"
  | "invalid-request"
  | "ambiguous-destination"
  | "unexpected";

// What the coordinator itself decides. Provider, store and dialog failures that
// need no context keep their own error; `failureKind` names all of them.
const DECISIONS = {
  "not-enrolled": ["setup-required", "This Expedia profile has no enrolled contact."],
  "invalid-profile": ["invalid-request", "The Expedia profile name is invalid."],
  "invalid-email": ["invalid-request", "The entered Expedia contact is not a valid email address; nothing was changed."],
  "tenant-mismatch": ["identity-mismatch", "Expedia returned a different tenant than this profile's verified one; nothing was saved or searched."],
  "contact-mismatch": ["identity-mismatch", "Expedia returned a different contact than this profile's enrolled one; nothing was saved or searched."],
  "contact-type-mismatch": ["identity-mismatch", "Expedia returned a contact that is not an email address; nothing was saved or searched."],
  "tenant-inactive": ["refused", "Expedia reports this profile's tenant as not active."],
  "identity-unreadable": ["unexpected", "Expedia's tenant response did not identify the tenant; nothing was saved or searched."],
  "verification-required": ["verification-required", "This Expedia profile's saved access is missing or expired; a search will ask for verification."],
  "mail-sign-in-unfinished": ["mail-sign-in-unfinished", "The Google sign-in that lets the Expedia verification email be read was not finished; no Expedia code was requested."],
  "no-mailbox": ["mailbox-required", "No single connected Google account receives this Expedia profile's email; no Expedia code was requested."],
  "mailbox-unreadable": ["mailbox-unreadable", "The connected Google mailbox could not be read; no Expedia code was requested."],
  "code-email-missing": ["code-email-missing", "Expedia's verification email was not found in the connected Google mailbox within the looks; nothing was saved or searched."],
  "code-email-unread": ["code-email-unread", "The connected Google mailbox or Expedia's verification email could not be read, so the code was not read; nothing was saved or searched."],
  "mail-cleanup-unconfirmed": ["verification-failed", "The Expedia verification email helper had to be stopped by force; no code was submitted and nothing was saved or searched."],
  "new-access-rejected": ["verification-failed", "Expedia did not accept the access it had just issued; nothing was saved or searched."],
  "joined-verification-unfinished": ["verification-failed", "Another request's Expedia verification for this profile did not complete; no new code was requested."],
  "verification-pending": ["verification-pending", "Another request for this Expedia profile is still verifying its access; nothing was requested."],
  "no-sole-profile": ["email-check-required", "No Expedia profile was named, and this Mac does not have exactly one set up; nothing was requested."],
  "access-expired": ["access-expired", "Expedia rejected the verified access during the search; the search was not repeated."],
  unexpected: ["unexpected", "The Expedia operation failed unexpectedly."],
} as const satisfies Record<string, readonly [AccessFailureKind, string]>;

export type AccessFailureReason = keyof typeof DECISIONS;

/** A closed reason, its kind and a fixed message; never a contact, token, code, tenant, reply or cause. */
export class ExpediaAccessError extends Error {
  readonly kind: AccessFailureKind;
  readonly reason: AccessFailureReason;

  constructor(reason: AccessFailureReason) {
    super(DECISIONS[reason][1]);
    this.name = "ExpediaAccessError";
    this.kind = DECISIONS[reason][0];
    this.reason = reason;
  }
}

const PROVIDER_KINDS: Record<ExpediaErrorKind, AccessFailureKind> = {
  cancelled: "cancelled",
  network: "network",
  unexpected: "unexpected",
  "rate-limited": "rate-limited",
  refused: "refused",
  unavailable: "unavailable",
  "verification-rejected": "verification-failed",
  "verification-expired": "verification-failed",
  "verification-locked": "verification-failed",
  // Expedia will not send a code to the enrolled contact: the owner enrolls another.
  "signup-rejected": "setup-required",
  "invalid-request": "invalid-request",
  "ambiguous-destination": "ambiguous-destination",
  "auth-expired": "access-expired",
};

const PROMPT_KINDS: Record<PromptFailureKind, AccessFailureKind> = {
  "invalid-input": "invalid-request",
  aborted: "cancelled",
  cancelled: "cancelled",
  "login-timeout": "login-timeout",
  "invalid-answer": "invalid-request",
  failed: "unexpected",
};

const STORE_KINDS: Record<StoreErrorKind, AccessFailureKind> = {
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

/**
 * The closed kind of anything the access functions reject with. They reject
 * only with ExpediaAccessError, ExpediaError, StoreError or ExpediaPromptError
 * (the last only from enrollment's email dialog);
 * ExpediaError keeps its sanitized `retryAfterSeconds` and `candidates`.
 */
export function failureKind(error: unknown): AccessFailureKind {
  if (error instanceof ExpediaAccessError) return error.kind;
  if (error instanceof StoreError) return STORE_KINDS[error.kind];
  if (error instanceof ExpediaError) return PROVIDER_KINDS[error.kind];
  if (error instanceof ExpediaPromptError) return PROMPT_KINDS[error.kind];
  return "unexpected";
}

/**
 * Value-free progress of one access operation, for private instrumentation
 * only: never a result field, standard output or standard error.
 *
 * - `saved-access-absent`: the enrolled record holds no access.
 * - `saved-access-expired`: Expedia answered the saved access as expired.
 * - `saved-access-verified`: the saved access proved the enrolled identity.
 * - `verification-requested`: Expedia accepted the one request for a code.
 * - `mail-code-found`: the code was read from the owner's own mailbox.
 * - `code-submitted`: that code is about to be submitted, once.
 * - `new-access-verified`: the newly issued access proved the enrolled identity.
 * - `access-saved`: that access was saved under the record read at the start.
 * - `content-dispatched`: the search is about to be sent, once.
 * - `content-returned`: Expedia answered the search.
 */
export type AccessStage =
  | "saved-access-absent"
  | "saved-access-expired"
  | "saved-access-verified"
  | "verification-requested"
  | "mail-code-found"
  | "code-submitted"
  | "new-access-verified"
  | "access-saved"
  | "content-dispatched"
  | "content-returned";

/** @internal Replaceable collaborators. Only a caller's code can pass them: no argument, environment variable or file selects one. */
export interface AccessTesting {
  client?: Pick<ExpediaClient, "signup" | "verify" | "tenant" | "searchStays" | "searchFlights">;
  /**
   * Replace the mailbox helper's three requests. A caller that gives `testing`
   * without one of them has no mailbox for it: that request answers `no-mailbox`,
   * so no test ever reaches the real mailbox.
   */
  proveMailbox?: typeof proveMailbox;
  renewMailbox?: typeof renewMailbox;
  findCode?: typeof findCode;
  askEmail?: (options: PromptOptions) => Promise<string>;
  store?: typeof withExpediaProfile;
  /** Replaces the attempt records. A caller that replaces `store` without giving this keeps no records. */
  attempts?: AttemptStore;
  /** `monotonic` times the busy wait; it defaults to `now`. */
  clock?: { now(): number; sleep(ms: number, signal: AbortSignal): Promise<void>; monotonic?(): number };
}

export interface AccessOptions {
  /** Cancels the whole operation: pending calls, the Google sign-in and enrollment's dialog stop, and nothing is verified, saved or searched afterwards. */
  signal: AbortSignal;
  /**
   * Called at most once per search, and only when the mailbox's saved Google
   * login has expired: immediately before the Google sign-in that renews it
   * opens. The caller reports `mailboxSignInLine(profile)` as the request's
   * readiness.
   */
  onMailboxSignIn?: () => void | Promise<void>;
  /** Private observer; see `AccessStage`. It must not throw. */
  onStage?: (stage: AccessStage) => void;
  /** @internal */
  testing?: AccessTesting;
}

/**
 * The readiness line of a search whose mailbox needs the person: this fixed
 * text and the validated profile name, nothing else, never an address. The
 * saved Google login of the mailbox that receives the profile's Expedia email
 * has expired, and a Google sign-in page is about to open to renew it, so that
 * the tool can read Expedia's verification code. The person has two minutes.
 */
export function mailboxSignInLine(profile: string): string {
  return `Sign in to Google in the page that opens, so the tool can read the Expedia verification code for profile '${validProfile(profile)}' from your email. This request will resume automatically.`;
}

/**
 * The profile a search without a profile name uses, for hotels and flights
 * alike: the one Expedia profile the device owner set up, when there is exactly
 * one. Otherwise `no-sole-profile`: Expedia needs its one-time email check, or a
 * named profile. A profile counts only as the hotel harness's `Sessions` counts
 * it: a directory `<root>/expedia/<name>/` holding its profile marker, named as
 * `Sessions.list` names it (the canonical alias for a source with aliases).
 * Profile folders that cannot be read safely count as none set up. It reads
 * names and markers only; the search then reads that profile's enrolled
 * contact as for a named profile. `root` is a test seam.
 */
export function soleProfile(root: string = profilesDir): string {
  let names: string[];
  try {
    const sessions = new Sessions(root);
    names = sessions.list("expedia").filter((name) => sessions.exists("expedia", name));
  } catch {
    names = [];
  }
  if (names.length !== 1) throw new ExpediaAccessError("no-sole-profile");
  return names[0]!;
}

function validProfile(profile: string): string {
  if (typeof profile !== "string" || !PROFILE_PATTERN.test(profile)) throw new ExpediaAccessError("invalid-profile");
  return profile;
}

const systemClock: NonNullable<AccessTesting["clock"]> = {
  now: () => Date.now(),
  monotonic: () => performance.now(),
  sleep: (ms, signal) =>
    new Promise((resolve) => {
      if (signal.aborted) return resolve();
      const done = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      signal.addEventListener("abort", done, { once: true });
    }),
};

/** @internal What one operation works with inside its transaction. */
export interface AccessContext {
  profile: string;
  tx: ProfileTransaction;
  client: NonNullable<AccessTesting["client"]>;
  now(): number;
  /** Resolves after `ms`, or as soon as `signal` aborts. */
  sleep(ms: number, signal: AbortSignal): Promise<void>;
  stage(stage: AccessStage): void;
  /** Rejects once the transaction is fenced. Called before every provider call, mailbox request, dialog and save. */
  live(): void;
  attempts: AttemptStore;
  /**
   * The outcome of another call's verification attempt that this call waited
   * through, read at acquisition before anything of its own was written;
   * undefined when this call never waited or the stored attempt did not overlap its wait.
   */
  joined: AttemptOutcome | undefined;
}

/**
 * @internal Runs `work` in one transaction of `profile`. A profile that is busy
 * at open is retried once a second for at most thirty seconds, or, while
 * another call's verification attempt is pending, until that attempt's four
 * minutes end (never past them plus thirty seconds); giving up then is
 * `verification-pending` instead of `busy`. Nothing else is ever retried.
 * Rejects only with the four value-free error classes.
 */
export async function inProfile<T>(
  profile: string,
  options: Pick<AccessOptions, "signal" | "onStage" | "testing">,
  work: (context: AccessContext) => Promise<T>,
): Promise<T> {
  try {
    validProfile(profile);
    const testing = options.testing ?? {};
    const { client = new ExpediaClient(), store = withExpediaProfile, clock = systemClock } = testing;
    const attempts = testing.attempts ?? (testing.store ? noAttempts : attemptFiles(profilesDir));
    const monotonic = clock.monotonic ?? clock.now;
    // Set at the first busy open: when this call began waiting (wall clock, as
    // the attempt records are), the deadline that only ever moves later, and its fixed cap.
    let wait: { startMs: number; deadline: number; cap: number } | undefined;
    while (true) {
      let started = false;
      try {
        return await store(
          profile,
          (tx) => {
            started = true;
            // Decided before this call writes anything of its own.
            const stored = wait && attempts.read(profile);
            const joined = stored && wait && overlapped(stored, wait.startMs, clock.now()) ? stored.outcome : undefined;
            if (joined !== undefined) trace({ ...ACCESS_TRACE, step: "attempt-joined", phase: "point", cause: joined });
            return work({
              attempts,
              joined,
              profile,
              tx,
              client,
              now: clock.now,
              sleep: clock.sleep,
              stage: (stage) => options.onStage?.(stage),
              live: () => {
                if (tx.signal.aborted) throw tx.signal.reason instanceof StoreError ? tx.signal.reason : new StoreError("cancelled");
              },
            });
          },
          { signal: options.signal },
        );
      } catch (error) {
        const busyAtOpen = !started && error instanceof StoreError && error.kind === "busy";
        if (!busyAtOpen) throw error;
        if (!wait) {
          const first = monotonic();
          wait = { startMs: clock.now(), deadline: first + BUSY_WAIT_MS, cap: first + VERIFY_WINDOW_MS + BUSY_WAIT_MS };
        }
        // Another call's attempt still inside its window keeps this call waiting to that window's end; one
        // whose end lies beyond a whole window from now is not trusted to extend anything.
        const stored = attempts.read(profile);
        const wallMs = clock.now();
        const pending =
          stored?.outcome === "pending" && stored.untilMs >= wallMs && stored.untilMs <= wallMs + VERIFY_WINDOW_MS;
        if (pending) wait.deadline = Math.max(wait.deadline, Math.min(wait.cap, monotonic() + (stored.untilMs - wallMs)));
        if (monotonic() + BUSY_RETRY_MS > wait.deadline) throw pending ? new ExpediaAccessError("verification-pending") : error;
      }
      await clock.sleep(BUSY_RETRY_MS, options.signal);
    }
  } catch (error) {
    if (
      error instanceof ExpediaAccessError ||
      error instanceof StoreError ||
      error instanceof ExpediaError ||
      error instanceof ExpediaPromptError
    ) {
      throw error;
    }
    throw new ExpediaAccessError("unexpected");
  }
}

const authExpired = (error: unknown) => error instanceof ExpediaError && error.kind === "auth-expired";

const sameContact = (left: string, right: string) => left.trim().toLowerCase() === right.trim().toLowerCase();

/** The tenant behind a token must be this tenant, the enrolled email contact, and active. */
function proveIdentity(tenant: TenantStatusResponse, contact: string, tenantId: string): void {
  const { tenant_id, contact: provided, contact_type, status } = tenant as Partial<Record<keyof TenantStatusResponse, unknown>>;
  if (typeof tenant_id !== "string" || typeof provided !== "string" || typeof contact_type !== "string" || typeof status !== "string") {
    throw new ExpediaAccessError("identity-unreadable");
  }
  if (tenant_id !== tenantId) throw new ExpediaAccessError("tenant-mismatch");
  if (contact_type !== "email") throw new ExpediaAccessError("contact-type-mismatch");
  if (!sameContact(provided, contact)) throw new ExpediaAccessError("contact-mismatch");
  if (status !== "active") throw new ExpediaAccessError("tenant-inactive");
}

async function enrolledRecord({ tx, live }: AccessContext): Promise<ExpediaRecord> {
  live();
  const record = await tx.read();
  if (!record) throw new ExpediaAccessError("not-enrolled");
  return record;
}

/** The saved token once it proved the enrolled identity; undefined when access is absent or Expedia calls it expired. */
async function provenSavedToken(context: AccessContext, record: ExpediaRecord): Promise<string | undefined> {
  const { client, tx, stage, live } = context;
  const saved = record.access;
  if (!saved) {
    stage("saved-access-absent");
    return undefined;
  }
  live();
  let tenant: TenantStatusResponse;
  try {
    tenant = await client.tenant(saved.token, tx.signal);
  } catch (error) {
    if (!authExpired(error)) throw error;
    stage("saved-access-expired");
    return undefined;
  }
  proveIdentity(tenant, record.contact, saved.tenant_id);
  stage("saved-access-verified");
  return saved.token;
}

// Value-free request-trace points for the mailbox wait (domain_api/request-trace.ts).
// Each carries only a closed status, error kind or end cause and a look count:
// never the code, the contact, a digest or any reply text. A value outside these
// closed sets becomes `unrecognized`. Both maps fail to compile if their type
// gains or loses a value.
const MAIL_STATUSES: Record<MailCodeSearch["status"], true> = {
  found: true,
  "not-yet": true,
  "ambiguous-message": true,
  unreadable: true,
  "no-mailbox": true,
  "ambiguous-mailbox": true,
  "mailbox-mismatch": true,
  "login-required": true,
  unavailable: true,
  cancelled: true,
};
const MAIL_ERRORS: Record<MailCodeErrorKind, true> = {
  cancelled: true,
  timeout: true,
  "helper-failed": true,
  "invalid-request": true,
  "cleanup-unconfirmed": true,
};
const closed = (value: unknown, known: Record<string, true>): string =>
  typeof value === "string" && Object.hasOwn(known, value) ? value : "unrecognized";
const ACCESS_TRACE = { source: "expedia", operation: "search", stage: "sign-in" } as const;

/** Why the mailbox wait ended without rejecting. */
export type MailLookupEnd = "found" | "miss" | "window-ended";

/**
 * @internal The point after one mailbox lookup: the helper's reply status as
 * `cause`, or the lookup's own error kind as `error`, and the looks so far.
 */
export function mailLookupPoint(answer: MailCodeSearch | MailCodeError, looks: number): TraceRecord {
  return {
    ...ACCESS_TRACE,
    step: "mail-lookup",
    phase: "point",
    ...(answer instanceof MailCodeError
      ? { error: closed(answer.kind, MAIL_ERRORS) }
      : { cause: closed(answer?.status, MAIL_STATUSES) }),
    counts: { looks },
  };
}

/** @internal The end of the mailbox wait, with or without a code. */
export function mailLookupEnd(cause: MailLookupEnd, looks: number): TraceRecord {
  return { ...ACCESS_TRACE, step: "mail-lookup", phase: "end", cause: closed(cause, MAIL_ENDS), counts: { looks } };
}
const MAIL_ENDS: Record<MailLookupEnd, true> = { found: true, miss: true, "window-ended": true };

const PROOF_STATUSES: Record<MailProof["status"], true> = {
  bound: true,
  "no-mailbox": true,
  "ambiguous-mailbox": true,
  "mailbox-mismatch": true,
  "login-required": true,
  unavailable: true,
  cancelled: true,
};

/**
 * @internal The point after the mailbox check (`mail-proof`) or the Google
 * renewal (`mail-renew`): the helper's closed reply status as `cause`, or the
 * request's own error kind as `error`.
 */
export function mailAccessPoint(step: "mail-proof" | "mail-renew", answer: MailProof | MailCodeError): TraceRecord {
  return {
    ...ACCESS_TRACE,
    step,
    phase: "point",
    ...(answer instanceof MailCodeError
      ? { error: closed(answer.kind, MAIL_ERRORS) }
      : { cause: closed(answer?.status, PROOF_STATUSES) }),
  };
}

/**
 * The emailed code, read from the owner's own mailbox, or undefined when it
 * was not found. It looks again, after a pause, only while the
 * email has not arrived, and never past `untilMs`. Any other miss, and a
 * lookup that timed out or could not run with its helper confirmed gone, ends
 * the looking. Cancellation (the caller's or one the helper reports), a fenced
 * transaction and a helper that had to be stopped by force reject instead:
 * they are never "no email".
 */
async function mailedCode(
  { tx, now, sleep, live }: AccessContext,
  contact: string,
  notBeforeMs: number,
  untilMs: number,
  find: typeof findCode,
): Promise<string | undefined> {
  let looks = 0;
  const ended = (cause: MailLookupEnd): undefined => {
    trace(mailLookupEnd(cause, looks));
    return undefined;
  };
  while (true) {
    live();
    if (untilMs - now() < 1) return ended("window-ended");
    let reply: MailCodeSearch;
    try {
      looks += 1;
      reply = await find(contact, notBeforeMs, { signal: tx.signal, deadline: untilMs });
    } catch (error) {
      if (error instanceof MailCodeError) trace(mailLookupPoint(error, looks));
      live();
      if (!(error instanceof MailCodeError)) throw error;
      if (error.kind === "cancelled") throw new StoreError("cancelled");
      if (error.kind === "cleanup-unconfirmed") throw new ExpediaAccessError("mail-cleanup-unconfirmed");
      ended("miss");
      throw new ExpediaAccessError("code-email-unread");
    }
    trace(mailLookupPoint(reply, looks));
    // An answer that arrives with a cancellation or a lost lock is not used.
    live();
    if (reply.status === "found") {
      trace(mailLookupEnd("found", looks));
      return reply.code;
    }
    if (reply.status === "cancelled") throw new StoreError("cancelled");
    // Only "not yet" means the mailbox was read and the email was not there.
    if (reply.status !== "not-yet") {
      ended("miss");
      throw new ExpediaAccessError("code-email-unread");
    }
    // A pause that leaves no time for another look is not taken.
    if (untilMs - now() <= MAIL_RETRY_MS) return ended("window-ended");
    await sleep(MAIL_RETRY_MS, tx.signal);
  }
}

/** The mailbox helper's three requests: the production helper, or the test's stand-ins. */
interface Mailbox {
  prove: typeof proveMailbox;
  renew: typeof renewMailbox;
  find: typeof findCode;
}

const NO_MAILBOX = async () => ({ status: "no-mailbox" }) as const;

function mailboxOf(testing: AccessTesting | undefined): Mailbox {
  if (!testing) return { prove: proveMailbox, renew: renewMailbox, find: findCode };
  return { prove: testing.proveMailbox ?? NO_MAILBOX, renew: testing.renewMailbox ?? NO_MAILBOX, find: testing.findCode ?? NO_MAILBOX };
}

/** One mailbox-helper request's answer, or its own error; a cancellation or a forced stop rejects. */
async function proofOf(request: () => Promise<MailProof>, step: "mail-proof" | "mail-renew", live: () => void): Promise<MailProof["status"] | MailCodeErrorKind> {
  let answer: MailProof | MailCodeError;
  try {
    answer = await request();
  } catch (error) {
    if (!(error instanceof MailCodeError)) throw error;
    answer = error;
  }
  trace(mailAccessPoint(step, answer));
  // An answer that arrives with a cancellation or a lost lock is not used.
  live();
  const outcome = answer instanceof MailCodeError ? answer.kind : answer.status;
  if (outcome === "cancelled") throw new StoreError("cancelled");
  if (outcome === "cleanup-unconfirmed") throw new ExpediaAccessError("mail-cleanup-unconfirmed");
  return outcome;
}

/**
 * Proves that the one Google connection the contact selects reads that
 * mailbox, before Expedia is asked for anything. When that connection's saved
 * login has expired, the person is told and renews it once, through that
 * connection's own Google sign-in, in at most two minutes; the account signed
 * in must be the connected one. Nothing here creates a connection or switches
 * accounts. Anything short of a readable mailbox rejects, and no code is requested.
 */
async function readableMailbox(context: AccessContext, contact: string, mailbox: Mailbox, options: AccessOptions, windowEndMs: number): Promise<void> {
  const { tx, now, live } = context;
  live();
  const proved = await proofOf(() => mailbox.prove(contact, { signal: tx.signal, deadline: windowEndMs }), "mail-proof", live);
  if (proved === "bound") return;
  if (proved === "no-mailbox" || proved === "ambiguous-mailbox" || proved === "mailbox-mismatch") throw new ExpediaAccessError("no-mailbox");
  if (proved !== "login-required") throw new ExpediaAccessError("mailbox-unreadable");
  await options.onMailboxSignIn?.();
  live();
  const deadline = Math.min(now() + MAIL_RENEW_MS, windowEndMs);
  const renewed = await proofOf(() => mailbox.renew(contact, { signal: tx.signal, deadline }), "mail-renew", live);
  // Timed out, failed, or signed in to another account: the sign-in did not give this mailbox back.
  if (renewed !== "bound") throw new ExpediaAccessError("mail-sign-in-unfinished");
}

/**
 * A readable mailbox, then one request for a code, the code from the mailbox,
 * proof of the newly issued access, then its save, all within one window. The
 * code is submitted once, and the mailbox is not read again after it.
 */
async function recoveredToken(
  context: AccessContext,
  record: ExpediaRecord,
  options: AccessOptions,
): Promise<string> {
  const { profile, tx, live, now, attempts } = context;
  live();
  const startedMs = now();
  const begun = { startedMs, untilMs: startedMs + VERIFY_WINDOW_MS };
  // Written before the mailbox check and the code request, so a call waiting on this lock can tell it joined this attempt.
  attempts.write(profile, { ...begun, outcome: "pending", endedMs: null });
  let ended = false;
  const end = (outcome: AttemptOutcome) => {
    if (ended) return;
    ended = true;
    try {
      attempts.write(profile, { ...begun, outcome, endedMs: now() });
    } catch {
      // The record stays pending; a waiter then counts the attempt as running to its window's end and requests no code.
    }
  };
  // A fence (cancellation included) kills the lock holder in the same tick: the outcome is written
  // synchronously here, before any waiter can start a helper and take the lock.
  const fenced = () => end(failureKind(tx.signal.reason) === "cancelled" ? "cancelled" : "unconfirmed");
  tx.signal.addEventListener("abort", fenced, { once: true });
  try {
    const token = await requestedToken(context, record, options, begun.untilMs);
    end("verified");
    return token;
  } catch (error) {
    const kind = failureKind(error);
    end(kind === "cancelled" ? "cancelled" : FAILED_KINDS.has(kind) ? "failed" : "unconfirmed");
    throw error;
  } finally {
    tx.signal.removeEventListener("abort", fenced);
  }
}

/** Attempt outcomes recorded as `failed`: the attempt ended for certain, without new access. */
const FAILED_KINDS: ReadonlySet<AccessFailureKind> = new Set([
  "verification-failed",
  "mail-sign-in-unfinished",
  "mailbox-required",
  "mailbox-unreadable",
  "code-email-missing",
  "code-email-unread",
]);

/** The body of `recoveredToken`, from the mailbox check to the saved access. */
async function requestedToken(
  context: AccessContext,
  record: ExpediaRecord,
  options: AccessOptions,
  windowEndMs: number,
): Promise<string> {
  const { client, tx, stage, live, now } = context;
  const mailbox = mailboxOf(options.testing);
  await readableMailbox(context, record.contact, mailbox, options, windowEndMs);

  live();
  // Only an email that arrives from here on can carry the code requested next.
  const notBeforeMs = now();
  await client.signup(record.contact, tx.signal);
  stage("verification-requested");
  // The 45 seconds of looks start once Expedia accepted the request, after any Google sign-in.
  const lookUntilMs = Math.min(now() + MAIL_WINDOW_MS, windowEndMs);
  const mailed = await mailedCode(context, record.contact, notBeforeMs, lookUntilMs, mailbox.find);
  if (mailed === undefined) throw new ExpediaAccessError("code-email-missing");
  stage("mail-code-found");
  live();
  stage("code-submitted");
  const issued = await client.verify(record.contact, mailed, tx.signal);

  // A profile that was ever verified stays with that tenant, even after its access expired.
  if (record.access && issued.tenant_id !== record.access.tenant_id) throw new ExpediaAccessError("tenant-mismatch");
  live();
  let tenant: TenantStatusResponse;
  try {
    tenant = await client.tenant(issued.token, tx.signal);
  } catch (error) {
    throw authExpired(error) ? new ExpediaAccessError("new-access-rejected") : error;
  }
  proveIdentity(tenant, record.contact, issued.tenant_id);
  stage("new-access-verified");

  live();
  await tx.saveAccess(
    { generation: record.generation, contact: record.contact },
    {
      token: issued.token,
      tenant_id: issued.tenant_id,
      // The tenant proof above was sent with this token as a Bearer credential; the metadata's spelling is not persisted.
      token_kind: "bearer",
      // Expedia's own value or none: the store validates it, and no expiry is assumed.
      expires_at: issued.expires_at ?? null,
      verified_at: new Date(now()).toISOString(),
    },
  );
  stage("access-saved");
  return issued.token;
}

/**
 * The access of a call that waited through another call's verification
 * attempt: that attempt's saved access once it proves the identity again. Any
 * other outcome, or a saved access that no longer proves it, is
 * verification-failed. It never requests a code: one attempt sends one email.
 */
async function joinedToken(context: AccessContext, record: ExpediaRecord): Promise<string> {
  const token = context.joined === "verified" ? await provenSavedToken(context, record) : undefined;
  if (token === undefined) throw new ExpediaAccessError("joined-verification-unfinished");
  return token;
}

function search<T>(
  profile: string,
  options: AccessOptions,
  content: (context: AccessContext, token: string) => Promise<T>,
): Promise<T> {
  return inProfile(profile, options, async (context) => {
    const record = await enrolledRecord(context);
    const token = context.joined === undefined
      ? (await provenSavedToken(context, record)) ?? (await recoveredToken(context, record, options))
      : await joinedToken(context, record);
    context.live();
    context.stage("content-dispatched");
    let response: T;
    try {
      response = await content(context, token);
    } catch (error) {
      // The access was proven moments ago: no second verification and no second search.
      throw authExpired(error) ? new ExpediaAccessError("access-expired") : error;
    }
    context.stage("content-returned");
    return response;
  });
}

/**
 * Searches stays with the profile's verified access and resolves with Expedia's
 * response, unchanged. The search is sent at most once per call.
 */
export function searchStays(profile: string, request: SearchStaysRequest, options: AccessOptions): Promise<SearchStaysResponse> {
  return search(profile, options, ({ client, tx }, token) => client.searchStays(token, request, tx.signal));
}

/** Searches flights; otherwise as `searchStays`. */
export function searchFlights(
  profile: string,
  request: SearchFlightsRequest,
  options: AccessOptions,
): Promise<SearchFlightsResponse> {
  return search(profile, options, ({ client, tx }, token) => client.searchFlights(token, request, tx.signal));
}

/**
 * Read-only connection check: resolves when the saved access proves the
 * enrolled identity. Absent or expired access rejects as
 * `verification-required`. It never checks the mailbox, requests a code or saves.
 */
export function checkAccess(profile: string, options: Pick<AccessOptions, "signal" | "onStage" | "testing">): Promise<void> {
  return inProfile(profile, options, async (context) => {
    const record = await enrolledRecord(context);
    if ((await provenSavedToken(context, record)) === undefined) throw new ExpediaAccessError("verification-required");
  });
}
