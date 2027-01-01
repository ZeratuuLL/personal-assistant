import os from 'node:os';
import { submissionStages,type SubmissionStage } from '../connector/compat/legacy-contract.js';
import { type HotelCredentialChannel,type HotelCredentialEntryRequest,type HotelCredentialEntryResult } from '../connector/credential-entry.js';
import { mapConnectorError } from '../browser-connection.js';
import { marked } from '../connector/diagnostics.js';
import { slug } from '../connector/trace.js';
import { ConnectorError } from '../connector/client.js';
import { LocalHotelOperation,primitiveMethod,type LocalOperationOptions } from '../connector/operation.js';
import { holdSavedLogin,savedLoginHold } from '../../../flight-harness/src/account/saved-login.js';
import { routeTrace,type RoutedCredential } from '../connector/password-route.js';
import { HotelRecoveryPolicy,InitialRecovery,InvocationAuth,SignedOutRetry,type AccountDriver,type CredentialRecovery } from '../connector/recovery.js';
import type { ConsumedReceipt,ReceiptConsumer } from '../connector/receipts.js';
import { LocalHotelState } from '../connector/state.js';
import { currentPage,isPageTimeout,timedOutReason } from '../connector/page-budget.js';
import { HotelError } from '../errors.js';
import { Sessions } from '../session.js';
import { hotelSourceCatalog,type ChainSource } from '../sources.js';

/** A page over its step (HOTEL_PAGE_TIMEOUT) leaves only this hotel (or pair) not read, as timed out, while
 * the operation is still live; access, account and every other error stop the run. */
export async function unlessSlow<T>(op: { remaining(): number },work: () => Promise<T>): Promise<T | { status: 'not read'; reason: string; timedOut: true }> {
 try { return await work(); }
 catch (error) {
  // A call in flight at the step's end can leave the operation stopped: the run then ends here.
  let live = false;
  try { live = op.remaining() > 0; } catch { /* stopped */ }
  if (!isPageTimeout(error) || !live) throw error;
  return { status: 'not read',reason: timedOutReason(),timedOut: true };
 }
}

/** The CLI logic version presented to the connector hello. */
export const hotelLogicVersion = '1.0.0';

/** Test seams only; production passes none. */
export interface ConnectorSeams {
 sessions?: Sessions;
 marriottTiming?: import('./marriott/connector-browser.js').MarriottTiming;
 connect?: LocalOperationOptions['connect'];
 assertWorker?: () => void;
 /** The signed worker's credential channel on the browser-primitives build (default: the registered one). */
 credentialChannel?: HotelCredentialChannel;
}
export interface ConnectorRun {
 source: ChainSource;
 /** Absent: no account named (the signed-out fallback; `invocation` must be a no-profile one). */
 profile?: string;
 driver: AccountDriver | ((directory: string) => AccountDriver);
 signal?: AbortSignal;
 onHumanLogin?: (message: string) => void;
 /** One value-free line after a saved-credential submission: the signed receipt's mechanics and
  * stage, then the post-click observation and the next proof (default: stderr). */
 onSubmission?: (summary: string) => void;
 seams?: ConnectorSeams;
 /** Shared across all operations for this provider/profile in one top-level invocation. */
 invocation?: InvocationAuth;
}
export interface RunParts {
 directory: string; driver: AccountDriver; credentials?: CredentialRecovery; invocation: InvocationAuth;
 /** Search rotation: requires ordinary confirmed cleanup of the current operation before opening
  * the next one under the command's original absolute deadline. */
 reopen?(): Promise<LocalHotelOperation>;
}

/** An abortable signal that reacts to Ctrl-C and stop signals until the command, cleanup included, has
 * ended. A stop arrives twice (the tool server's signal to the process group and npm's forwarded copy),
 * so the handler stays installed: with `once` the copy ended the process before the cleanup sent the
 * operation's cancel, and the site stayed reserved until its deadline. A different signal, such as the
 * tool server's SIGTERM 15 s after its interrupt, still ends the process. (The `hotel` script starts node
 * directly: the `tsx` launcher killed a child that was busy when its relayed copy arrived.) */
