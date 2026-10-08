import type { HotelSource } from '../sources.js';
import { hiltonProvider } from './hilton/search.js';
import { ihgProvider } from './ihg/search.js';
import { marriottProvider } from './marriott/search.js';
import type { HotelProvider } from './provider.js';
const providers: Record<HotelSource, HotelProvider> = { ihg: ihgProvider, hilton: hiltonProvider, marriott: marriottProvider };
export function hotelProvider(source: HotelSource): HotelProvider { return providers[source]; }
