/** The Hotels 1.0 sealed route's ack and receipt shapes. Only this legacy worker route still uses
 * them, against the incumbent extension; the extension's own crypto keeps the shared ticket, seal,
 * sign and pin code. */
import * as s from '../../../browser-extension/src/hotel/connector/schema.js';
import {ownerSchema, submissionStages} from '../../../browser-extension/src/hotel/connector/core-contract.js';
import {ticketSchema} from '../../../browser-extension/src/hotel/connector/credentials/crypto.js';
import {hotelConnectorSources} from '../../../browser-extension/src/primitives/source-origins.js';

const signature = s.text(128, 128, /^[a-f0-9]{128}$/);
const mechanical = s.enumeration(['submitted', 'not-submitted', 'unknown']);
/** The extension's signed answer to one 1.0 envelope. */
export const ackSchema = s.object({type: s.literal('credential-ack'), ticket: ticketSchema, receiptId: s.id,
    completedAt: s.timestamp, mechanical, stage: s.optional(s.enumeration(submissionStages)), signature});
export type CredentialAck = s.Infer<typeof ackSchema>;
/** The worker's signed receipt of a 1.0 submission. */
export const receiptSchema = s.object({version: s.literal(1), receiptId: s.id, owner: ownerSchema, provider: s.enumeration(hotelConnectorSources),
    actionId: s.id, ticketId: s.id, workerKeyId: s.digest, connectorKeyId: s.digest, completedAt: s.timestamp,
    mechanical, stage: s.optional(s.enumeration(submissionStages)), workerStatus: s.literal('failed'), signature});
