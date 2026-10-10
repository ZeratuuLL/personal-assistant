import { HotelError } from './errors.js';
import type { PaymentKind } from './types.js';
import { distanceScanPolicies } from '../../browser-extension/src/hotel/distance-scan.js';
// Independent of adapters and browser/session code: safe for the sealed worker.
export const hotelSourceCatalog = {
    ihg: { name: 'IHG Hotels & Resorts', label: 'IHG' },
    hilton: { name: 'Hilton', label: 'Hilton' },
    marriott: { name: 'Marriott', label: 'Marriott' },
} as const;
export type HotelSource = keyof typeof hotelSourceCatalog;
export function isHotelSource(value: unknown): value is HotelSource {
    return typeof value === 'string' && Object.hasOwn(hotelSourceCatalog, value);
}
export const loyaltyPrograms = { ihg: 'IHG One Rewards', hilton: 'Hilton Honors', marriott: 'Marriott Bonvoy' } as const;
export function validateHotelProfile(source: string | undefined, profile: string | undefined): asserts profile is string {
    if (!isHotelSource(source) || !profile || !/^[a-z0-9_-]{1,32}$/.test(profile))
        throw new HotelError('INVALID_INPUT');
}
export interface HotelCapabilities {
    payments: readonly PaymentKind[];
    currency: 'USD' | 'requested';
    distance?: 'provider-straight-line-from-resolved-destination';
}
export const hotelCapabilities: Record<HotelSource, HotelCapabilities> = {
    ihg: { payments: ['cash', 'points', 'cash_points'], currency: 'USD', distance: 'provider-straight-line-from-resolved-destination' },
    hilton: { payments: ['cash', 'points', 'cash_points'], currency: 'requested', distance: 'provider-straight-line-from-resolved-destination' },
    marriott: { payments: ['cash', 'points'], currency: 'USD', distance: 'provider-straight-line-from-resolved-destination' }
};
export { distanceScanPolicies };
