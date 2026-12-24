import type { HotelSource } from '../sources.js';
import { expediaLayers, expediaRefusal } from './expedia/layers.js';
import { hiltonPrimitiveLayers } from './hilton/primitive-layers.js';
import { ihgPrimitiveLayers } from './ihg/primitive/layers.js';
import { runIhgPrimitive } from './ihg/primitive/runner.js';
import { marriottLayers } from './marriott/layers.js';
import type { HotelProvider } from './provider.js';

// Each chain runs on browser-primitives v1 (the joint installation).
const providers: Record<HotelSource, HotelProvider> = {
    ihg: {layers: ihgPrimitiveLayers(runIhgPrimitive)},
    hilton: {layers: hiltonPrimitiveLayers},
    marriott: {layers: marriottLayers},
    expedia: {layers: expediaLayers, refuses: expediaRefusal},
};
export function hotelProvider(source: HotelSource): HotelProvider { return providers[source]; }
