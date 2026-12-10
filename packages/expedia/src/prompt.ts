import { spawn } from "node:child_process";

/**
 * Private macOS dialogs for the Expedia contact email and verification code.
 *
 * The AppleScript program travels on the child's stdin and the entered value
 * returns on its stdout pipe. Arguments carry only the fixed script marker and
 * the validated profile name; the environment is fixed. Nothing is printed or
 * logged, and the child's stderr is discarded.
 */

export type PromptFailureKind =
  | "invalid-input"
  | "aborted"
  | "cancelled"
  | "login-timeout"
  | "invalid-answer"
  | "failed";

const MESSAGES: Record<PromptFailureKind, string> = {
  "invalid-input": "The Expedia dialog request was invalid.",
  aborted: "The Expedia dialog was stopped because the request was cancelled.",
  cancelled: "The Expedia dialog was cancelled.",
  "login-timeout": "The Expedia dialog was not answered in time.",
  "invalid-answer": "The Expedia dialog answer was empty, too long or contained control characters.",
  failed: "The Expedia dialog could not be shown or returned an unexpected result.",
};

/**
 * Carries only a closed kind and its fixed message: never the profile, the
 * entered value, dialog output or osascript diagnostics.
 *
 * - `invalid-input`: invalid profile name or deadline; no dialog was opened.
 * - `aborted`: the caller's signal aborted, before or during the dialog.
 * - `cancelled`: the person pressed Cancel.
 * - `login-timeout`: `deadlineMs` passed, before or during the dialog.
 * - `invalid-answer`: the entry was empty, too long or had control characters.
 * - `failed`: launch failure, abnormal exit, or malformed or oversized output.
 */
export class ExpediaPromptError extends Error {
  readonly kind: PromptFailureKind;

  constructor(kind: PromptFailureKind) {
    super(MESSAGES[kind]);
    this.name = "ExpediaPromptError";
    this.kind = kind;
  }
}

export interface PromptOptions {
  /** Expedia profile name (1-32 characters: segments of a-z, 0-9, _ or -, joined by single dots), shown in the dialog text. */
  profile: string;
  /** Request cancellation; aborting closes the dialog and terminates its process. */
  signal: AbortSignal;
  /**
   * Absolute end of the human-verification window, in `Date.now()`
   * milliseconds. Every dialog within one window receives the same value, so a
   * repeated prompt gets only the remaining time, never a new window.
   */
  deadlineMs: number;
}

type PromptKind = "code" | "email";

const PROMPTS: Record<PromptKind, { text: string; maxLength: number }> = {
  code: { text: "Enter the verification code Expedia sent for Personal Assistant profile ", maxLength: 32 },
  email: { text: "Enter the contact email address for Personal Assistant Expedia profile ", maxLength: 254 },
};

const PROFILE_PATTERN = /^(?=.{1,32}$)[a-z0-9_-]+(?:\.[a-z0-9_-]+)*$/;
const MAX_OUTPUT_BYTES = 1024;
const ANSWER_PREFIX = "answer:";
const DIALOG_ENV = { PATH: "/usr/bin:/bin", LANG: "en_US.UTF-8" };

/** @internal Test seam: the executable and any arguments preceding the fixed osascript arguments. */
export interface DialogLauncher {
  command: string;
  prefixArgs: readonly string[];
}

const OSASCRIPT: DialogLauncher = { command: "/usr/bin/osascript", prefixArgs: [] };

/** Asks for the Expedia verification code; resolves with the trimmed entry. */
export function askCode(options: PromptOptions): Promise<string> {
  return runDialog("code", options, OSASCRIPT);
}

/** Asks for the Expedia contact email; resolves with the trimmed entry. */
export function askEmail(options: PromptOptions): Promise<string> {
  return runDialog("email", options, OSASCRIPT);
}

/**
 * Plain StandardAdditions dialog. The giving-up bound closes the dialog itself
 * if this process dies before it can terminate the child.
 */
