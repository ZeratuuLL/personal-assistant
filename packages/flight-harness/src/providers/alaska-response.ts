import { diagnosticStep } from '../diagnostics.js';
import { flightTrace } from '../flight-trace.js';
import { FlightError } from '../errors.js';
import type { Fare, FlightSearch, FlightSegment, SearchResult } from '../types.js';
// Svelte streamed data is a reference table, not a JSON tree. Only decode fields
// needed for query verification and flight output; never carry session IDs forward.
type Obj = Record<string, any>;
/** The parse check that refused the response: a closed, value-free label recorded in the
 * request trace before the usual UNEXPECTED_RESPONSE (C2: three one-way refusals that
 * the trace could not attribute). */
export type AlaskaParseCheck=
  'table-ref'|'text-field'|'number-field'|'segments-shape'|'segment-time'|'response-lines'|'options-table'|
  'options-origin'|'options-destination'|`options-depart-${DateEcho}`|`options-return-${DateEcho}`|'options-points'|'options-adults'|
  'options-children'|'options-lap'|'options-return-route'|`options-trip-${TripEcho}`|'rows-table'|'rows-stations'|'rows-shape'|
  'selected-outbound'|'row-route'|`row-depart-${DateEcho}`|'row-return-route'|`row-return-${DateEcho}`|'row-return-missing'|'selected-return'|
  'returns-query'|'returns-flight'|'returns-json'|'returns-shape';
