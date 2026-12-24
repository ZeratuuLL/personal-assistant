import type {FlightSource} from './destinations.js';
import type {PageArgs, PageOperationId, PageResult} from './page-operations.js';
import {limits, newId, requestActs, requestSources, utf8Bytes, validId, validParams, validRequestKind, validResponse, validResult, validTabEvent,
  type Effect, type ErrorCode, type Id, type InjectionDetail, type RequestFrame, type RequestKind, type RequestParams, type RequestResults, type StepKind} from './wire.js';

// The local end of one transport session, independent of the socket that carries
// it. The host that owns the authenticated connection creates a session after
// `ready`, passes every later frame to `receive` and reports the connection's end
// through `disconnected`. Workflows reach the browser only through an operation.

export type TransportFailure = ErrorCode | 'disconnected' | 'invalid-response';
export class FlightTransportError extends Error {
  // `effect` is `unknown` whenever an acting request may have reached the browser:
  // the caller observes again and never repeats that request.
  constructor(readonly code: TransportFailure, readonly effect: Effect, readonly injection?: InjectionDetail) { super(code); }
}
// One value-free record per settled request, for stalled-connection diagnosis.
export interface TransportTrace { kind: RequestKind; page?: PageOperationId; outcome: 'ok' | TransportFailure; effect?: Effect; durationMs: number }

export interface FlightOperation {
  readonly source: FlightSource;
  request<K extends StepKind>(kind: K, params: RequestParams[K], timeoutMs: number): Promise<RequestResults[K]>;
  run<I extends PageOperationId>(document: Id, page: I, args: PageArgs<I>, timeoutMs: number): Promise<PageResult<I>>;
  // Address or load changes of a tab shown to the person.
  onTabChanged(listener: (tab: Id) => void): void;
  // Cancels the operation's requests, has the extension close its tabs and
  // reports whether that cleanup is confirmed. Safe to call more than once.
  end(timeoutMs?: number): Promise<'confirmed' | 'unknown'>;
}
export interface FlightTransportSession {
  begin(source: FlightSource, lifetimeMs: number, timeoutMs?: number): Promise<FlightOperation>;
  receive(frame: unknown): void;
  disconnected(): void;
}
export interface SessionOptions {
  session: Id;
  // Sends one frame. Throws when the connection is already gone.
  send(text: string): void;
  // The peer broke the contract; the host drops the connection.
  violation?(): void;
  trace?(entry: TransportTrace): void;
}

interface Pending {
  operation: Id; kind: RequestKind; params: RequestParams[RequestKind]; acts: boolean; started: number;
  timer: ReturnType<typeof setTimeout>; resolve(value: unknown): void; reject(error: FlightTransportError): void;
}