export function commandSignal(external?: AbortSignal): { signal: AbortSignal; dispose: () => void } {
 if (external) return { signal: external, dispose: () => undefined };
 const controller = new AbortController();
 let first: NodeJS.Signals | undefined;
 const onSignal = (signal: NodeJS.Signals) => {
  if (first === undefined) { first = signal; controller.abort(); }
  else if (signal !== first) process.exit(128 + os.constants.signals[signal]);
 };
 process.on('SIGINT', onSignal); process.on('SIGTERM', onSignal);
 return { signal: controller.signal, dispose: () => { process.removeListener('SIGINT', onSignal); process.removeListener('SIGTERM', onSignal); } };
}

/** Optional driver hooks for the sealed submission's trace (Marriott N4). The receipt is
 * the connector's signed record of what it did; the driver adds what it observed after it. */
interface SubmissionTrace {
 receipt?(receipt: ConsumedReceipt | undefined): void;
 /** The finished trace, once, after the proof that followed a submission. */
 takeSubmissionSummary?(): string | undefined;
}

const stageOf = (stage: string | undefined): SubmissionStage | undefined => (submissionStages as readonly string[]).includes(stage ?? '') ? stage as SubmissionStage : undefined;

/** The saved credential on the browser-primitives build (connector/credential-entry.ts): the
 * provider's prepared targets, then one sealed entry through the signed worker's channel. The
 * policy's reservation, veto and post-submit proof are unchanged; the channel's mechanical status
 * stands in for the legacy signed receipt. The production channel is K's, over the unchanged
 * accessor ABI, publishing its dispatch in this run's profile `directory` (loaded on this route only).
 * On a site that is switched on, `operation.password` takes the place of that channel and of its checks. */
export function primitiveCredentials(operation: LocalHotelOperation, profile: string, driver: AccountDriver, humanTab: AccountDriver['humanTab'], seams: ConnectorSeams, directory: string, onReceipt?: SubmissionTrace['receipt']): CredentialRecovery {
 let prepared: RoutedCredential | undefined, result: HotelCredentialEntryResult | undefined, entry: HotelCredentialChannel | undefined;
 const preparedRoute = () => import('../../../credential-worker/src/prepared-recovery/channel.js');
 const channel = async (): Promise<HotelCredentialChannel> => entry ??= seams.credentialChannel ?? await (async () => {
  const {accessorInvoke, hotelPreparedChannel} = await preparedRoute();
  return hotelPreparedChannel({invoke: accessorInvoke(operation.snapshot.target), directory: () => directory});
 })();
 const readyChannel = async () => {
  // The installed worker must declare the prepared route (K's check); otherwise the saved layer is unavailable.
  if (seams.assertWorker) seams.assertWorker();
  else if (!seams.credentialChannel) {
   const {requirePreparedWorker} = await preparedRoute();
   try { requirePreparedWorker(); }
   catch (error) { if (error instanceof ConnectorError && error.code === 'update-required') throw new HotelError('CREDENTIAL_WORKER_UPDATE_REQUIRED', 'prepared-worker'); throw error; }
  }
  await channel();
 };
 operation.password?.connect();
 return {
  held: () => !!savedLoginHold(directory),
  refused: () => holdSavedLogin(directory, 'rejected'),
  prepare: async () => {
   // A build without browser-primitives has no grant to enter through.
   if (!operation.primitive) throw new ConnectorError('update-required');
   await (operation.password ? operation.password.ready() : readyChannel());
   prepared = await driver.prepareCredential(operation, () => humanTab(operation));
  },
  // After admission: the prepared document must still be the tab's current exact document. Any call
  // on a retired document returns document-changed (an unknown handle stale-handle, G0 v1.1).
  validate: async () => {
   try { await operation.primitive!.call('dom.read', { document: prepared!.document, path: [{ css: 'html' }], fields: ['tag'], limit: 1 }); }
   catch (error) {
    if (!['document-changed', 'stale-handle', 'tab-gone'].includes((error as { code?: unknown } | null)?.code as string)) throw error;
    currentPage()?.restrict('credential-document-changed');
    throw new HotelError('SITE_CHANGED', 'credential-document');
   }
  },
  invoke: async (ticket, signal) => {
   const request: HotelCredentialEntryRequest = { source: operation.snapshot.source, profile, ticket, grant: operation.primitive!.id, document: prepared!.document, prepared: prepared!, ...prepared!.entry };
   routeTrace(request.source, operation.password ? 'password-extension' : 'browser-extension');
   try { result = await (await (operation.password?.channel(operation.snapshot.target, directory) ?? channel())).enter(request, signal); }
   catch { result = { filled: false, submitted: 'unknown', stage: 'error' }; }
   return 'unavailable' in result ? result.unavailable : 'dispatched';
  },
  receipts: { consume: async () => {
   const mechanical = !result || 'unavailable' in result ? 'unknown' : result.submitted === 'dispatched' ? 'submitted' : result.submitted === 'not-dispatched' ? 'not-submitted' : 'unknown';
   // The driver's submission trace sees the channel's mechanics and stage, as it saw the legacy receipt.
   onReceipt?.({ mechanical, stage: result && 'stage' in result ? stageOf(result.stage) : undefined });
   return mechanical;
  } } as unknown as ReceiptConsumer,
  lastStage: () => result && 'stage' in result ? stageOf(result.stage) : undefined,
  // Why the entry ended without a submission stage: the signed receipt's cause slug (K's channel),
  // else the channel's own stage (`refused` from an earlier worker, `no-receipt`, `update-required`, ...).
  lastCause: () => !result || 'unavailable' in result || stageOf(result.stage) ? undefined : slug((result as { cause?: unknown }).cause) ?? slug(result.stage),
 };
}