type DateEcho='empty'|'other-date'|'format';
type TripEcho='1'|'2'|'3'|'other';
/** How an echoed date differs from the requested one, never the value itself. */
const dateEcho=(value:unknown):DateEcho=>value===''||value==null?'empty':typeof value==='string'&&/^\d{4}-\d{2}-\d{2}/.test(value)?'other-date':'format';
const tripEcho=(value:unknown):TripEcho=>value===1||value===2||value===3?String(value) as TripEcho:'other';
const fail=(check:AlaskaParseCheck):never=>{
  flightTrace('read','parse-check','point',{outcome:'failed',cause:check});
  throw new FlightError('UNEXPECTED_RESPONSE');
};
function decode(table:any[],index:number,depth=0):any {
  if(depth>40||!Number.isInteger(index))return fail('table-ref');
  if(index<0)return null;
  if(index>=table.length)return fail('table-ref');
  const value=table[index];
  if(Array.isArray(value))return value.map(x=>typeof x==='number'?decode(table,x,depth+1):x);
  if(value&&typeof value==='object'){
    const out:Obj=Object.create(null);
    for(const [k,v]of Object.entries(value)){
      if(/id$|token|cookie|hash|session|url|traveler|account|email/i.test(k))continue;
      out[k]=decode(table,v as number,depth+1);
    }return out;
  }
  return value;
}
const text=(v:any):string=>typeof v==='string'?v:fail('text-field');
const number=(v:any):number=>typeof v==='number'&&Number.isFinite(v)&&v>=0?v:fail('number-field');
function segments(raw:any):FlightSegment[]{
  if(!Array.isArray(raw)||!raw.length)return fail('segments-shape');
  return raw.map((s:Obj)=>{
    const carrier=s.publishingCarrier;
    const departure=text(s.departureTime),arrival=text(s.arrivalTime);
    if(!/T\d{2}:\d{2}:\d{2}(?:Z|[+-]\d{2}:\d{2})$/.test(departure)||!Number.isFinite(Date.parse(departure))||!Number.isFinite(Date.parse(arrival)))fail('segment-time');
    return {marketingAirline:text(carrier.carrierFullName),flightNumber:`${text(carrier.carrierCode)} ${number(carrier.flightNumber)}`,
      operatingAirline:typeof s.operationalDisclosure==='string'?s.operationalDisclosure.replace(/^Operated by /,''):undefined,
      // Publishing carrier does not establish the operating airline.
      operatingCarrier:s.operationalDisclosure==='Operated by Alaska'?'AS':undefined,
      origin:text(s.departureStation),destination:text(s.arrivalStation),departure,arrival};
  });
}
// Inspect only format and fixed challenge markers; never log the response body.
export function requireFlightData(raw:string):void {
  if(!/^\s*</.test(raw))return;
  diagnosticStep('response-html');
  if(/enable javascript/i.test(raw)&&/challenge/i.test(raw) || /captcha|verify (?:that )?you(?:'re| are) human/i.test(raw)) {
    diagnosticStep('response-access-challenge');
    throw new FlightError('ACCESS_CHALLENGE');
  }
  throw new FlightError('NON_JSON_RESPONSE');
}
export function parseAlaskaResponse(raw:string,query:FlightSearch,searchedAt=new Date().toISOString(),currency?:string):SearchResult {
  requireFlightData(raw);
  let chunks:any[];try{chunks=raw.trim().split('\n').map(line=>JSON.parse(line));}catch{return fail('response-lines');}
  const tables=chunks.flatMap(c=>Array.isArray(c.nodes)?c.nodes.filter((n:any)=>Array.isArray(n?.data)).map((n:any)=>n.data):Array.isArray(c.data)?[c.data]:[]);
  const optionsTable=tables.find(t=>t[0]?.searchOptions!==undefined);if(!optionsTable)return fail('options-table');
  const opts=decode(optionsTable,optionsTable[0].searchOptions);
  // The page's echo of the search it ran, checked field by field in the original order.
  if(opts.cities?.[0]?.from!==query.origin)return fail('options-origin');
  if(opts.cities?.[0]?.to!==query.destination)return fail('options-destination');
  if(opts.dates?.[0]!==query.depart)return fail(`options-depart-${dateEcho(opts.dates?.[0])}`);
  if(query.returnDate&&opts.dates?.[1]!==query.returnDate)return fail(`options-return-${dateEcho(opts.dates?.[1])}`);
  if(Boolean(opts.usePoints)!==query.points)return fail('options-points');
  if(opts.adults!==query.adults)return fail('options-adults');
  if(opts.children?.seat!==query.children)return fail('options-children');
  if(opts.children?.lap!==0)return fail('options-lap');
  if(query.returnDate&&(opts.cities?.[1]?.from!==query.destination||opts.cities?.[1]?.to!==query.origin))return fail('options-return-route');
  if(!query.returnDate&&opts.tripType!==1)return fail(`options-trip-${tripEcho(opts.tripType)}`);
  const t=tables.find(t=>t[0]?.rows!==undefined&&t[0]?.departureStation!==undefined);if(!t)return fail('rows-table');
  const root=t[0];if(t[root.departureStation]!==query.origin||t[root.arrivalStation]!==query.destination)return fail('rows-stations');
  const rows=decode(t,root.rows);if(!Array.isArray(rows))return fail('rows-shape');
  const outbound=normalizeRows(rows,query,undefined,currency);
  return {query,outbound,searchedAt,coverage:'initial-results',warnings:[
    query.returnDate ? 'Initial search candidates only; return alternatives and final selected-itinerary prices are not verified.' :
      'Search candidates only; final selected-itinerary prices are not verified.',
    ...(!currency?['The response does not specify currency; cash amounts are unverified currency and excluded by currency-specific price filters.']:[]),
    ...(query.adults+query.children>1?['Prices are group totals divided by passenger count, labeled average per person; individual passenger fares may differ.']:[]),
  ]};
}

function normalizeRows(rows:Obj[],query:FlightSearch,selected?: import("../types.js").FlightOption,currency?:string): import("../types.js").FlightOption[] {
  return rows.map((r:Obj)=>{
    const outboundSegments=segments(selected ? r.allSegments?.find((s:Obj)=>s.slice===0)?.segments : r.segments);
    if(selected && JSON.stringify(outboundSegments)!==JSON.stringify(selected.segments))fail('selected-outbound');
    const slices=r.allSegments;
    const returnRaw=Array.isArray(slices)?slices.find((s:Obj)=>s.slice===1)?.segments:undefined;
    const returnSegments=query.returnDate&&returnRaw?segments(returnRaw):undefined;
    if(outboundSegments[0]!.origin!==query.origin||outboundSegments.at(-1)!.destination!==query.destination)fail('row-route');
    if(!outboundSegments[0]!.departure.startsWith(query.depart))fail(`row-depart-${dateEcho(outboundSegments[0]!.departure)}`);
    if(returnSegments&&(returnSegments[0]!.origin!==query.destination||returnSegments.at(-1)!.destination!==query.origin))fail('row-return-route');
    if(returnSegments&&!returnSegments[0]!.departure.startsWith(query.returnDate!))fail(`row-return-${dateEcho(returnSegments[0]!.departure)}`);
    if(query.returnDate&&!returnSegments)fail('row-return-missing');
    if(selected && JSON.stringify(segments(r.segments))!==JSON.stringify(returnSegments))fail('selected-return');
    const fares:Fare[]=Object.entries(r.solutions??{}).map(([product,raw])=>{
      const s=raw as Obj;const tier=product==='SAVER'?'Saver':['MAIN','REFUNDABLE_MAIN','PREMIUM','REFUNDABLE_PREMIUM'].includes(product)?'Main':['FIRST','REFUNDABLE_FIRST'].includes(product)?'First':undefined;
      if(!s)return {product,available:false};
      const standard=product==='MAIN'&&!s.mixedCabin?{standard:true as const}:{};
      const cash=s.allPaxTotal==null?undefined:number(s.allPaxTotal)/(query.adults+query.children);
      const points=s.allPaxPoints==null?undefined:number(s.allPaxPoints)/(query.adults+query.children);
      return {product:product.toLowerCase().replace(/(^|_)([a-z])/g,(_,sep,c)=>`${sep?' ':''}${c.toUpperCase()}`),tier:s.mixedCabin?undefined:tier,...standard,
        available:s.seatsRemaining>0,cash,points,currency,
        priceKind:query.returnDate&&!selected?'starting-from':'itinerary',
        priceBasis:query.adults+query.children===1?'per-person':'average-per-person',priceScope:query.returnDate?'round-trip':'one-way',
        indicators:[...(s.mixedCabin?['Mixed cabin']:[]),...(s.refundable?['Refundable']:[])]};
    });
    const duration=selected ? number(selected.durationMinutes) : number(r.duration);
    return {segments:outboundSegments,returnSegments,returnDurationMinutes:selected?number(r.duration):undefined,durationMinutes:duration,duration:`${Math.floor(duration/60)}h ${duration%60}m`,stops:outboundSegments.length-1,fares};
  });
}

export function parseAlaskaReturns(raw:string, query:FlightSearch, selected:import('../types.js').FlightOption, searchedAt=new Date().toISOString(), currency?:string):SearchResult {
  if(!query.returnDate || !query.outboundFlight || !query.outboundFare)fail('returns-query');
  if(selected.segments.map(s=>s.flightNumber.replace(/\s+/g,'')).join(',')!==query.outboundFlight)fail('returns-flight');
  requireFlightData(raw);
  let response:Obj;try{response=JSON.parse(raw);}catch{diagnosticStep('response-invalid-json');return fail('returns-json');}
  if(response.departureStation!==query.destination || response.arrivalStation!==query.origin || !Array.isArray(response.rows))fail('returns-shape');
  const outbound=normalizeRows(response.rows,query,selected);
  // normalizeRows explicitly selects fields; source session and solution IDs never escape.
  for(const option of outbound)for(const fare of option.fares)fare.currency=currency;
  return {query,outbound,searchedAt,coverage:'return-results',warnings:[
    'Return choices are for the explicitly selected outbound flight and fare only; no cart or booking was created.',
    'Displayed round-trip amounts can change before checkout.',
    ...(!currency?['Currency is unverified; currency-specific price filters exclude these amounts.']:[]),
    ...(query.adults+query.children>1?['Prices are group averages per person; individual passenger fares may differ.']:[]),
  ]};
}