function dialogScript(text: string, giveUpSeconds: number): string {
  return [
    "on run argv",
    "\ttry",
    `\t\tset reply to display dialog ("${text}" & (item 1 of argv) & ".") default answer "" ` +
      `with title "Personal Assistant: Expedia" buttons {"Cancel", "OK"} default button "OK" ` +
      `cancel button "Cancel" giving up after ${giveUpSeconds}`,
    "\ton error number -128",
    '\t\treturn "cancelled"',
    "\tend try",
    '\tif gave up of reply then return "timeout"',
    `\treturn "${ANSWER_PREFIX}" & (text returned of reply)`,
    "end run",
    "",
  ].join("\n");
}

/** @internal Shared implementation of askCode/askEmail; tests inject a stub launcher. */
export function runDialog(kind: PromptKind, options: PromptOptions, launcher: DialogLauncher): Promise<string> {
  const { profile, signal, deadlineMs } = options;
  if (typeof profile !== "string" || !PROFILE_PATTERN.test(profile) || !Number.isFinite(deadlineMs)) {
    return Promise.reject(new ExpediaPromptError("invalid-input"));
  }
  if (signal.aborted) return Promise.reject(new ExpediaPromptError("aborted"));
  const remainingMs = deadlineMs - Date.now();
  if (remainingMs <= 0) return Promise.reject(new ExpediaPromptError("login-timeout"));
  const script = dialogScript(PROMPTS[kind].text, Math.ceil(remainingMs / 1000));

  return new Promise<string>((resolve, reject) => {
    const child = spawn(launcher.command, [...launcher.prefixArgs, "-", profile], {
      detached: true,
      env: DIALOG_ENV,
      stdio: ["pipe", "pipe", "ignore"],
    });
    const chunks: Buffer[] = [];
    let outputBytes = 0;
    let stopped: PromptFailureKind | undefined;
    let settled = false;

    const detach = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
    };
    // Kills the child's whole process group; rejection waits for "close".
    const stop = (reason: PromptFailureKind) => {
      if (stopped || settled) return;
      stopped = reason;
      detach();
      try {
        process.kill(-child.pid!, "SIGKILL");
      } catch {
        // The group has already exited; "close" still follows.
      }
    };
    const onAbort = () => stop("aborted");
    const timer = setTimeout(() => stop("login-timeout"), remainingMs);
    signal.addEventListener("abort", onAbort, { once: true });

    child.on("error", () => {
      // Without a pid the launch failed and no "close" is guaranteed.
      if (child.pid !== undefined || settled) return;
      settled = true;
      detach();
      reject(new ExpediaPromptError("failed"));
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      detach();
      if (stopped) return reject(new ExpediaPromptError(stopped));
      try {
        resolve(parseReply(kind, code, Buffer.concat(chunks)));
      } catch (error) {
        reject(error);
      }
    });
    child.stdout!.on("data", (chunk: Buffer) => {
      if (stopped) return;
      outputBytes += chunk.length;
      if (outputBytes > MAX_OUTPUT_BYTES) return stop("failed");
      chunks.push(chunk);
    });
    child.stdin!.on("error", () => {
      // The child exited before reading the script; "close" reports the outcome.
    });
    if (child.pid !== undefined) child.stdin!.end(script);
  });
}

const UTF8 = new TextDecoder("utf-8", { fatal: true });

function parseReply(kind: PromptKind, code: number | null, output: Buffer): string {
  if (code !== 0) throw new ExpediaPromptError("failed");
  let text: string;
  try {
    text = UTF8.decode(output);
  } catch {
    throw new ExpediaPromptError("failed");
  }
  const line = text.endsWith("\n") ? text.slice(0, -1) : text;
  if (line === "cancelled") throw new ExpediaPromptError("cancelled");
  if (line === "timeout") throw new ExpediaPromptError("login-timeout");
  if (!line.startsWith(ANSWER_PREFIX)) throw new ExpediaPromptError("failed");
  const answer = line.slice(ANSWER_PREFIX.length).trim();
  if (!answer || answer.length > PROMPTS[kind].maxLength || /[\p{Cc}\p{Cf}]/u.test(answer)) {
    throw new ExpediaPromptError("invalid-answer");
  }
  return answer;
}
