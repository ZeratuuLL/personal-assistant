/** The local side of browser-primitives (g0-contract.md section 2): `PrimitiveClient`, the only
 * interface provider code uses. F1 and H1 implement `PrimitiveTransport` over their
 * authenticated transports and obtain a client through `openPrimitiveClient`
 * (packages/browser-policy/load.ts), which loads the lane's reviewed policy itself; provider code
 * never handles policy or the transport. This module does no I/O.
 *
 * The client never retries. An effect whose outcome is unknown is reported as such and local
 * code must observe again before deciding anything. */
import type {TraceRecord, TraceStage} from '../../../domain_api/request-trace.js';
import {commandActs, connectionLossCodes, validReply, type CommandClass, type CommandFrame, type CommandName, type CommandParams, type CommandResults,
    type Effect, type ExtensionAdmissionEvent, type PrimitiveErrorCode, type PrimitiveEvent} from './wire.js';
import type {PolicyEnvelope} from './policy.js';

/** One lane's authenticated connection, implemented by F1 (flight) and H1 (connector). */
export interface PrimitiveTransport {
    /** The encoded reply bound for this transport, envelope overhead already subtracted. */
    readonly maxReplyBytes: number;
    /** Delivers the lane's policy once, before any grant. */
    sendPolicy(envelope: PolicyEnvelope): Promise<{accepted: boolean; code?: string}>;
    /** Sends one command frame and resolves with the raw reply frame. Rejects (or resolves
     * `{lost: true}`) when the connection ends first. */
    send(frame: CommandFrame): Promise<unknown>;
    /** Extension-pushed frames: `{type: 'event', event: PrimitiveEvent}` or
     * `{type: 'admission', event: ExtensionAdmissionEvent}`. */
    onFrame(listener: (frame: unknown) => void): () => void;
}
/** T1 hooks; `openPrimitiveClient` passes request-trace.ts `trace` and `traceRelayed`. */
export interface TraceHooks {trace(record: TraceRecord): void; relayed(call: {source: string; operation: string}, event: ExtensionAdmissionEvent): void}
export interface PrimitiveClientOptions {source: string; operation: string; policy: PolicyEnvelope; trace?: TraceHooks; newId?: () => string; now?: () => number}

export class PrimitiveError extends Error {
    constructor(readonly code: PrimitiveErrorCode, readonly effect: Effect) { super(code); }
    /** A connection loss (worker restart, socket end): never a provider failure. */
    get connectionLost(): boolean { return connectionLossCodes.includes(this.code); }
}
export interface CallOptions {
    /** Single-use action identifier; generated for effect commands when absent. */
    actionId?: string; timeoutMs?: number;
    /** Trace placement of this call (`prim.<command>` by default, stage `read`). */
    stage?: TraceStage; step?: string;
}
export type GrantCommand = Exclude<CommandName, 'grant.open' | 'grant.close'>;
export interface PrimitiveGrant {
    readonly id: string; readonly deadline: number; readonly epoch: string;
    call<C extends GrantCommand>(command: C, params: CommandParams[C], options?: CallOptions): Promise<CommandResults[C]>;
    onEvent(listener: (event: PrimitiveEvent) => void): () => void;
    close(): Promise<CommandResults['grant.close']>;
}
export interface PrimitiveClient {
    readonly source: string;
    readonly policyDigest: string;
    open(options: {classes: CommandClass[]; ttlMs: number}): Promise<PrimitiveGrant>;
}

const randomId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
const traceOutcome = (code: PrimitiveErrorCode) => code === 'timeout' ? 'timeout' as const : code === 'cancelled' || code === 'epoch-lost' ? 'cancelled' as const
    : code.startsWith('unauthorized') || ['wrong-lane', 'replay-refused', 'policy-invalid', 'invalid-input', 'limit', 'redirect-refused'].includes(code) ? 'refused' as const : 'failed' as const;

