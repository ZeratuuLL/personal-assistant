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
    currency: 'USD' | 'requested';
}
export function isHotelSource(value: unknown): value is HotelSource {
    return typeof value === 'string' && Object.hasOwn(hotelSourceCatalog, value);
}
export function validateHotelProfile(source: string | undefined, profile: string | undefined): asserts profile is string {
    if (!isHotelSource(source) || !profile || !/^[a-z0-9_-]{1,32}$/.test(profile))
        throw new HotelError('INVALID_INPUT');
}
export const hotelCapabilities: Record<HotelSource, HotelCapabilities> = {
    ihg: { payments: ['cash', 'points', 'cash_points'], currency: 'USD' },
    hilton: { payments: ['cash', 'points', 'cash_points'], currency: 'requested' },
    marriott: { payments: ['cash', 'points'], currency: 'USD' },
};
