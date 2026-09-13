import {selectUnitedPhaseObservation} from './united-flight-selection.js';
import {unitedProducts,unitedProductCabin,validUnitedPageResult,validUnitedOption,type UnitedSearchQuery,type UnitedRow,type UnitedOption,type UnitedFare,type UnitedSegment} from './united-search-protocol.js';
import type {ObservedFlight,ObservedProduct,UnitedCandidateReason} from './united-flight-observer.js';

const cashTypes=['Fare','Fee','APDDIFF','Tax'];
const productFor=(family:string)=>Object.entries(unitedProducts).find(([,value])=>value===family)?.[0] as UnitedFare['product']|undefined;
export const responseClock=(stamp:string)=>stamp.slice(11,16);
export const responseCivil=(stamp:string)=>Date.parse(stamp.replace(' ','T')+':00Z');
export const responseInstant=(stamp:string,offset:number)=>responseCivil(stamp)-offset*3600000;

/** Pure candidate conversion. No browser actions, raw payloads, cache or trust state. */
export function normalizeUnitedPrice(product:ObservedProduct):{amount:number|null;reason:UnitedCandidateReason|null}{
 if(!product.prices.length)return {amount:null,reason:'unavailable'};
 if(product.prices.some(p=>!cashTypes.includes(p.type)))return {amount:null,reason:'price-component'};
 if(product.prices[0]!.currency!=='USD'||product.prices.some(p=>p.currency!==null&&p.currency!=='USD'))return {amount:null,reason:'currency'};
 const amount=product.prices.reduce((n,p)=>n+p.amount,0);
 if(product.prices.some(p=>!Number.isSafeInteger(p.amount)||p.amount<0)||!Number.isSafeInteger(amount)||amount<=0||amount>10000000)return {amount:null,reason:'amount'};
 return {amount,reason:null};
}
export function displayedUnitedProducts(flight:ObservedFlight):ObservedProduct[]{
 const products:ObservedProduct[]=[];
 for(const parent of flight.products){
  const nested=[...(parent.group?[parent]:[]),...parent.nested];
  products.push(...(nested.length?nested.filter(p=>!p.hidden):[parent]));
 }
 return products;
}
export function normalizeUnitedSegments(flight:ObservedFlight):UnitedSegment[]|null{
 const segments:UnitedSegment[]=[];
 for(const [index,s] of flight.segments.entries()){
  const previous=flight.segments[index-1];
  const connection=previous?(responseInstant(s.departure,s.originOffset)-responseInstant(previous.arrival,previous.destinationOffset))/60000:null;
  const days=(responseCivil(s.arrival.slice(0,10)+' 00:00')-responseCivil(s.departure.slice(0,10)+' 00:00'))/86400000;
  if(!Number.isInteger(days)||days<0||days>7||!Number.isSafeInteger(s.minutes)||s.minutes<=0||
   (responseInstant(s.arrival,s.destinationOffset)-responseInstant(s.departure,s.originOffset))/60000!==s.minutes||
   (connection!==null&&(!Number.isSafeInteger(connection)||connection<0||connection>10080))||
   (previous&&previous.destination!==s.origin))return null;
  segments.push({origin:s.origin,destination:s.destination,departureTime:responseClock(s.departure),arrivalTime:responseClock(s.arrival),durationMinutes:s.minutes,flightNumber:s.flightNumber,arrivalDayOffset:days,connectionMinutes:connection,operatingAirline:s.operator});
 }
 const first=flight.segments[0],last=flight.segments.at(-1);
 if(!first||!last||(responseInstant(last.arrival,last.destinationOffset)-responseInstant(first.departure,first.originOffset))/60000!==flight.minutes)return null;
 return segments;
}
const cabin=(family:string)=>family.startsWith('MIN-')?'first':family.includes('EPLUS')?'plus':family.startsWith('ECO-PREMIUM')?'premium':'economy';
export interface UnitedFlightCandidate {segments:UnitedSegment[];fares:UnitedFare[]}
export function normalizeUnitedCandidate(flight:ObservedFlight,families:string[],phase:'outbound'|'return'):{candidate:UnitedFlightCandidate|null;reasons:UnitedCandidateReason[]}{
 const reasons:UnitedCandidateReason[]=[...flight.ineligible];
 const reason=(r:UnitedCandidateReason)=>{if(!reasons.includes(r))reasons.push(r);};
 if(flight.segments.length!==1)reason('connections');
 const segments=normalizeUnitedSegments(flight);if(!segments)reason('segments');
 if(families.some(f=>!productFor(f)))reason('unknown-product');
 for(const parent of flight.products){
  const group=[parent,...parent.nested];
  if(group.some(p=>!families.includes(p.family)||!productFor(p.family)))reason('unknown-product');
  if(parent.nested.some(p=>p.nested.length||cabin(p.family)!==cabin(parent.family)))reason('product-group');
 }
 const seen=new Set<string>(),fares:UnitedFare[]=[];
 for(const p of displayedUnitedProducts(flight)){
  const product=productFor(p.family);
  if(!product)reason('unknown-product');
  if(seen.has(p.family))reason('product-group');seen.add(p.family);
  const normalized=normalizeUnitedPrice(p);if(normalized.reason)reason(normalized.reason);
  if(product&&normalized.amount!==null)fares.push({product,amount:normalized.amount,from:phase==='outbound'});
 }
 if(!fares.length)reason('unavailable');
 return {candidate:reasons.length||!segments?null:{segments,fares},reasons};
}

