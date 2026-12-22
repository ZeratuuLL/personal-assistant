import assert from "node:assert/strict";
import { test } from "node:test";

import { StoreError, type StoreErrorKind } from "../src/credential-store.js";
import { type ExpediaErrorKind } from "../src/errors.js";
import { ExpediaError, failureKind, verificationReadyLine, type AccessFailureKind } from "../src/index.js";
import { ExpediaPromptError, type PromptFailureKind } from "../src/prompt.js";

test("the readiness line names the profile, and an invalid profile name is refused", () => {
  assert.equal(
    verificationReadyLine("main"),
    "Enter the Expedia verification code for profile 'main' in the dialog on this Mac. This request will resume automatically; press Cancel in the dialog to cancel.",
  );
  assert.equal(verificationReadyLine("work_2-b").startsWith("Enter the Expedia verification code for profile 'work_2-b' "), true);
  assert.equal(verificationReadyLine("lifeng.wei").startsWith("Enter the Expedia verification code for profile 'lifeng.wei' "), true);
  for (const profile of ["", "Main", "a b", "a".repeat(33), ".main", "a..b"]) {
    assert.throws(() => verificationReadyLine(profile), (error) => failureKind(error) === "invalid-request");
  }
});

test("every provider, store and dialog failure has one closed kind", () => {
  const provider: Record<ExpediaErrorKind, AccessFailureKind> = {
    cancelled: "cancelled",
    network: "network",
    unexpected: "unexpected",
    "rate-limited": "rate-limited",
    refused: "refused",
    unavailable: "unavailable",
    "verification-rejected": "verification-failed",
    "verification-expired": "verification-failed",
    "verification-locked": "verification-failed",
    "signup-rejected": "setup-required",
    "invalid-request": "invalid-request",
    "ambiguous-destination": "ambiguous-destination",
    "auth-expired": "access-expired",
  };
  for (const [kind, expected] of Object.entries(provider)) {
    assert.equal(failureKind(new ExpediaError({ kind: kind as ExpediaErrorKind, endpoint: "stays" })), expected, kind);
  }
  const store: Record<StoreErrorKind, AccessFailureKind> = {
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
  for (const [kind, expected] of Object.entries(store)) {
    assert.equal(failureKind(new StoreError(kind as StoreErrorKind)), expected, kind);
  }
  const dialog: Record<PromptFailureKind, AccessFailureKind> = {
    "invalid-input": "invalid-request",
    aborted: "cancelled",
    cancelled: "cancelled",
    "login-timeout": "login-timeout",
    "invalid-answer": "invalid-request",
    failed: "unexpected",
  };
  for (const [kind, expected] of Object.entries(dialog)) {
    assert.equal(failureKind(new ExpediaPromptError(kind as PromptFailureKind)), expected, kind);
  }
  for (const other of [new Error("anything"), undefined, null, "text", { kind: "busy" }]) {
    assert.equal(failureKind(other), "unexpected");
  }
});