async function execute<T>(run: ConnectorRun, body: (operation: LocalHotelOperation, parts: RunParts) => Promise<T>, purpose: 'search' | 'authentication', deadline: number, invocation: InvocationAuth): Promise<T> {
 // The original absolute request deadline bounds every operation of the command; none opens after it.
 // It is working time: the time the person spent in the human sign-in step is added to it below.
 if (deadline - Date.now() <= 0) throw new ConnectorError('timeout');
 const seams = run.seams ?? {};
 const sessions = seams.sessions ?? new Sessions();
 // No profile (the signed-out fallback): the installation's existing browser connection carries the
 // calls, nothing else; no profile directory, lock, attempt record, credential or Keychain is read.
 const state = run.profile === undefined ? LocalHotelState.connectionOnly(run.source, sessions) : new LocalHotelState(run.source, run.profile, sessions);
 await marked(state.snapshot(), { at: 'lock', phase: 'snapshot' });
 const directory = run.profile === undefined ? sessions.signedOutDirectory(run.source) : sessions.ensure(run.source, run.profile);
 const driver = typeof run.driver === 'function' ? run.driver(directory) : run.driver;
 const durationMs = deadline - Date.now();
 if (durationMs <= 0) throw new ConnectorError('timeout');
 const open = (ms: number) => LocalHotelOperation.open({ state, logicVersion: hotelLogicVersion, purpose, requiredMethods: [primitiveMethod], durationMs: ms, signal: run.signal, connect: seams.connect });
 // The live operation; undefined only between a confirmed close and the next open.
 let operation: LocalHotelOperation | undefined = await open(durationMs);
 const first = operation;
 const reopen = async () => {
  const previous = operation!;
  operation = undefined;
  await previous.close();
  // The human step happens only in the first operation, before the work that rotates.
  const end = deadline + first.humanMs;
  if (end - Date.now() <= 0) throw new ConnectorError('timeout');
  return operation = await open(end - Date.now());
 };
 let result: T;
 try {
  const prove = driver.prove.bind(driver);
  const traced = driver as AccountDriver & SubmissionTrace;
  const report = run.onSubmission ?? (summary => console.error(summary));
  // The submission line is reported whether the proof after it returned or stopped (e.g. a challenge).
  driver.prove = async (op, salt) => {
   try { return await prove(op, salt); }
   finally { const summary = traced.takeSubmissionSummary?.(); if (summary) report(summary); }
  };
  const humanTab = driver.humanTab.bind(driver);
  // A shared `search` operation never signs in: it may not hold the exclusive credential or human steps.
  const credentials = purpose === 'search' ? undefined : primitiveCredentials(first, run.profile!, driver, humanTab, seams, directory, traced.receipt?.bind(driver));
  result = await body(first, { directory, driver, credentials, invocation, reopen });
 } catch (error) {
  // The escalation reopens only after confirmed cleanup; a cleanup failure is terminal.
  if (error instanceof InitialRecovery || error instanceof SignedOutRetry) { await first.close(true); throw error; }
  await operation?.close(true).catch(() => undefined);
  throw error;
 }
 await operation?.close();
 return result;
}

