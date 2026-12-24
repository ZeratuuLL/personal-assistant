import {type AlaskaDateCategory,type AlaskaAirportGuard,type AlaskaAirportFactLabel,type AlaskaAirportFacts} from './providers/alaska/protocol.js';
import {validAlaskaSearchFailureDiagnostic,type AlaskaSearchStage} from './extension-runtime/alaska-search-diagnostic.js';
import {closedAssociationFailure,type AssociationFailure} from './extension-runtime/associate-account.js';
import {reasons as routeReasons,type Attempt} from './provider-routes.js';
import {validDeltaInjectionDiagnostic,type DeltaInjectionDiagnostic} from './providers/delta/dom-protocol.js';
import {validDeltaLayoutDiagnostic,type DeltaLayoutDiagnostic,validDeltaDomTimings,type DeltaDomTiming} from './providers/delta/dom-protocol.js';
import {validReadinessDiagnostic,type ReadinessDiagnostic} from '../../flight-transport/src/account-protocol.js';
import {validUnitedResponseComparisons,type UnitedResponseComparison} from './providers/united/comparison.js';
import {validDeltaQueryDiagnostic,type DeltaQueryDiagnostic,validDeltaListDiagnostic,type DeltaListDiagnostic,validDeltaCurrencyDiagnostic,type DeltaCurrencyDiagnostic,validDeltaFarePanelDiagnostic,type DeltaFarePanelDiagnostic} from './providers/delta/dom-protocol.js';
import type {DeltaDomSearchFailure} from './providers/delta/dom-protocol.js';
import {validUnitedListDiagnostic,type UnitedListDiagnostic,validUnitedTimings,validUnitedTimingPrefix,validUnitedCost,type UnitedCost,type UnitedTiming,type UnitedExecution} from './providers/united/protocol.js';
import type {AlaskaSearchFailure} from './providers/alaska/protocol.js';
import type {UnitedSearchFailure} from './providers/united/protocol.js';
import type {DeltaSearchFailure} from './providers/delta/search-protocol.js';
import type {AccountStage,AccountFailure,LastPageState} from '../../flight-transport/src/account-protocol.js';
import type {RecoveryEvent} from '../../credential-worker/src/outcome.js';
import type {ExpediaFlightMappingReason} from './providers/expedia-map.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FlightError, SignedOutError, ManualSignInRequiredError, IdentityRequiredError, PageRefusalError, renderError, failureReasons, expediaFailureReasons, signedOutDetail, signedOutReason, manualSignInDetail, manualSignInReason, setupRequiredDetail, type ErrorCode } from './errors.js';
import { flightTrace, diagnosticStage } from './flight-trace.js';
export type DiagnosticStep = `alaska-date-category-${AlaskaDateCategory}` | `alaska-airport-guard-${AlaskaAirportGuard}` | `alaska-airport-${AlaskaAirportFactLabel}` | `alaska-stage-${AlaskaSearchStage}-${AlaskaSearchFailure}` | `alaska-search-${AlaskaSearchFailure}` | `expedia-response-${ExpediaFlightMappingReason}` | 'expedia-response-mapped' | `united-execution-${UnitedExecution['stage']}-${UnitedExecution['cause']}` |'united-lock-acquired' | 'united-connect-start' | 'united-connected' | 'united-browser-result' | `delta-dom-search-${DeltaDomSearchFailure}` | 'delta-dom-search-captured' | `united-search-${UnitedSearchFailure}` | 'united-search-captured' | `delta-search-${DeltaSearchFailure}` | 'delta-search-captured' | 'account-verified' | `extension-page-${LastPageState}` | `extension-${AccountStage}-${AccountFailure}` | 'search-auth-recovery' | 'search-recovery-exhausted' | 'search-resumed' | 'search-network-retry' |`recovery-${RecoveryEvent}` | 'credential-verification' | 'credential-enrollment' | 'credential-migration' |'session-renewal' | 'saved-session-reused' | 'manual-browser-ready' | 'browser-native-crash' | 'browser-disconnected' | 'session-login-error' | 'login-identifier-error' | 'login-password-error' | 'login-form-error' | 'network-http-400' | 'network-http-409' | 'network-http-412' | 'network-http-428' | 'network-http-4xx' | 'manual-login-confirmed' | 'session-reopen' | 'manual-browser-launch' | 'manual-browser-close' | 'login-reported-failure' | 'network-http2-error' | 'network-dns-error' | 'network-connection-reset' | 'network-timeout' | 'network-http-401' | 'network-http-403' | 'network-http-429' | 'network-http-444' | 'network-http-5xx' | 'network-request-failed' | 'operation-started' | 'profile-lock' | 'browser-launch' | 'navigation' | 'session-check' | 'session-authenticated' | 'session-signed-out' | 'session-challenge' | 'session-unknown' | 'http-forbidden' | 'search-submit' | 'return-search' | 'return-continue-saver' | 'return-continue-flights' | 'response-parse' | 'response-html' | 'response-access-challenge' | 'response-invalid-json' | 'cache-hit' | 'cache-miss' | 'forced-refresh';
type Event = { at: string; step: DiagnosticStep };
export interface FailureContext { operation?: string; source?: string; profile?: string }
type Trace = { events: Event[]; association?:AssociationFailure; routeAttempts?:Attempt[]; deltaInjection?:DeltaInjectionDiagnostic; deltaTimings?:DeltaDomTiming[]; deltaLayout?:DeltaLayoutDiagnostic; readiness?:ReadinessDiagnostic; deltaQuery?:DeltaQueryDiagnostic; deltaList?:DeltaListDiagnostic; unitedList?:UnitedListDiagnostic; unitedTimings?:UnitedTiming[]; unitedCost?:UnitedCost; unitedResponseComparison?:UnitedResponseComparison[]; deltaCurrency?:DeltaCurrencyDiagnostic;deltaFarePanel?:DeltaFarePanelDiagnostic; live?: {logPath: string; context: FailureContext; status: 'running' | 'complete' | 'failed'; failure?: {code: string; explanation: string}} };
const traces = new AsyncLocalStorage<Trace>();
const label = (value: string | undefined) => value && /^[a-z0-9_-]{1,32}$/.test(value) ? value : undefined;
// A profile alias may also join its segments with single dots; operation and source may not.
const profileLabel = (value: string | undefined) => value && /^(?=.{1,32}$)[a-z0-9_-]+(?:\.[a-z0-9_-]+)*$/.test(value) ? value : undefined;
const safeContext = (context: FailureContext): FailureContext => ({
  operation: label(context.operation), source: label(context.source), profile: profileLabel(context.profile),
});
const note = 'Safe operation diagnostics only. Unknown exception details are intentionally omitted.';
// Run logs live under the application folder, in runs/flight beside the other tools'
// run folders, never in the system temp folder. Each run gets its own private folder.
export const flightRunsDir = (): string => path.join(os.homedir(), 'Library', 'Application Support', 'Personal Assistant', 'runs', 'flight');
function runDirectory(root: string | undefined): string {
  if (root === undefined) { root = flightRunsDir(); fs.mkdirSync(root, {recursive: true, mode: 0o700}); }
  const directory = path.join(root, new Date().toISOString().replace(/[:.]/g, '-') + '-' + process.pid + '-' + randomBytes(4).toString('hex'));
  fs.mkdirSync(directory, {mode: 0o700});
  return directory;
}
export function withDiagnostics<T>(work: () => Promise<T>): Promise<T> {
  return traces.run({events: []}, work);
}
function snapshot(trace: Trace): boolean {
  if (!trace.live) return false;
  const {logPath, context, status, failure} = trace.live;
  const next = logPath + '.next';
  try {
    const fd = fs.openSync(next, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | fs.constants.O_NOFOLLOW, 0o600);
    try {
      fs.writeSync(fd, JSON.stringify({version: 1, at: new Date().toISOString(), ...context,
        status, ...failure, events: trace.events, association:trace.association, routeAttempts:trace.routeAttempts, readiness:trace.readiness,deltaLayout:trace.deltaLayout,deltaQuery:trace.deltaQuery,deltaList:trace.deltaList,deltaCurrency:trace.deltaCurrency, deltaFarePanel:trace.deltaFarePanel, deltaInjection:trace.deltaInjection, deltaTimings:trace.deltaTimings, unitedList:trace.unitedList, unitedTimings:trace.unitedTimings, unitedCost:trace.unitedCost, unitedResponseComparison:trace.unitedResponseComparison, note}, null, 2) + '\n');
    } finally { fs.closeSync(fd); }
    fs.renameSync(next, logPath);
    return true;
  } catch { return false; }
}
// Begin before launching a manual flow. Checkpoints survive a killed npm/Node
// process; "running" is the last recorded status, never an assertion of liveness.
export function startDiagnosticLog(context: FailureContext, root?: string): string | undefined {
  const trace = traces.getStore();
  if (!trace) return undefined;
  if (trace.live) return trace.live.logPath;
  try {
    const directory = runDirectory(root);
    trace.live = {logPath: path.join(directory, 'diagnostic.json'), context: safeContext(context), status: 'running'};
    return snapshot(trace) ? trace.live.logPath : undefined;
  } catch { return undefined; }
}
export function completeDiagnosticLog(): boolean {
  const trace = traces.getStore();
  if (!trace?.live) return true;
  trace.live.status = 'complete';
  return snapshot(trace);
}
export function diagnosticRecorder(): (step: DiagnosticStep) => void {
  const trace = traces.getStore();
  return step => {
    if (!trace || trace.events.length >= 100) return;
    trace.events.push({at: new Date().toISOString(), step});
    if (trace.live && !snapshot(trace)) {
      // Preserve the operation; report logging trouble without raw filesystem errors.
      console.error('The live diagnostic checkpoint could not be saved.');
    }
  };
}
export function diagnosticReadiness(value:unknown):void {const trace=traces.getStore();if(trace&&validReadinessDiagnostic(value))trace.readiness=JSON.parse(JSON.stringify(value));}
/** One terminal association record per invocation, never an exception payload. */
export function diagnosticAssociationFailure(value:unknown):void {
 const trace=traces.getStore();if(trace&&!trace.association)trace.association=closedAssociationFailure(value);
}
export function diagnosticUnitedList(value:unknown):void {const trace=traces.getStore();if(trace&&validUnitedListDiagnostic(value))trace.unitedList=JSON.parse(JSON.stringify(value));}
export function diagnosticDeltaInjection(value:unknown):void {const trace=traces.getStore();if(trace&&validDeltaInjectionDiagnostic(value))trace.deltaInjection=JSON.parse(JSON.stringify(value));}
export function diagnosticDeltaTimings(value:unknown):void {const trace=traces.getStore();if(trace&&validDeltaDomTimings(value))trace.deltaTimings=JSON.parse(JSON.stringify(value));}
export function diagnosticUnitedTimings(value:unknown,partial=false):void {const trace=traces.getStore();if(trace&&(partial?validUnitedTimingPrefix(value):validUnitedTimings(value)))trace.unitedTimings=JSON.parse(JSON.stringify(value));}
export function diagnosticUnitedResponseComparison(value:unknown):void {const trace=traces.getStore();if(trace&&validUnitedResponseComparisons(value))trace.unitedResponseComparison=JSON.parse(JSON.stringify(value));}
export function diagnosticUnitedCost(value:unknown):void {const trace=traces.getStore();if(trace&&validUnitedCost(value))trace.unitedCost=JSON.parse(JSON.stringify(value));}
export function diagnosticDeltaLayout(value:unknown):void {const trace=traces.getStore();if(trace&&validDeltaLayoutDiagnostic(value))trace.deltaLayout=JSON.parse(JSON.stringify(value));}
export function diagnosticDeltaQuery(value:unknown):void {const trace=traces.getStore();if(trace&&validDeltaQueryDiagnostic(value))trace.deltaQuery=JSON.parse(JSON.stringify(value));}
export function diagnosticDeltaList(value:unknown):void {const trace=traces.getStore();if(trace&&validDeltaListDiagnostic(value))trace.deltaList=JSON.parse(JSON.stringify(value));}
export function diagnosticDeltaFarePanel(value:unknown):void {const trace=traces.getStore();if(trace&&validDeltaFarePanelDiagnostic(value))trace.deltaFarePanel=JSON.parse(JSON.stringify(value));}
export function diagnosticDeltaCurrency(value:unknown):void {const trace=traces.getStore();if(trace&&validDeltaCurrencyDiagnostic(value))trace.deltaCurrency=JSON.parse(JSON.stringify(value));}
export function diagnosticAlaskaFailure(value:unknown):void {
 if(!validAlaskaSearchFailureDiagnostic(value))return;
 diagnosticStep(`alaska-stage-${value.stage}-${value.reason}`);
 if(value.dateCategory)diagnosticStep(`alaska-date-category-${value.dateCategory}`);
 if(value.guard)diagnosticStep(`alaska-airport-guard-${value.guard}`);
 if(value.airport)for(const key of Object.keys(value.airport) as (keyof AlaskaAirportFacts)[])diagnosticStep(`alaska-airport-${key}-${value.airport[key]}` as DiagnosticStep);
}
// Each typed step is also one point in the request trace; `cause` qualifies the point (replayed-at-end).
export function diagnosticStep(step: DiagnosticStep, cause?: string): void { diagnosticRecorder()(step); flightTrace(diagnosticStage(step), step, 'point', cause ? {cause} : {}); }
// Allowlisted fields only: no raw exceptions, argv, URLs, account data, HTML,
// request headers, response bodies, or browser storage enter these writers.
// errors.ts is bundled into the signed credential worker and stays byte-identical, so the
// wording of the texts there that still send the person to a sign-in or setup command this
// harness no longer has is replaced here, where every failure is rendered for the person, the
// agent and the diagnostic log. The worker itself prints only closed status words.
const searchesSignedOut = 'A search with this profile signs in through this Mac\'s browser extension when it can, or goes on signed out and says so in its result.';
const currentMessages: Partial<Record<ErrorCode, string>> = {
  SESSION_UNCONFIRMED: `The session could not be verified; the check did not sign in. ${searchesSignedOut}`,
  TERMINAL_REQUIRED: `This request needs an interactive sign-in, which this harness does not start. ${searchesSignedOut}`,
  BACKGROUND_LOGIN_UNAVAILABLE: `The saved session is signed out and this source has no automatic credential recovery. No visible browser was started. ${searchesSignedOut}`,
  PROFILE_MIGRATION_REQUIRED: 'A profile of this name exists only in this checkout\'s old browser-profiles folder. This harness no longer copies it to this Mac\'s profile storage, and it was left untouched. Use a profile saved on this Mac.',
};
const currentReasons: Partial<Record<ErrorCode, string>> = {
  SESSION_UNCONFIRMED: `The session could not be verified; the check did not sign in. ${searchesSignedOut}`,
  ACCOUNT_VERIFICATION_REQUIRED: `This saved account needs sign-in or account verification on this Mac. ${searchesSignedOut}`,
  KEYCHAIN_SETUP_REQUIRED: 'Credential setup is required. Enroll this profile\'s credentials through native Keychain enrollment.',
  BACKGROUND_LOGIN_UNAVAILABLE: `Automatic sign-in is unavailable for this source. ${searchesSignedOut}`,
};
export const currentSetupReason = 'This saved account has no verified account binding on this Mac yet, so a search with it goes on signed out and says so in its result. Setting up a new airline account here comes in a later change. No sign-in was attempted and no saved password was used.';
/** `CODE: message`, as errors.ts renders it, with the current wording where errors.ts's is outdated. */
export function renderFailure(error: unknown): {text: string; exitCode: number} {
  const safe = renderError(error);
  const code = error instanceof FlightError ? error.code : 'UNEXPECTED_RESPONSE';
  const message = currentMessages[code];
  return message ? {text: `${code}: ${message}`, exitCode: safe.exitCode} : safe;
}
// The text is the summary, then the code and the log location each on a line of its
// own, so a caller can read the code and drop the log line without parsing the summary.
export function reportFailure(error: unknown, context: FailureContext = {}, root?: string): {text: string; exitCode: number; logPath?: string} {
  const safe = renderFailure(error);
  const filtered = safeContext(context);
  const {source, profile, operation} = filtered;
  const code = error instanceof FlightError ? error.code : 'UNEXPECTED_RESPONSE';
  const explanation = renderFailure(new FlightError(code)).text;
  const trace = traces.getStore();
  const contextSummary = source && profile ? `Profile '${profile}' could not complete ${operation ?? 'this operation'} with source '${source}'.` :
    source ? `Source '${source}' could not complete ${operation ?? 'this operation'}.` : safe.text;
  // A confirmed signed-out check keeps its code everywhere. Its reason says what was
  // seen, and one more line classifies it, so it is not read as an unconfirmed access.
  const signedOut = error instanceof SignedOutError && error.confirmed;
  // A manual sign-in keeps its code too; its reason and detail replace the automatic-login wording.
  const manual = error instanceof ManualSignInRequiredError;
  // No verified account binding: the same code; its reason and detail say the account needs its first setup.
  const setup = error instanceof IdentityRequiredError;
  const detail = signedOut ? signedOutDetail : manual ? manualSignInDetail : setup ? setupRequiredDetail : error instanceof PageRefusalError ? error.detail : undefined;
  const reported = detail ? `${code}\nError detail: ${detail}` : code;
  const reason = source ? (signedOut ? signedOutReason : manual ? manualSignInReason : setup ? currentSetupReason : (source === 'expedia' ? expediaFailureReasons[code] : undefined) ?? currentReasons[code] ?? failureReasons[code]) : undefined;
  const summary = reason ? `${contextSummary} ${reason}` : contextSummary;
  const association = operation === 'auth-associate' && (source === 'alaska' || source === 'delta' || source === 'united') && trace?.association !== undefined
    ? closedAssociationFailure(trace.association) : undefined;
  const associationLine = association ? `\nAssociation failure: ${association.boundary}/${association.cause}` : '';
  try {
    let logPath: string;
    if (trace?.live) {
      trace.live.status = 'failed';
      trace.live.failure = {code, explanation};
      trace.live.context = filtered;
      if (!snapshot(trace)) throw Error();
      logPath = trace.live.logPath;
    } else {
      const directory = runDirectory(root);
      logPath = path.join(directory, 'diagnostic.json');
      fs.writeFileSync(logPath, JSON.stringify({version: 1, at: new Date().toISOString(),
        ...filtered, code, explanation, events: trace?.events ?? [], association:trace?.association, routeAttempts:trace?.routeAttempts, readiness:trace?.readiness,deltaLayout:trace?.deltaLayout,deltaQuery:trace?.deltaQuery,deltaList:trace?.deltaList,deltaCurrency:trace?.deltaCurrency, deltaFarePanel:trace?.deltaFarePanel, deltaInjection:trace?.deltaInjection, deltaTimings:trace?.deltaTimings, unitedList:trace?.unitedList, unitedTimings:trace?.unitedTimings, unitedCost:trace?.unitedCost, unitedResponseComparison:trace?.unitedResponseComparison, note}, null, 2) + '\n',
        {mode: 0o600, flag: 'wx'});
    }
    return {text: `${summary}\nError code: ${reported}${associationLine}\nLogs saved at ${logPath}`, exitCode: safe.exitCode, logPath};
  } catch {
    return {text: `${summary}\nError code: ${reported}${associationLine}\nDiagnostic log could not be saved.`, exitCode: safe.exitCode};
  }
}

