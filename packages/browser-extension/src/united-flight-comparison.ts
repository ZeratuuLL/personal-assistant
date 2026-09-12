import {validAuxiliary,validIssues,validUnhandled,validCandidateReasons,validIgnored,selectUnitedPhaseObservation} from './united-flight-selection.js';
import {displayedUnitedProducts,normalizeUnitedCandidate,normalizeUnitedPrice,normalizeUnitedSegments,responseClock as clock,responseInstant as instant} from './united-flight-candidate.js';
import {type UnitedCandidateReason,type UnitedUnhandledEvent,type UnitedSchemaIssue,type UnitedAuxiliaryEvent} from './united-flight-observer.js';
import {exactKeys} from './protocol.js';
import {unitedProducts,type UnitedSearchQuery,type UnitedRow,type UnitedSegment,type UnitedFare} from './united-search-protocol.js';
import type {ObservedFlight,ObservedProduct,ObservedSegment} from './united-flight-observer.js';
export const unitedComparisonReasons=['not-observed','invalid-observation','request-limit','ambiguous','incomplete','oversize','http-error','unsupported-wire','malformed','meta-invalid','flight-invalid','fares-invalid','progress-invalid','unknown-event','provider-error','metadata','rows','segments','operator','families','prices','unsupported-price','duplicate-flight','duplicate-product'] as const;
export interface UnitedResponseComparison {
 phase:'outbound'|'return';state:'matched'|'mismatch'|'unobserved'|'incomplete'|'ambiguous';wire:'sse'|'ndjson'|'unknown';
 requests:number;responses:number;events:number;responseRows:number;domRows:number;comparedFares:number;skippedFareRows:number;
 buildMatched:boolean;ignoredEvents:UnitedUnhandledEvent[];ignoredCount:number;candidateEligible:boolean;eligibleRows:number;ineligibleRows:number;candidateReasons:UnitedCandidateReason[];
 auxiliaryEvents:UnitedAuxiliaryEvent[];schemaIssues:UnitedSchemaIssue[];unhandledEvents:UnitedUnhandledEvent[];metadata:boolean|null;rows:boolean|null;segments:boolean|null;families:boolean|null;prices:boolean|null;reasons:typeof unitedComparisonReasons[number][];
}
const validUnhandledList=(v:unknown):v is UnitedUnhandledEvent[]=>Array.isArray(v)&&v.length<=2&&new Set(v).size===v.length&&v.every(validUnhandled);
const fields=['buildMatched','ignoredEvents','ignoredCount','candidateEligible','eligibleRows','ineligibleRows','candidateReasons','phase','state','wire','requests','responses','events','responseRows','domRows','comparedFares','skippedFareRows','auxiliaryEvents','schemaIssues','unhandledEvents','metadata','rows','segments','families','prices','reasons'];
export function validUnitedResponseComparisons(value:unknown):value is UnitedResponseComparison[]{
 return Array.isArray(value)&&value.length<=2&&new Set(value.map(v=>v?.phase)).size===value.length&&value.every(v=>exactKeys(v,fields)&&
  ['outbound','return'].includes(String(v.phase))&&['matched','mismatch','unobserved','incomplete','ambiguous'].includes(String(v.state))&&['sse','ndjson','unknown'].includes(String(v.wire))&&
  Object.entries({requests:3,responses:2,events:4096,responseRows:50,domRows:250,comparedFares:2250,skippedFareRows:250,ignoredCount:4096,eligibleRows:50,ineligibleRows:50}).every(([k,max])=>Number.isInteger(v[k])&&Number(v[k])>=0&&Number(v[k])<=max)&&
  typeof v.buildMatched==='boolean'&&typeof v.candidateEligible==='boolean'&&validIgnored(v.ignoredEvents)&&validCandidateReasons(v.candidateReasons)&&
  Number(v.ignoredCount)<=Number(v.events)&&Number(v.eligibleRows)+Number(v.ineligibleRows)===Number(v.responseRows)&&
  (!v.candidateEligible||(v.buildMatched&&v.state==='matched'&&v.ineligibleRows===0&&v.eligibleRows===v.domRows&&v.candidateReasons.length===0&&Number(v.comparedFares)>0&&Number(v.eligibleRows)>0&&['metadata','rows','segments','families','prices'].every(k=>v[k]===true)))&&
  validAuxiliary(v.auxiliaryEvents)&&validIssues(v.schemaIssues)&&validUnhandledList(v.unhandledEvents)&&['metadata','rows','segments','families','prices'].every(k=>v[k]===null||typeof v[k]==='boolean')&&Array.isArray(v.reasons)&&v.reasons.length<=unitedComparisonReasons.length&&new Set(v.reasons).size===v.reasons.length&&v.reasons.every(r=>unitedComparisonReasons.includes(r as typeof unitedComparisonReasons[number])));
}
export type UnitedComparisonRow=UnitedRow&{segments:UnitedSegment[];fares:UnitedFare[]|null};
const segmentId=(s:ObservedSegment)=>[s.origin,s.destination,clock(s.departure),clock(s.arrival),s.flightNumber];
const domId=(d:UnitedComparisonRow)=>JSON.stringify([d.origin,d.destination,d.departureTime,d.arrivalTime,d.arrivalDate,d.segments.map(s=>s.flightNumber)]);
const responseId=(f:ObservedFlight)=>{const a=f.segments[0]!,z=f.segments.at(-1)!;return JSON.stringify([a.origin,z.destination,clock(a.departure),clock(z.arrival),z.arrival.slice(0,10),f.segments.map(s=>s.flightNumber)]);};

