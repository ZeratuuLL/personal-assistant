import {HotelError} from '../errors.js';
import {isHotelSource, type HotelSource} from '../sources.js';
import type {HotelAdapter} from './provider.js';
import {ihgAdapter} from './ihg.js';
import {marriottAdapter} from './marriott.js';
import {hiltonAdapter} from './hilton.js';

// Add an adapter only once its implementation exists. Catalog membership also
// permits profile creation and credential enrollment for a pending provider.
const providers: Partial<Record<HotelSource, HotelAdapter>> = {ihg: ihgAdapter,hilton:hiltonAdapter,marriott:marriottAdapter};
export function hotelProvider(source: string): HotelAdapter {
  if (!isHotelSource(source)) throw new HotelError('INVALID_INPUT');
  const provider = providers[source];
  if (!provider) throw new HotelError('PROVIDER_UNAVAILABLE');
  return provider;
}
export function hotelProviderAvailable(source: HotelSource): boolean {return !!providers[source];}
