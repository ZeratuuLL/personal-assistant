import {createConnectorHost, type ConnectorHost} from '../../../browser-extension/src/hotel/connector/transport/host.js';
import {bounds, methods} from '../../../browser-extension/src/hotel/connector/contract.js';
import {ConnectorError, randomHex, type Discovery} from '../../../browser-extension/src/hotel/connector/transport/wire.js';
import {ackSchema, canonical, liveTicket, loadPinned, offerSchema, seal, sign, signReceipt, unsigned, verify, type CredentialHello, type IdentityStore, type Secret} from '../../../browser-extension/src/hotel/connector/credentials/crypto.js';
import {type CredentialDispatch, writeSubmissionReceipt} from './store.js';
import type {SealedStep} from '../outcome.js';

/** The unchanged accessor supplies the secret on stdin; this worker only
 * submits. No binding/state/suppression writes and no authentication claim. */
export async function submitHotelCredential(options: {directory: string; store: IdentityStore; dispatch: CredentialDispatch; credential: Secret;
    discovery: Discovery; token: string; signal: AbortSignal; hostFactory?: typeof createConnectorHost; onStep?: (step: SealedStep) => void}): Promise<'failed'> {
    const step = (value: SealedStep) => options.onStep?.(value);
    let host: ConnectorHost | undefined;
    const secret = options.credential;
    try {
        const {local, pin} = await loadPinned(options.store, 'signed-worker'); step('pins');
        const {ticket, document} = options.dispatch;
        liveTicket(ticket);
        if (options.signal.aborted) throw new ConnectorError('cancelled');
        if (options.discovery.installationId !== local.identity.installationId) throw new ConnectorError('pin-mismatch');
        step('installation');
        host = await (options.hostFactory ?? createConnectorHost)({discovery: options.discovery, token: options.token, slot: bounds.ordinarySlots,
            hello: {clientId: ticket.owner.clientId, logicVersion: '1.0.0', protocols: [{major: 1, minMinor: 0, maxMinor: 0}], requiredCapabilities: [methods['credentials.submit'].capability]}});
        step('host');
        const challenge = await host.ready(ticket.expiresAt, options.signal); step('ready');
        if (challenge.epoch !== ticket.owner.epoch) throw new ConnectorError('effect-unknown');
        step('epoch');
        const body = {type: 'credential-hello' as const, ticket, document, workerKeyId: local.identity.keyId, connectorKeyId: pin.peer.keyId, nonce: randomHex(32)};
        const hello: CredentialHello = {...body, signature: await sign(local, 'hello', body)};
        const offer = await host.credentialExchange(hello, ticket.expiresAt, options.signal);
        if (!offerSchema.check(offer) || canonical(offer.hello) !== canonical(hello)) throw new ConnectorError('pin-mismatch');
        step('offer');
        const envelope = await seal(local, pin, offer, secret);
        secret.username = ''; secret.password = ''; step('sealed');
        if (options.signal.aborted) throw new ConnectorError('cancelled');
        const ack = await host.credentialExchange(envelope, ticket.expiresAt, options.signal);
        if (!ackSchema.check(ack) || canonical(ack.ticket) !== canonical(ticket) || ack.completedAt > Math.min(Date.now(), ticket.expiresAt) ||
            !await verify(pin.peer, 'ack', unsigned(ack), ack.signature)) throw new ConnectorError('receipt-invalid');
        step('ack');
        const current = await loadPinned(options.store, 'signed-worker');
        if (canonical(current.pin) !== canonical(pin)) throw new ConnectorError('pin-mismatch');
        const receipt = await signReceipt(local, {version: 1, receiptId: ack.receiptId, owner: ticket.owner, provider: ticket.provider, actionId: ticket.actionId,
            ticketId: ticket.ticket.id, workerKeyId: local.identity.keyId, connectorKeyId: pin.peer.keyId, completedAt: ack.completedAt, mechanical: ack.mechanical, ...(ack.stage ? {stage: ack.stage} : {}), workerStatus: 'failed'});
        writeSubmissionReceipt(options.directory, ticket, receipt); step('receipt');
    } catch { /* A fixed failed status and absent receipt preserve uncertainty. */ }
    finally { secret.username = ''; secret.password = ''; await host?.close().catch(() => {}); }
    return 'failed';
}
