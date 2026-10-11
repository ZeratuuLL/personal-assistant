import { HotelError } from './errors.js';
import { hotelProviderDefinitions, mapHotelProviderDefinitions, type HotelCapabilities, type HotelSource } from './provider-definitions.js';
// Independent of adapters and browser/session code: safe for the sealed worker.
export const hotelSourceCatalog = mapHotelProviderDefinitions(({ name, label }) => ({ name, label }));
export type { HotelCapabilities, HotelSource } from './provider-definitions.js';
export function isHotelSource(value: unknown): value is HotelSource {
    return typeof value === 'string' && Object.hasOwn(hotelProviderDefinitions, value);
}
export const loyaltyPrograms = mapHotelProviderDefinitions(({ loyaltyProgram }) => loyaltyProgram);
export function validateHotelProfile(source: string | undefined, profile: string | undefined): asserts profile is string {
    if (!isHotelSource(source) || !profile || !/^[a-z0-9_-]{1,32}$/.test(profile))
        throw new HotelError('INVALID_INPUT');
}
export const hotelCapabilities: Record<HotelSource, HotelCapabilities> = mapHotelProviderDefinitions(({ capabilities }) => capabilities);
export const distanceScanPolicies = mapHotelProviderDefinitions(({ distanceScan }) => distanceScan);
export const offerEvidenceHooks = mapHotelProviderDefinitions(({offerEvidence})=>offerEvidence);
