/*
Copyright 2026 Expedia Group, Inc.

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.

Modified for Personal Assistant: adapted from src/errors.ts of
ExpediaGroup/expedia-openclaw at b1ce841e98e31f058c5c8372ec1a2cb10d417e46.
Replaced the provider-message error and model-facing text with a closed set of
safe fields, deterministic endpoint-scoped classification and fixed messages.
HTTP 403 and 429 are never treated as expired access. See packages/expedia/NOTICE.
*/

export type ExpediaEndpoint = "signup" | "verify" | "tenant" | "stays" | "flights";

export type ExpediaErrorKind =
  | "cancelled"
  | "network"
  | "unexpected"
  | "rate-limited"
  | "refused"
  | "unavailable"
  | "verification-rejected"
  | "verification-expired"
  | "verification-locked"
  | "signup-rejected"
  | "invalid-request"
  | "ambiguous-destination"
  | "auth-expired";

const MESSAGES: Record<ExpediaErrorKind, string> = {
  cancelled: "The Expedia request was cancelled.",
  network: "Expedia could not be reached or did not respond in time.",
  unexpected: "Expedia returned an unexpected response.",
  "rate-limited": "Expedia's request limit or quota was reached.",
  refused: "Expedia refused the request.",
  unavailable: "The Expedia service is temporarily unavailable.",
  "verification-rejected": "Expedia rejected the verification code.",
  "verification-expired": "The Expedia verification code expired.",
  "verification-locked": "Expedia locked the verification after too many incorrect codes.",
  "signup-rejected": "Expedia rejected the contact address.",
  "invalid-request": "Expedia rejected the search request.",
  "ambiguous-destination": "Expedia matched more than one destination.",
  "auth-expired": "Expedia access is missing, expired or invalid.",
};

export interface ExpediaErrorFields {
  kind: ExpediaErrorKind;
  endpoint: ExpediaEndpoint;
  status?: number;
  providerCode?: string;
  retryAfterSeconds?: number;
  attemptsRemaining?: number;
  candidates?: string[];
}

/** Carries only closed, sanitized fields; never provider text or request values. */
export class ExpediaError extends Error {
  readonly kind: ExpediaErrorKind;
  readonly endpoint: ExpediaEndpoint;
  readonly status?: number;
  readonly providerCode?: string;
  readonly retryAfterSeconds?: number;
  readonly attemptsRemaining?: number;
  readonly candidates?: readonly string[];

  constructor(fields: ExpediaErrorFields) {
    super(MESSAGES[fields.kind]);
    this.name = "ExpediaError";
    this.kind = fields.kind;
    this.endpoint = fields.endpoint;
    this.status = fields.status;
    this.providerCode = fields.providerCode;
    this.retryAfterSeconds = fields.retryAfterSeconds;
    this.attemptsRemaining = fields.attemptsRemaining;
    this.candidates = fields.candidates;
  }
}

const QUOTA_CODES = new Set(["tenant_quota_exceeded", "global_quota_exceeded", "signup_rate_limited"]);
const REFUSED_CODES = new Set(["forbidden", "tenant_suspended"]);
const UNAVAILABLE_CODES = new Set(["upstream_error", "upstream_unavailable", "upstream_timeout", "internal_error"]);
const VERIFICATION_CODES = new Map<string, ExpediaErrorKind>([
  ["code_invalid", "verification-rejected"],
  ["code_expired", "verification-expired"],
  ["code_attempts_exceeded", "verification-locked"],
]);
const SIGNUP_REJECTED_CODES = new Set(["invalid_email", "invalid_phone", "disposable_email"]);
const INVALID_REQUEST_CODES = new Set(["invalid_request", "missing_field", "destination_not_found"]);
const AUTH_CODES = new Set([
  "unauthorized",
  "token_expired",
  "token_invalid",
  "token_missing",
  "authentication_required",
  "auth_failed",
]);

/**
 * First match wins. Status-level refusal, quota and outage beat any body code;
 * known non-expiry codes beat HTTP 401; endpoint-specific codes on another
 * endpoint are unexpected, even with HTTP 401; signup and verification never
 * report expired access.
 */
function classifyKind(endpoint: ExpediaEndpoint, status: number, code: string): ExpediaErrorKind {
  if (status === 429) return "rate-limited";
  if (status === 403) return "refused";
  if (status >= 500) return "unavailable";
  if (QUOTA_CODES.has(code)) return "rate-limited";
  if (REFUSED_CODES.has(code)) return "refused";
  if (UNAVAILABLE_CODES.has(code)) return "unavailable";
  const search = endpoint === "stays" || endpoint === "flights";
  const verification = VERIFICATION_CODES.get(code);
  if (verification) return endpoint === "verify" ? verification : "unexpected";
  if (SIGNUP_REJECTED_CODES.has(code)) return endpoint === "signup" || endpoint === "verify" ? "signup-rejected" : "unexpected";
  if (INVALID_REQUEST_CODES.has(code)) return search ? "invalid-request" : "unexpected";
  if (code === "destination_ambiguous") return endpoint === "stays" ? "ambiguous-destination" : "unexpected";
  if ((endpoint === "tenant" || search) && (status === 401 || AUTH_CODES.has(code))) return "auth-expired";
  return "unexpected";
}

const MAX_CANDIDATES = 10;
const MAX_CANDIDATE_LENGTH = 200;
const MAX_ATTEMPTS_REMAINING = 100;

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function safeCandidates(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const candidates: string[] = [];
  for (const item of value) {
    if (candidates.length === MAX_CANDIDATES) break;
    if (typeof item !== "string") continue;
    const text = item.replace(/[\p{Cc}\p{Cf}]/gu, "").trim().slice(0, MAX_CANDIDATE_LENGTH);
    if (text) candidates.push(text);
  }
  return candidates.length ? candidates : undefined;
}

/** Classifies a completed non-2xx response from its status and parsed body (undefined if not JSON). */
export function classifyFailure(endpoint: ExpediaEndpoint, status: number, body: unknown): ExpediaError {
  const envelope = record(record(body)?.error);
  const code = typeof envelope?.code === "string" ? envelope.code : undefined;
  const kind = classifyKind(endpoint, status, code ?? "");
  const details = record(envelope?.details);
  const retryAfter = envelope?.retry_after_seconds;
  const attempts = details?.attempts_remaining;
  return new ExpediaError({
    kind,
    endpoint,
    status,
    providerCode: code !== undefined && /^[a-z_]{1,64}$/.test(code) ? code : undefined,
    retryAfterSeconds:
      typeof retryAfter === "number" && Number.isFinite(retryAfter) && retryAfter >= 0 ? retryAfter : undefined,
    attemptsRemaining:
      Number.isInteger(attempts) && (attempts as number) >= 0 && (attempts as number) <= MAX_ATTEMPTS_REMAINING
        ? (attempts as number)
        : undefined,
    candidates: kind === "ambiguous-destination" ? safeCandidates(details?.candidates) : undefined,
  });
}
