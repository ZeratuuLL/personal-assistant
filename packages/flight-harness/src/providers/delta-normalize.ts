import {deltaCabinProducts,deltaDomNativeCatalog,deltaProductTier,deltaProductTiers,validDeltaDomCapture,validDeltaDomQuery,type DeltaDomCapture,type DeltaDomOption,type DeltaDomSearchQuery} from './delta/dom-protocol.js';
import type {FlightSearch,FlightOption,Fare,FaresNotRead,SearchResult} from '../types.js';
import {FlightError,PageRefusalError} from '../errors.js';
import {normalizeAirportLocalLeg} from './airport-local.js';
const fail=():never=>{throw new PageRefusalError('RESULTS_UNREADABLE');};
// An outbound cell opens a cabin's fares, a return cell is one product. Every fare it may hold is listed by
// its own tiers, as nothing says which of them was not read.
function faresNotRead(row:DeltaDomOption,phase:'outbound'|'return'):{faresNotRead?:FaresNotRead[]} {
 return row.faresNotRead?{faresNotRead:row.faresNotRead.map(({cabin,partial})=>{
  const products=deltaCabinProducts(cabin,phase),tiers=products.map(p=>JSON.stringify(deltaProductTiers(p,row.mixedCabins?.[cabin])));
  return {cabin:phase==='return'?products[0]??fail():deltaDomNativeCatalog[cabin].family,tiers:[...new Set(tiers)].map(t=>JSON.parse(t)),...(partial?{partial}:{})};
 })}:{};
}
function normalizeLeg(row:DeltaDomOption,date:string,origin:string,destination:string,from:boolean,oneWay=false):FlightOption {
 if(!row.detailsNotRead&&row.flightNumbers.join(',')!==row.segments.map(s=>s.flightNumber).join(','))fail();
 const fares:Fare[]=row.fares.map(f=>{
  if(f.from!==from)fail();
  return {product:f.product,available:f.available,...(f.available?{cash:f.amount!,currency:'USD'}:{}),tier:deltaProductTier(f.product),...(f.product==='Main Classic'&&!f.mixedCabins?{standard:true as const}:{}),...(f.mixedCabins?{tiers:deltaProductTiers(f.product,f.mixedCabins),indicators:['Mixed cabins: '+f.mixedCabins.join(' / ')]}:{}),priceBasis:'per-person',priceScope:oneWay?'one-way':'round-trip',priceKind:from?'starting-from':'itinerary'};
 });
 if(row.detailsNotRead){
  // Only what the result row showed: the leg's ends and its flight numbers. Connections stay ''.
  if(row.origin!==origin||row.destination!==destination||row.flightNumbers.length!==row.stops+1)fail();
  const last=row.flightNumbers.length-1,n=row.durationMinutes;
  return {timeBasis:'airport-local',detailsNotRead:true,segments:row.flightNumbers.map((flightNumber,i)=>({marketingAirline:flightNumber.slice(0,2),flightNumber,origin:i?'':origin,destination:i<last?'':destination,departure:i?'':`${date}T${row.departureTime}:00`,arrival:i<last?'':`${row.arrivalDate}T${row.arrivalTime}:00`})),
   durationMinutes:n,duration:`${Math.floor(n/60)}h ${n%60}m`,stops:row.stops,fares,...(last?{}:{layoverMinutes:[]})};
 }
 return normalizeAirportLocalLeg(row,row.segments,date,origin,destination,fares);
}
export function deltaDomQuery(query:FlightSearch):DeltaDomSearchQuery {
 if(query.provider!=='delta')throw new FlightError('INVALID_INPUT');
 if(query.adults!==1||query.children!==0||query.points)throw new FlightError('UNSUPPORTED_SEARCH');
 const q={origin:query.origin,destination:query.destination,depart:query.depart,returnDate:query.returnDate??null,outboundFlight:query.outboundFlight??null,outboundFare:query.outboundFare??null};
 if(!validDeltaDomQuery(q))throw new FlightError('INVALID_INPUT');return q;
}
/** The one check of a Delta capture: here, where it becomes a result. The query was checked once,
 * by `deltaDomQuery`, before the search; it is only read here. */
export function normalizeDeltaDomCapture(data:DeltaDomCapture,query:FlightSearch,searchedAt=new Date().toISOString()):SearchResult {
 const q={...query,returnDate:query.returnDate??null};if(!validDeltaDomCapture(data)||data.phase!==(q.outboundFlight?'return':'outbound'))fail();
 let outbound:FlightOption[];
 if(data.phase==='outbound')outbound=data.options.map(row=>({...normalizeLeg(row,q.depart,q.origin,q.destination,q.returnDate!==null,q.returnDate===null),...faresNotRead(row,'outbound')}));
 else{
  const selected=normalizeLeg(data.selectedOutbound!,q.depart,q.origin,q.destination,true);
  if(selected.segments.map(s=>s.flightNumber).join(',')!==q.outboundFlight||!selected.fares.some(f=>f.product===q.outboundFare&&f.available))fail();
  outbound=data.options.map(row=>{const back=normalizeLeg(row,q.returnDate!,q.destination,q.origin,false);return {...selected,returnSegments:back.segments,returnDurationMinutes:back.durationMinutes,...(back.layoverMinutes?{returnLayoverMinutes:back.layoverMinutes}:{}),...(back.detailsNotRead?{returnDetailsNotRead:true as const}:{}),fares:back.fares,...faresNotRead(row,'return')};});
 }
 return {query,outbound,searchedAt,...(data.captureFilters?{captureFilters:data.captureFilters}:{}),coverage:q.returnDate===null?'complete':data.phase==='outbound'?'initial-results':'return-results',warnings:[
  'Delta search is experimental.',
  `Times are local to each airport. Prices are displayed USD ${q.returnDate===null?'one-way':'round-trip'} totals per passenger including taxes and fees.`,
  ...(q.returnDate!==null&&data.phase==='outbound'?['Outbound prices start from the cheapest compatible return. Select outbound flight numbers and an exact fare product to get return choices.']:q.returnDate===null?[]:[
   'Outbound fare is the selection used to reach these returns, not a guarantee of the final trip experience.',
  ]),
  ...(q.returnDate===null?[]:['Delta applies the fare experience to the entire trip. A return in a different experience may change the outbound experience and price; confirm the final experience on Delta before booking.']),
  'Cabin filters group Main Basic as Saver, Main Classic/Extra, Comfort and Premium Select as Main, and First as First. Mixed cabin filters must match every advertised tier, preserving the native Basic restriction. Exact names preserve experience differences.',
 ]};
}
