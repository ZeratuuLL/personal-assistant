import { HotelError } from '../../errors.js';
import type { HotelQuery } from '../../types.js';
import type { HotelProviderAdapter } from '../provider.js';
import { hiltonAccount } from './account.js';
import { hiltonLayers } from './layers.js';

function assertHiltonQuerySupported(query: HotelQuery): void {
 if(query.source!=='hilton')throw new HotelError('INVALID_SEARCH');
 if(query.occupancy.length!==1||query.occupancy.some(room=>room.adults<1||room.adults>3||room.childAges.length))throw new HotelError('OCCUPANCY_UNSUPPORTED');
}
/** Hilton runs only the layered commands; the one-shot `search`/`compare` path is retired. */
const retired = (): never => { throw new HotelError('LAYER_UNAVAILABLE'); };
export const hiltonProviderAdapter:HotelProviderAdapter={
 assertQuerySupported:assertHiltonQuerySupported,
 search:async()=>retired(),
 validateEvidence:retired,
 account:hiltonAccount,
 layers:hiltonLayers,
};
