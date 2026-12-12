import {reasons as routeReasons,type Attempt} from './provider-routes.js';
import {validDeltaInjectionDiagnostic,type DeltaInjectionDiagnostic} from '../../browser-extension/src/delta-dom-search-protocol.js';
import {validDeltaLayoutDiagnostic,type DeltaLayoutDiagnostic,validDeltaDomTimings,type DeltaDomTiming} from '../../browser-extension/src/delta-dom-search-protocol.js';
import {validReadinessDiagnostic,type ReadinessDiagnostic} from '../../browser-extension/src/account-protocol.js';
import {validUnitedResponseComparisons,type UnitedResponseComparison} from '../../browser-extension/src/united-flight-comparison.js';
import {validDeltaQueryDiagnostic,type DeltaQueryDiagnostic,validDeltaListDiagnostic,type DeltaListDiagnostic,validDeltaCurrencyDiagnostic,type DeltaCurrencyDiagnostic,validDeltaFarePanelDiagnostic,type DeltaFarePanelDiagnostic} from '../../browser-extension/src/delta-dom-search-protocol.js';
import type {DeltaDomSearchFailure} from '../../browser-extension/src/delta-dom-search-protocol.js';
import {validUnitedListDiagnostic,type UnitedListDiagnostic,validUnitedTimings,validUnitedTimingPrefix,validUnitedCost,type UnitedCost,type UnitedTiming,type UnitedExecution} from '../../browser-extension/src/united-search-protocol.js';
import type {UnitedSearchFailure} from '../../browser-extension/src/united-search-protocol.js';
import type {DeltaSearchFailure} from '../../browser-extension/src/delta-search-protocol.js';
import type {AccountStage,AccountFailure,LastPageState} from '../../browser-extension/src/account-protocol.js';
import type {RecoveryEvent} from '../../credential-worker/src/outcome.js';
import type {ExpediaFlightMappingReason} from './providers/expedia-map.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FlightError, SignedOutError, renderError, failureReasons, expediaFailureReasons, signedOutDetail, signedOutReason } from './errors.js';
export type DiagnosticStep = `expedia-response-${ExpediaFlightMappingReason}` | 'expedia-response-mapped' | `united-execution-${UnitedExecution['stage']}-${UnitedExecution['cause']}` |'united-lock-acquired' | 'united-connect-start' | 'united-connected' | 'united-browser-result' | `delta-dom-search-${DeltaDomSearchFailure}` | 'delta-dom-search-captured' | `united-search-${UnitedSearchFailure}` | 'united-search-captured' | `delta-search-${DeltaSearchFailure}` | 'delta-search-captured' | 'account-verified' | `extension-page-${LastPageState}` | `extension-${AccountStage}-${AccountFailure}` | 'search-auth-recovery' | 'search-recovery-exhausted' | 'search-resumed' | 'search-network-retry' | 'credential-missing' | `recovery-${RecoveryEvent}` | 'credential-verification' | 'credential-enrollment' | 'credential-migration' | 'credential-recovery' | 'session-renewal' | 'saved-session-reused' | 'manual-browser-ready' | 'browser-native-crash' | 'browser-disconnected' | 'session-login-error' | 'login-identifier-error' | 'login-password-error' | 'login-form-error' | 'network-http-400' | 'network-http-409' | 'network-http-412' | 'network-http-428' | 'network-http-4xx' | 'manual-login-confirmed' | 'session-reopen' | 'manual-browser-launch' | 'manual-browser-close' | 'login-reported-failure' | 'network-http2-error' | 'network-dns-error' | 'network-connection-reset' | 'network-timeout' | 'network-http-401' | 'network-http-403' | 'network-http-429' | 'network-http-444' | 'network-http-5xx' | 'network-request-failed' | 'operation-started' | 'profile-lock' | 'browser-launch' | 'navigation' | 'session-check' | 'session-authenticated' | 'session-signed-out' | 'session-challenge' | 'session-unknown' | 'http-forbidden' | 'search-submit' | 'return-search' | 'return-continue-saver' | 'return-continue-flights' | 'response-parse' | 'response-html' | 'response-access-challenge' | 'response-invalid-json' | 'cache-hit' | 'cache-miss' | 'forced-refresh';
type Event = { at: string; step: DiagnosticStep };
export interface FailureContext { operation?: string; source?: string; profile?: string }
type Trace = { events: Event[]; routeAttempts?:Attempt[]; deltaInjection?:DeltaInjectionDiagnostic; deltaTimings?:DeltaDomTiming[]; deltaLayout?:DeltaLayoutDiagnostic; readiness?:ReadinessDiagnostic; deltaQuery?:DeltaQueryDiagnostic; deltaList?:DeltaListDiagnostic; unitedList?:UnitedListDiagnostic; unitedTimings?:UnitedTiming[]; unitedCost?:UnitedCost; unitedResponseComparison?:UnitedResponseComparison[]; deltaCurrency?:DeltaCurrencyDiagnostic;deltaFarePanel?:DeltaFarePanelDiagnostic; browserPid?: number; live?: {logPath: string; context: FailureContext; status: 'running' | 'complete' | 'failed'; failure?: {code: string; explanation: string}} };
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
        status, ...failure, browserPid: trace.browserPid, events: trace.events, routeAttempts:trace.routeAttempts, readiness:trace.readiness,deltaLayout:trace.deltaLayout,deltaQuery:trace.deltaQuery,deltaList:trace.deltaList,deltaCurrency:trace.deltaCurrency, deltaFarePanel:trace.deltaFarePanel, deltaInjection:trace.deltaInjection, deltaTimings:trace.deltaTimings, unitedList:trace.unitedList, unitedTimings:trace.unitedTimings, unitedCost:trace.unitedCost, unitedResponseComparison:trace.unitedResponseComparison, note}, null, 2) + '\n');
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
export function diagnosticStep(step: DiagnosticStep): void { diagnosticRecorder()(step); }
export function diagnosticBrowserProcess(pid: number): void {
  const trace = traces.getStore();
  if (!trace || !Number.isSafeInteger(pid) || pid <= 0) return;
  trace.browserPid = pid;
  if (trace.live && !snapshot(trace)) console.error('The browser diagnostic checkpoint could not be saved.');
}
// Allowlisted fields only: no raw exceptions, argv, URLs, account data, HTML,
// request headers, response bodies, or browser storage enter these writers.
// The text is the summary, then the code and the log location each on a line of its
// own, so a caller can read the code and drop the log line without parsing the summary.
export function reportFailure(error: unknown, context: FailureContext = {}, root?: string): {text: string; exitCode: number; logPath?: string} {
  const safe = renderError(error);
  const filtered = safeContext(context);
  const {source, profile, operation} = filtered;
  const code = error instanceof FlightError ? error.code : 'UNEXPECTED_RESPONSE';
  const explanation = renderError(new FlightError(code)).text;
  const trace = traces.getStore();
  const contextSummary = source && profile ? `Profile '${profile}' could not complete ${operation ?? 'this operation'} with source '${source}'.` :
    source ? `Source '${source}' could not complete ${operation ?? 'this operation'}.` : safe.text;
  // A confirmed signed-out check keeps its code everywhere. Its reason says what was
  // seen, and one more line classifies it, so it is not read as an unconfirmed access.
  const signedOut = error instanceof SignedOutError && error.confirmed;
  const reported = signedOut ? `${code}\nError detail: ${signedOutDetail}` : code;
  const reason = source ? (signedOut ? signedOutReason : (source === 'expedia' ? expediaFailureReasons[code] : undefined) ?? failureReasons[code]) : undefined;
  const summary = reason ? `${contextSummary} ${reason}` : contextSummary;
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
        ...filtered, code, explanation, browserPid: trace?.browserPid, events: trace?.events ?? [], routeAttempts:trace?.routeAttempts, readiness:trace?.readiness,deltaLayout:trace?.deltaLayout,deltaQuery:trace?.deltaQuery,deltaList:trace?.deltaList,deltaCurrency:trace?.deltaCurrency, deltaFarePanel:trace?.deltaFarePanel, deltaInjection:trace?.deltaInjection, deltaTimings:trace?.deltaTimings, unitedList:trace?.unitedList, unitedTimings:trace?.unitedTimings, unitedCost:trace?.unitedCost, unitedResponseComparison:trace?.unitedResponseComparison, note}, null, 2) + '\n',
        {mode: 0o600, flag: 'wx'});
    }
    return {text: `${summary}\nError code: ${reported}\nLogs saved at ${logPath}`, exitCode: safe.exitCode, logPath};
  } catch {
    return {text: `${summary}\nError code: ${reported}\nDiagnostic log could not be saved.`, exitCode: safe.exitCode};
  }
}

