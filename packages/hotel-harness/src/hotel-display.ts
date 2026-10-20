import { offerEligibility,projectRankedOffers, rankEligibleOffers, rankHotels } from './offers.js';
import type { HotelOption,HotelPriceEvidence,HotelQuery } from './types.js';

export interface HotelDisplayFilters {name?:string;brand?:string;limit?:number}
export function hotelName(hotel:HotelOption):string {
 return hotel.name.toLowerCase().startsWith(hotel.brand.toLowerCase())?hotel.name:`${hotel.brand} ${hotel.name}`;
}
export function matchesHotelDisplay(hotel:HotelOption,filters:HotelDisplayFilters):boolean {
 return (!filters.name||hotelName(hotel).toLowerCase().includes(filters.name.toLowerCase()))&&(!filters.brand||hotel.brand.toLowerCase().includes(filters.brand.toLowerCase()));
}
function eligibleDisplayOrder(result:HotelPriceEvidence,filters:HotelDisplayFilters):HotelOption[] {
 const matching=result.hotels.filter(hotel=>matchesHotelDisplay(hotel,filters))
  .sort((a,b)=>(a.distanceKm??Infinity)-(b.distanceKm??Infinity)||hotelName(a).localeCompare(hotelName(b)));
 return rankHotels(matching.filter(hotel=>hotel.offers.some(offer=>offerEligibility(offer,result.criteria)==='eligible')),result.query,result.criteria);
}
// Work on new arrays: display projection must never reorder the stored capture.
export function hotelDisplayOrder(result:HotelPriceEvidence,filters:HotelDisplayFilters):HotelOption[] {
 return eligibleDisplayOrder(result,filters).slice(0,filters.limit??10);
}

function projectHotel(hotel: HotelOption, query: HotelQuery, criteria:HotelPriceEvidence['criteria'],roomLimit?: number,includeGroups=false): HotelOption & {
    totalRoomTypesReturned: number;
    totalOffersReturned: number;
    totalOffersShown: number;
    roomRateGroups?: {roomCode:string;roomName:string;rateIds:string[]}[];
    offers: NonNullable<HotelOption['offers']>;
} {
    const eligible = rankEligibleOffers(hotel.offers, query,criteria);
    const offers = roomLimit === undefined ? eligible : projectRankedOffers(eligible, roomLimit);
    const groups=new Map<string,{roomCode:string;roomName:string;rateIds:string[]}>();
    for(const offer of offers)for(const room of offer.rooms){const group=groups.get(room.code)??{roomCode:room.code,roomName:room.name,rateIds:[]};group.rateIds.push(offer.id);groups.set(room.code,group);}
    return { ...hotel, totalRoomTypesReturned: new Set(hotel.offers.flatMap(offer => offer.rooms.map(room => room.code))).size, totalOffersReturned: eligible.length, totalOffersShown: offers.length, ...(includeGroups?{roomRateGroups:[...groups.values()]}:{}), offers };
}
export function projectedHotels(result:HotelPriceEvidence,filters:HotelDisplayFilters & {roomLimit?:number}={}):ReturnType<typeof projectHotel>[] {
 return hotelDisplayOrder(result,{...filters,limit:filters.limit??3}).map(hotel=>projectHotel(hotel,result.query,result.criteria,filters.roomLimit??3));
}
/** Complete eligible offers for selected hotels. IHG JSON uses this path so a
 * room display limit cannot silently remove native rate-plan rows. */
export function completeProjectedHotels(result:HotelPriceEvidence,filters:HotelDisplayFilters={}):ReturnType<typeof projectHotel>[] {
 return hotelDisplayOrder(result,{...filters,limit:filters.limit??3}).map(hotel=>projectHotel(hotel,result.query,result.criteria,undefined,true));
}
const paymentValue=(offer:HotelOption['offers'][number]):[number,number]=>offer.payment==='cash'?[offer.cash?.total??offer.cash?.amount??Infinity,0]:offer.payment==='points'?[offer.points?.amount??Infinity,0]:[offer.cash?.amount??Infinity,offer.points?.amount??Infinity];
/** Default human presentation: one cheapest eligible native quote for each
 * requested payment kind, per displayed hotel. */
export function summaryHotels(result:HotelPriceEvidence,filters:HotelDisplayFilters={}):ReturnType<typeof projectHotel>[] {
 return hotelDisplayOrder(result,{...filters,limit:filters.limit??3}).map(hotel=>{
  const eligible=rankEligibleOffers(hotel.offers,result.query,result.criteria),offers=result.query.payments.flatMap(payment=>{
   const rows=eligible.filter(offer=>offer.payment===payment).sort((a,b)=>{const av=paymentValue(a),bv=paymentValue(b);return av[0]-bv[0]||av[1]-bv[1]||a.id.localeCompare(b.id);});
   return rows.slice(0,1);
  });
  return {...hotel,totalRoomTypesReturned:new Set(hotel.offers.flatMap(offer=>offer.rooms.map(room=>room.code))).size,totalOffersReturned:eligible.length,totalOffersShown:offers.length,offers};
 });
}
export function hotelProjectionDisclosure(result:HotelPriceEvidence,filters:HotelDisplayFilters,shown:number){
 const nameBrandMatched=result.hotels.filter(hotel=>matchesHotelDisplay(hotel,filters)).length,eligibleMatched=eligibleDisplayOrder(result,filters).length,limit=filters.limit??3;
 return {returnedHotels:result.hotels.length,nameBrandMatchedHotels:nameBrandMatched,eligibleMatchedHotels:eligibleMatched,shownHotels:shown,
  omittedByNameOrBrand:result.hotels.length-nameBrandMatched,omittedWithoutEligibleQuotes:nameBrandMatched-eligibleMatched,omittedByLimit:Math.max(0,eligibleMatched-shown),
  filters:{name:filters.name??null,brand:filters.brand??null,limit},offers:'all-eligible-for-shown-hotels' as const};
}
