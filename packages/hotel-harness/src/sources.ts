import { HotelError } from './errors.js';
import type { LayerCommand } from './layers/request.js';
import type { PaymentKind } from './types.js';

// Static source facts are owned here, without loading the provider registry.
export const hotelSourceCatalog = {
    ihg: { name: 'IHG Hotels & Resorts', label: 'IHG' },
    hilton: { name: 'Hilton', label: 'Hilton' },
    marriott: { name: 'Marriott', label: 'Marriott' },
    expedia: { name: 'Expedia', label: 'Expedia' },
} as const;
export type HotelSource = keyof typeof hotelSourceCatalog;
/** The hotel chains: the sources read in Chrome through the Hotels connector (`access: 'chrome'`). */
export type ChainSource = Exclude<HotelSource, 'expedia'>;
export interface HotelCapabilities {
    payments: readonly PaymentKind[];
    /** The commands the source answers. Any other is refused for that source alone, before anything is
     * read; the command's other sources continue. */
    views: readonly LayerCommand[];
    /** Whether its results are saved in the local 60-minute cache (`layers/cache.ts`). */
    cache: boolean;
    /** `chrome`: the user's Chrome through the Hotels extension, with the profile's saved password.
     * `api`: the source's own service, with the access the shared Expedia component saves. Chrome and
     * the connector are not involved, the profile is only read, and there is no `hotel auth` or
     * `profile add` for it. */
    access: 'chrome' | 'api';
}
export function isHotelSource(value: unknown): value is HotelSource {
    return typeof value === 'string' && Object.hasOwn(hotelSourceCatalog, value);
}
/** A profile name: 1-32 characters, segments of a-z, 0-9, _ or - joined by single dots (never leading, trailing or doubled). */
export const hotelProfilePattern = /^(?=.{1,32}$)[a-z0-9_-]+(?:\.[a-z0-9_-]+)*$/;
export function isChainSource(source: HotelSource): source is ChainSource {
    return hotelCapabilities[source].access === 'chrome';
}
/** A profile name: 1-32 characters, segments of a-z, 0-9, _ or - joined by single dots (never leading, trailing or doubled). */
export const hotelProfilePattern = /^(?=.{1,32}$)[a-z0-9_-]+(?:\.[a-z0-9_-]+)*$/;
export function validateHotelProfile(source: string | undefined, profile: string | undefined): asserts profile is string {
    if (!isHotelSource(source) || !profile || !hotelProfilePattern.test(profile))
        throw new HotelError('INVALID_INPUT');
}
const everyView = ['search', 'open', 'rooms', 'points'] as const;
/** Each chain is reached through Chrome and Expedia through its service: `ChainSource` and `access` cannot disagree. */
export const hotelCapabilities: { [S in HotelSource]: HotelCapabilities & { access: S extends ChainSource ? 'chrome' : 'api' } } = {
    ihg: { payments: ['cash', 'points', 'cash_points'], views: everyView, cache: true, access: 'chrome' },
    hilton: { payments: ['cash', 'points', 'cash_points'], views: everyView, cache: true, access: 'chrome' },
    marriott: { payments: ['cash', 'points'], views: everyView, cache: true, access: 'chrome' },
    expedia: { payments: ['cash'], views: ['search'], cache: false, access: 'api' },
};
