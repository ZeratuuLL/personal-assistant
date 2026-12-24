import {exactKeys} from '../../browser-extension/src/protocol.js';
import {validProof, type AccountProof} from './account-protocol.js';
import {validId, type Id} from './ids.js';
import {limits, utf8Bytes} from './frame.js';
import {injectionKinds, injectionNativeKinds, type InjectionFailure} from './injection-diagnostic.js';
import {flightOrigins, flightSources, validFlightSource, type FlightSource} from './destinations.js';
import {destinationSource, validDestination, type Destination} from './destination-urls.js';
import {maxPageResultBytes, pageOperation, pageOperationIds, validPageOperationId, type PageArgs, type PageOperationId} from './page-operations.js';

// Flight transport: the complete vocabulary between the local flight workflows
// and the Flights extension. The extension performs one mechanical browser step
// or one bounded observation per request, in tabs the requesting operation owns.
// Sequencing, provider interpretation, account proof, recovery and retries are
// local. There is no request that carries code, a selector, an expression or a URL.
//
// Connection identity is unchanged: the extension connects to the device port
// from its pinned origin and presents the device token in `hello`.

// The `hello` version. Raise it for any change to this vocabulary's meaning.
export const flightTransportVersion = 4;

export {limits, utf8Bytes} from './frame.js';
export {newId, validId, type Id} from './ids.js';

export interface TabState {
  status: 'loading' | 'complete' | 'unloaded' | 'other';
  // An uncommitted navigation is in progress: the current document must not be used.
  pending: boolean;
  page: 'none' | 'blank' | 'error' | 'provider' | 'other';
  frozen: boolean | null;
  discarded: boolean | null;
  autoDiscardable: boolean | null;
}
const tabStatuses = ['loading', 'complete', 'unloaded', 'other'] as const;
const tabPages = ['none', 'blank', 'error', 'provider', 'other'] as const;
// How the extension reduces a tab's address to the only fact that leaves it.
export function tabPage(url: string | undefined, source: FlightSource): TabState['page'] {
  if (!url) return 'none';
  if (url === 'about:blank') return 'blank';
  if (url.startsWith('chrome-error:')) return 'error';
  let origin = '';
  try { origin = new URL(url).origin; } catch { /* Not an address: reported as another page. */ }
  return (flightOrigins[source] as readonly string[]).includes(origin) ? 'provider' : 'other';
}

export type DocumentReadiness = 'ready' | 'loading' | 'untrusted';
// `none`: the tab has no document to probe yet. `untrusted`: the document is not
// at one of the operation's origins.
export type DocumentProbe = {state: 'none'} | {state: 'observed'; document: Id; readiness: DocumentReadiness};

