import { bounds,tabUnregisteredObservation,type Handle,type Method } from '../../../browser-extension/src/hotel/connector/contract.js';
import { mapConnectorError } from '../browser-connection.js';
import { markBoundary,marked } from '../connector/diagnostics.js';
import { ConnectorError } from '../connector/client.js';
import { LocalHotelOperation,type LocalOperationOptions } from '../connector/operation.js';
import { HotelRecoveryPolicy,InitialRecovery,InvocationAuth,type AccountDriver,type CredentialRecovery } from '../connector/recovery.js';
import type { ConsumedReceipt,ReceiptConsumer } from '../connector/receipts.js';
import { LocalHotelState } from '../connector/state.js';
import { currentPage } from '../connector/page-budget.js';
import { connectorCredentials,requireSealedHotelWorker } from '../credentials.js';
import { HotelError } from '../errors.js';
import { Sessions } from '../session.js';
import { hotelSourceCatalog,type HotelSource } from '../sources.js';

/** The CLI logic version presented to the connector hello. */
export const hotelLogicVersion = '1.0.0';

/** Test seams only; production passes none. */
export interface ConnectorSeams {
 sessions?: Sessions;
 marriottTiming?: import('./marriott/connector-browser.js').MarriottTiming;
 connect?: LocalOperationOptions['connect'];
 credentials?: (operation: LocalHotelOperation, directory: string, document: () => Promise<Handle & { kind: 'document' }>) => Promise<CredentialRecovery>;
 assertWorker?: () => void;
}
export interface ConnectorRun {
 source: HotelSource;
 profile: string;
 /** Every action runs the same three-layer sign-in; `search` alone starts as a shared operation. */
 action: 'search' | 'check' | 'login';
 methods: readonly Method[];
 capabilities?: readonly string[];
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
 /** IHG operation rotation: ends the current operation after its retained-resource handoff,
  * opens the next one under the command's original absolute deadline, and runs exactly one
  * adoption. A provisionally unconfirmed close is accepted only when that adoption succeeds. */
 reopen?<T>(adopt: (operation: LocalHotelOperation) => Promise<T | undefined>): Promise<{operation: LocalHotelOperation; adopted: T | undefined}>;
}

// An abortable signal that also reacts to Ctrl-C for the lifetime of one command.
export function commandSignal(external?: AbortSignal): { signal: AbortSignal; dispose: () => void } {
 if (external) return { signal: external, dispose: () => undefined };
 const controller = new AbortController(), interrupt = () => controller.abort();
 process.once('SIGINT', interrupt); process.once('SIGTERM', interrupt);
 return { signal: controller.signal, dispose: () => { process.removeListener('SIGINT', interrupt); process.removeListener('SIGTERM', interrupt); } };
}

/** Optional driver hooks for the sealed submission's trace (Marriott N4). The receipt is
 * the connector's signed record of what it did; the driver adds what it observed after it. */
interface SubmissionTrace {
 receipt?(receipt: ConsumedReceipt | undefined): void;
 /** The finished trace, once, after the proof that followed a submission. */
 takeSubmissionSummary?(): string | undefined;
}

/** The document the sealed credential channel submits into: the provider's own
 * `credentialDocument`, with its own preparation evidence (contract 4b). Route readiness alone is
 * never credential preparation, so a driver without one has no saved layer. */
export async function credentialDocument(operation: LocalHotelOperation, humanTab: AccountDriver['humanTab'], ready?: AccountDriver['credentialDocument']): Promise<Handle & { kind: 'document' }> {
 if (!ready) throw new HotelError('CREDENTIAL_RECOVERY_UNAVAILABLE', 'credential-document');
 return ready(operation, () => humanTab(operation));
}