/** One command's working time; the human sign-in's own window is outside it. It is also how long a
 * command that dies without a cancel (a crash or SIGKILL) keeps its site reserved, plus that window
 * when it dies during a sign-in. The longest completed call in the run traces took 78 s. */
export const commandWorkMs = 600_000;

/** One session-checked command: open the local operation through the composed connector,
 * hand the engine its driver, credentials and invocation budget, always close. Never installs, pairs or
 * repairs; an absent or incompatible connector fails. Every command starts as a shared `search`
 * operation. Only validated signed-out evidence before any work (the policy's
 * `InitialRecovery`) reopens it once as an exclusive `authentication` operation, within
 * the original request deadline: the saved password, then the human sign-in (whose own window is
 * outside that deadline's working time). */
async function runConnector<T>(run: ConnectorRun, body: (operation: LocalHotelOperation, parts: RunParts) => Promise<T>): Promise<T> {
 const deadline = Date.now() + commandWorkMs;
 const invocation = run.invocation ?? new InvocationAuth({ noProfile: run.profile === undefined });
 // A run with no profile never signs in: only a no-profile invocation may carry it.
 if ((run.profile === undefined) !== invocation.noProfile) throw new HotelError('INVALID_INPUT');
 try {
  // A target whose authentication already failed in this invocation stops before admission.
  invocation.assertOpen();
  // The sign-in ended, or the session was lost, without a proven session (the invocation records why):
  // the work runs once more, signed out, in a fresh shared operation; the person's time stays outside
  // the deadline. The signed-out run itself never retries (its policy runs no proof).
  const attempt = async (purpose: 'search' | 'authentication') => {
   try { return await execute(run, body, purpose, deadline, invocation); }
   catch (error) { if (!(error instanceof SignedOutRetry)) throw error; return await execute(run, body, 'search', deadline + error.humanMs, invocation); }
  };
  try { return await attempt('search'); }
  catch (error) { if (!(error instanceof InitialRecovery)) throw error; }
  return await attempt('authentication');
 } catch (error) { throw mapConnectorError(error); }
}

/** The human sign-in readiness line, naming the site and its tab by the source's catalog label.
 * domain_api/definitions/hotel.json has one readiness entry per chain source whose marker is this
 * line's first sentence for that label (test_hotel.py checks the link). */
export const humanSignInLine = (label: string): string => `${label}: the user needs to sign in in the ${label} tab in Chrome. The command waits and continues once the sign-in is done.`;
/** A command's live run: original work runs once inside the policy, after the session check and any sign-in. */
export function runWork<T>(run: ConnectorRun, work: (operation: LocalHotelOperation, parts: RunParts) => Promise<T>, sessionLost?: (value: T) => T | undefined): Promise<T> {
 return runConnector(run, (operation, parts) => {
  const notify = () => (run.onHumanLogin ?? console.error)(humanSignInLine(hotelSourceCatalog[run.source].label));
  // The human step runs only in this first operation: a covered waiting tab repeats the same line.
  operation.onHumanCovered(notify);
  const policy = new HotelRecoveryPolicy(operation, parts.driver, parts.credentials, parts.invocation, notify);
  // A rotated work's final proof runs in the operation that replaced the original.
  const reopen = parts.reopen && (async () => {
   const next = await parts.reopen!();
   policy.follow(next);
   return next;
  });
  return policy.run(op => op.read(() => work(op, { ...parts, reopen })), sessionLost);
 });
}