export interface RequestParams {
  // Opens the operation named by the request. One operation is live per connection.
  'operation.begin': {source: FlightSource; lifetimeMs: number};
  // Stops the operation's requests, closes its tabs and reports whether every
  // tab it created is confirmed closed.
  'operation.end': Record<string, never>;
  // Whether the extension holds scripting access to the operation's origins.
  'permission.check': Record<string, never>;
  // A blank, inactive tab in an existing normal window.
  'tab.open': Record<string, never>;
  'tab.navigate': {tab: Id; destination: Destination};
  'tab.state': {tab: Id};
  // Shows the tab to the person: activates it and focuses its window. From then
  // on the extension reports its address and load changes as `tab-changed` events.
  'tab.present': {tab: Id};
  'tab.close': {tab: Id};
  // The fixed readiness probe at the tab's current top document.
  'document.probe': {tab: Id};
  // One page operation at exactly that document.
  'page.run': {[I in PageOperationId]: {document: Id; page: I; args: PageArgs<I>}}[PageOperationId];
  // Compares the account behind an identity handle with saved proofs, as
  // `classifyAccountProofs` does. The account identifier never leaves the extension.
  'identity.classify': {identity: Id; primary: AccountProof; secondary?: AccountProof};
  // A new salted proof of the account behind an identity handle. Granted once per
  // operation, and only for a handle that already classified `match` or that an
  // identity read minted after a confirmed password submission in the same tab.
  'identity.bind': {identity: Id};
}
export interface RequestResults {
  'operation.begin': Record<string, never>;
  'operation.end': {cleanup: 'confirmed' | 'unknown'};
  'permission.check': {granted: boolean};
  'tab.open': {tab: Id};
  'tab.navigate': Record<string, never>;
  'tab.state': TabState;
  'tab.present': Record<string, never>;
  'tab.close': Record<string, never>;
  'document.probe': DocumentProbe;
  'page.run': {value: unknown};
  'identity.classify': {outcome: IdentityOutcome};
  'identity.bind': {proof: AccountProof};
}
export type IdentityOutcome = 'match' | 'identity-mismatch' | 'binding-conflict';
export type RequestKind = keyof RequestParams;
// The requests a workflow makes inside an operation it has begun.
export type StepKind = Exclude<RequestKind, 'operation.begin' | 'operation.end'>;
export const requestKinds = ['operation.begin', 'operation.end', 'permission.check', 'tab.open', 'tab.navigate', 'tab.state',
  'tab.present', 'tab.close', 'document.probe', 'page.run', 'identity.classify', 'identity.bind'] as const satisfies readonly RequestKind[];
export function validRequestKind(value: unknown): value is RequestKind {
  return typeof value === 'string' && (requestKinds as readonly string[]).includes(value);
}

// Exact equality of this list, with the version, is the compatibility check.
export const flightTransportCapabilities: readonly string[] = [...requestKinds, ...pageOperationIds.map(id => `page:${id}`)];

const integerIn = (value: unknown, min: number, max: number): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
const empty = (value: unknown): boolean => exactKeys(value, []);
const tabOnly = (value: unknown): boolean => exactKeys(value, ['tab']) && validId(value.tab);

export function validParams<K extends RequestKind>(kind: K, value: unknown): value is RequestParams[K] {
  switch (kind as RequestKind) {
    case 'operation.begin':
      return exactKeys(value, ['source', 'lifetimeMs']) && validFlightSource(value.source) && integerIn(value.lifetimeMs, 1, limits.operationLifetimeMs);
    case 'operation.end': case 'permission.check': case 'tab.open':
      return empty(value);
    case 'tab.navigate':
      return exactKeys(value, ['tab', 'destination']) && validId(value.tab) && validDestination(value.destination);
    case 'tab.state': case 'tab.present': case 'tab.close': case 'document.probe':
      return tabOnly(value);
    case 'page.run':
      return exactKeys(value, ['document', 'page', 'args']) && validId(value.document) && validPageOperationId(value.page) &&
        Array.isArray(value.args) && pageOperation(value.page).args(value.args);
    case 'identity.classify': {
      const paired = !!value && typeof value === 'object' && Object.hasOwn(value, 'secondary');
      return exactKeys(value, ['identity', 'primary', ...(paired ? ['secondary'] : [])]) && validId(value.identity) &&
        validProof(value.primary) && (!paired || validProof(value.secondary));
    }
    case 'identity.bind':
      return exactKeys(value, ['identity']) && validId(value.identity);
  }
}

// The sources whose operations may send this request. The extension refuses a
// destination or page operation that belongs to another source.
export function requestSources<K extends RequestKind>(kind: K, params: RequestParams[K]): readonly FlightSource[] {
  if (kind === 'tab.navigate') return [destinationSource((params as RequestParams['tab.navigate']).destination)];
  if (kind === 'page.run') return pageOperation((params as RequestParams['page.run']).page).sources;
  return flightSources;
}

