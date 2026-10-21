import type { HotelSource } from '../sources.js';
import { hiltonAccount } from './hilton/account.js';
import { hiltonLayers } from './hilton/layers.js';
import { ihgAccount } from './ihg/account.js';
import { ihgLayers } from './ihg/layers.js';
import { marriottAccount } from './marriott/account.js';
import { marriottLayers } from './marriott/layers.js';
import type { HotelProvider } from './provider.js';

const providers: Record<HotelSource, HotelProvider> = {
    ihg: {account: ihgAccount, layers: ihgLayers},
    hilton: {account: hiltonAccount, layers: hiltonLayers},
    marriott: {account: marriottAccount, layers: marriottLayers},
};
export function hotelProvider(source: HotelSource): HotelProvider { return providers[source]; }
