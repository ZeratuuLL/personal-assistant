// The last verification attempt of one Expedia profile, so that a call that
// waited on the profile lock while another call verified does not request a
// second code. Only the lock holder writes the record, atomically, before its
// code request and again when the attempt ends; a waiter only reads it. The
// record is private: its times never reach a result, message or trace.
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export type AttemptOutcome = "pending" | "verified" | "failed" | "cancelled" | "unconfirmed";

/** Exactly these fields. `endedMs` is null only while the attempt is `pending`. */
export interface AttemptRecord {
  startedMs: number;
  untilMs: number;
  outcome: AttemptOutcome;
  endedMs: number | null;
}

/** @internal Reads and replaces one profile's record. `read` gives undefined for a missing, unreadable or malformed record. */
export interface AttemptStore {
  read(profile: string): AttemptRecord | undefined;
  write(profile: string, record: AttemptRecord): void;
}

const OUTCOMES: Record<AttemptOutcome, true> = { pending: true, verified: true, failed: true, cancelled: true, unconfirmed: true };
const KEYS = ["endedMs", "outcome", "startedMs", "untilMs"];
const time = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

/** The record, or undefined unless `value` is exactly a well-formed one. */
export function validAttempt(value: unknown): AttemptRecord | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const fields = value as Record<string, unknown>;
  if (Object.keys(fields).sort().join() !== KEYS.join()) return undefined;
  const { startedMs, untilMs, outcome, endedMs } = fields;
  if (!time(startedMs) || !time(untilMs) || untilMs < startedMs) return undefined;
  if (typeof outcome !== "string" || !Object.hasOwn(OUTCOMES, outcome)) return undefined;
  if (outcome === "pending" ? endedMs !== null : !time(endedMs) || endedMs < startedMs) return undefined;
  return { startedMs, untilMs, outcome: outcome as AttemptOutcome, endedMs: endedMs as number | null };
}

/**
 * Whether the stored attempt overlapped a call that first found the profile
 * busy at `waitStartMs` and acquired it at `acquiredMs`: exact interval
 * overlap, no slack. A pending attempt counts as running to its `untilMs`, so a
 * record a crashed holder left behind never reaches past its own window.
 */
export function overlapped(record: AttemptRecord, waitStartMs: number, acquiredMs: number): boolean {
  const end = record.outcome === "pending" ? record.untilMs : (record.endedMs as number);
  return record.startedMs <= acquiredMs && end >= waitStartMs;
}

/** @internal The file store: `<lockRoot>/.locks/expedia/<profile>.attempt`, next to the profile lock. */
export function attemptFiles(lockRoot: string): AttemptStore {
  const file = (profile: string) => path.join(lockRoot, ".locks", "expedia", `${profile}.attempt`);
  return {
    read(profile) {
      try {
        return validAttempt(JSON.parse(fs.readFileSync(file(profile), "utf8")));
      } catch {
        return undefined;
      }
    },
    write(profile, record) {
      const target = file(profile);
      const temporary = `${target}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
      try {
        fs.writeFileSync(temporary, JSON.stringify(record) + "\n", { mode: 0o600, flag: "wx" });
        fs.renameSync(temporary, target);
      } catch (error) {
        fs.rmSync(temporary, { force: true });
        throw error;
      }
    },
  };
}

/** For callers that replace the profile store without giving an attempt store: nothing is kept or found. */
export const noAttempts: AttemptStore = { read: () => undefined, write: () => {} };
