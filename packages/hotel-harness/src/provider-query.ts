import {HotelError} from './errors.js';
import type {HotelQuery} from './types.js';

// Provider-shape checks are kept dependency-light so native response parsers can
// remain independent of sessions, browsers, provider registries and filesystem IO.
export function assertProviderQuerySupported(query:HotelQuery):void{
  if(query.occupancy.length!==1||query.occupancy.some(room=>room.adults<1||room.adults>3||room.childAges.length))throw new HotelError('OCCUPANCY_UNSUPPORTED');
  if(!['ihg','hilton'].includes(query.source)&&!query.payments.some(payment=>payment==='cash'||payment==='points'))throw new HotelError('PAYMENT_UNSUPPORTED','mixed-payment-unimplemented');
  if(query.source==='ihg'){
    if(query.occupancy.length!==1||query.occupancy[0]!.childAges.length||query.occupancy[0]!.adults>3)throw new HotelError('OCCUPANCY_UNSUPPORTED','ihg-one-room-only');
    if(query.currency!=='USD')throw new HotelError('CURRENCY_UNSUPPORTED','ihg-currency-selection-unverified');
  }
  if(query.source==='hilton'&&query.occupancy.some(room=>room.childAges.length))throw new HotelError('OCCUPANCY_UNSUPPORTED','hilton-child-pricing-unverified');
}
