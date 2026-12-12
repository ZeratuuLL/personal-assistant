import { ExpediaClient } from "./client.js";
import {
  StoreError,
  withExpediaProfile,
  type ExpediaRecord,
  type ProfileTransaction,
  type StoreErrorKind,
} from "./credential-store.js";
import { ExpediaError, type ExpediaErrorKind } from "./errors.js";
import { findCode, MailCodeError, type MailCodeSearch } from "./mail-code.js";
import { askCode, ExpediaPromptError, type PromptFailureKind, type PromptOptions } from "./prompt.js";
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
// code is read from the owner's own mailbox when it can be; otherwise a dialog
// asks for it. Nothing here enrolls or changes a contact, and nothing clears
// saved access.

/**
 * One absolute window: at enrollment, for the email; in a search, from the
 * accepted request for a code, for the mailbox lookups and every code entry.
 */
export const DIALOG_WINDOW_MS = 600_000;
/** The first part of that window in which the owner's mailbox is watched for the code before the dialog asks. */
const MAIL_WINDOW_MS = 45_000;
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
  | "verification-required"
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
  "code-unusable": ["verification-failed", "The entered Expedia verification code was empty or malformed; it was not submitted."],
  "mail-cleanup-unconfirmed": ["verification-failed", "The Expedia verification email helper had to be stopped by force; no code was submitted and nothing was saved or searched."],
  "new-access-rejected": ["verification-failed", "Expedia did not accept the access it had just issued; nothing was saved or searched."],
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
 * only with ExpediaAccessError, ExpediaError, StoreError or ExpediaPromptError;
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
 * - `mail-code-found`: the code was read from the owner's own mailbox; no dialog has opened.
 * - `code-submitted`: one code, read from the mailbox or entered, is about to be submitted, once.
 * - `code-rejected`: Expedia rejected it with attempts remaining; the dialog opens or reopens.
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
  | "code-rejected"
  | "new-access-verified"
  | "access-saved"
  | "content-dispatched"
  | "content-returned";

/** @internal Replaceable collaborators. Only a caller's code can pass them: no argument, environment variable or file selects one. */
export interface AccessTesting {
  client?: Pick<ExpediaClient, "signup" | "verify" | "tenant" | "searchStays" | "searchFlights">;
  askCode?: (options: PromptOptions) => Promise<string>;
  /**
   * Replaces the mailbox lookup. A caller that replaces the code dialog without
   * giving this reads no mailbox at all: its dialog is the only source of a code.
   */
  findCode?: typeof findCode;
  askEmail?: (options: PromptOptions) => Promise<string>;
  store?: typeof withExpediaProfile;
  clock?: { now(): number; sleep(ms: number, signal: AbortSignal): Promise<void> };
}

export interface AccessOptions {
  /** Cancels the whole operation: pending calls and dialogs stop, and nothing is verified, saved or searched afterwards. */
  signal: AbortSignal;
  /**
   * Called at most once per search, and only when a person has to enter the
   * code: immediately before the code dialog first opens. A search whose code
   * was read from the mailbox and accepted never calls it. The caller reports
   * `verificationReadyLine(profile)` as the request's readiness.
   */
  onVerificationReady?: () => void | Promise<void>;
  /** Private observer; see `AccessStage`. It must not throw. */
  onStage?: (stage: AccessStage) => void;
  /** @internal */
  testing?: AccessTesting;
}

/**
 * The readiness line of a search that is waiting for a code: this fixed text
 * and the validated profile name, nothing else. It means Expedia has emailed a
 * code to the profile's enrolled contact, the code was not taken from the
 * mailbox (or Expedia rejected that one with attempts left), and a dialog on
 * this Mac is about to ask for it. The dialog has what is left of the ten
 * minutes that began when Expedia accepted the request for the code.
 */
export function verificationReadyLine(profile: string): string {
  return `Enter the Expedia verification code for profile '${validProfile(profile)}' in the dialog on this Mac. This request will resume automatically; press Cancel in the dialog to cancel.`;
}

function validProfile(profile: string): string {
  if (typeof profile !== "string" || !PROFILE_PATTERN.test(profile)) throw new ExpediaAccessError("invalid-profile");
  return profile;
}

const systemClock: NonNullable<AccessTesting["clock"]> = {
  now: () => Date.now(),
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
  /** Rejects once the transaction is fenced. Called before every provider call, dialog and save. */
  live(): void;
}

/**
 * @internal Runs `work` in one transaction of `profile`. A profile that is busy
 * at open is retried once a second for at most thirty seconds; nothing else is
 * ever retried. Rejects only with the four value-free error classes.
 */
