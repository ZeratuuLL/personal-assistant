import { exactKeys } from '../protocol.js';
import { ihgAccountVersion } from './protocol.js';
import { ihgPriceVersion } from './providers/ihg/protocol.js';
import { hiltonRecoveryVersion } from './recovery-protocol.js';
import { marriottAccountProofVersion } from './providers/marriott/account-protocol.js';
import { marriottPublicPriceVersion } from './providers/marriott/protocol.js';
// Closed capability operations. Installation has a different ack + result protocol
// and deliberately stays outside this table. None of these probes authorize tabs.
export const hotelVersionProbes = {
    ihgAccount: {
        type: 'hotel-ihg-account-version', version: ihgAccountVersion,
        disconnect: 'preserve', sendFailure: 'update-required', liveness: false, stage: null,
    },
    ihgPrices: {
        type: 'hotel-ihg-price-version', version: ihgPriceVersion,
        disconnect: 'preserve', sendFailure: 'connection-required', liveness: true, stage: 'ihg-price-probe',
    },
    hiltonRecovery: {
        type: 'hotel-hilton-recovery-version', version: hiltonRecoveryVersion,
        disconnect: 'update-required', sendFailure: 'update-required', liveness: false, stage: null,
    },
    marriottAccountProof: {
        type: 'hotel-marriott-account-proof-version', version: marriottAccountProofVersion,
        disconnect: 'update-required', sendFailure: 'update-required', liveness: false, stage: null,
    },
    marriottPublicPrices: {
        type: 'hotel-marriott-public-price-version', version: marriottPublicPriceVersion,
        disconnect: 'update-required', sendFailure: 'update-required', liveness: false, stage: null,
    },
} as const;
export type HotelVersionProbe = keyof typeof hotelVersionProbes;
export function hotelVersionProbeReply(message: unknown): {
    type: string;
    id: string;
    version: number;
} | null {
    if (!exactKeys(message, ['type', 'id']) || typeof message.id !== 'string' || !/^[a-f0-9]{32}$/.test(message.id))
        return null;
    const operation = Object.values(hotelVersionProbes).find(probe => probe.type === message.type);
    return operation ? { type: operation.type, id: message.id, version: operation.version } : null;
}
export function hotelVersionReplyMatches(message: unknown, operation: HotelVersionProbe, id: string): boolean {
    const probe = hotelVersionProbes[operation];
    return exactKeys(message, ['type', 'id', 'version']) && message.type === probe.type && message.id === id && message.version === probe.version;
}
