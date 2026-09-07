export const exitCodes = {
  SOURCE_REQUIRED: 14, UNSUPPORTED_SOURCE: 15, PROFILE_SOURCE_MISMATCH: 16, INVALID_INPUT: 2, PROFILE_NOT_FOUND: 3, PROFILE_BUSY: 4,
  TERMINAL_REQUIRED: 5, AUTH_FAILED: 6, AUTH_INTERACTION_REQUIRED: 7,
  SITE_CHANGED: 8, NO_RESULTS: 9, NETWORK_ERROR: 10, RATE_LIMITED: 11,
  UNEXPECTED_RESPONSE: 12, SEARCH_NOT_IMPLEMENTED: 13, ACCESS_CHALLENGE: 17, NON_JSON_RESPONSE: 18,
} as const;
export type ErrorCode = keyof typeof exitCodes;
const messages: Record<ErrorCode, string> = {
  ACCESS_CHALLENGE: "The flight endpoint returned an HTML access challenge instead of flight data. This does not establish an expired login. Stop automated retries; resolve the source access challenge before retrying.",
  NON_JSON_RESPONSE: "The flight endpoint returned HTML instead of flight data. This is an unexpected response format, not evidence of an expired login or changed flight schema.",
  SEARCH_NOT_IMPLEMENTED: "Session support is ready, but live flight result extraction is not implemented yet.",
  SOURCE_REQUIRED: "Select a source explicitly with --source. Run sources to list supported sources.",
  UNSUPPORTED_SOURCE: "This source is not supported. Run sources to list supported sources.",
  PROFILE_SOURCE_MISMATCH: "The profile metadata does not match the selected source and alias. Use a profile configured for this source.",
  INVALID_INPUT: "Invalid options. Run flight --help for usage.",
  PROFILE_NOT_FOUND: "The selected profile does not exist. Create it with profile add.",
  PROFILE_BUSY: "This profile is in use. Close its active harness session before retrying.",
  TERMINAL_REQUIRED: "Run auth login --source SOURCE --profile NAME in your own interactive terminal to sign in.",
  AUTH_FAILED: "Alaska did not accept the login. Check your credentials before retrying.",
  AUTH_INTERACTION_REQUIRED: "Alaska did not confirm access. Check diagnostic steps: session-signed-out indicates a signed-out page; session-challenge indicates verification; http-forbidden indicates an HTTP 403, which does not establish an expired login. Use auth check to reassess the saved session before requesting manual login.",
  SITE_CHANGED: "Alaska's page could not be recognized. The adapter needs updating; no fares were inferred.",
  NO_RESULTS: "Alaska reports no flights for this search.",
  NETWORK_ERROR: "Alaska could not be reached. Retry later.",
  RATE_LIMITED: "Searches are temporarily limited. Wait before retrying.",
  UNEXPECTED_RESPONSE: "The operation could not complete. No browser or credential details were printed.",
};
export class FlightError extends Error {
  constructor(public readonly code: ErrorCode) { super(messages[code]); }
}
export function renderError(error: unknown): { text: string; exitCode: number } {
  const safe = error instanceof FlightError ? error : new FlightError("UNEXPECTED_RESPONSE");
  return { text: `${safe.code}: ${safe.message}`, exitCode: exitCodes[safe.code] };
}
