import { HotelError } from '../../errors.js';
import { validateQuery } from '../../request.js';
import type { HotelQuery } from '../../types.js';
import type { HotelProviderAdapter } from '../provider.js';
import { marriottAccount } from './account.js';
import { marriottLayers } from './layers.js';

export function assertMarriottPublicQuery(query: HotelQuery): void {
    validateQuery(query);
    if (query.source !== 'marriott')
        throw new HotelError('INVALID_INPUT');
    if (query.occupancy.length !== 1 || query.occupancy[0]!.adults < 1 || query.occupancy[0]!.adults > 3 || query.occupancy[0]!.childAges.length)
        throw new HotelError('OCCUPANCY_UNSUPPORTED');
    if (query.currency !== 'USD')
        throw new HotelError('CURRENCY_UNSUPPORTED');
    if (!query.payments.length || query.payments.some(payment => payment !== 'cash' && payment !== 'points'))
        throw new HotelError('PAYMENT_UNSUPPORTED');
}

/** Marriott runs only the layered commands; the one-shot `search`/`compare` path is retired. */
const retired = (): never => { throw new HotelError('LAYER_UNAVAILABLE'); };
export const marriottProviderAdapter: HotelProviderAdapter = {
    assertQuerySupported: assertMarriottPublicQuery,
    search: async () => retired(),
    validateEvidence: retired,
    account: marriottAccount,
    layers: marriottLayers,
};