/** Match response data to the existing page-built keys; never create selection tokens. */
export function matchUnitedResponse(value:unknown,query:UnitedSearchQuery,phase:'outbound'|'return',rows:UnitedRow[]):UnitedOption[]|null {
 try{
  if(!validUnitedPageResult({state:'rows',rows}))return null;
  const selection=selectUnitedPhaseObservation(value,query,phase),response=selection.response;
  if(!selection.complete||!response?.buildMatched||response.flights.length!==rows.length||!rows.length)return null;
  if(selection.observation!.responses.some(r=>r.state!=='complete'))return null;
  const candidates=response.flights.map(flight=>({flight,...normalizeUnitedCandidate(flight,response.families,phase)}));
  if(candidates.some(c=>!c.candidate))return null;
  const used=new Set<ObservedFlight>(),options:UnitedOption[]=[];
  for(const row of rows){
   const parts:unknown=JSON.parse(row.key);
   if(!Array.isArray(parts)||parts.length!==9||typeof parts[7]!=='string'||parts[7].length>4096)return null;
   const raw=parts[8];
   if(!Array.isArray(raw)||!raw.length||raw.length>5||raw.some(c=>!['ECO-BASIC','ECONOMY','ECONOMY-MERCH-EPLUS','ECO-PREMIUM','ECO-PREMIUM-BASIC','MIN-BUSINESS-OR-FIRST'].includes(c))||new Set(raw).size!==raw.length||JSON.stringify([...raw].sort())!==JSON.stringify(raw))return null;
   const canonical=raw.map(c=>c==='ECONOMY'?'ECO-BASIC':c==='ECO-PREMIUM-BASIC'?'ECO-PREMIUM':c);if(new Set(canonical).size!==canonical.length)return null;
   const available=raw.filter(c=>c!=='ECO-PREMIUM-BASIC').map(c=>c==='ECONOMY'?'ECO-BASIC':c).sort();if(JSON.stringify(available)!==JSON.stringify([...row.cabins].sort()))return null;
   const number=parts[7].match(/^Flight Number ([A-Z0-9]{2}) (\d{1,4})\. Aircraft .+$/i);
   if(!number||row.stops!==0)return null;
   const flightNumber=(number[1]!+number[2]!).toUpperCase();
   const matching=candidates.filter(c=>c.flight.segments[0]!.flightNumber===flightNumber);
   if(matching.length!==1)return null;
   const {flight,candidate}=matching[0]!;if(!candidate||used.has(flight))return null;
   const segment=flight.segments[0]!;
   if(segment.origin!==(phase==='return'?query.destination:query.origin)||segment.destination!==(phase==='return'?query.origin:query.destination))return null;
   if(segment.departure.slice(0,10)!==(phase==='outbound'?query.depart:query.returnDate))return null;
   const reconstructed=[segment.origin,segment.destination,responseClock(segment.departure),responseClock(segment.arrival),segment.arrival.slice(0,10),flight.minutes,0,parts[7],raw];
   const fromRow=[row.origin,row.destination,row.departureTime,row.arrivalTime,row.arrivalDate,row.durationMinutes,row.stops,parts[7],raw];
   if(JSON.stringify(reconstructed)!==row.key||JSON.stringify(fromRow)!==row.key)return null;
   const groups=new Set(candidate.fares.map(f=>unitedProductCabin(f.product)));
   if(groups.size!==row.cabins.length||row.cabins.some(c=>!groups.has(c)))return null;
   const option={...row,segments:candidate.segments,fares:candidate.fares};if(!validUnitedOption(option))return null;
   used.add(flight);options.push(option);
  }
  return used.size===response.flights.length?options:null;
 }catch{return null;}
}
