export interface HiltonCatalogHotel {
    code: string;
    name: string;
    brand: string;
    address: string;
    open: boolean | null;
    reservationEnabled: boolean | null;
    distanceKm: number | null;
}
export type HiltonCatalogProgress = 'fetch-sent' | 'response-received';
// Diagnostics only: why the price flow's catalog loop did not confirm the search
// document (its re-pin, or a non-flow rejection of an injection). The older
// combined `document-continuity` stays valid for earlier results.
export const hiltonCatalogContinuityReasons = ['continuity-navigation-pending', 'continuity-blank', 'continuity-route-changed', 'continuity-injection-rejected', 'continuity-document-changed', 'continuity-document-loading', 'continuity-late-pending', 'continuity-late-route'] as const;
export const hiltonCatalogFailureReasons = ['input-contract', 'operation-contract', 'environment-unavailable', 'environment-contract', 'identity-invalid', 'identity-missing', 'request-failed', 'http-response', 'response-contract', 'continuity-changed', 'destination-mismatch', 'catalog-contract', 'state-contract', 'driver-contract', 'document-continuity', ...hiltonCatalogContinuityReasons] as const;
export type HiltonCatalogFailureReason = typeof hiltonCatalogFailureReasons[number];
// Fixed class of where the search tab was after a continuity failure, from one
// bounded read-only look. Never a URL; evidence only, never a cause or a status.
export const hiltonCatalogLandings = ['same-route-same-document', 'same-route-new-document', 'same-route-document-unknown', 'search-other-query', 'hilton-sign-in', 'hilton-other', 'other-origin', 'pending', 'unavailable'] as const;
export type HiltonCatalogLanding = typeof hiltonCatalogLandings[number];
export interface HiltonCatalog {
    status: 'ok' | 'pending' | 'signed-out' | 'access-denied' | 'rate-limited' | 'site-changed' | 'network-error' | 'destination-unverified';
    resolvedDestination: string | null;
    hotels: HiltonCatalogHotel[];
    truncated: boolean;
    bounded: true;
    progress?: HiltonCatalogProgress;
    failure?: HiltonCatalogFailureReason;
}
