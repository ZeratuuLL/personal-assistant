import {credentialLaneCapability, type OperationOwner} from '../core-contract.js';
import type {ConnectorSessions, Peer} from '../transport/session.js';
import {ConnectorError} from '../transport/wire.js';
import type {IdentityStore} from './crypto.js';
import {PreparedCredentialChannel, preparedEnvelopeSchema, preparedHelloSchema, type PreparedFill} from './prepared.js';
import type {Site} from '../transport/scheduler.js';

/** The reserved credential lane: prepared entries only, from the pinned worker. Ordinary commands
 * cannot inject credentials or keys. A prepared entry arrives only on its source's own reserved
 * listener, so one source's delivery never shares a slot with another's. */
export class HotelCredentialChannel {
    readonly capabilities = [credentialLaneCapability];
    private readonly prepared: PreparedCredentialChannel;
    /** `fill`: the composition's resolver from a source to its primitive lane executor's
     * `fillPrepared` (browser-primitives build). Absent, prepared entries are refused. */
    constructor(store: IdentityStore, private readonly fill?: (source: Site) => PreparedFill | undefined) {
        this.prepared = new PreparedCredentialChannel(store);
    }
    /** Whether `input` is a prepared frame this channel answers. */
    static accepts(input: unknown): boolean { return preparedHelloSchema.check(input) || preparedEnvelopeSchema.check(input); }
    async handle(_sessions: ConnectorSessions, peer: Peer, input: unknown): Promise<unknown> {
        if (peer.lane !== 'credential') throw new ConnectorError('unauthorized-action');
        if (!HotelCredentialChannel.accepts(input)) throw new ConnectorError('invalid-input');
        const fill = peer.source === undefined ? undefined : this.fill?.(peer.source);
        if (!fill || peer.source === undefined) throw new ConnectorError('unauthorized-action');
        return this.prepared.handle(input, {source: peer.source, fill});
    }
    /** A prepared entry holds no per-operation state here: its fill runs on the lane's own executor. */
    async settle(_owner?: OperationOwner): Promise<boolean> { return true; }
}
