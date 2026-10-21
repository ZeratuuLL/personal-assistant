import {errorCodes} from '../../../../browser-extension/src/hotel/connector/contract.js';
import {hiltonNativePriceReasons, hiltonNativeRoomReasons, hiltonNativeShopReasons} from '../../../../browser-extension/src/hotel/providers/hilton/protocol.js';

// The 1.0 one-shot Hilton search is retired (layered search, plan step 4.5). Only its closed step
// grammar remains, for the shared diagnostics that still print it (`comparison.ts`, step 5).
const statuses = ['session-required', 'account-changed', 'access-denied', 'rate-limited', 'challenge', 'site-changed', 'query-unverified', 'oversized', 'config-unsupported', 'invalid-input'];
const any = (values: readonly string[]) => '(?:' + values.join('|') + ')';
/** The closed grammar of a booking or pricing step: enums and counts only. */
export const hiltonPricingStep = new RegExp('^hilton-(?:booking|pricing)' +
    `(?:-${any(statuses)}-${any(['validation', 'configuration', 'session', 'shop-availability', 'room-rates', 'payment-totals', 'mixed-totals', 'completed'])}(?:-${any([...hiltonNativePriceReasons, ...hiltonNativeShopReasons, ...hiltonNativeRoomReasons])})?)?` +
    `(?:-hotel-\\d{1,3})?(?:-retry-[1-9])?(?:-reads-\\d{1,4})?(?:-at-(?:fetch-(?:availability|rooms|payment)|state|rooms-configuration)-code-${any(errorCodes)}(?:-(?:first|after)-fetch(?:-metadata-(?:ok|unusable))?)?|-at-result|-at-document-(?:absent|different))?` +
    '(?:-after-(?:loading|interactive|complete|unavailable)-(?:route|no-route))?$');
