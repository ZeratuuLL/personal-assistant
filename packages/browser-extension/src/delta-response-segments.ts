import {deltaCurrencyRows,deltaCurrencyIdentities} from './delta-currency-proof.js';
import {validDeltaCapture,type DeltaSearchQuery} from './delta-search-protocol.js';
import {validDeltaDomRow,validDeltaDomSegment,type DeltaDomRow,type DeltaDomSegment,type DeltaDomSearchFailure} from './delta-dom-search-protocol.js';
import {civilMinutes,normalizeAirportLocalLeg} from '../../flight-harness/src/providers/airport-local.js';

const rowSignature=(row:DeltaDomRow,date:string)=>JSON.stringify([row.origin,row.destination,date,row.departureTime,row.arrivalDate,row.arrivalTime,row.durationMinutes,row.stops,row.flightNumbers]);
// Strict local timestamps only: never reinterpret a UTC/offset timestamp as a
// local clock or silently discard seconds that the displayed rows cannot prove.
function local(value:string):{date:string;time:string}|undefined {
 if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::00(?:\.0{1,3})?)?$/.test(value))return;
 const date=value.slice(0,10),time=value.slice(11,16),minutes=civilMinutes(date,time);
 if(!Number.isFinite(minutes)||new Date(minutes*60000).toISOString().slice(0,16)!==date+'T'+time)return;
 return {date,time};
}
// Use only this document's already observed, query-correlated flight response.
// A complete flight-set match is mandatory; never fill a partial map with guesses.
function completeResponseSegments(value:unknown,query:DeltaSearchQuery,phase:'outbound'|'return',rows:DeltaDomRow[],onRefusal?:(reason:DeltaDomSearchFailure)=>void):Map<string,DeltaDomSegment[]>|undefined {
 const refuse=(reason:DeltaDomSearchFailure):undefined=>{onRefusal?.(reason);return undefined;};
 if(!validDeltaCapture(value)||!rows.length||rows.length>50||!rows.every(row=>validDeltaDomRow(row)))return refuse('details-response-invalid');
 const proof=deltaCurrencyRows(value,query,phase);if(!proof)return refuse('details-response-query-currency');
 const date=phase==='outbound'?query.depart:query.returnDate!;
 const signatures=rows.map(row=>rowSignature(row,date));
 if(new Set(signatures).size!==rows.length||new Set(rows.map(row=>row.key)).size!==rows.length||JSON.stringify([...signatures].sort())!==JSON.stringify(proof))return refuse('details-response-flight-set');
 const bySignature=new Map(rows.map(row=>[rowSignature(row,date),row]));
 const result=new Map<string,DeltaDomSegment[]>();
 const origin=phase==='outbound'?query.origin:query.destination,destination=phase==='outbound'?query.destination:query.origin;
 for(const offer of value.offers){
  const trips=offer.trips.filter(t=>t.origin===origin&&t.destination===destination&&t.departure.slice(0,10)===date);
  if(trips.length!==1)return refuse('details-response-trip-match');const trip=trips[0]!;
  const start=local(trip.departure),end=local(trip.arrival);if(!start||!end)return refuse('details-response-trip-time');
  const row=bySignature.get(JSON.stringify([origin,destination,date,start.time,end.date,end.time,trip.durationMinutes,trip.stops,trip.segments.map(s=>s.marketingCarrier!+s.flightNumber!)]));
  if(!row||trip.segments.length!==row.flightNumbers.length)return refuse('details-response-trip-match');
  const segments:DeltaDomSegment[]=[];
  for(const [index,segment]of trip.segments.entries()){
   const departure=local(segment.departure),arrival=local(segment.arrival),leg=segment.legs[0];
   if(!departure||!arrival)return refuse('details-response-segment-time');
   if(segment.legs.length!==1||!leg)return refuse('details-response-leg-count');
   if(leg.durationMinutes===null||leg.durationMinutes<1)return refuse('details-response-leg-duration-missing');
   // Delta's query selects elapsed duration on the leg, not its parent segment.
   // An explicitly supplied parent value must still agree with the sole leg.
   if(segment.durationMinutes!==null&&(segment.durationMinutes<1||leg.durationMinutes!==segment.durationMinutes))return refuse('details-response-leg-duration-mismatch');
   const legDeparture=local(leg.departure),legArrival=local(leg.arrival);
   if(leg.origin!==segment.origin||leg.destination!==segment.destination||!legDeparture||!legArrival||legDeparture.date!==departure.date||legDeparture.time!==departure.time||legArrival.date!==arrival.date||legArrival.time!==arrival.time)return refuse('details-response-leg-route-time');
   const previous=segments.at(-1);
   const derived:DeltaDomSegment={origin:segment.origin,destination:segment.destination,departureDate:departure.date,departureTime:departure.time,arrivalDate:arrival.date,arrivalTime:arrival.time,durationMinutes:leg.durationMinutes,
    connectionMinutes:previous?civilMinutes(departure.date,departure.time)-civilMinutes(previous.arrivalDate,previous.arrivalTime):null,
    flightNumber:segment.marketingCarrier!+segment.flightNumber!,operatingAirline:null};
   if(!validDeltaDomSegment(derived)||derived.flightNumber!==row.flightNumbers[index]||previous&&previous.destination!==derived.origin)return refuse('details-response-segment-invalid');
   segments.push(derived);
  }
  try{normalizeAirportLocalLeg(row,segments,date,origin,destination,[]);}catch{return refuse('details-response-normalization');}
  const existing=result.get(row.key);
  if(existing&&JSON.stringify(existing)!==JSON.stringify(segments))return refuse('details-response-conflict');
  result.set(row.key,segments);
 }
 return result.size===rows.length?result:refuse('details-response-partial');
}

// Validate only retained rows; unrelated offers cannot force extra DOM reads.
// A conflicting/missing row has no map entry and takes the existing DOM fallback.
export function deltaResponseSegments(value:unknown,query:DeltaSearchQuery,phase:'outbound'|'return',rows:DeltaDomRow[],onRefusal?:(reason:DeltaDomSearchFailure,rowKey?:string)=>void):Map<string,DeltaDomSegment[]>|undefined {
 if(!validDeltaCapture(value)||!rows.length||rows.length>50||!rows.every(row=>validDeltaDomRow(row))||new Set(rows.map(row=>row.key)).size!==rows.length){onRefusal?.('details-response-invalid');return;}
 if(!deltaCurrencyIdentities(value,query,phase)){onRefusal?.('details-response-query-currency');return;}
 const date=phase==='outbound'?query.depart:query.returnDate!,result=new Map<string,DeltaDomSegment[]>();
 if(new Set(rows.map(row=>rowSignature(row,date))).size!==rows.length){onRefusal?.('details-response-flight-set');return;}
 for(const row of rows){
  const offers=value.offers.filter(offer=>offer.trips.some(trip=>trip.origin===row.origin&&trip.destination===row.destination&&trip.departure.slice(0,10)===date&&JSON.stringify(trip.segments.map(s=>(s.marketingCarrier??'')+(s.flightNumber??'')))===JSON.stringify(row.flightNumbers)));
  const matched=completeResponseSegments({...value,offers},query,phase,[row],reason=>onRefusal?.(reason,row.key))?.get(row.key);
  if(matched)result.set(row.key,matched);
 }
 return result.size?result:undefined;
}
