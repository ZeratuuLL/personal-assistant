import {methods, type Command, type Params, type Results, type OperationOwner, type SubmissionStage} from '../contract.js';
import type {CredentialTicket} from '../pairing.js';
import {credentialRecipes} from '../security-registry.js';
import type {ConnectorSessions, Peer, PrimitiveExecutor, ExecutionContext} from '../transport/session.js';
import {ConnectorError, randomHex} from '../transport/wire.js';
import {ackSchema, canonical, ephemeral, envelopeSchema, helloSchema, liveTicket, loadPinned, sign, unseal, unsigned, verify,
    type CredentialKeyOffer, type IdentityStore, type Secret} from './crypto.js';

interface Pending {offer: CredentialKeyOffer; key: CryptoKey; peerId: string}
export interface FixedSubmission {
    /** Value-free last step of the latest submit (diagnostics only). */
    readonly lastStage?: SubmissionStage;
    submit(document: Params<'credentials.submit'>['document'], secret: Secret, context: ExecutionContext): Promise<'submitted' | 'not-submitted' | 'unknown'>;
}
/** Compose alongside N2/N3 in N10. This module accepts only pinned worker frames
 * on N1's reserved lane. Ordinary commands cannot inject credentials or keys. */
export class HotelCredentialChannel implements PrimitiveExecutor {
    readonly capabilities = [methods['credentials.submit'].capability];
    private readonly pending = new Map<string, Pending>();
    private readonly secrets = new Map<string, {ticket: CredentialTicket; secret: Secret; receiptId: string}>();
    private readonly used = new Set<string>();
    private readonly active = new Set<string>();
    constructor(private readonly store: IdentityStore, private readonly fixed: FixedSubmission) {}
    async handle(sessions: ConnectorSessions, peer: Peer, input: unknown): Promise<unknown> {
        if (peer.lane !== 'credential') throw new ConnectorError('unauthorized-action');
        const {local, pin} = await loadPinned(this.store, 'connector');
        if (helloSchema.check(input)) {
            const hello = structuredClone(input);
            liveTicket(hello.ticket);
            if (hello.workerKeyId !== pin.peer.keyId || hello.connectorKeyId !== local.identity.keyId || !await verify(pin.peer, 'hello', unsigned(hello), hello.signature)) throw new ConnectorError('pin-mismatch');
            if (hello.ticket.owner.clientId !== peer.clientId) throw new ConnectorError('ownership-mismatch');
            const operation = canonical(hello.ticket.owner);
            if (this.used.has(operation)) throw new ConnectorError('effect-unknown');
            if (this.used.size >= 65536) throw new ConnectorError('buffer-exhausted');
            // Mark before awaits. Epoch change on reload refuses the old owner;
            // reconnect never renews a ticket or repeats credential effects.
            this.used.add(operation);
            sessions.authorizeCredentialTicket(peer, hello.ticket, hello.document);
            for (const [id, value] of this.pending) if (value.offer.hello.ticket.expiresAt <= Date.now()) this.pending.delete(id);
            if (this.pending.size >= 128) throw new ConnectorError('buffer-exhausted');
            const pair = await ephemeral();
            const body = {type: 'credential-key' as const, hello, ephemeralPublicKey: pair.publicKey, nonce: randomHex(32)};
            const offer: CredentialKeyOffer = {...body, signature: await sign(local, 'key-offer', body)};
            this.pending.set(hello.ticket.ticket.id, {offer, key: pair.privateKey, peerId: peer.id});
            return offer;
        }
        if (!envelopeSchema.check(input)) throw new ConnectorError('invalid-input');
        const envelope = structuredClone(input), pending = this.pending.get(envelope.ticket.ticket.id);
        if (!pending || pending.peerId !== peer.id) throw new ConnectorError('effect-unknown');
        this.pending.delete(envelope.ticket.ticket.id); // Consume even invalid envelopes.
        const secret = await unseal(local, pin, pending.offer, pending.key, envelope);
        const ticket = pending.offer.hello.ticket, operation = canonical(ticket.owner);
        const receiptId = randomHex();
        this.secrets.set(ticket.ticket.id, {ticket, secret, receiptId}); this.active.add(operation);
        try {
            liveTicket(ticket);
            const command: Command = {protocol: 1, requestId: randomHex(), owner: ticket.owner, method: 'credentials.submit',
                deadline: ticket.expiresAt, timeoutMs: methods['credentials.submit'].maxTimeoutMs, params: {document: pending.offer.hello.document, ticket: ticket.ticket, actionId: ticket.actionId,
                    expiresAt: ticket.expiresAt, recipe: credentialRecipes[ticket.provider].id}};
            const reply = await sessions.dispatch(peer, command);
            if (!reply.ok || reply.method !== 'credentials.submit') throw new ConnectorError('effect-unknown');
            // N1 may time out independently; a missing/late response grants no
            // receipt and N4's durable suppression still fences the operation.
            liveTicket(ticket);
            const body = {type: 'credential-ack' as const, ticket, receiptId, completedAt: Date.now(), mechanical: (reply.result as Results<'credentials.submit'>).mechanical, ...((reply.result as Results<'credentials.submit'>).stage ? {stage: (reply.result as Results<'credentials.submit'>).stage} : {})};
            const ack = {...body, signature: await sign(local, 'ack', body)};
            if (!ackSchema.check(ack)) throw new ConnectorError('internal-error');
            return ack;
        } finally { secret.username = ''; secret.password = ''; this.secrets.delete(ticket.ticket.id); this.active.delete(operation); }
    }
    async execute(command: Command, context: ExecutionContext): Promise<unknown> {
        if (command.method !== 'credentials.submit') throw new ConnectorError('unauthorized-action');
        const p = command.params as Params<'credentials.submit'>, saved = this.secrets.get(p.ticket.id);
        if (!saved || canonical(saved.ticket.owner) !== canonical(context.owner) || saved.ticket.provider !== context.provider ||
            saved.ticket.actionId !== p.actionId || saved.ticket.expiresAt !== p.expiresAt || p.recipe !== credentialRecipes[context.provider].id) throw new ConnectorError('ownership-mismatch');
        this.secrets.delete(p.ticket.id);
        const mechanical = await this.fixed.submit(p.document, saved.secret, {...context, deadline: Math.min(context.deadline, p.expiresAt)});
        const stage = this.fixed.lastStage;
        return {actionId: p.actionId, mechanical, receiptId: saved.receiptId, ...(stage ? {stage} : {})};
    }
    async settle(owner: OperationOwner): Promise<boolean> {
        const operation = canonical(owner);
        for (const [id, value] of this.pending) if (canonical(value.offer.hello.ticket.owner) === operation) this.pending.delete(id);
        return !this.active.has(operation);
    }
}