// Project only finite, allowlisted routing metadata into diagnostics.
export function diagnosticRouteAttempts(attempts:readonly Attempt[]):void {
 const trace=traces.getStore();if(!trace)return;
 const safe:Attempt[]=[];
 for(const a of attempts.slice(0,12)){
  if(!a||a.route!=='chrome'||!['session-search','recovery','recovered-search'].includes(a.operation)||!['setup','session','search','cache-guard','recovery'].includes(a.phase)||!['success','failure'].includes(a.outcome)||!(a.reason==='none'||routeReasons.includes(a.reason))||!['next-route','credentials','terminal'].includes(a.eligibility)||!['confirmed','not-owned','unknown'].includes(a.cleanup)||!Number.isSafeInteger(a.durationMs)||a.durationMs<0)continue;
  const row:Attempt={route:a.route,operation:a.operation,phase:a.phase,outcome:a.outcome,reason:a.reason,eligibility:a.eligibility,cleanup:a.cleanup,durationMs:a.durationMs};
  if(a.cache==='live'||a.cache==='cache')row.cache=a.cache;
  if(a.humanPolicy==='allow'||a.humanPolicy==='after-password')row.humanPolicy=a.humanPolicy;
  if(a.evidence==='validated-v2'||a.evidence==='unverified')row.evidence=a.evidence;
  if(a.passwordSubmission===false||a.passwordSubmission===true||a.passwordSubmission==='unknown')row.passwordSubmission=a.passwordSubmission;
  if(a.human==='none'||a.human==='completed'||a.human==='incomplete')row.human=a.human;
  safe.push(row);
 }
 trace.routeAttempts=safe;if(trace.live)snapshot(trace);
}
