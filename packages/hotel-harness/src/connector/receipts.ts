import {isDeepStrictEqual} from 'node:util';
import type {CredentialTicket, SubmissionReceipt} from '../../../browser-extension/src/hotel/connector/pairing.js';
import {ownerSchema, submissionStages, type SubmissionStage} from '../../../browser-extension/src/hotel/connector/contract.js';
import * as s from '../../../browser-extension/src/hotel/connector/schema.js';
import {ConnectorError} from './client.js';
import {immutableAccountSnapshot} from '../verified-account-work.js';

/** N5 supplies the private, pinned signature verifier and atomic durable take.
 * take() must mark consumption durably BEFORE returning a receipt, survive
 * process reload, and never return the same receipt twice. Neither callback may
 * access credentials. N4 does not invent a second receipt file or key store. */
export interface ReceiptAccess {
    take(ticket: CredentialTicket): Promise<unknown>;
    verify(receipt: SubmissionReceipt): Promise<boolean>;
    workerKeyId: string;
    connectorKeyId: string;
}
const receiptSchema = s.object({version: s.literal(1), receiptId: s.id, owner: ownerSchema,
    provider: s.enumeration(['hilton', 'ihg', 'marriott']), actionId: s.id, ticketId: s.id,
    workerKeyId: s.text(256, 1), connectorKeyId: s.text(256, 1), completedAt: s.timestamp,
    mechanical: s.enumeration(['submitted', 'not-submitted', 'unknown']), stage: s.optional(s.enumeration(submissionStages)), workerStatus: s.literal('failed'), signature: s.text(4096, 1)});

/** The signed receipt's own facts: the mechanical outcome and the connector's last
 * recorded submission phase. Never page or HTTP outcomes, which the CLI observes
 * separately after the receipt. */
export interface ConsumedReceipt {mechanical: SubmissionReceipt['mechanical']; stage?: SubmissionStage}

/** Consumption reports mechanics (and the recorded stage) only. No outcome, including
 * not-submitted, clears suppression, authenticates an account or authorizes resubmission. */
export class ReceiptConsumer {
    private readonly used = new Set<string>();
    constructor(private readonly access: ReceiptAccess) {}
    async consume(ticket: CredentialTicket, dispatchedAt: number, deadline: number): Promise<SubmissionReceipt['mechanical']> {
        return (await this.consumeReceipt(ticket, dispatchedAt, deadline)).mechanical;
    }
    async consumeReceipt(ticket: CredentialTicket, dispatchedAt: number, deadline: number): Promise<ConsumedReceipt> {
        const expected = immutableAccountSnapshot(ticket);
        const value = immutableAccountSnapshot(await this.access.take(structuredClone(expected)));
        if (!receiptSchema.check(value) || !isDeepStrictEqual(value.owner, expected.owner) || value.provider !== expected.provider ||
            value.actionId !== expected.actionId || value.ticketId !== expected.ticket.id ||
            value.workerKeyId !== this.access.workerKeyId || value.connectorKeyId !== this.access.connectorKeyId ||
            value.completedAt < dispatchedAt || value.completedAt > Math.min(Date.now(), deadline, expected.expiresAt) ||
            this.used.has(value.receiptId) || !await this.access.verify(value)) throw new ConnectorError('receipt-invalid');
        this.used.add(value.receiptId);
        return {mechanical: value.mechanical, ...(value.stage ? {stage: value.stage} : {})};
    }
}