// The sign-in tab is the document the sealed credential channel submits into. The signed
// worker is checked only when this saved-credential branch is taken, before any reservation.
function lazyCredentials(operation: LocalHotelOperation, directory: string, humanTab: AccountDriver['humanTab'], seams: ConnectorSeams, ready?: AccountDriver['credentialDocument'], onReceipt?: SubmissionTrace['receipt']): CredentialRecovery {
 let real: Promise<CredentialRecovery> | undefined, resolved: Promise<Handle & { kind: 'document' }> | undefined, stage: ConsumedReceipt['stage'];
 const document = () => resolved ??= credentialDocument(operation, humanTab, ready);
 const get = () => real ??= (seams.credentials ?? ((op, dir, doc) => connectorCredentials({ operation: op, directory: dir, document: doc })))(operation, directory, document);
 return { prepare: async () => { (seams.assertWorker ?? requireSealedHotelWorker)(); const credentials = await get(); await credentials.prepare?.(); await document(); },
  // After admission: the prepared document must still be the tab's current exact document.
  validate: async () => {
   const prepared = await document(), page = currentPage();
   try { await (page ? page.call(operation, 'document.probe', { document: prepared, facts: ['document.same'] }) : operation.call('document.probe', { document: prepared, facts: ['document.same'] })); }
   catch (error) {
    if (!(error instanceof ConnectorError && ['document-changed', 'stale-handle', 'node-replaced', 'unauthorized-origin'].includes(error.code))) throw error;
    page?.restrict('credential-document-changed');
    throw new HotelError('SITE_CHANGED', 'credential-document');
   }
  },
  invoke: async (ticket, signal, deadline) => (await get()).invoke(ticket, signal, deadline),
  receipts: { consume: async (ticket: Parameters<ReceiptConsumer['consume']>[0], dispatchedAt: number, deadline: number) => {
   // The policy still receives mechanics only; the driver also sees the signed stage.
   const receipts = (await get()).receipts;
   const value: ConsumedReceipt | undefined = typeof receipts.consumeReceipt === 'function' ? await receipts.consumeReceipt(ticket, dispatchedAt, deadline)
    : await receipts.consume(ticket, dispatchedAt, deadline).then(mechanical => mechanical === undefined ? undefined : { mechanical });
   stage = value?.stage;
   onReceipt?.(value);
   return value?.mechanical;
  } } as unknown as ReceiptConsumer,
  lastStage: () => stage };
}

async function execute<T>(run: ConnectorRun, body: (operation: LocalHotelOperation, parts: RunParts) => Promise<T>, purpose: 'search' | 'authentication', deadline: number, invocation: InvocationAuth): Promise<T> {
 // The original absolute request deadline bounds every operation of the command; none opens after it.
 if (deadline - Date.now() <= 0) throw new ConnectorError('timeout');
 const seams = run.seams ?? {};
 const sessions = seams.sessions ?? new Sessions();
 const state = new LocalHotelState(run.source, run.profile, sessions);
 // The command's original deadline and signal bound a Hilton credential-lane wait here too.
 const snapshot = await marked(state.snapshot({ deadline, signal: run.signal }), { at: 'lock', phase: 'snapshot' });
 const directory = sessions.ensure(run.source, run.profile);
 const driver = typeof run.driver === 'function' ? run.driver(directory) : run.driver;
 const durationMs = deadline - Date.now();
 if (durationMs <= 0) throw new ConnectorError('timeout');
 // 4c: the IHG and Marriott account paths read the guarded unregistered-page fact (`observeUnregistered`).
 const capabilities = run.source === 'hilton' ? run.capabilities : [...new Set([...run.capabilities ?? [], tabUnregisteredObservation.capability])];
 // The final prepared-document validation of credential preparation reads `document.probe`.
 const requiredMethods: readonly Method[] = purpose === 'authentication' ? [...new Set<Method>([...run.methods, 'document.probe'])] : run.methods;
 const open = (ms: number) => LocalHotelOperation.open({ state, logicVersion: hotelLogicVersion, purpose, requiredMethods, capabilities, durationMs: ms, signal: run.signal, connect: seams.connect });
 // The live operation; undefined only between a retained-handoff close and the next open.
 let operation: LocalHotelOperation | undefined = await open(durationMs);
 const first = operation;
 const cleanupFailure = () => {
  const error = new ConnectorError('cleanup-unconfirmed');
  markBoundary(error, {at: 'cleanup'});
  return error;
 };
 const reopen = async <T>(adopt: (next: LocalHotelOperation) => Promise<T | undefined>) => {
  const previous = operation!;
  operation = undefined;
  const cleanup = await previous.closeForRetainedHandoff();
  if (deadline - Date.now() <= 0) throw cleanup === 'unconfirmed' ? cleanupFailure() : new ConnectorError('timeout');
  let next: LocalHotelOperation | undefined;
  try {
   next = operation = await open(deadline - Date.now());
   const adopted = await adopt(next);
   // Admission retries the old operation's settlement, but only adoption proves that the
   // intentionally retained tab—not some unrelated cleanup—crossed this boundary.
   if (cleanup === 'unconfirmed' && adopted === undefined) throw cleanupFailure();
   return { operation: next, adopted };
  } catch (error) {
   let closeError: unknown;
   if (next) {
    operation = undefined;
    try { await next.close(true); } catch (failure) { closeError = failure; }
   }
   if (closeError) throw closeError;
   if (cleanup === 'unconfirmed') throw cleanupFailure();
   throw error;
  }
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
  const notify = run.onHumanLogin ?? (message => console.error(message));
  // Notify only when the common policy actually enters its human layer.
  driver.humanTab = async op => {
   notify(`${hotelSourceCatalog[run.source].label} sign-in is needed: complete it in the owned Chrome tab. Completion is detected automatically.`);
   return humanTab(op);
  };
  // A shared `search` operation never signs in: it may not hold the exclusive credential or human steps.
  const credentials = purpose === 'search' ? undefined : lazyCredentials(first, directory, humanTab, seams, driver.credentialDocument?.bind(driver), traced.receipt?.bind(driver));
  result = await body(first, { directory, driver, credentials, invocation, reopen });
 } catch (error) {
  // The escalation reopens only after confirmed cleanup; a cleanup failure is terminal.
  if (error instanceof InitialRecovery) { await first.close(true); throw error; }
  await operation?.close(true).catch(() => undefined);
  throw error;
 }
 await operation?.close();
 return result;
}

