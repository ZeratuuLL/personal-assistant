import { HotelError } from '../../errors.js';
import type { HotelQuery } from '../../types.js';
import type { HotelProviderAdapter } from '../provider.js';
import { ihgAccount } from './account.js';
import { ihgLayers } from './layers.js';

function assertIhgQuerySupported(query: HotelQuery): void {
 if(query.source!=='ihg')throw new HotelError('INVALID_INPUT');
 if(query.occupancy.length!==1||query.occupancy.some(room=>room.adults<1||room.adults>3||room.childAges.length))throw new HotelError('OCCUPANCY_UNSUPPORTED');
 if(query.currency!=='USD')throw new HotelError('CURRENCY_UNSUPPORTED');
}
/** IHG runs only the layered commands; the one-shot `search`/`compare` path is retired. */
const retired = (): never => { throw new HotelError('LAYER_UNAVAILABLE'); };
export const ihgProviderAdapter:HotelProviderAdapter={
 assertQuerySupported:assertIhgQuerySupported,
 search:async()=>retired(),
 validateEvidence:retired,
 account:ihgAccount,
 layers:ihgLayers,
};
