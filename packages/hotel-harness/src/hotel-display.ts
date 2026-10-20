import { offerEligibility,projectRankedOffers, rankEligibleOffers, rankHotels, renderOffers } from './offers.js';
import type { HotelOption,HotelPriceEvidence,HotelQuery } from './types.js';
import { offerEvidenceHooks,type OfferEvidenceHook } from './provider-definitions.js';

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

export interface HotelProjectionOptions {roomLimit?:number;allRates?:boolean}
type HotelOffers=NonNullable<HotelOption['offers']>;
// Cash: a stay total, then a stay amount, before any per-night (e.g. nightly-from) figure.
const paymentValue=(offer:HotelOffers[number]):[number,number]=>offer.payment==='cash'?[offer.cash?.total!==undefined?0:offer.scope.unit==='all_rooms_stay'?1:2,offer.cash?.total??offer.cash?.amount??Infinity]:offer.payment==='points'?[offer.points?.amount??Infinity,0]:[offer.cash?.amount??Infinity,offer.points?.amount??Infinity];
/** Default for sources without their own summary hook: one cheapest eligible
 * native quote for each requested payment kind. */
function cheapestPerPayment(eligible:HotelOffers,query:HotelQuery):HotelOffers {
 return query.payments.flatMap(payment=>eligible.filter(offer=>offer.payment===payment).sort((a,b)=>{const av=paymentValue(a),bv=paymentValue(b);return av[0]-bv[0]||av[1]-bv[1];}).slice(0,1));
}
/** A provider-quoted room selection as displayed ("2 × King + Queen"); empty for a
 * roomless headline such as a nightly-from figure. */
export function roomSelectionLabel(offer:HotelOffers[number]):string {
 return offer.rooms.map(room=>room.quantity>1?`${room.quantity} × ${room.name}`:room.name).join(' + ');
}
// The displayed stay amount in its own payment; per-night or unverified units sort last.
const stayAmount=(offer:HotelOffers[number]):number=>offer.scope.unit!=='all_rooms_stay'&&offer.cash?.total===undefined?Infinity:offer.payment==='points'?offer.points?.amount??Infinity:offer.cash?.total??offer.cash?.amount??Infinity;
/** `--all-rates` (implied by `--room-limit N`): every eligible offer, grouped by room type with
 * room types cheapest first and each type's rates by requested payment then amount; `roomLimit`
 * keeps that many room types (roomless headlines always follow). */
function allRateOffers(eligible:HotelOffers,query:HotelQuery,roomLimit?:number):HotelOffers {
 const sorted=[...eligible].sort((a,b)=>query.payments.indexOf(a.payment)-query.payments.indexOf(b.payment)||stayAmount(a)-stayAmount(b));
 // Payment kinds have different units. Follow the requested payment order, then
 // compare room amounts only within that kind; cash, points and mixed cash parts
 // are never one shared scalar objective.
 const cheapestFirst=[...eligible].sort((a,b)=>query.payments.indexOf(a.payment)-query.payments.indexOf(b.payment)||stayAmount(a)-stayAmount(b));
 const types=[...new Set(cheapestFirst.filter(offer=>offer.rooms.length).map(roomSelectionLabel))].slice(0,roomLimit);
 return [...types.flatMap(type=>sorted.filter(offer=>offer.rooms.length&&roomSelectionLabel(offer)===type)),...sorted.filter(offer=>!offer.rooms.length)];
}
/** One projection for every source. Default: the cheapest eligible offer per requested payment
 * (the source's `summary` hook when it has one). `allRates` or `roomLimit`: room type → rates
 * (allRateOffers). `complete`: every eligible offer in ranked order with room → rate groups (IHG JSON). */
