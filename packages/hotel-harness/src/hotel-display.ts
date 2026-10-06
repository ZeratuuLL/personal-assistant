import {rankHotels} from './offers.js';
import type {HotelOption,HotelResult} from './types.js';

export interface HotelDisplayFilters {name?:string;brand?:string;limit?:number}
export function hotelName(hotel:HotelOption):string {
 return hotel.name.toLowerCase().startsWith(hotel.brand.toLowerCase())?hotel.name:`${hotel.brand} ${hotel.name}`;
}
export function matchesHotelDisplay(hotel:HotelOption,filters:HotelDisplayFilters):boolean {
 return (!filters.name||hotelName(hotel).toLowerCase().includes(filters.name.toLowerCase()))&&(!filters.brand||hotel.brand.toLowerCase().includes(filters.brand.toLowerCase()));
}
// Work on new arrays: display projection must never reorder the stored capture.
export function hotelDisplayOrder(result:HotelResult,filters:HotelDisplayFilters):HotelOption[] {
 const matching=result.hotels.filter(hotel=>matchesHotelDisplay(hotel,filters))
  .sort((a,b)=>(a.distanceKm??Infinity)-(b.distanceKm??Infinity)||hotelName(a).localeCompare(hotelName(b)));
 return (result.scan?rankHotels(matching.filter(hotel=>hotel.offers?.some(offer=>offer.eligibility==='eligible')),result.query):matching).slice(0,filters.limit??10);
}