// Whether the request can change what the browser or the provider's page shows.
// An acting request with an unknown outcome is never sent again.
export function requestActs<K extends RequestKind>(kind: K, params: RequestParams[K]): boolean {
  if (kind === 'page.run') {
    const run = params as RequestParams['page.run'];
    return pageOperation(run.page).acts(run.args);
  }
  return kind === 'operation.end' || kind === 'tab.open' || kind === 'tab.navigate' || kind === 'tab.present' || kind === 'tab.close';
}
export function requestCarriesSecret<K extends RequestKind>(kind: K, params: RequestParams[K]): boolean {
  if (kind !== 'page.run') return false;
  const run = params as RequestParams['page.run'];
  return pageOperation(run.page).secret(run.args);
}

export function validResult<K extends RequestKind>(kind: K, params: RequestParams[K], value: unknown): value is RequestResults[K] {
  switch (kind as RequestKind) {
    case 'operation.begin': case 'tab.navigate': case 'tab.present': case 'tab.close':
      return empty(value);
    case 'operation.end':
      return exactKeys(value, ['cleanup']) && (value.cleanup === 'confirmed' || value.cleanup === 'unknown');
    case 'permission.check':
      return exactKeys(value, ['granted']) && typeof value.granted === 'boolean';
    case 'tab.open':
      return tabOnly(value);
    case 'tab.state':
      return exactKeys(value, ['status', 'pending', 'page', 'frozen', 'discarded', 'autoDiscardable']) &&
        (tabStatuses as readonly unknown[]).includes(value.status) && typeof value.pending === 'boolean' &&
        (tabPages as readonly unknown[]).includes(value.page) &&
        [value.frozen, value.discarded, value.autoDiscardable].every(flag => flag === null || typeof flag === 'boolean');
    case 'document.probe':
      if (exactKeys(value, ['state'])) return value.state === 'none';
      return exactKeys(value, ['state', 'document', 'readiness']) && value.state === 'observed' && validId(value.document) &&
        (value.readiness === 'ready' || value.readiness === 'loading' || value.readiness === 'untrusted');
    case 'page.run': {
      if (!exactKeys(value, ['value'])) return false;
      const run = params as RequestParams['page.run'];
      const operation = pageOperation(run.page);
      if (!operation.result(value.value, run.args)) return false;
      // A page function that returns nothing has no JSON form; the guards above refuse it first.
      return utf8Bytes(JSON.stringify(value.value)) <= Math.min(operation.maxResultBytes, maxPageResultBytes);
    }
    case 'identity.classify': {
      // Without a second proof there is nothing to conflict with.
      const paired = Object.hasOwn(params, 'secondary');
      return exactKeys(value, ['outcome']) &&
        (value.outcome === 'match' || value.outcome === 'identity-mismatch' || paired && value.outcome === 'binding-conflict');
    }
    case 'identity.bind':
      return exactKeys(value, ['proof']) && validProof(value.proof);
  }
}

// Refused before anything was dispatched to the browser: always without effect.
// `identity-refused`: an unknown identity handle, or a binding the extension's own
// record of the operation does not permit.
const refusals = ['invalid-request', 'operation-busy', 'operation-unknown', 'operation-expired', 'request-limit', 'tab-unknown', 'document-unknown',
  'identity-refused'] as const;
export const errorCodes = [
  ...refusals,
  // The browser step did not complete as asked.
  'browser-required', 'tab-gone', 'injection-failed', 'result-invalid', 'result-too-large', 'deadline', 'cancelled', 'close-unconfirmed', 'internal',
] as const;
export type ErrorCode = typeof errorCodes[number];
// `none`: the extension dispatched nothing that could act. `unknown`: an action
// may have happened; the caller must observe again before deciding anything.
export type Effect = 'none' | 'unknown';
export type InjectionDetail = Pick<InjectionFailure, 'kind' | 'native'>;
export interface WireError { code: ErrorCode; effect: Effect; injection?: InjectionDetail }
export function validWireError(value: unknown): value is WireError {
  const detailed = !!value && typeof value === 'object' && Object.hasOwn(value, 'injection');
  if (!exactKeys(value, ['code', 'effect', ...(detailed ? ['injection'] : [])])) return false;
  if (!(errorCodes as readonly unknown[]).includes(value.code) || value.effect !== 'none' && value.effect !== 'unknown') return false;
  if ((refusals as readonly unknown[]).includes(value.code) && value.effect !== 'none') return false;  if (value.code !== 'injection-failed') return !detailed;
  return exactKeys(value.injection, ['kind', 'native']) && (injectionKinds as readonly unknown[]).includes(value.injection.kind) &&
    (injectionNativeKinds as readonly unknown[]).includes(value.injection.native);
}

