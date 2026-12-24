import {unitedCandidateReasons,unitedAuxiliaryEvents,unitedSchemaFields,unitedSchemaKinds,unitedUnhandledEvents,type UnitedCandidateReason,type UnitedAuxiliaryEvent,type UnitedSchemaIssue,type UnitedUnhandledEvent,type UnitedObservation,type ObservedResponse} from './observer.js';
import {exactKeys} from '../../../../browser-extension/src/protocol.js';
import type {UnitedSearchQuery} from './protocol.js';
export const validAuxiliary=(v:unknown):v is UnitedAuxiliaryEvent[]=>Array.isArray(v)&&v.length<=10&&new Set(v).size===v.length&&v.every(n=>unitedAuxiliaryEvents.includes(n));
export const validIssues=(v:unknown):v is UnitedSchemaIssue[]=>Array.isArray(v)&&v.length<=64&&new Set(v.map(i=>JSON.stringify(i&&[i.field,i.kind]))).size===v.length&&v.every(i=>exactKeys(i,['field','kind'])&&unitedSchemaFields.includes(i.field as UnitedSchemaIssue['field'])&&unitedSchemaKinds.includes(i.kind as UnitedSchemaIssue['kind']));
export const validUnhandled=(v:unknown):v is UnitedUnhandledEvent=>unitedUnhandledEvents.includes(v as UnitedUnhandledEvent);
export const validCandidateReasons=(v:unknown):v is UnitedCandidateReason[]=>Array.isArray(v)&&v.length<=unitedCandidateReasons.length&&new Set(v).size===v.length&&v.every(r=>unitedCandidateReasons.includes(r));
export const validIgnored=(v:unknown):v is UnitedUnhandledEvent[]=>Array.isArray(v)&&v.length<=unitedUnhandledEvents.length&&new Set(v).size===v.length&&v.every(validUnhandled);
const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const text=(v:unknown,max=160)=>typeof v==='string'&&v.length<=max&&!/[\x00-\x1f\x7f-\x9f]/.test(v);
const number=(v:unknown,min:number,max:number)=>typeof v==='number'&&Number.isFinite(v)&&v>=min&&v<=max;
const list=(v:unknown,max:number,check:(v:unknown)=>boolean)=>Array.isArray(v)&&v.length<=max&&v.every(check);
const leg=(v:unknown)=>exactKeys(v,['origin','destination','departDate'])&&text(v.origin,3)&&text(v.destination,3)&&text(v.departDate,10);
export function validObservation(v:unknown):v is UnitedObservation{
 if(!exactKeys(v,['requests','responses'])||!Number.isInteger(v.requests)||!number(v.requests,0,3)||!Array.isArray(v.responses)||v.responses.length>2)return false;
 return v.responses.every(r=>{
  if(!exactKeys(r,['buildMatched','ignoredEvents','ignoredCount','state','wire','events','auxiliary','schemaIssues','unhandledEvent','meta','families','completed','flights'])||!['pending','complete','incomplete','oversize','http-error','unsupported-wire','malformed','meta-invalid','flight-invalid','fares-invalid','progress-invalid','unknown-event','provider-error'].includes(String(r.state))||!['unknown','sse','ndjson'].includes(String(r.wire))||!Number.isInteger(r.events)||!number(r.events,0,2048))return false;
  if(typeof r.buildMatched!=='boolean'||!validIgnored(r.ignoredEvents)||!Number.isSafeInteger(r.ignoredCount)||!number(r.ignoredCount,0,Number(r.events))||Number(r.ignoredCount)<r.ignoredEvents.length||((r.ignoredCount===0)!==(r.ignoredEvents.length===0))||(r.ignoredEvents.length>0&&r.unhandledEvent!==r.ignoredEvents[0]))return false;
  if(!validAuxiliary(r.auxiliary)||!validIssues(r.schemaIssues)||(r.unhandledEvent!==null&&!validUnhandled(r.unhandledEvent)))return false;
  if(r.meta!==null&&!(exactKeys(r.meta,['origin','destination','departDate','tripNumber','tripSummary'])&&leg({origin:r.meta.origin,destination:r.meta.destination,departDate:r.meta.departDate})&&[1,2].includes(Number(r.meta.tripNumber))&&Array.isArray(r.meta.tripSummary)&&r.meta.tripSummary.length===2&&r.meta.tripSummary.every(leg)))return false;
  if(!list(r.families,64,v=>text(v,80))||!Array.isArray(r.families)||new Set(r.families).size!==r.families.length||!list(r.completed,2,v=>v==='nonstop'||v==='stops'))return false;
  return list(r.flights,50,f=>{
   if(!exactKeys(f,['ineligible','segments','minutes','products'])||!validCandidateReasons(f.ineligible)||!number(f.minutes,1,10080))return false;
   if(!Array.isArray(f.segments)||f.segments.length<1||f.segments.length>4||!f.segments.every(s=>exactKeys(s,['origin','destination','departure','arrival','originOffset','destinationOffset','minutes','flightNumber','operator'])&&text(s.origin,3)&&text(s.destination,3)&&text(s.departure,16)&&text(s.arrival,16)&&number(s.originOffset,-12,14)&&number(s.destinationOffset,-12,14)&&number(s.minutes,1,10080)&&text(s.flightNumber,6)&&(s.operator===null||text(s.operator))))return false;
   let count=0;
   const product=(p:unknown,depth=0):boolean=>++count<=64&&depth<=8&&exactKeys(p,['family','hidden','group','prices','nested'])&&text(p.family,80)&&typeof p.hidden==='boolean'&&typeof p.group==='boolean'&&list(p.prices,8,v=>exactKeys(v,['type','currency','amount'])&&text(v.type,40)&&(v.currency===null||typeof v.currency==='string'&&/^[A-Z]{3}$/.test(v.currency))&&number(v.amount,0,10000000))&&list(p.nested,64,v=>product(v,depth+1));
   return list(f.products,64,p=>product(p));
  });
 });
}
export function metaMatches(r:ObservedResponse,q:UnitedSearchQuery,phase:'outbound'|'return'):boolean {
 const m=r.meta,back=phase==='return';
 return !!m&&m.tripNumber===(back?2:1)&&m.origin===(back?q.destination:q.origin)&&m.destination===(back?q.origin:q.destination)&&m.departDate===(back?q.returnDate:q.depart)&&
  m.tripSummary.length===2&&m.tripSummary[0]!.origin===q.origin&&m.tripSummary[0]!.destination===q.destination&&m.tripSummary[0]!.departDate===q.depart&&m.tripSummary[1]!.origin===q.destination&&m.tripSummary[1]!.destination===q.origin&&m.tripSummary[1]!.departDate===q.returnDate;
}

