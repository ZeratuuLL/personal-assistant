import {bounds, type CapturedObservationPolicy, type Command, type Method, type OperationOwner, type Params, type Reply, type Results} from '../../../browser-extension/src/hotel/connector/contract.js';
import {createConnectorHost, type ConnectorHost} from '../../../browser-extension/src/hotel/connector/transport/host.js';
import {delay} from '../../../browser-extension/src/hotel/connector/transport/scheduler.js';
import {ConnectorError, randomHex, type ClientHello, type Lane} from '../../../browser-extension/src/hotel/connector/transport/wire.js';
import {readConnectorDiscovery} from './client-discovery.js';
export {ConnectorError};
export type {Method, OperationOwner, Params, Reply, Results};
export interface OperationReference {owner: OperationOwner; resumeProof: string; deadline: number}
export interface ClientOptions {enabled: true; root: string; hello: ClientHello; admissionMs?: number; signal?: AbortSignal; lane?: Lane}

/** Low-level, typed opt-in client for N4. No state locks, credentials, installs,
 * provider selection, recovery or automatic replay. Retain OperationReference
 * privately across listener replacement and explicitly resume the same owner. */
export class HotelConnectorClient {
    private constructor(readonly host: ConnectorHost, private readonly hello: ClientHello) {}
    static async connect(options: ClientOptions): Promise<HotelConnectorClient> {
        if (options.enabled !== true) throw new ConnectorError('update-required');
        const budget = options.admissionMs ?? bounds.admissionDefaultMs;
        if (!Number.isSafeInteger(budget) || budget < 1 || budget > bounds.admissionMaxMs) throw new ConnectorError('invalid-input');
        const end = Date.now() + budget;
        const {connection, discovery} = await readConnectorDiscovery(options.root);
        const slots = options.lane === 'credential' ? [bounds.ordinarySlots] : Array.from({length: bounds.ordinarySlots}, (_, i) => i);
        while (Date.now() < end) {
            for (const slot of slots) {
                if (options.signal?.aborted) throw new ConnectorError('cancelled');
                let host: ConnectorHost;
                try { host = await createConnectorHost({discovery, token: connection.token, slot, hello: options.hello}); }
                catch (error) {
                    if (error && typeof error === 'object' && 'code' in error && error.code === 'EADDRINUSE') continue;
                    throw error;
                }
                try { await host.ready(end, options.signal); return new HotelConnectorClient(host, structuredClone(options.hello)); }
                catch (error) { await host.close(); throw error; }
            }
            await delay(Math.min(50, end - Date.now()), options.signal);
        }
        throw new ConnectorError('admission-timeout');
    }
    async open(params: Params<'operation.open'>): Promise<OperationReference> {
        const hello = await this.host.ready(Date.now() + (params.admissionMs ?? bounds.admissionDefaultMs));
        const owner = {clientId: this.hello.clientId, operationId: randomHex(), epoch: hello.epoch};
        const deadline = Date.now() + (params.durationMs ?? bounds.operationDefaultMs);
        return this.call({owner, deadline}, 'operation.open', params, {timeoutMs: params.admissionMs ?? bounds.admissionDefaultMs});
    }
    async resume(reference: OperationReference): Promise<Results<'operation.resume'>> {
        await this.host.ready(Math.min(reference.deadline, Date.now() + bounds.admissionDefaultMs));
        return this.call(reference, 'operation.resume', {resumeProof: reference.resumeProof});
    }
    async call<M extends Method>(operation: Pick<OperationReference, 'owner' | 'deadline'>, method: M, params: Params<M>, options: {requestId?: string; timeoutMs?: number; capture?: CapturedObservationPolicy} = {}): Promise<Results<M>> {
        const command: Command = {protocol: 1, requestId: options.requestId ?? randomHex(), owner: operation.owner, method, params, deadline: operation.deadline,
            ...(options.timeoutMs !== undefined ? {timeoutMs: options.timeoutMs} : {})};
        const reply = await this.host.request(command, options.capture);
        // The host validated the reply strictly; ConnectorError revalidates any closed diagnostic (2.7.1).
        if (!reply.ok) throw new ConnectorError(reply.error.code, reply.error.diagnostic);
        return reply.result as Results<M>;
    }
    cancel(operation: OperationReference): Promise<Results<'operation.cancel'>> { return this.call(operation, 'operation.cancel', {}); }
    finish(operation: OperationReference): Promise<Results<'operation.close'>> { return this.call(operation, 'operation.close', {}); }
    /** Closing the listener is deliberately NOT operation cancellation. */
    close(): Promise<void> { return this.host.close(); }
}
