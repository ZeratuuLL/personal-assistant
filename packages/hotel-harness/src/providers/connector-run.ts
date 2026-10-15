import type { Handle,Method } from '../../../browser-extension/src/hotel/connector/contract.js';
import { mapConnectorError } from '../browser-connection.js';
import { ConnectorError } from '../connector/client.js';
import { marked } from '../connector/diagnostics.js';
import { LocalHotelOperation,type LocalOperationOptions } from '../connector/operation.js';
import { HotelRecoveryPolicy,type AccountDriver,type CredentialRecovery } from '../connector/recovery.js';
import type { ConsumedReceipt,ReceiptConsumer } from '../connector/receipts.js';
import { LocalHotelState,type LocalStateSnapshot } from '../connector/state.js';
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
 /** `search` and `check` need an existing binding; `attach` creates one with consent. */
 action: 'search' | 'check' | 'attach' | 'manual';
 methods: readonly Method[];
 capabilities?: readonly string[];
 driver: AccountDriver | ((directory: string) => AccountDriver);
 signal?: AbortSignal;
 onHumanLogin?: (message: string) => void;
 /** Called just before a new binding's confirmation page opens (the visible Confirm instruction). */
 onBinding?: () => void;
 /** One value-free line after a saved-credential submission: the signed receipt's mechanics and
  * stage, then the post-click observation and the next proof (default: stderr). */
 onSubmission?: (summary: string) => void;
 seams?: ConnectorSeams;
 /** Runs before any browser admission, on an unsuppressed bound snapshot (the Hilton cache). */
 early?: (snapshot: LocalStateSnapshot, directory: string) => Promise<unknown> | unknown;
}
export interface RunParts { directory: string; driver: AccountDriver; credentials?: CredentialRecovery; mode: 'session-first' | 'manual'; onConsent?: () => void }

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
 * `credentialDocument` (with its own readiness checks), otherwise the sign-in tab once
 * Chrome reports it complete. Never an `interactive` page that is still loading: a
 * cached sign-in tab may never have been waited on. */
export async function credentialDocument(operation: LocalHotelOperation, humanTab: AccountDriver['humanTab'], ready?: AccountDriver['credentialDocument']): Promise<Handle & { kind: 'document' }> {
 if (ready) return ready(operation, () => humanTab(operation));
 const tab = await humanTab(operation);
 const state = await operation.call('tab.wait', { tab, ready: 'complete' });
 if (!state.document) throw new HotelError('SITE_CHANGED', 'credential-document');
 return state.document as Handle & { kind: 'document' };
}

// The sign-in tab is the document the sealed credential channel submits into.
function lazyCredentials(operation: LocalHotelOperation, directory: string, humanTab: AccountDriver['humanTab'], seams: ConnectorSeams, ready?: AccountDriver['credentialDocument'], onReceipt?: SubmissionTrace['receipt']): CredentialRecovery {
 let real: Promise<CredentialRecovery> | undefined;
 const document = () => credentialDocument(operation, humanTab, ready);
 const get = () => real ??= (seams.credentials ?? ((op, dir, doc) => connectorCredentials({ operation: op, directory: dir, document: doc })))(operation, directory, document);
 return { invoke: async (ticket, signal, deadline) => (await get()).invoke(ticket, signal, deadline),
  receipts: { consume: async (ticket: Parameters<ReceiptConsumer['consume']>[0], dispatchedAt: number, deadline: number) => {
   // The policy still receives mechanics only; the driver also sees the signed stage.
   const receipts = (await get()).receipts;
   const value: ConsumedReceipt | undefined = typeof receipts.consumeReceipt === 'function' ? await receipts.consumeReceipt(ticket, dispatchedAt, deadline)
    : await receipts.consume(ticket, dispatchedAt, deadline).then(mechanical => mechanical === undefined ? undefined : { mechanical });
   onReceipt?.(value);
   return value?.mechanical;
  } } as unknown as ReceiptConsumer };
}