// Project only finite, allowlisted routing metadata into diagnostics.
export function diagnosticRouteAttempts(attempts:readonly Attempt[]):void {
 const trace=traces.getStore();if(!trace)return;
 const safe:Attempt[]=[];
 for(const a of attempts.slice(0,12)){
  if(!a||a.route!=='chrome'||!['session-search','recovery','recovered-search'].includes(a.operation)||!['setup','session','search','cache-guard','recovery'].includes(a.phase)||!['success','failure'].includes(a.outcome)||!(a.reason==='none'||routeReasons.includes(a.reason))||!['next-route','credentials','human','terminal'].includes(a.eligibility)||!['confirmed','not-owned','unknown'].includes(a.cleanup)||!Number.isSafeInteger(a.durationMs)||a.durationMs<0)continue;
  const row:Attempt={route:a.route,operation:a.operation,phase:a.phase,outcome:a.outcome,reason:a.reason,eligibility:a.eligibility,cleanup:a.cleanup,durationMs:a.durationMs};
  if(a.cache==='live'||a.cache==='cache')row.cache=a.cache;
  if(a.humanPolicy==='allow'||a.humanPolicy==='after-password'||a.humanPolicy==='human-only')row.humanPolicy=a.humanPolicy;
  if(a.evidence==='validated-v2'||a.evidence==='unverified')row.evidence=a.evidence;
  if(a.passwordSubmission===false||a.passwordSubmission===true||a.passwordSubmission==='unknown')row.passwordSubmission=a.passwordSubmission;
  if(a.human==='none'||a.human==='completed'||a.human==='incomplete')row.human=a.human;
  safe.push(row);
 }
 trace.routeAttempts=safe;if(trace.live)snapshot(trace);
}
