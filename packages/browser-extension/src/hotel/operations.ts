import { validHotelRequest, resultMatchesRequest, type HotelAccountRequest, type HotelAccountResult } from './protocol.js';
import { validHotelRecoveryRequest, validMarriottRecoveryOperation, recoveryResultMatchesRequest, type HotelRecoveryScope, type HiltonRecoveryRequest, type IhgRecoveryRequest, type MarriottRecoveryOperation } from './recovery-protocol.js';
import { validHiltonPriceRequest, priceResultMatchesRequest, priceResponseLimit } from './providers/hilton/protocol.js';
import { validIhgPriceRequest, ihgPriceResultMatchesRequest, ihgPriceResponseLimit } from './providers/ihg/protocol.js';
import { validMarriottPublicPriceRequest, marriottPublicPricesMatch, marriottPublicPriceLimit } from './providers/marriott/protocol.js';
import { validMarriottAccountProofRequest, validMarriottAccountProofCommand, validMarriottAccountProofResult, marriottAccountProofLimit, type MarriottAccountProofRequest, type MarriottAccountProofCommand } from './providers/marriott/account-protocol.js';
import type { HotelVersionProbe } from './version-probes.js';

// Pure transport contracts, shared by Node and the extension. Execution and
// lifecycle policies stay in their runtimes. Every accepted operation carries a
// credential-free matching scope, captured before execution can scrub its input.
interface Contract<K extends string, R, S> {
    kind: K;
    valid(value: unknown): value is R;
    scope(request: R): S;
    matches(value: unknown, scope: S): boolean;
    timeout(request: R): number;
    frameLimit: number;
    probe(request: R): HotelVersionProbe | null;
}
function bindMatcher<S>(matches: (value: unknown, scope: S) => boolean, scope: S) {
    return (value: unknown) => matches(value, scope);
}
function operation<K extends string, R, S>(contract: Contract<K, R, S>) {
    return { ...contract, accept(value: unknown) {
        if (!contract.valid(value)) return null;
        const scope = contract.scope(value);
        return { kind: contract.kind, request: value, scope, matches: bindMatcher(contract.matches, scope),
            timeout: contract.timeout(value), frameLimit: contract.frameLimit, probe: contract.probe(value) };
    } };
}
const copy = <T>(value: T): T => structuredClone(value);
const noProbe = () => null;
// The ordinary frame ceiling remains the pre-IHG-aggregate transport boundary.
// `hotelPayloadLimit` is only the WebSocket parser's hard maximum: the host grants
// its larger allowance to a matching, authenticated IHG price-result envelope.
export const hotelFrameLimit = Math.max(priceResponseLimit + 8192, marriottPublicPriceLimit);
export const hotelPayloadLimit = Math.max(hotelFrameLimit, ihgPriceResponseLimit + 4096);
export const hotelOperations = {
    account: operation({ kind: 'account', valid: validHotelRequest, scope: copy,
        matches: (value, scope: HotelAccountRequest) => resultMatchesRequest(value as HotelAccountResult, scope),
        timeout: request => request.action === 'check' ? 45000 : 15 * 60000 + 15000, frameLimit: hotelFrameLimit,
        probe: request => request.source === 'ihg' ? 'ihgAccount' : request.source === 'hilton' ? 'hiltonRecovery' : null }),
    prices: operation({ kind: 'prices', valid: validHiltonPriceRequest, scope: copy, matches: priceResultMatchesRequest,
        timeout: () => 255000, frameLimit: hotelFrameLimit, probe: noProbe }),
    'ihg-prices': operation({ kind: 'ihg-prices', valid: validIhgPriceRequest, scope: copy, matches: ihgPriceResultMatchesRequest,
        timeout: () => 255000, frameLimit: ihgPriceResponseLimit + 4096, probe: () => 'ihgPrices' }),
    'marriott-public-prices': operation({ kind: 'marriott-public-prices', valid: validMarriottPublicPriceRequest, scope: copy, matches: marriottPublicPricesMatch,
        timeout: request => request.roomPoints ? 320000 : request.rates ? 260000 : 195000, frameLimit: marriottPublicPriceLimit, probe: () => 'marriottPublicPrices' }),
    'marriott-account-proof': operation({ kind: 'marriott-account-proof',
        valid: (value: unknown): value is MarriottAccountProofRequest | MarriottAccountProofCommand => validMarriottAccountProofRequest(value) || validMarriottAccountProofCommand(value),
        scope: copy, matches: validMarriottAccountProofResult, timeout: () => 70000, frameLimit: marriottAccountProofLimit + 4096, probe: () => 'marriottAccountProof' }),
    recovery: operation({ kind: 'recovery',
        valid: (value: unknown): value is HiltonRecoveryRequest | IhgRecoveryRequest | MarriottRecoveryOperation => validHotelRecoveryRequest(value) || validMarriottRecoveryOperation(value),
        scope: (request): HotelRecoveryScope => request.source === 'marriott' ? { source: request.source, profile: request.profile, salt: request.salt }
            : { source: request.source, profile: request.profile, expected: { ...request.expected } },
        matches: recoveryResultMatchesRequest, timeout: request => request.automaticTimeoutMs, frameLimit: hotelFrameLimit,
        probe: request => request.source === 'ihg' ? 'ihgAccount' : request.source === 'hilton' ? 'hiltonRecovery' : null }),
} as const;
export type HotelOperationKind = keyof typeof hotelOperations;
export type AcceptedHotelOperation = NonNullable<ReturnType<(typeof hotelOperations)[HotelOperationKind]['accept']>>;
export type HotelOperationRequest = AcceptedHotelOperation['request'];
export type AcceptedHotelCommand = Exclude<AcceptedHotelOperation, { kind: 'marriott-account-proof' }> |
    (Omit<Extract<AcceptedHotelOperation, { kind: 'marriott-account-proof' }>, 'request'> & { request: MarriottAccountProofCommand });
export function acceptHotelCommand(value: unknown): AcceptedHotelCommand | null {
    for (const contract of Object.values(hotelOperations)) {
        const accepted = contract.accept(value);
        if (accepted) {
            // Public proof requests acquire a budget in the host; the wire only
            // accepts commands. This distinction must survive shared dispatch.
            if (accepted.kind === 'marriott-account-proof') return validMarriottAccountProofCommand(value) ? { ...accepted, request: value } : null;
            return accepted;
        }
    }
    return null;
}