/** One session-checked command: open the local operation through the composed connector,
 * hand the engine its driver, credentials and invocation budget, always close. Never installs, pairs or
 * repairs; an absent or incompatible connector fails. A search starts as a shared `search`
 * operation. Only validated signed-out evidence before any work (the policy's
 * `InitialRecovery`) reopens it once as an exclusive `authentication` operation, within
 * the original request deadline. */
export async function runConnector<T>(run: ConnectorRun, body: (operation: LocalHotelOperation, parts: RunParts) => Promise<T>, kind: 'search' | 'account'): Promise<T> {
 const deadline = Date.now() + bounds.operationDefaultMs;
 const invocation = run.invocation ?? new InvocationAuth();
 try {
  // A target whose authentication already failed in this invocation stops before admission.
  invocation.assertOpen();
  if (run.action !== 'search') return await execute(run, body, 'authentication', deadline, invocation);
  try { return await execute(run, body, 'search', deadline, invocation); }
  catch (error) { if (!(error instanceof InitialRecovery)) throw error; }
  return await execute(run, body, 'authentication', deadline, invocation);
 } catch (error) { throw mapConnectorError(error, kind); }
}

/** `auth check|login`: the session check and, when needed, sign-in. */
export function verifyAccount(run: ConnectorRun): Promise<void> {
 return runConnector(run, (operation, parts) => new HotelRecoveryPolicy(operation, parts.driver, parts.credentials, parts.invocation).run(async () => undefined), 'account');
}

/** A search: original work runs once inside the policy, after the session check and any sign-in. */
export function runWork<T>(run: ConnectorRun, work: (operation: LocalHotelOperation, parts: RunParts) => Promise<T>, sessionLost?: (value: T) => boolean): Promise<T> {
 return runConnector(run, (operation, parts) => {
  const policy = new HotelRecoveryPolicy(operation, parts.driver, parts.credentials, parts.invocation);
  // A rotated work's final proof runs in the operation that replaced the original.
  const reopen = parts.reopen && (async <T>(adopt: (operation: LocalHotelOperation) => Promise<T | undefined>) => {
   const handoff = await parts.reopen!(adopt);
   policy.follow(handoff.operation);
   return handoff;
  });
  return policy.run(op => work(op, { ...parts, reopen }), sessionLost);
 }, 'search');
}

export const withSessions = (seams: ConnectorSeams | undefined, sessions: Sessions | undefined): ConnectorSeams | undefined => sessions ? { ...seams, sessions: seams?.sessions ?? sessions } : seams;
