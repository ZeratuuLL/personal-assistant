import { HotelError } from './errors.js';
import type { PaymentKind } from './types.js';

// Static source facts are owned here, without loading the provider registry.
export const hotelSourceCatalog = {
    ihg: { name: 'IHG Hotels & Resorts', label: 'IHG' },
    hilton: { name: 'Hilton', label: 'Hilton' },
    marriott: { name: 'Marriott', label: 'Marriott' },
} as const;
export type HotelSource = keyof typeof hotelSourceCatalog;
export interface HotelCapabilities {
    payments: readonly PaymentKind[];
}
export function isHotelSource(value: unknown): value is HotelSource {
    return typeof value === 'string' && Object.hasOwn(hotelSourceCatalog, value);
}
/** A profile name: 1-32 characters, segments of a-z, 0-9, _ or - joined by single dots (never leading, trailing or doubled). */
export const hotelProfilePattern = /^(?=.{1,32}$)[a-z0-9_-]+(?:\.[a-z0-9_-]+)*$/;
export function validateHotelProfile(source: string | undefined, profile: string | undefined): asserts profile is string {
    if (!isHotelSource(source) || !profile || !hotelProfilePattern.test(profile))
        throw new HotelError('INVALID_INPUT');
}
export const hotelCapabilities: Record<HotelSource, HotelCapabilities> = {
    ihg: { payments: ['cash', 'points', 'cash_points'] },
    hilton: { payments: ['cash', 'points', 'cash_points'] },
    marriott: { payments: ['cash', 'points'] },
};
