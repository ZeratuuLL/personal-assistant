import { distanceScanPolicies, type DistanceScanPolicy } from './distance-core.js';
import { hotelCapabilities, hotelSourceCatalog, loyaltyPrograms, type HotelCapabilities, type HotelSource } from './sources.js';
export type { HotelCapabilities, HotelSource } from './sources.js';
import type { HotelOffer } from './types.js';
import { presentMarriottOfferEvidence,validMarriottOfferEvidence } from './providers/marriott/offer-evidence.js';
import { hiltonOfferEvidence } from './providers/hilton/offer-evidence.js';

export interface OfferEvidencePresentation {hotelLocalDeadline:boolean;pointsSuffix?:string;lines:string[]}
export interface OfferEvidenceHook {valid(offer:HotelOffer):boolean;present(offer:HotelOffer):OfferEvidencePresentation;
    /** Optional default-summary projection of one hotel's ranked eligible offers (all rates stay in the result). */
    summary?(offers:HotelOffer[]):HotelOffer[]}
const noProviderEvidence:OfferEvidenceHook={valid:offer=>offer.providerEvidence===undefined,present:()=>({hotelLocalDeadline:false,lines:[]})};

interface HotelProviderDefinitionShape {
    name: string;
    label: string;
    loyaltyProgram: string;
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
        capabilities: hotelCapabilities.ihg,
        distanceScan: distanceScanPolicies.ihg,
        offerEvidence:noProviderEvidence,
    }),
    hilton: defineProvider({
        ...hotelSourceCatalog.hilton,
        loyaltyProgram: loyaltyPrograms.hilton,
        capabilities: hotelCapabilities.hilton,
        distanceScan: distanceScanPolicies.hilton,
        offerEvidence:hiltonOfferEvidence,
    }),
    marriott: defineProvider({
        ...hotelSourceCatalog.marriott,
        loyaltyProgram: loyaltyPrograms.marriott,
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
