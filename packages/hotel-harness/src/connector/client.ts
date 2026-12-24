import {bounds, legacyContract, cleanupObservationCapability, cleanupTabsObservationCapability, replyMatchesCommand, type Command, type Method, type OperationOwner, type Params, type Reply, type Results} from './compat/legacy-contract.js';
import {createConnectorHost, type ConnectorDial, type ConnectorHost} from '../../../browser-extension/src/hotel/connector/transport/host.js';
import {delay} from '../../../browser-extension/src/hotel/connector/transport/scheduler.js';
import {admissionEventsCapability, ConnectorError, dialCountKeys, randomHex, sourceSlots, type ClientHello, type ConnectorSite, type Lane} from '../../../browser-extension/src/hotel/connector/transport/wire.js';
import type {PolicyEnvelope} from '../../../browser-extension/src/primitives/policy.js';
import {primitiveCapability, primitiveLimits, type CommandFrame} from '../../../browser-extension/src/primitives/wire.js';
import type {PrimitiveClient, PrimitiveTransport} from '../../../browser-extension/src/primitives/client.js';
import {openPrimitiveClient} from '../../../browser-policy/load.js';
import {traceGrant, traceRelayed, traceRelease, traceWait} from '../../../domain_api/request-trace.js';
import {readConnectorDiscovery} from './client-discovery.js';
import {hotelTrace, traceCall} from './trace.js';
export {ConnectorError};
/** One relayed admission frame: the listener's `connector-dial` evidence (wire.ts `DialEvent`)
 * as an extension-tier `admission/connector-dial` point with exactly its counts, or else an
 * admission span (request-trace.ts `traceRelayed`). A dial event with any other shape is dropped. */
export function relayAdmission(call: {source: string; operation: string}, event: unknown): void {
    const e = event && typeof event === 'object' ? event as {type?: unknown; counts?: unknown} : undefined;
    if (e?.type !== 'connector-dial') { traceRelayed(call, event); return; }
    const counts = e.counts && typeof e.counts === 'object' ? e.counts as Record<string, unknown> : {};
    if (Object.keys(counts).length !== dialCountKeys.length || !dialCountKeys.every(key => Number.isSafeInteger(counts[key]) && (counts[key] as number) >= 0)) return;
    hotelTrace({...call, stage: 'admission', step: 'connector-dial', phase: 'point', tier: 'extension',
        counts: Object.fromEntries(dialCountKeys.map(key => [key, counts[key] as number]))});
}
export type {Method, OperationOwner, Params, Reply, Results};
export interface OperationReference {owner: OperationOwner; resumeProof: string; deadline: number}
interface ClientOptions {enabled: true; root: string; hello: ClientHello; admissionMs?: number; signal?: AbortSignal; lane?: Lane;
    /** The hotel source this client serves: it takes only that source's reserved listeners, and
     * records its listener grant and any wait (lane `connector-slot`) and the extension's relayed
     * admission spans against the source and the trace scope's operation. */
    source?: ConnectorSite;
    /** Sees what reached each listener this client binds while it waits (host.ts `ConnectorDial`). */
    observe?(dial: ConnectorDial): void}
/** The harness-tier admission lane: one connector listener. */
export const connectorSlotLane = 'connector-slot';

/** Low-level, typed opt-in client for N4. No state locks, credentials, installs,
 * provider selection, recovery or automatic replay. */