export async function createPrimitiveClient(transport: PrimitiveTransport, options: PrimitiveClientOptions): Promise<PrimitiveClient> {
    const newId = options.newId ?? randomId, now = options.now ?? Date.now, call = {source: options.source, operation: options.operation};
    const trace = (record: Omit<TraceRecord, 'source' | 'operation'>) => { try { options.trace?.trace({...call, ...record}); } catch { /* tracing never fails a call */ } };
    const listeners = new Map<string, Set<(event: PrimitiveEvent) => void>>();
    transport.onFrame(frame => {
        const f = frame as {type?: unknown; event?: unknown} | null;
        if (f?.type === 'admission') { try { options.trace?.relayed(call, f.event as ExtensionAdmissionEvent); } catch { /* tracing only */ } return; }
        if (f?.type === 'event') { const e = f.event as PrimitiveEvent; for (const l of listeners.get(e?.grant) ?? []) try { l(e); } catch { /* listener isolation */ } }
    });
    const accepted = await transport.sendPolicy(options.policy);
    if (!accepted.accepted) throw new PrimitiveError(accepted.code === 'wrong-lane' ? 'wrong-lane' : 'policy-invalid', 'none');
    async function exchange<C extends CommandName>(command: C, params: CommandParams[C], grant: string | undefined, opts: CallOptions = {}): Promise<CommandResults[C]> {
        const acts = commandActs(command, params);
        const frame: CommandFrame = {v: 1, id: newId(), ...grant ? {grant} : {}, ...acts ? {actionId: opts.actionId ?? newId()} : {}, command, params, timeoutMs: opts.timeoutMs ?? 30_000} as CommandFrame;
        const stage = opts.stage ?? (command.startsWith('grant.') ? 'admission' : 'read'), step = opts.step ?? 'prim.' + command;
        const started = now();
        trace({stage, step, phase: 'start'});
        let reply: unknown;
        try { reply = await transport.send(frame); }
        catch { trace({stage, step, phase: 'end', outcome: 'cancelled', error: 'epoch-lost', dur: now() - started}); throw new PrimitiveError('epoch-lost', acts ? 'unknown' : 'none'); }
        if ((reply as {lost?: unknown} | null)?.lost === true) { trace({stage, step, phase: 'end', outcome: 'cancelled', error: 'epoch-lost', dur: now() - started}); throw new PrimitiveError('epoch-lost', acts ? 'unknown' : 'none'); }
        if (!validReply(reply, frame, transport.maxReplyBytes)) {
            const code: PrimitiveErrorCode = typeof reply === 'object' && reply !== null ? 'oversized' : 'internal-error';
            trace({stage, step, phase: 'end', outcome: 'failed', error: code, dur: now() - started});
            throw new PrimitiveError(code, acts ? 'unknown' : 'none');
        }
        if (!reply.ok) {
            trace({stage, step, phase: 'end', outcome: traceOutcome(reply.error.code), error: reply.error.code, dur: now() - started});
            throw new PrimitiveError(reply.error.code, reply.error.effect);
        }
        trace({stage, step, phase: 'end', outcome: 'completed', dur: now() - started, counts: {bytes: reply.meta.bytes}});
        return reply.result as CommandResults[C];
    }
    return {
        source: options.source, policyDigest: options.policy.digest,
        async open({classes, ttlMs}) {
            const opened = await exchange('grant.open', {classes, ttlMs}, undefined);
            const own = new Set<(event: PrimitiveEvent) => void>(); listeners.set(opened.grant, own);
            return {
                id: opened.grant, deadline: opened.deadline, epoch: opened.epoch,
                call: (command, params, opts) => exchange(command, params, opened.grant, opts),
                onEvent(listener) { own.add(listener); return () => own.delete(listener); },
                async close() { try { return await exchange('grant.close', {}, opened.grant, {stage: 'cleanup'}); } finally { listeners.delete(opened.grant); } },
            };
        },
    };
}
