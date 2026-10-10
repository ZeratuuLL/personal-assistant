import { distanceScanPolicies, type DistanceScanPolicy } from '../../browser-extension/src/hotel/distance-scan.js';
import type { PaymentKind } from './types.js';
import type { HotelOffer } from './types.js';
import { presentMarriottOfferEvidence,validMarriottOfferEvidence } from './providers/marriott/offer-evidence.js';

export interface OfferEvidencePresentation {hotelLocalDeadline:boolean;pointsSuffix?:string;lines:string[]}
export interface OfferEvidenceHook {valid(offer:HotelOffer):boolean;present(offer:HotelOffer):OfferEvidencePresentation}
const noProviderEvidence:OfferEvidenceHook={valid:offer=>offer.providerEvidence===undefined,present:()=>({hotelLocalDeadline:false,lines:[]})};

export interface HotelCapabilities {
    payments: readonly PaymentKind[];
    currency: 'USD' | 'requested';
    distance: 'provider-straight-line-from-resolved-destination';
}

interface HotelProviderDefinitionShape {
    name: string;
    label: string;
    loyaltyProgram: string;
    accountLoginUrl: string;
    capabilities: HotelCapabilities;
    distanceScan: DistanceScanPolicy;
    offerEvidence: OfferEvidenceHook;
}

const defineProvider = <const Definition extends HotelProviderDefinitionShape>(definition: Definition): Definition => definition;

/** Stable, provider-neutral facts used by the harness. Provider execution,
 * authentication, recovery and page interpretation remain in provider adapters. */
export const hotelProviderDefinitions = {
    ihg: defineProvider({
        name: 'IHG Hotels & Resorts',
        label: 'IHG',
        loyaltyProgram: 'IHG One Rewards',
        accountLoginUrl: 'https://www.ihg.com/rewardsclub/us/en/sign-in',
        capabilities: { payments: ['cash', 'points', 'cash_points'], currency: 'USD', distance: 'provider-straight-line-from-resolved-destination' },
        distanceScan: distanceScanPolicies.ihg,
        offerEvidence:noProviderEvidence,
    }),
    hilton: defineProvider({
        name: 'Hilton',
        label: 'Hilton',
        loyaltyProgram: 'Hilton Honors',
        accountLoginUrl: 'https://www.hilton.com/en/hilton-honors/login/',
        capabilities: { payments: ['cash', 'points', 'cash_points'], currency: 'requested', distance: 'provider-straight-line-from-resolved-destination' },
        distanceScan: distanceScanPolicies.hilton,
        offerEvidence:noProviderEvidence,
    }),
    marriott: defineProvider({
        name: 'Marriott',
        label: 'Marriott',
        loyaltyProgram: 'Marriott Bonvoy',
        accountLoginUrl: 'https://www.marriott.com/sign-in.mi',
        capabilities: { payments: ['cash', 'points'], currency: 'USD', distance: 'provider-straight-line-from-resolved-destination' },
        distanceScan: distanceScanPolicies.marriott,
        offerEvidence:{valid:validMarriottOfferEvidence,present:presentMarriottOfferEvidence},
    }),
} as const;

export type HotelSource = keyof typeof hotelProviderDefinitions;
export type HotelProviderDefinition = (typeof hotelProviderDefinitions)[HotelSource];

export function mapHotelProviderDefinitions<Value>(
    map: (definition: HotelProviderDefinition, source: HotelSource) => Value,
): Record<HotelSource, Value> {
    return Object.fromEntries((Object.keys(hotelProviderDefinitions) as HotelSource[])
        .map(source => [source, map(hotelProviderDefinitions[source], source)])) as Record<HotelSource, Value>;
}