function projectHotel(hotel: HotelOption, query: HotelQuery, criteria:HotelPriceEvidence['criteria'],options:HotelProjectionOptions & {complete?:boolean}={}): HotelOption & {
    totalRoomTypesReturned: number;
    totalOffersReturned: number;
    totalOffersShown: number;
    roomRateGroups?: {roomCode:string;roomName:string;rateIds:string[]}[];
    offers: HotelOffers;
} {
    const eligible = rankEligibleOffers(hotel.offers, query,criteria), detailed = options.complete || allRatesRequested(options);
    let offers:HotelOffers;
    if (options.complete) offers = eligible;
    else if (detailed) offers = allRateOffers(eligible, query, options.roomLimit);
    else {
        const summary = (offerEvidenceHooks[query.source] as OfferEvidenceHook).summary;
        offers = summary ? summary(eligible) : cheapestPerPayment(eligible, query);
    }
    const groups=new Map<string,{roomCode:string;roomName:string;rateIds:string[]}>();
    for(const offer of offers)for(const room of offer.rooms){const group=groups.get(room.code)??{roomCode:room.code,roomName:room.name,rateIds:[]};group.rateIds.push(offer.id);groups.set(room.code,group);}
    return { ...hotel, totalRoomTypesReturned: new Set(hotel.offers.flatMap(offer => offer.rooms.map(room => room.code))).size, totalOffersReturned: eligible.length, totalOffersShown: offers.length, ...(detailed?{roomRateGroups:[...groups.values()]}:{}), offers };
}
/** `--room-limit N` alone also asks for room type → rates, capped at N room types. */
export const allRatesRequested=(options:HotelProjectionOptions):boolean=>options.allRates===true||options.roomLimit!==undefined;
export function projectedHotels(result:HotelPriceEvidence,filters:HotelDisplayFilters & HotelProjectionOptions={}):ReturnType<typeof projectHotel>[] {
 return hotelDisplayOrder(result,{...filters,limit:filters.limit??3}).map(hotel=>projectHotel(hotel,result.query,result.criteria,{roomLimit:filters.roomLimit,allRates:filters.allRates}));
}
/** Complete eligible offers for selected hotels. IHG JSON uses this path so a
 * room display limit cannot silently remove native rate-plan rows. */
export function completeProjectedHotels(result:HotelPriceEvidence,filters:HotelDisplayFilters={}):ReturnType<typeof projectHotel>[] {
 return hotelDisplayOrder(result,{...filters,limit:filters.limit??3}).map(hotel=>projectHotel(hotel,result.query,result.criteria,{complete:true}));
}
export function hotelProjectionDisclosure(result:HotelPriceEvidence,filters:HotelDisplayFilters,shown:number){
 const nameBrandMatched=result.hotels.filter(hotel=>matchesHotelDisplay(hotel,filters)).length,eligibleMatched=eligibleDisplayOrder(result,filters).length,limit=filters.limit??3;
 return {returnedHotels:result.hotels.length,nameBrandMatchedHotels:nameBrandMatched,eligibleMatchedHotels:eligibleMatched,shownHotels:shown,
  omittedByNameOrBrand:result.hotels.length-nameBrandMatched,omittedWithoutEligibleQuotes:nameBrandMatched-eligibleMatched,omittedByLimit:Math.max(0,eligibleMatched-shown),
  filters:{name:filters.name??null,brand:filters.brand??null,limit},offers:'all-eligible-for-shown-hotels' as const};
}

/** One display path for every source. Default: the cheapest eligible rate per requested
 * payment, with the listing's size and a pointer to `--all-rates`; `allRates`: room type → rates. */
export function renderHotelOffers(hotel: ReturnType<typeof projectedHotels>[number], source: HotelQuery['source'], indent: string, allRates = false): string[] {
    const present = offerEvidenceHooks[source].present;
    if (allRates) {
        const types = [...new Set(hotel.offers.filter(offer => offer.rooms.length).map(roomSelectionLabel))];
        return [...types.flatMap(type => {
            const rates = hotel.offers.filter(offer => offer.rooms.length && roomSelectionLabel(offer) === type);
            return [`${indent}Room type: ${type} (${rates.length} rate${rates.length === 1 ? '' : 's'})`, ...renderOffers(rates, indent + '  ', present)];
        }), ...renderOffers(hotel.offers.filter(offer => !offer.rooms.length), indent, present)];
    }
    const lines = renderOffers(hotel.offers, indent, present);
    if (hotel.totalOffersReturned > hotel.totalOffersShown)
        lines.unshift(`${indent}Showing the cheapest eligible quote per requested payment (${hotel.totalOffersShown} of ${hotel.totalOffersReturned} eligible quotes across ${hotel.totalRoomTypesReturned} room type(s)); --all-rates lists every room type and rate.`);
    return lines;
}
