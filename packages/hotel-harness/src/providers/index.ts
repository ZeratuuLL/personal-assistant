import { hotelProviderDefinitions, mapHotelProviderDefinitions, type HotelSource } from '../provider-definitions.js';
import { hiltonProviderAdapter } from './hilton/adapter.js';
import { ihgProviderAdapter } from './ihg/adapter.js';
import { marriottProviderAdapter } from './marriott/search.js';
import type { HotelProvider } from './provider.js';
const adapters = { ihg: ihgProviderAdapter, hilton: hiltonProviderAdapter, marriott: marriottProviderAdapter };
const providers: Record<HotelSource, HotelProvider> = mapHotelProviderDefinitions((definition, source) => ({
    source,
    label: definition.label,
    capabilities: definition.capabilities,
    ...adapters[source],
}));

export { hotelProviderDefinitions };
export function hotelProvider(source: HotelSource): HotelProvider { return providers[source]; }