/** What the policy's proofs reported in one operation. */
interface ProofTrace { count: number; first?: string }
async function execute<T>(run: ConnectorRun, body: (operation: LocalHotelOperation, parts: RunParts) => Promise<T>, forced: 'search' | 'authentication' | undefined, trace: ProofTrace): Promise<T> {
 const seams = run.seams ?? {};
 (seams.assertWorker ?? requireSealedHotelWorker)();
 const sessions = seams.sessions ?? new Sessions();
 const state = new LocalHotelState(run.source, run.profile, sessions);
 const snapshot = await marked(state.snapshot(), { at: 'lock', phase: 'snapshot' });
 const directory = sessions.ensure(run.source, run.profile);
 if (!snapshot.binding && (run.action === 'search' || run.action === 'check')) throw new HotelError('HOTEL_ACCOUNT_CONNECT_REQUIRED');
 if (run.early && forced !== 'authentication' && Object.keys(snapshot.markers).length === 0) {
  const early = await run.early(snapshot, directory);
  if (early !== undefined) return early as T;
 }
 const driver = typeof run.driver === 'function' ? run.driver(directory) : run.driver;
 const purpose = forced ?? (snapshot.binding ? 'authentication' : 'binding');
 const mode = run.action === 'manual' ? 'manual' : 'session-first';
 const operation = await LocalHotelOperation.open({ state, logicVersion: hotelLogicVersion, purpose, requiredMethods: run.methods, capabilities: run.capabilities, signal: run.signal, connect: seams.connect });
 let result: T;
 try {
  const prove = driver.prove.bind(driver);
  const traced = driver as AccountDriver & SubmissionTrace;
  const report = run.onSubmission ?? (summary => console.error(summary));
  driver.prove = async (op, salt) => {
   const observation = await prove(op, salt);
   if (++trace.count === 1) trace.first = observation.status;
   const summary = traced.takeSubmissionSummary?.();
   if (summary) report(summary);
   return observation;
  };
  const humanTab = driver.humanTab.bind(driver);
  const notify = run.onHumanLogin ?? (message => console.error(message));
  driver.humanTab = async op => {
   notify(`${hotelSourceCatalog[run.source].label} sign-in is needed: complete it in the owned Chrome tab. Completion is detected automatically.`);
   return humanTab(op);
  };
  // A shared `search` operation never recovers: it may not hold the exclusive credential or human steps.
  const credentials = mode === 'manual' || purpose === 'search' ? undefined : lazyCredentials(operation, directory, humanTab, seams, driver.credentialDocument?.bind(driver), traced.receipt?.bind(driver));
  result = await body(operation, { directory, driver, credentials, mode, onConsent: run.onBinding });
 } catch (error) {
  await operation.close(true).catch(() => undefined);
  throw error;
 }
 await operation.close();
 return result;
}

/** One account-attested command: open the local operation through the composed
 * connector, hand the engine its driver/credentials/mode, always close. Never
 * installs, pairs or repairs; an absent or incompatible connector fails.
 * A search starts as a shared `search` operation. Only when its first proof needs
 * recovery (the policy refuses before any effect) is it repeated once as an exclusive
 * `authentication` operation with credentials and the human sign-in. */
export async function runConnector<T>(run: ConnectorRun, body: (operation: LocalHotelOperation, parts: RunParts) => Promise<T>, kind: 'search' | 'account'): Promise<T> {
 try {
  if (run.action !== 'search') return await execute(run, body, undefined, { count: 0 });
  const trace: ProofTrace = { count: 0 };
  try { return await execute(run, body, 'search', trace); }
  catch (error) {
   // Only the policy's refusal of recovery after a validated missing first proof (before any work) escalates;
   // a failure of the work, the final proof or the cleanup is terminal.
   const initialRefusal = trace.count === 1 && trace.first !== undefined && trace.first !== 'authenticated';
   if (!(error instanceof ConnectorError && error.code === 'unauthorized-action' && initialRefusal)) throw error;
  }
  return await execute(run, body, 'authentication', { count: 0 });
 } catch (error) { throw mapConnectorError(error, kind); }
}

/** `auth attach|check|login|setup`: proof, recovery and (for a new binding) consent. */
export function verifyAccount(run: ConnectorRun): Promise<void> {
 return runConnector(run, (operation, parts) => new HotelRecoveryPolicy(operation, parts.driver, parts.credentials, parts.mode, parts.onConsent).run(async () => undefined), 'account');
}

/** A search: original work runs once inside the policy, after proof and any recovery. */
export function runWork<T>(run: ConnectorRun, work: (operation: LocalHotelOperation, parts: RunParts) => Promise<T>): Promise<T> {
 return runConnector(run, (operation, parts) => new HotelRecoveryPolicy(operation, parts.driver, parts.credentials, parts.mode, parts.onConsent).run(op => work(op, parts)), 'search');
}

export const withSessions = (seams: ConnectorSeams | undefined, sessions: Sessions | undefined): ConnectorSeams | undefined => sessions ? { ...seams, sessions: seams?.sessions ?? sessions } : seams;