export class HotelConnectorClient {
    private released = false;
    private constructor(readonly host: ConnectorHost, private readonly hello: ClientHello, private readonly traced?: {source: string; operation: string}) {}
    static async connect(options: ClientOptions): Promise<HotelConnectorClient> {
        if (options.enabled !== true) throw new ConnectorError('update-required');
        const budget = options.admissionMs ?? bounds.admissionDefaultMs;
        if (!Number.isSafeInteger(budget) || budget < 1 || budget > bounds.admissionMaxMs) throw new ConnectorError('invalid-input');
        const end = Date.now() + budget;
        const {connection, discovery} = await readConnectorDiscovery(options.root);
        const hello: ClientHello = structuredClone(options.hello);
        const offered = (capability: string) => options.lane !== 'credential' && discovery.connector.capabilities.includes(capability) && !hello.requiredCapabilities.includes(capability);
        if (offered(cleanupObservationCapability)) hello.requiredCapabilities.push(cleanupObservationCapability);
        if (offered(cleanupTabsObservationCapability) && hello.requiredCapabilities.includes(cleanupObservationCapability)) hello.requiredCapabilities.push(cleanupTabsObservationCapability);
        // A sourced client records its admission spans; the connector then pushes its own tier's.
        if (options.source !== undefined && offered(admissionEventsCapability)) hello.requiredCapabilities.push(admissionEventsCapability);
        if (options.source !== undefined && offered(primitiveCapability)) hello.requiredCapabilities.push(primitiveCapability);
        const slots = sourceSlots(discovery, options.lane ?? 'ordinary', options.source);
        const traced = options.source !== undefined ? traceCall(options.source) : undefined;
        const lane = traced ? {...traced, lane: connectorSlotLane, tier: 'harness' as const} : undefined;
        const blocker = {source: options.source ?? 'hotel', lane: connectorSlotLane, kind: 'slot'};
        let waiting = false;
        const waitEnd = (outcome: 'completed' | 'timeout' | 'cancelled' | 'failed') => { if (waiting && lane) { waiting = false; traceWait({...lane, phase: 'end', blocker, outcome}); } };
        try {
            while (Date.now() < end) {
                for (const slot of slots) {
                    if (options.signal?.aborted) throw new ConnectorError('cancelled');
                    let host: ConnectorHost;
                    try { host = await createConnectorHost({discovery, token: connection.token, slot, hello, contract: legacyContract, ...options.observe ? {observe: options.observe} : {}}); }
                    catch (error) {
                        if (error && typeof error === 'object' && 'code' in error && error.code === 'EADDRINUSE') continue;
                        throw error;
                    }
                    try {
                        await host.ready(end, options.signal);
                        const contention = waiting ? 'after-wait' as const : 'uncontended' as const;
                        waitEnd('completed');
                        const client = new HotelConnectorClient(host, hello, traced);
                        if (lane) {
                            traceGrant({...lane, contention});
                            if (hello.requiredCapabilities.includes(admissionEventsCapability))
                                host.onAdmission?.(event => { try { relayAdmission(traced!, event); } catch { /* evidence only */ } });
                        }
                        return client;
                    }
                    catch (error) { await host.close(); throw error; }
                }
                // Every listener of this source is taken (by this source's own other calls).
                if (lane && !waiting) { waiting = true; traceWait({...lane, phase: 'start', blocker}); }
                await delay(Math.min(50, end - Date.now()), options.signal);
            }
            throw new ConnectorError('admission-timeout');
        } catch (error) {
            waitEnd(error instanceof ConnectorError && error.code === 'admission-timeout' ? 'timeout' : error instanceof ConnectorError && error.code === 'cancelled' ? 'cancelled' : 'failed');
            throw error;
        }
    }
    /** The `primitive` method on this listener (g0-contract.md section 2): one lane per listener,
     * its policy loaded by the reviewed loader. Needs a sourced ordinary client whose connector
     * negotiated `browser-primitives.v1`. */
    async primitive(source: ConnectorSite, operation: string): Promise<PrimitiveClient> {
        const host = this.host;
        if (!this.hello.requiredCapabilities.includes(primitiveCapability) || !host.primitivePolicy || !host.primitiveSend || !host.onPrimitivePush) throw new ConnectorError('update-required');
        const transport: PrimitiveTransport = {
            maxReplyBytes: primitiveLimits.connectorReplyBytes - primitiveLimits.envelopeBytes,
            sendPolicy: (envelope: PolicyEnvelope) => host.primitivePolicy!(envelope, Date.now() + bounds.admissionDefaultMs),
            send: (frame: CommandFrame) => host.primitiveSend!(frame),
            onFrame: listener => host.onPrimitivePush!(listener),
        };
        return openPrimitiveClient(transport, {source, operation});
    }
    async open(params: Params<'operation.open'>): Promise<OperationReference> {
        const hello = await this.host.ready(Date.now() + (params.admissionMs ?? bounds.admissionDefaultMs));
        const owner = {clientId: this.hello.clientId, operationId: randomHex(), epoch: hello.epoch};
        const deadline = Date.now() + (params.durationMs ?? bounds.operationDefaultMs);
        return this.call({owner, deadline}, 'operation.open', params, {timeoutMs: params.admissionMs ?? bounds.admissionDefaultMs});
    }
    /** One `operation.*` command; the grant carries every page command. */
    private async call<M extends Method>(operation: Pick<OperationReference, 'owner' | 'deadline'>, method: M, params: Params<M>, options: {timeoutMs?: number} = {}): Promise<Results<M>> {
        const command: Command = {protocol: 1, requestId: randomHex(), owner: operation.owner, method, params, deadline: operation.deadline,
            ...(options.timeoutMs !== undefined ? {timeoutMs: options.timeoutMs} : {})};
        const reply = await this.host.request(command) as Reply;
        try {
            if ((method === 'operation.close' || method === 'operation.cancel') && this.hello?.requiredCapabilities?.includes(cleanupObservationCapability) &&
                replyMatchesCommand(reply, command) && reply.ok && reply.cleanupObservation) {
                const cause = reply.cleanupObservation.cleanup;
                const tabs = this.hello.requiredCapabilities.includes(cleanupTabsObservationCapability) ? reply.cleanupObservation.tabs : undefined;
                // The connector's own account of owned-tab and lease cleanup, success included.
                hotelTrace({stage: 'cleanup', step: 'cleanup-observation', phase: 'point', outcome: cause === 'complete' ? 'completed' : cause === 'deadline' ? 'timeout' : 'failed', cause, ...tabs !== undefined ? {error: tabs} : {}});
            }
        } catch { /* observation only; preserve the original result and cleanup error */ }
        // The host validated the reply strictly; ConnectorError revalidates any closed diagnostic (2.7.1).
        if (!reply.ok) throw new ConnectorError(reply.error.code, reply.error.diagnostic);
        return reply.result as Results<M>;
    }
    cancel(operation: OperationReference): Promise<Results<'operation.cancel'>> { return this.call(operation, 'operation.cancel', {}); }
    finish(operation: OperationReference): Promise<Results<'operation.close'>> { return this.call(operation, 'operation.close', {}); }
    /** Closing the listener is deliberately NOT operation cancellation. */
    close(): Promise<void> {
        if (this.traced && !this.released) { this.released = true; traceRelease({...this.traced, lane: connectorSlotLane, tier: 'harness'}); }
        return this.host.close();
    }
}
