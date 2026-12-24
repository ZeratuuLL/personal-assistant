import type {CredentialTicket, SubmissionReceipt} from '../../../browser-extension/src/hotel/connector/pairing.js';
import {submissionStages, type SubmissionStage} from '../../../browser-extension/src/hotel/connector/core-contract.js';
import * as s from '../../../browser-extension/src/hotel/connector/schema.js';
import {ConnectorError} from './client.js';

/** N5 supplies the atomic durable take: it marks consumption durably BEFORE returning a receipt,
 * survives process reload and never returns the same receipt twice. It never accesses credentials. */
export interface ReceiptAccess {
    take(ticket: CredentialTicket): Promise<unknown>;
}
/** Only the facts the policy and the submission line read; anything else in the file is ignored. */
const receiptSchema = s.object({mechanical: s.enumeration(['submitted', 'not-submitted', 'unknown']), stage: s.optional(s.enumeration(submissionStages))});

/** The receipt's own facts: the mechanical outcome and the connector's last recorded submission
 * phase. Never page or HTTP outcomes, which the CLI observes separately after the receipt. */
export interface ConsumedReceipt {mechanical: SubmissionReceipt['mechanical']; stage?: SubmissionStage}

/** Consumption reports mechanics (and the recorded stage) only. No outcome, including
 * not-submitted, authenticates an account or authorizes resubmission: the policy routes every
 * outcome to the human layer or one fresh proof. An absent or malformed receipt is `receipt-invalid`. */
export class ReceiptConsumer {
    constructor(private readonly access: ReceiptAccess) {}
    async consume(ticket: CredentialTicket, dispatchedAt: number, deadline: number): Promise<SubmissionReceipt['mechanical']> {
        return (await this.consumeReceipt(ticket, dispatchedAt, deadline)).mechanical;
    }
    async consumeReceipt(ticket: CredentialTicket, _dispatchedAt: number, _deadline: number): Promise<ConsumedReceipt> {
        const value = await this.access.take(structuredClone(ticket));
        if (!value || typeof value !== 'object') throw new ConnectorError('receipt-invalid');
        const facts = {mechanical: (value as ConsumedReceipt).mechanical, ...(value as ConsumedReceipt).stage !== undefined ? {stage: (value as ConsumedReceipt).stage} : {}};
        if (!receiptSchema.check(facts)) throw new ConnectorError('receipt-invalid');
        return facts;
    }
}
