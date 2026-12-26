import type { PricingSession } from './pricing.js';
export const exitCodes = {
  SELECTION_UNAVAILABLE:72, RESULTS_NOT_LOADED:73, PROFILE_CHOICE_REQUIRED:74,
  EXPEDIA_UNSUPPORTED:58, EXPEDIA_STORE_FAILED:59, EXPEDIA_VERIFICATION_FAILED:60, EXPEDIA_RATE_LIMITED:61,
  EXPEDIA_ACCESS_REFUSED:62, EXPEDIA_UNAVAILABLE:63, EXPEDIA_NETWORK_ERROR:64, EXPEDIA_VERIFICATION_PENDING:65, EXPEDIA_EMAIL_CHECK_REQUIRED:66,
  EXPEDIA_GOOGLE_SIGN_IN_UNFINISHED:67, EXPEDIA_MAILBOX_REQUIRED:68, EXPEDIA_CODE_EMAIL_NOT_FOUND:69, EXPEDIA_MAILBOX_UNREADABLE:70, EXPEDIA_CODE_EMAIL_UNREADABLE:71,
  LOGIN_TIMEOUT:57,
  KEYCHAIN_ACCESSOR_UPDATE_REQUIRED:56,
  KEYCHAIN_AUTHORIZATION_INCOMPLETE:55,
  KEYCHAIN_INVALID_PAYLOAD:54,
  KEYCHAIN_MIGRATION_CLEANUP_PENDING:53,
  KEYCHAIN_MIGRATION_CONFLICT:52,
  KEYCHAIN_MIGRATION_INCOMPLETE:51,
  KEYCHAIN_MIGRATION_REQUIRED:50,
  OPERATING_AIRLINE_FILTER_UNAVAILABLE:49,
  CREDENTIAL_FIELD_UNUSABLE:48,
  SEARCH_TIMEOUT:47,
  FARE_DATA_UNAVAILABLE:46,
  UNSUPPORTED_SEARCH:45,
  EXTENSION_SETUP_REQUIRED:39, EXTENSION_UPDATE_REQUIRED:40, SOURCE_CONTRACT_UNOBSERVED:41,
  SESSION_UNCONFIRMED:44, LOGIN_INCOMPLETE:43,
  ACCOUNT_VERIFICATION_REQUIRED:36, ACCOUNT_BINDING_INVALID:37, IDENTITY_MISMATCH:38,
  RECOVERY_FAILED:35,
  KEYCHAIN_SETUP_REQUIRED:27, KEYCHAIN_LOCKED:28, KEYCHAIN_ACCESS_DENIED:29, CREDENTIAL_REJECTED:30, KEYCHAIN_RECOVERY_UNAVAILABLE:31,
  BROWSER_CRASHED: 26,
  PROFILE_ALREADY_EXISTS: 24, PROFILE_MIGRATION_REQUIRED: 25,
  BROWSER_CLOSED: 23, BROWSER_CONNECTION_REQUIRED: 22, BROWSER_NOT_INSTALLED: 21, LOGIN_FLOW_FAILED: 19, LOGIN_CANCELLED: 20,
  SOURCE_REQUIRED: 14, UNSUPPORTED_SOURCE: 15, PROFILE_SOURCE_MISMATCH: 16, INVALID_INPUT: 2, PROFILE_NOT_FOUND: 3, PROFILE_BUSY: 4,
  PAGE_DATA_UNAVAILABLE: 34, BACKGROUND_LOGIN_UNAVAILABLE: 32, VERIFICATION_REQUIRED: 33,
  TERMINAL_REQUIRED: 5, AUTH_FAILED: 6, AUTH_INTERACTION_REQUIRED: 7,
  SITE_CHANGED: 8, NO_RESULTS: 9, NETWORK_ERROR: 10, RATE_LIMITED: 11,
  UNEXPECTED_RESPONSE: 12, SEARCH_NOT_IMPLEMENTED: 13, ACCESS_CHALLENGE: 17, NON_JSON_RESPONSE: 18,
} as const;
export type ErrorCode = keyof typeof exitCodes;
// One sentence for every human-login window that ends without a completed login.
export const loginTimeoutMessage = "Human login is still needed. The person did not sign in within the sign-in time (two minutes once the tab was shown). Make sure the person is available to sign in before calling this tool again.";
// Each human login, consent or verification step gets this long from the moment its tab is shown
// to the person (user decision 2026-12-23: "2 minutes"). Its end continues a search signed out.
export const humanLoginWindowMs = 2 * 60 * 1000;
// The whole handoff, from its start, in case the tab never gets the front: up to 60 s waiting for
// a front turn, then the sign-in window. Its end is a timeout too.
export const signInHandoffCapMs = 3 * 60 * 1000;
const messages: Record<ErrorCode, string> = {
  EXPEDIA_UNSUPPORTED:"Expedia supports cash searches for adults only, one way or as complete round trips, with no cabin or exactly the Main or First cabin. A visitor search, children, points, Saver, cabin ranges and a chosen outbound flight are not available. No search was performed.",
  EXPEDIA_STORE_FAILED:"The saved Expedia access on this device could not be read or updated reliably. Nothing further was saved and no results are claimed.",
  EXPEDIA_VERIFICATION_FAILED:"Expedia verification did not succeed. No new access was saved and no results are claimed.",
  EXPEDIA_VERIFICATION_PENDING:"Another request for this Expedia account is still verifying its access; try again in a few minutes.",
  EXPEDIA_EMAIL_CHECK_REQUIRED:"Expedia needs its one-time email check on this Mac before it can search without a named account; if several Expedia accounts are set up, name one. Nothing was requested from Expedia.",
  EXPEDIA_GOOGLE_SIGN_IN_UNFINISHED:"Expedia's verification code is read from the connected Google email account, and the Google sign-in it needed was not finished in time, was cancelled or failed. No Expedia code was requested and no results are claimed; search again and complete the Google sign-in.",
  EXPEDIA_MAILBOX_REQUIRED:"There is no single connected Google account that receives this Expedia account's email, so its verification code cannot be read. No Expedia code was requested. If none is connected, connect that Google account with the Google account setup; if more than one matches, keep only one; if the Google connection is signed in to another account, sign it in again to the account that receives the email. Then search again.",
  EXPEDIA_MAILBOX_UNREADABLE:"The connected Google account's mailbox could not be read, so no Expedia code was requested. Check that Google connection, then search again.",
  EXPEDIA_CODE_EMAIL_NOT_FOUND:"Expedia's verification email was not found in the connected Google account within 45 seconds of Expedia sending it. Nothing was saved and no results are claimed; search again in a few minutes.",
  EXPEDIA_CODE_EMAIL_UNREADABLE:"Expedia sent its verification email, but the connected Google account's mailbox or that message could not be read, so the code was not read. Nothing was saved and no results are claimed; check that Google connection, then search again.",
  EXPEDIA_RATE_LIMITED:"Expedia's request limit or quota was reached. Nothing was retried.",
  EXPEDIA_ACCESS_REFUSED:"Expedia refused the request. This does not establish expired access. Nothing was retried.",
  EXPEDIA_UNAVAILABLE:"The Expedia service is temporarily unavailable. Nothing was retried.",
  EXPEDIA_NETWORK_ERROR:"Expedia could not be reached or did not respond in time. Nothing was retried.",
  LOGIN_TIMEOUT: loginTimeoutMessage,
  KEYCHAIN_ACCESSOR_UPDATE_REQUIRED:"The Personal Assistant Keychain Accessor needs a deliberate --upgrade-accessor installation; routine npm run setup:credentials does not replace it. Follow packages/credential-accessor/README.md. macOS may then ask once per saved account to allow Keychain access.",
  KEYCHAIN_AUTHORIZATION_INCOMPLETE:"The credential was preserved, but a fresh accessor process could not read it. Run auth migrate again after unlocking Keychain.",
  KEYCHAIN_INVALID_PAYLOAD:"The saved Keychain record is not a valid Personal Assistant credential. Replace it through native enrollment.",
  KEYCHAIN_MIGRATION_CLEANUP_PENDING:"The shared credential was verified, but the previous Keychain record could not be removed. Run auth migrate again.",
  KEYCHAIN_MIGRATION_CONFLICT:"The previous and shared Keychain records differ. Both were preserved; update the intended credential through native enrollment.",
  KEYCHAIN_MIGRATION_INCOMPLETE:"Both the previous and shared Keychain records exist. Run auth migrate to verify and finish the migration.",
  KEYCHAIN_MIGRATION_REQUIRED:"This credential still uses the previous Keychain name. Run auth migrate once for this source/profile.",
  OPERATING_AIRLINE_FILTER_UNAVAILABLE:"This source cannot verify operating-airline restrictions (--airlines). No search was performed.",
  CREDENTIAL_FIELD_UNUSABLE:"The source's current login form cannot use this profile's saved identifier. Use manual sign-in or update the identifier through secure credential setup. No password was submitted.",
  SEARCH_TIMEOUT:"The search did not finish before its time limit. No flight results were returned. Ask the assistant to inspect the diagnostic log; another login is not requested.",
  FARE_DATA_UNAVAILABLE:"The source did not finish loading fares. No flight results were returned. Ask the assistant to inspect the diagnostic log; this is not a request for another login.",
  UNSUPPORTED_SEARCH:"This source currently supports cash round trips for one adult. Use those criteria or choose another supported source.",
  SESSION_UNCONFIRMED:"The session could not be verified. The source offers a recognized login dialog; auth login can try this profile's saved credentials once.",
  LOGIN_INCOMPLETE:"Login did not complete before its deadline. The diagnostics record the last observed page state; no retry was attempted.",
  EXTENSION_SETUP_REQUIRED:"The shared browser extension needs setup on this device. The agent prepares browser setup; existing credentials are retained.",
  EXTENSION_UPDATE_REQUIRED:"The installed browser extension needs an update before account operations can continue.",
  SOURCE_CONTRACT_UNOBSERVED:"The source account or login response is not yet recognized by this adapter. The adapter needs implementation; saved credentials are retained.",
  ACCOUNT_VERIFICATION_REQUIRED:"This profile needs a verified account binding. Automatic credential login establishes it before information is fetched.",
  ACCOUNT_BINDING_INVALID:"The local account binding could not be validated. Preserve the profile and repair its private configuration.",
  IDENTITY_MISMATCH:"The credentials or session belong to a different airline account than this profile. Correct its credentials or use a different profile. No account data was returned.",
  RECOVERY_FAILED:"Automatic session recovery completed, but the requested account session could not be verified when search resumed. Recovery was not repeated. See the recorded steps for the unresolved session failure.",
  KEYCHAIN_SETUP_REQUIRED:"Automatic credential setup is incomplete: the native Keychain Accessor or worker needs setup or repair, or credentials are not enrolled for this source/profile. The credential-missing diagnostic step identifies missing enrollment. No password should be entered in chat or a terminal.",
  KEYCHAIN_LOCKED:"Keychain access is locked or requires an OS interaction. No password submission was attempted.",
  KEYCHAIN_ACCESS_DENIED:"Credential access was denied or could not be verified. Ask the assistant to check Keychain Accessor access and run the explicit migration when required. Saved credentials are retained.",
  CREDENTIAL_REJECTED:"The source rejected the enrolled credentials. No password retry was attempted; update them through native enrollment.",
  KEYCHAIN_RECOVERY_UNAVAILABLE:"Automatic Keychain recovery is not implemented for this source.",
  BROWSER_CRASHED: "Chrome crashed during launch. The saved profile was preserved. This does not establish an authentication failure.",
  PROFILE_ALREADY_EXISTS: "The destination profile already exists. No browser data was overwritten or merged.",
  PROFILE_MIGRATION_REQUIRED: "A legacy profile exists in this checkout. The agent should migrate it with profile migrate --from the absolute legacy browser-profiles directory, then verify auth check. Do not create a replacement or delete the original.",
  BROWSER_CLOSED: "The dedicated browser closed before login verification. Its saved profile was preserved; sign-in is not verified.",
  BROWSER_CONNECTION_REQUIRED: "The browser connection or ordinary Chrome window is unavailable. Check the browser connection, then retry the tool. Existing normal windows are reused; a window is created only when none exists. This does not establish a login failure.",
  BROWSER_NOT_INSTALLED: "The selected browser engine is not installed. Install WebKit with the repository\'s Playwright CLI into ignored local storage before retrying.",
  LOGIN_FLOW_FAILED: "A website sign-in error was detected or reported. Review the login stage and network diagnostics; this does not establish invalid credentials. The browser profile was preserved.",
  LOGIN_CANCELLED: "The operation was cancelled. The browser profile was preserved; account verification may be incomplete.",
  ACCESS_CHALLENGE: "The source presented an access challenge instead of the expected page or flight data. This does not establish an expired login. Stop automated retries; resolve the source access challenge before retrying.",
  NON_JSON_RESPONSE: "The flight endpoint returned HTML instead of flight data. This is an unexpected response format, not evidence of an expired login or changed flight schema.",
  SEARCH_NOT_IMPLEMENTED: "This source's flight search is under development. No live result extraction is available yet.",
  SOURCE_REQUIRED: "Select a source explicitly with --source. Run sources to list supported sources.",
  UNSUPPORTED_SOURCE: "This source is not supported. Run sources to list supported sources.",
  PROFILE_SOURCE_MISMATCH: "The profile metadata does not match the selected source and alias. Use a profile configured for this source.",
  INVALID_INPUT: "Invalid options. Run flight --help for usage.",
  PROFILE_NOT_FOUND: "The selected profile does not exist. Create it with profile add.",
  PROFILE_CHOICE_REQUIRED: "Several profiles are saved for this source and none was named. No search was performed. Name one with --profile, or use --profile @visitor.",
  PROFILE_BUSY: "This profile is in use. Close its active harness session before retrying.",
  TERMINAL_REQUIRED: "The agent must run auth login in an interactive terminal (TTY) and relay the browser sign-in prompt to the user.",
  AUTH_FAILED: "The source did not confirm sign-in. Inspect the diagnostic steps before requesting another login.",
  PAGE_DATA_UNAVAILABLE: "The page opened, but source data requests returned HTTP 444 and its state could not be recognized. This does not establish sign-out or rejected credentials. No automatic visible fallback was started.",
  VERIFICATION_REQUIRED: "Automatic login requires provider verification. This request did not establish a verified account session. The diagnostics record the login stage; saved credentials are retained.",
  BACKGROUND_LOGIN_UNAVAILABLE: "The saved session is signed out and this source has no automatic credential recovery. No visible browser was started. Deliberate manual login is available with auth login --interactive.",
  AUTH_INTERACTION_REQUIRED: "The source did not confirm access. Check diagnostic steps: session-signed-out indicates a signed-out page; session-challenge indicates verification; http-forbidden indicates an HTTP 403, which does not establish an expired login. Search handles confirmed sign-out recovery internally. An unresolved access response is terminal; do not infer that credentials expired.",
  SITE_CHANGED: "The source's page could not be recognized. The adapter needs updating; no fares were inferred.",
  NO_RESULTS: "The source reports no flights for this search.",
  SELECTION_UNAVAILABLE: "The chosen outbound flight or fare is not offered on this search now. Search the outbound flights again and choose one of those shown.",
  RESULTS_NOT_LOADED: "The airline's results did not load for this search. No results were returned, and no sign-in is being requested; searching again is reasonable.",
  NETWORK_ERROR: "The source could not be reached. Retry later.",
  RATE_LIMITED: "Searches are temporarily limited. Wait before retrying.",
  UNEXPECTED_RESPONSE: "The operation could not complete. No browser or credential details were printed.",
};
// Short, allowlisted terminal reasons belong in the public result as well as the
// detailed diagnostic. Never derive these from provider bodies or exceptions.
export const failureReasons:Partial<Record<ErrorCode,string>> = {
  EXPEDIA_UNSUPPORTED:messages.EXPEDIA_UNSUPPORTED, EXPEDIA_STORE_FAILED:messages.EXPEDIA_STORE_FAILED,
  EXPEDIA_VERIFICATION_FAILED:messages.EXPEDIA_VERIFICATION_FAILED, EXPEDIA_VERIFICATION_PENDING:messages.EXPEDIA_VERIFICATION_PENDING, EXPEDIA_EMAIL_CHECK_REQUIRED:messages.EXPEDIA_EMAIL_CHECK_REQUIRED,
  EXPEDIA_GOOGLE_SIGN_IN_UNFINISHED:messages.EXPEDIA_GOOGLE_SIGN_IN_UNFINISHED, EXPEDIA_MAILBOX_REQUIRED:messages.EXPEDIA_MAILBOX_REQUIRED, EXPEDIA_CODE_EMAIL_NOT_FOUND:messages.EXPEDIA_CODE_EMAIL_NOT_FOUND, EXPEDIA_MAILBOX_UNREADABLE:messages.EXPEDIA_MAILBOX_UNREADABLE, EXPEDIA_CODE_EMAIL_UNREADABLE:messages.EXPEDIA_CODE_EMAIL_UNREADABLE, EXPEDIA_RATE_LIMITED:messages.EXPEDIA_RATE_LIMITED,
  EXPEDIA_ACCESS_REFUSED:messages.EXPEDIA_ACCESS_REFUSED, EXPEDIA_UNAVAILABLE:messages.EXPEDIA_UNAVAILABLE,
  EXPEDIA_NETWORK_ERROR:messages.EXPEDIA_NETWORK_ERROR,
  LOGIN_TIMEOUT:"LOGIN_TIMEOUT: " + loginTimeoutMessage,
  OPERATING_AIRLINE_FILTER_UNAVAILABLE:"This source cannot verify operating-airline restrictions (--airlines). No search was performed.",
  CREDENTIAL_FIELD_UNUSABLE:"The current login form cannot use the saved identifier. Manual sign-in or secure credential setup is required; no password was submitted.",
  SEARCH_TIMEOUT:"The search did not finish before its time limit. Ask the assistant to inspect the log; another login is not requested.",
  FARE_DATA_UNAVAILABLE:"The source did not finish loading fares. Ask the assistant to inspect the log; another login is not requested.",
  UNEXPECTED_RESPONSE:"The source response could not be interpreted. Ask the assistant to inspect the diagnostic log.",
  UNSUPPORTED_SEARCH:"This source currently supports cash round trips for one adult; adjust the criteria or choose another source.",
  SESSION_UNCONFIRMED:"The session could not be verified; saved-credential recovery is available through auth login.",
  LOGIN_INCOMPLETE:"Login did not complete before its deadline; see the last observed login stage in the logs.",
  EXTENSION_SETUP_REQUIRED:"The shared browser extension needs device setup.",
  EXTENSION_UPDATE_REQUIRED:"Update the configured browser extension, then retry.",
  SOURCE_CONTRACT_UNOBSERVED:"The source account/login adapter needs updating; credentials are already retained.",
  ACCOUNT_VERIFICATION_REQUIRED:"Account verification is required. Use auth setup for this source/profile.",
  ACCOUNT_BINDING_INVALID:"Local account verification data is invalid. Ask the assistant to inspect the diagnostic log and repair the configuration; keep the profile and saved credentials.",
  IDENTITY_MISMATCH:"This profile and airline account do not match. Correct the credentials or use another profile.",
  SEARCH_NOT_IMPLEMENTED:"Flight search is not implemented for this source.",
  KEYCHAIN_SETUP_REQUIRED:"Credential setup is required. Use the secure login/setup flow.",
  KEYCHAIN_LOCKED:"Keychain access needs macOS approval or unlocking.",
  KEYCHAIN_ACCESS_DENIED:"Credential access could not be verified. Ask the assistant to check Keychain Accessor access and run the explicit migration when required.",
  CREDENTIAL_REJECTED:"Saved credentials were rejected. Update them through secure credential setup.",
  KEYCHAIN_RECOVERY_UNAVAILABLE:"Automatic credential login is not available for this source.",
  VERIFICATION_REQUIRED:"Login needs provider verification. Automatic attempts have stopped; saved credentials are retained.",
  BACKGROUND_LOGIN_UNAVAILABLE:"Automatic login is unavailable for this source; an explicit login step is needed.",
  RECOVERY_FAILED:"Login could not be restored automatically; further login assistance is needed.",
  AUTH_INTERACTION_REQUIRED:"Source access could not be confirmed; an expired login is not established.",
  ACCESS_CHALLENGE:"The source requires access verification. Automatic attempts have stopped.",
  NETWORK_ERROR:"The source could not be reached.",
  RATE_LIMITED:"The source is temporarily limiting requests. Try again later.",
  PROFILE_NOT_FOUND:"This source/profile needs initial setup.",
  PROFILE_BUSY:"This profile is currently in use.",
  PAGE_DATA_UNAVAILABLE:"Required source data is unavailable; this does not establish a login failure.",
};
// Where a shared code's reason names an airline-only command, Expedia's own reason replaces
// it. Expedia has no auth setup or login: an ordinary search requests verification itself.
export const expediaFailureReasons:Partial<Record<ErrorCode,string>> = {
  ACCOUNT_VERIFICATION_REQUIRED:"Expedia access for this profile is not currently verified. An ordinary search requests verification itself when it is needed; there is no separate sign-in command.",
};
export class FlightError extends Error {
  /** Set on the failure of a search that went on signed out: whose prices it would have read, and why. */
  declare pricingSession?: PricingSession;
  constructor(public readonly code: ErrorCode) { super(messages[code]); }
}
// A saved account with no verified account binding (docs/flight-accounts.md: a before-password
// fallback needs one). Thrown before any sign-in step, so nothing was tried. The code stays
// ACCOUNT_VERIFICATION_REQUIRED; the report says plainly that the account needs its first setup.
export const setupRequiredDetail = "ACCOUNT_SETUP_REQUIRED";
export const setupRequiredReason = "This saved account has not had its first setup: it has no verified account binding yet. The device owner needs to run its initial account setup. No sign-in was attempted and no saved password was used.";
export class IdentityRequiredError extends FlightError {
  constructor() { super("ACCOUNT_VERIFICATION_REQUIRED"); }
}
// `confirmed` marks the one case where a read-only check positively saw the account
// signed out. The code and exit code are unchanged; the failure report adds the
// `signedOutDetail` line so a caller can tell it from an access that merely went unconfirmed.
export const signedOutDetail = "SESSION_SIGNED_OUT";
export const signedOutReason = "The source shows this profile signed out. The check did not sign in.";
// A session that needs the person to sign in, where this installation cannot hand the sign-in to
// them (a legacy or base-port recovery path): no saved password is tried instead. The code and exit
// code stay ACCOUNT_VERIFICATION_REQUIRED; the report replaces that code's automatic-login wording
// with `manualSignInReason` and adds the `manualSignInDetail` line.
export const manualSignInDetail = "MANUAL_SIGN_IN_REQUIRED";
export const manualSignInReason = "The airline needs you to sign in to this account yourself. Sign in to it in Chrome, then retry. No saved password was used.";
export class ManualSignInRequiredError extends FlightError {
  constructor() { super("ACCOUNT_VERIFICATION_REQUIRED"); }
}
export class SignedOutError extends FlightError {
  constructor(readonly confirmed = false) { super("AUTH_INTERACTION_REQUIRED"); }
}
/** A page the search read and refused as one known kind of unsupported content, by its search
 * reason. Its code is SITE_CHANGED; the failure report adds `Error detail: <detail>`, so the agent
 * sees the class and a short cause instead of an unknown error. Closed names, never page text. */
export const pageRefusalDetails = {'unsupported-products': 'UNSUPPORTED_FARES', 'details-modal-unsupported': 'UNSUPPORTED_DETAILS'} as const;
/** `RESULTS_UNREADABLE`: any other page or result the search could not read (Delta), whatever the rule. */
export type PageRefusalDetail = typeof pageRefusalDetails[keyof typeof pageRefusalDetails] | 'RESULTS_UNREADABLE';
export const pageRefusalDetail = (reason: string): PageRefusalDetail | undefined =>
  Object.hasOwn(pageRefusalDetails, reason) ? pageRefusalDetails[reason as keyof typeof pageRefusalDetails] : undefined;
export class PageRefusalError extends FlightError {
  constructor(readonly detail: PageRefusalDetail) { super("SITE_CHANGED"); }
}
export function renderError(error: unknown): { text: string; exitCode: number } {
  const safe = error instanceof FlightError ? error : new FlightError("UNEXPECTED_RESPONSE");
  return { text: `${safe.code}: ${safe.message}`, exitCode: exitCodes[safe.code] };
}
