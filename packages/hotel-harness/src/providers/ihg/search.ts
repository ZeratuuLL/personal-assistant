import { ihgMaxDistanceKm } from '../../../../browser-extension/src/hotel/providers/ihg/protocol.js';
import { HotelError } from '../../errors.js';
import { validateCriteria,validateQuery } from '../../request.js';
import type { HotelQuery,SearchCriteria } from '../../types.js';

export function validateIhgOrdinarySearch(query:HotelQuery,criteria:SearchCriteria={}):void {
 validateQuery(query);validateCriteria(criteria);assertIhgQuerySupported(query);
 if(query.source!=='ihg'||query.destination.replace(/\s+/g,' ').trim()!==query.destination)throw new HotelError('INVALID_SEARCH','ihg-query');
 if(criteria.maxDistanceKm!==undefined&&criteria.maxDistanceKm>ihgMaxDistanceKm)throw new HotelError('INVALID_SEARCH','max-distance');
}

export function assertIhgQuerySupported(query:HotelQuery):void {
 if(query.source!=='ihg')throw new HotelError('INVALID_INPUT');
 if(query.occupancy.length!==1||query.occupancy.some(room=>room.adults<1||room.adults>3||room.childAges.length))throw new HotelError('OCCUPANCY_UNSUPPORTED');
 if(query.currency!=='USD')throw new HotelError('CURRENCY_UNSUPPORTED','ihg-currency-selection-unverified');
}
