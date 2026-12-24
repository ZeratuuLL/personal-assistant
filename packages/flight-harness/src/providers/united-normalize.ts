import {normalizeAirportLocalLeg,civilMinutes as minutes,civilStamp as local,type CivilSegment} from './airport-local.js';
import {validUnitedCapture,validUnitedQuery,unitedProductTier,type UnitedCapture,type UnitedOption,type UnitedSearchQuery} from './united/protocol.js';
import type {FlightSearch,FlightOption,Fare,SearchResult} from '../types.js';
import {FlightError} from '../errors.js';
const fail=():never=>{throw new FlightError('UNEXPECTED_RESPONSE');};
function normalizeLeg(row:UnitedOption,date:string,origin:string,destination:string,from:boolean,oneWay=false):FlightOption {
 const segments:CivilSegment[]=[];let previousArrival:number|undefined;
 // United's arrival-day advisory is relative to each segment's departure date.
 for(const [index,s]of row.segments.entries()){
  const departure=index===0?minutes(date,s.departureTime):previousArrival!+s.connectionMinutes!;
  if(!Number.isFinite(departure)||local(departure).slice(11,16)!==s.departureTime)fail();
  const departureDate=local(departure).slice(0,10);
  const arrival=minutes(departureDate,s.arrivalTime)+s.arrivalDayOffset*1440;
  segments.push({...s,departureDate,arrivalDate:local(arrival).slice(0,10)});previousArrival=arrival;
 }
 const fares:Fare[]=row.fares.map(f=>{
  if(f.from!==from)fail();
  return {product:f.product,available:true,cash:f.amount,currency:'USD',tier:unitedProductTier(f.product),...(f.product==='Economy Standard'?{standard:true as const}:{}),priceBasis:'per-person',priceScope:oneWay?'one-way':'round-trip',priceKind:from?'starting-from':'itinerary'};
 });
 return normalizeAirportLocalLeg(row,segments,date,origin,destination,fares);
}
export function unitedQuery(query:FlightSearch):UnitedSearchQuery {
 if(query.provider!=='united')throw new FlightError('INVALID_INPUT');
 if(query.adults!==1||query.children!==0||query.points)throw new FlightError('UNSUPPORTED_SEARCH');
 const q={origin:query.origin,destination:query.destination,depart:query.depart,returnDate:query.returnDate??null,outboundFlight:query.outboundFlight??null,outboundFare:query.outboundFare??null};
 if(!validUnitedQuery(q))throw new FlightError('INVALID_INPUT');return q;
}
/** The one check of a United capture: here, where it becomes a result. The query was checked once,
 * by `unitedQuery`, before the search; it is only read here. */
export function normalizeUnitedCapture(data:UnitedCapture,query:FlightSearch,searchedAt=new Date().toISOString()):SearchResult {
 const q={...query,returnDate:query.returnDate??null};if(!validUnitedCapture(data)||data.phase!==(q.outboundFlight?'return':'outbound'))fail();
 let outbound:FlightOption[];
 if(data.phase==='outbound')outbound=data.options.map(row=>normalizeLeg(row,q.depart,q.origin,q.destination,q.returnDate!==null,q.returnDate===null));
 else{
  const selected=normalizeLeg(data.selectedOutbound!,q.depart,q.origin,q.destination,true);
  if(selected.segments.map(s=>s.flightNumber).join(',')!==q.outboundFlight||!selected.fares.some(f=>f.product===q.outboundFare))fail();
  outbound=data.options.map(row=>{
   const back=normalizeLeg(row,q.returnDate!,q.destination,q.origin,false);
   return {...selected,returnSegments:back.segments,returnDurationMinutes:back.durationMinutes,returnLayoverMinutes:back.layoverMinutes,fares:back.fares};
  });
 }
 return {query,outbound,searchedAt,...(data.captureFilters?{captureFilters:data.captureFilters}:{}),coverage:q.returnDate===null?'complete':data.phase==='outbound'?'initial-results':'return-results',warnings:[
  'United search is experimental.',
  `Times are local to each airport. Prices are displayed USD amounts per person for the ${q.returnDate===null?'one-way trip':'round trip'}.`,
  ...(q.returnDate!==null&&data.phase==='outbound'?['Outbound prices start from the cheapest compatible return. Select outbound flight numbers and an exact fare product to get return choices.']:[]),
  'Cabin filters group Economy Basic as Saver, Economy, Economy Plus and Premium Plus as Main, and First as First; exact fare names retain flexibility differences.',
 ]};
}
