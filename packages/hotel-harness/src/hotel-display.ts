import { offerEligibility,projectRankedOffers, rankEligibleOffers, rankHotels } from './offers.js';
import type { HotelOption,HotelPriceEvidence,HotelQuery } from './types.js';
import { offerEvidenceHooks,type OfferEvidenceHook } from './provider-definitions.js';

export interface HotelDisplayFilters {name?:string;brand?:string;limit?:number}
export function hotelName(hotel:HotelOption):string {
 return hotel.name.toLowerCase().startsWith(hotel.brand.toLowerCase())?hotel.name:`${hotel.brand} ${hotel.name}`;
}
export function matchesHotelDisplay(hotel:HotelOption,filters:HotelDisplayFilters):boolean {
 return (!filters.name||hotelName(hotel).toLowerCase().includes(filters.name.toLowerCase()))&&(!filters.brand||hotel.brand.toLowerCase().includes(filters.brand.toLowerCase()));
}
// Work on new arrays: display projection must never reorder the stored capture.
export function hotelDisplayOrder(result:HotelPriceEvidence,filters:HotelDisplayFilters):HotelOption[] {
 const matching=result.hotels.filter(hotel=>matchesHotelDisplay(hotel,filters))
  .sort((a,b)=>(a.distanceKm??Infinity)-(b.distanceKm??Infinity)||hotelName(a).localeCompare(hotelName(b)));
 return rankHotels(matching.filter(hotel=>hotel.offers.some(offer=>offerEligibility(offer,result.criteria)==='eligible')),result.query,result.criteria).slice(0,filters.limit??10);
}

/** `allRates`: every eligible offer of every room type, in the result's own order (room type, then rate). */
function projectHotel(hotel: HotelOption, query: HotelQuery, criteria:HotelPriceEvidence['criteria'],roomLimit: number,allRates=false): HotelOption & {
    totalRoomTypesReturned: number;
    totalOffersReturned: number;
    offers: NonNullable<HotelOption['offers']>;
} {
    const eligible = rankEligibleOffers(hotel.offers, query,criteria);
    const summary = (offerEvidenceHooks[query.source] as OfferEvidenceHook).summary;
    const offers = allRates ? hotel.offers.filter(offer => eligible.includes(offer)) : summary ? summary(eligible) : projectRankedOffers(eligible, roomLimit);
    return { ...hotel, totalRoomTypesReturned: new Set(hotel.offers.flatMap(offer => offer.rooms.map(room => room.code))).size, totalOffersReturned: eligible.length, offers };
}
export function projectedHotels(result:HotelPriceEvidence,filters:HotelDisplayFilters & {roomLimit?:number;allRates?:boolean}={}):ReturnType<typeof projectHotel>[] {
 return hotelDisplayOrder(result,{...filters,limit:filters.limit??3}).map(hotel=>projectHotel(hotel,result.query,result.criteria,filters.roomLimit??3,filters.allRates));
}