export function createTransportSession(options: SessionOptions): FlightTransportSession {
  if (!validId(options.session)) throw new FlightTransportError('invalid-request', 'none');
  const pending = new Map<Id, Pending>();
  let connected = true;
  let live: {id: Id; listeners: ((tab: Id) => void)[]} | undefined;

  const settle = (id: Id, failure?: {code: TransportFailure; effect?: Effect; injection?: InjectionDetail}, value?: unknown) => {
    const request = pending.get(id);
    if (!request) return;
    pending.delete(id); clearTimeout(request.timer);
    // A request that cannot act has no effect to be uncertain about.
    const effect: Effect = request.acts ? failure?.effect ?? 'unknown' : 'none';
    const page = request.kind === 'page.run' ? (request.params as RequestParams['page.run']).page : undefined;
    options.trace?.({kind: request.kind, ...(page ? {page} : {}), outcome: failure?.code ?? 'ok', ...(failure ? {effect} : {}),
      durationMs: Math.max(0, Date.now() - request.started)});
    if (failure) request.reject(new FlightTransportError(failure.code, effect, failure.injection));
    else request.resolve(value);
  };

  const send = <K extends RequestKind>(operation: Id, kind: K, params: RequestParams[K], timeoutMs: number): Promise<RequestResults[K]> => {
    const refuse = (code: TransportFailure) => Promise.reject(new FlightTransportError(code, 'none'));
    if (!connected) return refuse('disconnected');
    if (!validRequestKind(kind) || !validParams(kind, params) || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > limits.requestTimeoutMs) return refuse('invalid-request');
    if (pending.size >= limits.requestsInFlight) return refuse('request-limit');
    const id = newId();
    const frame = {type: 'request', session: options.session, id, operation, kind, timeoutMs, params} as RequestFrame;
    const text = JSON.stringify(frame);
    if (utf8Bytes(text) > limits.frameBytes) return refuse('invalid-request');
    return new Promise<RequestResults[K]>((resolve, reject) => {
      const timer = setTimeout(() => settle(id, {code: 'deadline'}), timeoutMs + limits.responseGraceMs);
      pending.set(id, {operation, kind, params, acts: requestActs(kind, params), started: Date.now(), timer,
        resolve: value => resolve(value as RequestResults[K]), reject});
      // Nothing left this process, so nothing can have acted.
      try { options.send(text); } catch { settle(id, {code: 'disconnected', effect: 'none'}); }
    });
  };

  const end = async (operation: Id, timeoutMs: number): Promise<'confirmed' | 'unknown'> => {
    for (const [id, request] of pending) if (request.operation === operation) settle(id, {code: 'cancelled'});
    try { return (await send(operation, 'operation.end', {}, timeoutMs)).cleanup; } catch { return 'unknown'; }
  };

  return {
    async begin(source, lifetimeMs, timeoutMs = 5000) {
      if (!connected) throw new FlightTransportError('disconnected', 'none');
      if (live) throw new FlightTransportError('operation-busy', 'none');
      const operation = {id: newId(), listeners: [] as ((tab: Id) => void)[]};
      live = operation;
      try { await send(operation.id, 'operation.begin', {source, lifetimeMs}, timeoutMs); }
      catch (error) {
        // An unanswered begin may have registered: release it so the next operation is not refused.
        if (error instanceof FlightTransportError && (error.code === 'deadline' || error.code === 'invalid-response')) await end(operation.id, timeoutMs);
        live = undefined; throw error;
      }
      let ending: Promise<'confirmed' | 'unknown'> | undefined;
      const request: FlightOperation['request'] = (kind, params, timeoutMs) => {
        if (ending) return Promise.reject(new FlightTransportError('operation-unknown', 'none'));
        // The operation's own lifecycle, and a destination or page operation of
        // another source, never leave this process as a workflow step.
        const lifecycle = (kind as RequestKind) === 'operation.begin' || (kind as RequestKind) === 'operation.end';
        if (lifecycle || validRequestKind(kind) && validParams(kind, params) && !requestSources(kind, params).includes(source)) return Promise.reject(new FlightTransportError('invalid-request', 'none'));
        return send(operation.id, kind, params, timeoutMs);
      };
      return {
        source, request,
        async run(document, page, args, timeoutMs) {
          // The signature pairs `page` with its arguments; the runtime guard in `send` checks the pair again.
          const params = {document, page, args} as unknown as RequestParams['page.run'];
          return (await request('page.run', params, timeoutMs)).value as PageResult<typeof page>;
        },
        onTabChanged(listener) { operation.listeners.push(listener); },
        end(timeoutMs = 15_000) {
          return ending ??= end(operation.id, timeoutMs).finally(() => { if (live === operation) live = undefined; });
        },
      };
    },
    receive(frame) {
      if (validTabEvent(frame)) {
        if (frame.session !== options.session) { options.violation?.(); return; }
        if (live?.id === frame.operation) for (const listener of live.listeners) listener(frame.tab);
        return;
      }
      if (!validResponse(frame) || frame.session !== options.session) { options.violation?.(); return; }
      // A response to a request already settled locally (deadline, cancellation) is dropped.
      const request = pending.get(frame.id);
      if (!request) return;
      if (!frame.ok) { settle(frame.id, frame.error); return; }
      if (validResult(request.kind, request.params, frame.result)) { settle(frame.id, undefined, frame.result); return; }
      settle(frame.id, {code: 'invalid-response'}); options.violation?.();
    },
    disconnected() {
      connected = false;
      for (const id of [...pending.keys()]) settle(id, {code: 'disconnected'});
    },
  };
}