/** Projected responses stay private to the extension. Only finite evidence escapes. */
export function compareUnitedFlightObservation(value:unknown,q:UnitedSearchQuery,phase:'outbound'|'return',dom:UnitedComparisonRow[]):UnitedResponseComparison {
 const out:UnitedResponseComparison={buildMatched:false,ignoredEvents:[],ignoredCount:0,candidateEligible:false,eligibleRows:0,ineligibleRows:0,candidateReasons:[],phase,state:'unobserved',wire:'unknown',requests:0,responses:0,events:0,responseRows:0,domRows:dom.length,comparedFares:dom.reduce((n,d)=>n+(d.fares?.length??0),0),skippedFareRows:dom.filter(d=>d.fares===null).length,auxiliaryEvents:[],schemaIssues:[],unhandledEvents:[],metadata:null,rows:null,segments:null,families:null,prices:null,reasons:[]};
 const reason=(r:UnitedResponseComparison['reasons'][number])=>{if(!out.reasons.includes(r))out.reasons.push(r);};
 try{
  const selection=selectUnitedPhaseObservation(value,q,phase);
  if(!selection.observation){reason(selection.reason??'invalid-observation');return out;}
  const observation=selection.observation;
  out.auxiliaryEvents=[...new Set(observation.responses.flatMap(r=>r.auxiliary))];
  out.unhandledEvents=[...new Set(observation.responses.flatMap(r=>r.unhandledEvent===null?[]:[r.unhandledEvent]))];
  out.ignoredEvents=[...new Set(observation.responses.flatMap(r=>r.ignoredEvents))];out.ignoredCount=observation.responses.reduce((n,r)=>n+r.ignoredCount,0);
  for(const issue of observation.responses.flatMap(r=>r.schemaIssues))if(out.schemaIssues.length<64&&!out.schemaIssues.some(i=>i.field===issue.field&&i.kind===issue.kind))out.schemaIssues.push(issue);
  out.requests=observation.requests;out.responses=observation.responses.length;out.events=observation.responses.reduce((n,r)=>n+r.events,0);
  if(!selection.response){
   if(selection.reason==='request-limit'||selection.reason==='ambiguous'){out.state='ambiguous';reason(selection.reason);return out;}
   if(selection.reason==='not-observed'){reason('not-observed');return out;}
   out.metadata=selection.reason==='metadata'?false:null;out.state=out.metadata===false?'mismatch':'incomplete';reason(selection.reason??'incomplete');
   for(const r of observation.responses)if(r.state!=='pending'&&r.state!=='complete')reason(r.state);
   return out;
  }
  const response=selection.response;out.metadata=true;out.wire=response.wire;out.responseRows=response.flights.length;
  out.buildMatched=response.buildMatched;
  const selected=phase==='outbound'&&q.outboundFlight;
  const required=selected?dom.filter(d=>d.segments.map(s=>s.flightNumber).join(',')===q.outboundFlight):dom;
  const priced=dom.filter(d=>d.fares!==null&&d.fares.length>0);
  if(!required.length||(selected&&required.length!==1)||required.some(d=>!d.fares?.length)||priced.length!==required.length)out.candidateReasons.push('fare-coverage');
  if(!response.buildMatched)out.candidateReasons.push('build');
  for(const f of response.flights){const normalized=normalizeUnitedCandidate(f,response.families,phase);
   if(response.buildMatched&&normalized.candidate)out.eligibleRows++;else out.ineligibleRows++;
   for(const r of normalized.reasons)if(!out.candidateReasons.includes(r))out.candidateReasons.push(r);
  }
  const complete=selection.complete;
  if(!complete){out.state='incomplete';reason(response.state==='complete'||response.state==='pending'?'incomplete':response.state);if(!response.flights.length)return out;}
  else out.state='matched';
  // Partial flags describe the projected set only; incomplete remains incomplete.
  out.rows=true;out.segments=true;out.families=true;out.prices=true;
  const rows=new Map<string,ObservedFlight>();
  for(const f of response.flights){const id=responseId(f);if(rows.has(id)){out.rows=false;reason('duplicate-flight');}rows.set(id,f);}
  if(rows.size!==dom.length||new Set(dom.map(domId)).size!==dom.length){out.rows=false;reason('rows');}
  for(const d of dom){
   const f=rows.get(domId(d));if(!f){out.rows=false;out.segments=false;if(d.fares){out.families=false;out.prices=false;}reason('rows');continue;}
   const first=f.segments[0]!,last=f.segments.at(-1)!;
   if(first.departure.slice(0,10)!==(phase==='outbound'?q.depart:q.returnDate)||d.durationMinutes!==f.minutes||d.stops!==f.segments.length-1||(instant(last.arrival,last.destinationOffset)-instant(first.departure,first.originOffset))/60000!==f.minutes){out.rows=false;reason('rows');}
   const normalizedSegments=normalizeUnitedSegments(f);if(!normalizedSegments){out.segments=false;reason('segments');}
   for(const [index,s] of f.segments.entries()){
    const actual=d.segments[index],previous=f.segments[index-1];
    const connection=normalizedSegments?.[index]?.connectionMinutes;
    const days=normalizedSegments?.[index]?.arrivalDayOffset;
    if(!actual||JSON.stringify(segmentId(s))!==JSON.stringify([actual.origin,actual.destination,actual.departureTime,actual.arrivalTime,actual.flightNumber])||actual.durationMinutes!==s.minutes||(instant(s.arrival,s.destinationOffset)-instant(s.departure,s.originOffset))/60000!==s.minutes||actual.arrivalDayOffset!==days||actual.connectionMinutes!==connection||(previous&&previous.destination!==s.origin)){out.segments=false;reason('segments');}
    if(actual&&actual.operatingAirline!==s.operator){out.segments=false;reason('operator');}
   }
   if(d.segments.length!==f.segments.length){out.segments=false;reason('segments');}
   if(!d.fares)continue;
   const products=displayedUnitedProducts(f);
   if(response.families.some(p=>!Object.values(unitedProducts).includes(p as typeof unitedProducts[keyof typeof unitedProducts]))){out.families=false;reason('families');}
   for(const parent of f.products){
    if([parent,...parent.nested].some(p=>!response.families.includes(p.family))) {out.families=false;reason('families');}
    if(parent.nested.some(p=>p.nested.length)){out.families=false;reason('families');}

   }
   const mapped=new Map<string,ObservedProduct>();
   for(const p of products){if(mapped.has(p.family)){out.families=false;reason('duplicate-product');}mapped.set(p.family,p);if(!response.families.includes(p.family)||!Object.values(unitedProducts).includes(p.family as typeof unitedProducts[keyof typeof unitedProducts])){out.families=false;reason('families');}}
   const expected=d.fares.map(f=>unitedProducts[f.product]);
   if(mapped.size!==expected.length||expected.some(f=>!mapped.has(f))){out.families=false;reason('families');}
   for(const fare of d.fares){
    const product=mapped.get(unitedProducts[fare.product]);if(!product){out.prices=false;reason('prices');continue;}
    const normalized=normalizeUnitedPrice(product);
    if(normalized.amount===null){out.prices=false;reason('unsupported-price');continue;}
    if(normalized.amount!==fare.amount||fare.from!==(phase==='outbound')){out.prices=false;reason('prices');}
   }
  }
  if(complete&&[out.rows,out.segments,out.families,out.prices].includes(false))out.state='mismatch';
  out.candidateEligible=out.state==='matched'&&out.buildMatched&&out.ineligibleRows===0&&out.eligibleRows>0&&out.eligibleRows===dom.length&&out.candidateReasons.length===0;
  return out;
 }catch{return {...out,candidateEligible:false,state:'unobserved',metadata:null,rows:null,segments:null,families:null,prices:null,reasons:['invalid-observation']};}
}
