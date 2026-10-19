import { ihgMaxDistanceKm, ihgOffersPagePhases, validIhgPriceQuery, type IhgPriceQuery, ihgRewardsRequested, validIhgPricedHotel, validIhgRewardSummary, type IhgPriceRequest, type IhgPricedHotel, type IhgRewardSummary } from './protocol.js';
export interface IhgPropertyProjection {
    code: string;
    name: string;
    address: string;
    brand: string;
    availability: string;
    distanceKm: number;
    rating: null;
    roomLink: string;
}
const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
export type IhgCatalogPageStatus = 'ready' | 'destination-ambiguous' | 'unavailable' | 'access-denied' | 'rate-limited' | 'network-error' | 'site-changed' | 'query-unverified';
export type IhgOffersPageStatus = 'ready' | 'unavailable' | 'access-denied' | 'rate-limited' | 'network-error' | 'site-changed' | 'query-unverified';
export type IhgOffersPagePhase = typeof ihgOffersPagePhases[number];
// Each projection gate reports one status: a currency defect is unverified, a definitions defect is a site change.
const ihgProjectionGateStatus = (phase: unknown): string | null => phase === 'offers-projection-currency-absent' || phase === 'offers-projection-currency-unsupported' ? 'query-unverified' : typeof phase === 'string' && phase.startsWith('offers-projection-') ? 'site-changed' : null;
// v19 `rewardSummary` repeats the hotel's reward summary when ready, and may
// explain an `unavailable` reward request; otherwise it is null.
export interface IhgOffersPageResult {
    status: IhgOffersPageStatus;
    phase: IhgOffersPagePhase;
    hotel: IhgPricedHotel | null;
    rewardSummary: IhgRewardSummary | null;
}
// A single page projection keeps the established 192 KiB cash and 96 KiB reward
// parts plus fixed metadata. The aggregate result has a separate harness-local budget.
const ihgOffersPageLimit = 320 * 1024;
export function validIhgOffersPageResult(value: unknown, query: IhgPriceQuery, resolvedDestination: string, property: IhgPropertyProjection): value is IhgOffersPageResult {
    if (!validIhgPriceQuery(query) || !object(property) || typeof property.code !== 'string' || !/^[A-Z0-9]{5}$/.test(property.code) || typeof property.roomLink !== 'string' || property.roomLink.length > 4096 || !object(value) || Object.keys(value).sort().join(',') !== 'hotel,phase,rewardSummary,status' || !['ready', 'unavailable', 'access-denied', 'rate-limited', 'network-error', 'site-changed', 'query-unverified'].includes(String(value.status)) || !(ihgOffersPagePhases as readonly string[]).includes(String(value.phase)) || (ihgProjectionGateStatus(value.phase) ?? value.status) !== value.status)
        return false;
    if (value.status !== 'ready')
        return value.hotel === null && (value.rewardSummary === null || value.status === 'unavailable' && ihgRewardsRequested(query) && validIhgRewardSummary(value.rewardSummary) && ['absent', 'uncorrelated', 'budget', 'error'].includes(value.rewardSummary.status));
    const hotel = value.hotel, proof = { salt: '0'.repeat(64), identityDigest: '0'.repeat(64) }, request: IhgPriceRequest = { source: 'ihg', profile: 'validation', action: 'search-prices-v2', expected: proof, query, maxDistanceKm: ihgMaxDistanceKm, name: null, brand: null };
    if (!validIhgPricedHotel(hotel, request) || hotel.code !== property.code || hotel.name !== property.name || hotel.address !== property.address || hotel.brand !== property.brand || hotel.availability !== property.availability || hotel.distanceKm !== property.distanceKm || hotel.rating !== null || hotel.roomLink !== property.roomLink || JSON.stringify(value.rewardSummary) !== JSON.stringify(hotel.rewards.summary))
        return false;
    return new TextEncoder().encode(JSON.stringify(value)).byteLength <= ihgOffersPageLimit;
}
