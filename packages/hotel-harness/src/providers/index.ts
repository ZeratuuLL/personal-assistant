import type { HotelSource } from '../sources.js';
import { hiltonLayers } from './hilton/layers.js';
import { ihgLayers } from './ihg/layers.js';
import { marriottLayers } from './marriott/layers.js';
import type { HotelProvider } from './provider.js';

const providers: Record<HotelSource, HotelProvider> = {
    ihg: {layers: ihgLayers},
    hilton: {layers: hiltonLayers},
    marriott: {layers: marriottLayers},
};
export function hotelProvider(source: HotelSource): HotelProvider { return providers[source]; }
