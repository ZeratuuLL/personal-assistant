import {HotelError} from './errors.js';
import {assertProviderQuerySupported} from './provider-query.js';
import type {HotelOption,HotelQuery,HotelResult} from './types.js';

const amount=(value:unknown):number|undefined=>{
  if(typeof value!=='string'&&typeof value!=='number')return undefined;
  if(!/^\d+(?:\.\d+)?$/.test(String(value)))return undefined;
  const number=Number(value);
  return Number.isFinite(number)?number:undefined;
};

/** Pure projection of the two native IHG catalog payloads. */
export function parseHotels(offers:any,details:any,query:HotelQuery):HotelResult{
  assertProviderQuerySupported(query);
  if(offers?.startDate!==query.checkIn||offers?.endDate!==query.checkOut||!Array.isArray(offers?.hotels)||
      !Array.isArray(details?.data?.getHotels?.hotelInfo))throw new HotelError('SITE_CHANGED');
  const info=new Map<string,any>(details.data.getHotels.hotelInfo.map((hotel:any)=>[hotel.hotelCode,hotel]));
  const seen=new Set<string>();
  const hotels:HotelOption[]=offers.hotels.map((hotel:any)=>{
    const detailsHotel=info.get(hotel.hotelMnemonic);
    if(!detailsHotel||typeof detailsHotel.profile?.name!=='string'||typeof hotel.hotelMnemonic!=='string'||seen.has(hotel.hotelMnemonic))throw new HotelError('SITE_CHANGED');
    seen.add(hotel.hotelMnemonic);
    return {
      code:hotel.hotelMnemonic,
      name:detailsHotel.profile.name,
      address:[detailsHotel.address?.street1,detailsHotel.address?.street2,detailsHotel.address?.street3,detailsHotel.address?.city,detailsHotel.address?.state?.name,detailsHotel.address?.zip,detailsHotel.address?.country?.name].filter((value:unknown)=>typeof value==='string'&&value.trim()).join(', '),
      brand:detailsHotel.brandInfo?.brandName??'',
      currency:/^[A-Z]{3}$/.test(hotel.propertyCurrency??'')?hotel.propertyCurrency:'unknown',
      availability:String(hotel.availabilityStatus??'UNKNOWN'),
      baseAmount:amount(hotel.lowestCashOnlyCost?.baseAmount),
      amountAfterTax:amount(hotel.lowestCashOnlyCost?.amountAfterTax),
      roomLink:roomURL(query,hotel.hotelMnemonic),
      distanceKm:amount(detailsHotel.distanceFrom?.kilometers),
      rating:amount(detailsHotel.profile?.averageReview),
      priceBasis:'unverified',
    };
  });
  return {
    version:5,query,capturedAt:new Date().toISOString(),hotels,cached:false,
    coverage:'Initial IHG hotel-list amounts have unverified price periods and final totals. Attached room quotes carry their own stay scope, payment, cancellation and fee coverage.',
  };
}

export function searchParametersMatch(url:URL,destination:string,query:HotelQuery):boolean{
  if(query.occupancy.length!==1||query.occupancy[0]!.childAges.length)return false;
  const parameters=url.searchParams;
  const month=(date:string)=>String(Number(date.slice(5,7))-1).padStart(2,'0')+date.slice(0,4);
  const day=(value:string|null):number|undefined=>{
    if(value===null||value.trim()!==value||!/^(?:0?[1-9]|[12]\d|3[01])$/.test(value))return undefined;
    return Number(value);
  };
  return url.origin==='https://www.ihg.com'&&url.pathname==='/hotels/us/en/find-hotels/hotel-search'&&
    parameters.get('qDest')===destination&&parameters.get('qAdlt')===String(query.occupancy[0]!.adults)&&parameters.get('qRms')==='1'&&
    parameters.get('qChld')==='0'&&parameters.get('qRtP')==='6CBARC'&&day(parameters.get('qCiD'))===Number(query.checkIn.slice(8))&&
    day(parameters.get('qCoD'))===Number(query.checkOut.slice(8))&&parameters.get('qCiMy')===month(query.checkIn)&&parameters.get('qCoMy')===month(query.checkOut);
}

export function resolveDestination(input:string,labels:string[]):string{
  labels=labels.map(label=>label.replace(/\s+/g,' ').trim());
  const normalized=input.replace(/\s+/g,' ').trim().toLowerCase();
  const exact=labels.filter(label=>label.toLowerCase()===normalized);
  if(exact.length===1)return exact[0]!;
  const cities=labels.filter(label=>label.toLowerCase().startsWith(normalized+',')&&!/airport/i.test(label));
  if(cities.length===1)return cities[0]!;
  const error=new HotelError('DESTINATION_AMBIGUOUS');
  const suggestions=labels.slice(0,10).map(label=>label.replace(/[\x00-\x1f\x7f]/g,' ').trim().slice(0,160));
  if(suggestions.length)error.message+=` Suggestions: ${suggestions.join(' | ')}`;
  throw error;
}

export function roomURL(query:HotelQuery,code:string,destination=query.destination):string{
  assertProviderQuerySupported(query);
  if(!/^[A-Z0-9]{5}$/.test(code))throw new HotelError('SITE_CHANGED');
  const url=new URL('https://www.ihg.com/hotels/us/en/find-hotels/select-roomrate');
  const month=(date:string)=>String(Number(date.slice(5,7))-1).padStart(2,'0')+date.slice(0,4);
  for(const [key,value] of Object.entries({qDest:destination,qCiD:String(Number(query.checkIn.slice(8))),qCoD:String(Number(query.checkOut.slice(8))),qCiMy:month(query.checkIn),qCoMy:month(query.checkOut),qAdlt:String(query.occupancy[0]!.adults),qChld:'0',qRms:'1',qAAR:'6CBARC',qSlH:code,srb_u:'1'}))url.searchParams.set(key,value);
  return url.href;
}