export async function inProfile<T>(
  profile: string,
  options: Pick<AccessOptions, "signal" | "onStage" | "testing">,
  work: (context: AccessContext) => Promise<T>,
): Promise<T> {
  try {
    validProfile(profile);
    const { client = new ExpediaClient(), store = withExpediaProfile, clock = systemClock } = options.testing ?? {};
    const giveUpAt = clock.now() + BUSY_WAIT_MS;
    while (true) {
      let started = false;
      try {
        return await store(
          profile,
          (tx) => {
            started = true;
            return work({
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
        if (!busyAtOpen || clock.now() + BUSY_RETRY_MS > giveUpAt) throw error;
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

/**
 * The emailed code, read from the owner's own mailbox, or undefined when the
 * dialog has to ask for it. It looks again, after a pause, only while the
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
  while (true) {
    live();
    if (untilMs - now() < 1) return undefined;
    let reply: MailCodeSearch;
    try {
      reply = await find(contact, notBeforeMs, { signal: tx.signal, deadline: untilMs });
    } catch (error) {
      live();
      if (!(error instanceof MailCodeError)) throw error;
      if (error.kind === "cancelled") throw new StoreError("cancelled");
      if (error.kind === "cleanup-unconfirmed") throw new ExpediaAccessError("mail-cleanup-unconfirmed");
      return undefined;
    }
    // An answer that arrives with a cancellation or a lost lock is not used.
    live();
    if (reply.status === "found") return reply.code;
    if (reply.status === "cancelled") throw new StoreError("cancelled");
    if (reply.status !== "not-yet") return undefined;
    // A pause that leaves no time for another look is not taken.
    if (untilMs - now() <= MAIL_RETRY_MS) return undefined;
    await sleep(MAIL_RETRY_MS, tx.signal);
  }
}

/** Submits one code, once. Undefined only when Expedia rejected it and reports attempts left. */
async function submitted(
  { client, tx, stage, live }: AccessContext,
  contact: string,
  code: string,
): Promise<VerificationResponse | undefined> {
  live();
  stage("code-submitted");
  try {
    return await client.verify(contact, code, tx.signal);
  } catch (error) {
    const mayReenter =
      error instanceof ExpediaError && error.kind === "verification-rejected" && (error.attemptsRemaining ?? 0) > 0;
    if (!mayReenter) throw error;
    stage("code-rejected");
    return undefined;
  }
}

/**
 * One request for a code, the code from the mailbox or from the person within
 * one window, proof of the newly issued access, then its save. Every code is
 * submitted once. The mailbox gives at most one code and is not read again
 * after it. The dialog opens only when the mailbox gave none, or when Expedia
 * rejected that one and reports attempts left; it reopens only on the same
 * kind of rejection.
 */
async function recoveredToken(
  context: AccessContext,
  record: ExpediaRecord,
  options: AccessOptions,
): Promise<string> {
  const { profile, client, tx, stage, live, now } = context;
  live();
  // Only an email that arrives from here on can carry the code requested next.
  const notBeforeMs = now();
  await client.signup(record.contact, tx.signal);
  stage("verification-requested");
  const requestedMs = now();
  const deadlineMs = requestedMs + DIALOG_WINDOW_MS;

  const ask = options.testing?.askCode ?? askCode;
  const find = options.testing?.findCode ?? (options.testing?.askCode ? undefined : findCode);
  let issued: VerificationResponse | undefined;
  const mailed = find && (await mailedCode(context, record.contact, notBeforeMs, requestedMs + MAIL_WINDOW_MS, find));
  if (mailed !== undefined) {
    stage("mail-code-found");
    issued = await submitted(context, record.contact, mailed);
  }
  if (!issued) {
    // Only now is a person needed; the dialog keeps the window that began at the request.
    live();
    await options.onVerificationReady?.();
    while (!issued) {
      live();
      let code: string;
      try {
        code = await ask({ profile, signal: tx.signal, deadlineMs });
      } catch (error) {
        if (error instanceof ExpediaPromptError && error.kind === "invalid-answer") throw new ExpediaAccessError("code-unusable");
        throw error;
      }
      issued = await submitted(context, record.contact, code);
    }
  }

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

function search<T>(
  profile: string,
  options: AccessOptions,
  content: (context: AccessContext, token: string) => Promise<T>,
): Promise<T> {
  return inProfile(profile, options, async (context) => {
    const record = await enrolledRecord(context);
    const token =
      (await provenSavedToken(context, record)) ?? (await recoveredToken(context, record, options));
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
 * `verification-required`. It never requests a code, opens a dialog or saves.
 */
export function checkAccess(profile: string, options: Pick<AccessOptions, "signal" | "onStage" | "testing">): Promise<void> {
  return inProfile(profile, options, async (context) => {
    const record = await enrolledRecord(context);
    if ((await provenSavedToken(context, record)) === undefined) throw new ExpediaAccessError("verification-required");
  });
}
