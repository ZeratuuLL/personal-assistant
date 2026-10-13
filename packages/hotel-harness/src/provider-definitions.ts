import { distanceScanPolicies, type DistanceScanPolicy } from './distance-core.js';
import { hotelCapabilities, hotelSourceCatalog, loyaltyPrograms, type HotelCapabilities, type HotelSource } from './sources.js';
export type { HotelCapabilities, HotelSource } from './sources.js';
import type { HotelOffer } from './types.js';
import { presentMarriottOfferEvidence,validMarriottOfferEvidence } from './providers/marriott/offer-evidence.js';

export interface OfferEvidencePresentation {hotelLocalDeadline:boolean;pointsSuffix?:string;lines:string[]}
export interface OfferEvidenceHook {valid(offer:HotelOffer):boolean;present(offer:HotelOffer):OfferEvidencePresentation}
const noProviderEvidence:OfferEvidenceHook={valid:offer=>offer.providerEvidence===undefined,present:()=>({hotelLocalDeadline:false,lines:[]})};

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

/** Provider-aware composition of common source facts and evidence hooks. */
export const hotelProviderDefinitions = {
    ihg: defineProvider({
        ...hotelSourceCatalog.ihg,
        loyaltyProgram: loyaltyPrograms.ihg,
        accountLoginUrl: 'https://www.ihg.com/rewardsclub/us/en/sign-in',
        capabilities: hotelCapabilities.ihg,
        distanceScan: distanceScanPolicies.ihg,
        offerEvidence:noProviderEvidence,
    }),
    hilton: defineProvider({
        ...hotelSourceCatalog.hilton,
        loyaltyProgram: loyaltyPrograms.hilton,
        accountLoginUrl: 'https://www.hilton.com/en/hilton-honors/login/',
        capabilities: hotelCapabilities.hilton,
        distanceScan: distanceScanPolicies.hilton,
        offerEvidence:noProviderEvidence,
    }),
    marriott: defineProvider({
        ...hotelSourceCatalog.marriott,
        loyaltyProgram: loyaltyPrograms.marriott,
        accountLoginUrl: 'https://www.marriott.com/sign-in.mi',
        capabilities: hotelCapabilities.marriott,
        distanceScan: distanceScanPolicies.marriott,
        offerEvidence:{valid:validMarriottOfferEvidence,present:presentMarriottOfferEvidence},
    }),
} as const;

export type HotelProviderDefinition = (typeof hotelProviderDefinitions)[HotelSource];

export function mapHotelProviderDefinitions<Value>(
    map: (definition: HotelProviderDefinition, source: HotelSource) => Value,
): Record<HotelSource, Value> {
    return Object.fromEntries((Object.keys(hotelProviderDefinitions) as HotelSource[])
        .map(source => [source, map(hotelProviderDefinitions[source], source)])) as Record<HotelSource, Value>;
}

export const offerEvidenceHooks = mapHotelProviderDefinitions(({ offerEvidence }) => offerEvidence);
