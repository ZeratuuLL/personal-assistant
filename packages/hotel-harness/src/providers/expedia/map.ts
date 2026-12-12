import type { SearchStaysRequest,SearchStaysResponse,StayResult } from '../../../../expedia/src/types.js';
import { HotelError } from '../../errors.js';
import type { SearchHotel,SearchPage,ShownAmount } from '../../layers/reader.js';
import type { LayerQuery } from '../../layers/request.js';

/** Expedia's documented `hotel_name` and `radius_km` bounds (search_stays at the pinned source). */
const maxNameLength=100,minRadiusKm=1,maxRadiusKm=200;

/** Why Expedia cannot serve this query as asked, or undefined. Checked before any access: a distance
 * Expedia cannot take exactly is refused, never rounded, capped, converted or dropped. */
export function unsupported(query:LayerQuery):string|undefined {
 if(query.brand!==undefined)return 'Expedia has no brand filter; search without --brand.';
 if(query.name!==undefined&&query.name.length>maxNameLength)return `Expedia accepts a --name of at most ${maxNameLength} characters.`;
 if(query.maxDistance!==undefined&&(query.distanceUnit!=='km'||!Number.isInteger(query.maxDistance)||query.maxDistance<minRadiusKm||query.maxDistance>maxRadiusKm))
  return `Expedia accepts --max-distance only as a whole number from ${minRadiusKm} to ${maxRadiusKm} with --distance-unit km; it is not rounded or converted.`;
 return undefined;
}

/** The search_stays request for a query `unsupported` accepted. A hotel name asks for Expedia's full
 * candidate pool, as its documentation directs. */
export function toRequest(query:LayerQuery):SearchStaysRequest {
 return {destination:query.destination,check_in:query.checkIn,check_out:query.checkOut,adults:query.adults,currency:query.currency,
  ...query.name!==undefined?{hotel_name:query.name,limit:maxNameLength}:{},
  ...query.maxDistance!==undefined?{radius_km:query.maxDistance}:{}};
}

/** The first currency Expedia returned for the price, the price's own before the response's; only a
 * three-letter code is used as a unit. */
function currency(result:StayResult,response:SearchStaysResponse):string|undefined {
 const given=[result.price?.currency,response.currency].find(value=>value!==undefined&&value!==null&&value!=='');
 return typeof given==='string'&&/^[A-Z]{3}$/.test(given)?given:undefined;
}
/** Only Expedia's all-in stay total is a price; a missing, zero or negative one is no price, never the
 * nightly or base amount. */
function price(result:StayResult,response:SearchStaysResponse):ShownAmount|'no price shown' {
 const total=result.price?.amount_total_inclusive;
 if(typeof total!=='number'||!Number.isFinite(total)||total<=0)return 'no price shown';
 const code=currency(result,response);
 return {amount:String(total),unit:code?`${code} total for the stay`:'total for the stay (currency unverified)',taxes:'taxes and fees included per Expedia',label:'as listed'};
}
/** The booking link exactly as given, when it is an https URL without credentials. */
function link(value:unknown):string|undefined {
 if(typeof value!=='string'||/[\s\x00-\x1f\x7f]/.test(value)||!URL.canParse(value))return undefined;
 const url=new URL(value);
 return url.protocol==='https:'&&!url.username&&!url.password?value:undefined;
}
function hotel(result:StayResult,response:SearchStaysResponse):SearchHotel {
 const shown=link(result.deeplink_url);
 return {name:result.name,...typeof result.neighborhood==='string'&&result.neighborhood.trim()?{location:result.neighborhood}:{},price:price(result,response),...shown?{link:shown}:{}};
}

function coverage(query:LayerQuery,response:SearchStaysResponse,returned:number,matching:number):string {
 const total=typeof response.total_available==='number'&&Number.isFinite(response.total_available)?response.total_available:undefined;
 const radius=query.maxDistance!==undefined?` within ${query.maxDistance} km`:'';
 const lines=[total===undefined
  ?`Expedia returned ${returned} hotel${returned===1?'':'s'} for "${query.destination}"${radius} and did not report how many are available, so the list may not be exhaustive.`
  :`Expedia returned ${returned} of ${total} available hotels for "${query.destination}"${radius}${returned<total?'; the rest were not returned, so the list is not exhaustive':''}.`];
 if(query.name!==undefined)lines.push(`Expedia matched "${query.name}" against hotel names, descriptions, addresses and amenities; ${matching} of the ${returned} returned have it in their name and are listed.`);
 const warnings=Array.isArray(response.warnings)?response.warnings.filter(warning=>typeof warning==='string'&&warning.trim()):[];
 if(warnings.length)lines.push(`Expedia warnings: ${warnings.join('; ')}.`);
 if(response.cached===true)lines.push(`Expedia answered from its own cache${typeof response.cached_at==='string'?` saved at ${response.cached_at}`:''}.`);
 return lines.join(' ');
}

/** One Expedia search_stays response as a level-1 page. A hotel name narrows the returned hotels to those
 * whose name contains it (case-insensitive), as the chain sources filter by name. A synthetic response is
 * not a real result. */
export function toPage(query:LayerQuery,response:SearchStaysResponse):SearchPage {
 if(response.synthetic===true||!Array.isArray(response.results)||response.results.some(result=>typeof result?.name!=='string'||!result.name.trim()))throw new HotelError('UNEXPECTED_RESPONSE');
 const wanted=query.name?.toLowerCase();
 const kept=response.results.filter(result=>wanted===undefined||result.name.toLowerCase().includes(wanted));
 return {hotels:kept.map(result=>hotel(result,response)),coverage:coverage(query,response,response.results.length,kept.length)};
}