export interface HelloFrame { type: 'hello'; token: string; version: number; capabilities: readonly string[] }
export interface ReadyFrame { type: 'ready'; session: Id }
export type RequestFrame<K extends RequestKind = RequestKind> = {[P in K]: {
  type: 'request'; session: Id; id: Id; operation: Id; kind: P; timeoutMs: number; params: RequestParams[P];
}}[K];
export type ResponseFrame =
  | {type: 'response'; session: Id; id: Id; ok: true; result: unknown}
  | {type: 'response'; session: Id; id: Id; ok: false; error: WireError};
// The only frame the extension sends unasked, and only for a presented tab.
export interface TabEventFrame { type: 'event'; session: Id; operation: Id; event: 'tab-changed'; tab: Id }

export function helloFrame(token: string): HelloFrame {
  return {type: 'hello', token, version: flightTransportVersion, capabilities: flightTransportCapabilities};
}
// `incompatible` is a well-formed greeting from other extension code. The host
// must verify its token before reporting that the extension needs an update.
export function classifyHello(value: unknown): {compatibility: 'invalid'} | {compatibility: 'compatible' | 'incompatible'; token: string} {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {compatibility: 'invalid'};
  const hello = value as Record<string, unknown>;
  if (hello.type !== 'hello' || typeof hello.token !== 'string' || !/^[a-f0-9]{64}$/.test(hello.token)) return {compatibility: 'invalid'};
  const compatible = exactKeys(hello, ['type', 'token', 'version', 'capabilities']) && hello.version === flightTransportVersion &&
    JSON.stringify(hello.capabilities) === JSON.stringify(flightTransportCapabilities);
  return {compatibility: compatible ? 'compatible' : 'incompatible', token: hello.token};
}
export function validReady(value: unknown): value is ReadyFrame {
  return exactKeys(value, ['type', 'session']) && value.type === 'ready' && validId(value.session);
}
// The extension's guard: every field is checked before any browser step.
export function parseRequest(value: unknown): RequestFrame | undefined {
  if (!exactKeys(value, ['type', 'session', 'id', 'operation', 'kind', 'timeoutMs', 'params']) || value.type !== 'request' ||
      !validId(value.session) || !validId(value.id) || !validId(value.operation) || !validRequestKind(value.kind) ||
      !integerIn(value.timeoutMs, 1, limits.requestTimeoutMs) || !validParams(value.kind, value.params)) return undefined;
  return value as unknown as RequestFrame;
}
export function validResponse(value: unknown): value is ResponseFrame {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const response = value as Record<string, unknown>;
  if (response.type !== 'response' || !validId(response.session) || !validId(response.id)) return false;
  if (response.ok === true) return exactKeys(response, ['type', 'session', 'id', 'ok', 'result']);
  return response.ok === false && exactKeys(response, ['type', 'session', 'id', 'ok', 'error']) && validWireError(response.error);
}
export function validTabEvent(value: unknown): value is TabEventFrame {
  return exactKeys(value, ['type', 'session', 'operation', 'event', 'tab']) && value.type === 'event' && value.event === 'tab-changed' &&
    validId(value.session) && validId(value.operation) && validId(value.tab);
}