export const completeUnitedResponse=(response:ObservedResponse):boolean=>response.state==='complete'&&!response.schemaIssues.length&&(response.unhandledEvent===null||response.buildMatched&&response.ignoredCount>0)&&response.completed.length===2&&new Set(response.completed).size===2&&response.families.length>0;
export function selectUnitedPhaseObservation(value:unknown,q:UnitedSearchQuery,phase:'outbound'|'return'):{observation:UnitedObservation|null;response:ObservedResponse|null;complete:boolean;reason:'not-observed'|'invalid-observation'|'request-limit'|'ambiguous'|'metadata'|'incomplete'|null}{
 const result=(reason:'not-observed'|'invalid-observation'|'request-limit'|'ambiguous'|'metadata'|'incomplete',observation:UnitedObservation|null=null)=>({observation,response:null,complete:false,reason});
 if(value===null)return result('not-observed');
 if(!validObservation(value))return result('invalid-observation');
 if(value.requests>2)return result('request-limit',value);
 if(!value.responses.length)return result('not-observed',value);
 const candidates=value.responses.filter(r=>metaMatches(r,q,phase));
 if(candidates.length>1)return result('ambiguous',value);
 if(!candidates.length)return result(value.responses.some(r=>r.meta)?'metadata':'incomplete',value);
 const response=candidates[0]!;return {observation:value,response,complete:completeUnitedResponse(response),reason:null};
}
