import {exactKeys} from './protocol.js';
import {validProof,validAccountCheck,type AccountProof,type AccountCheck} from './account-protocol.js';

// The Alaska search operation between the flight harness (or the worker's host)
// and this extension. It must stay identical to the harness side's definition in
// flight-harness/src/providers/alaska-wire.ts: the same request, result, failure
// list and byte limit. The extension fills the search form in a tab it owns and
// returns the two responses the harness parses, as text.
export interface AlaskaSearchQuery {
 origin:string;destination:string;depart:string;returnDate:string|null;
 adults:number;children:number;points:boolean;
 outboundFlight:string|null;outboundFare:string|null;
}
export interface AlaskaSearchRequest {
 action:'alaska-search';source:'alaska';profile:string;
 expected:AccountProof;secondaryExpected?:AccountProof;query:AlaskaSearchQuery;
}
export const alaskaSearchFailures=['timed-out','browser-required','cancelled','network-error','rate-limited','forbidden','page-unrecognized','selection-unavailable'] as const;
export type AlaskaSearchFailure=typeof alaskaSearchFailures[number];
export type AlaskaSearchResult=
 {status:'captured';data:{results:string;returns:string|null}}|
 {status:'account-required';account:Exclude<AccountCheck,{status:'authenticated'}>}|
 {status:'search-error';reason:AlaskaSearchFailure};
// Both response texts travel in one frame under the host's 1 MB limit.
export const alaskaCaptureLimit=900_000;
export const alaskaFares=['Saver','Main','Premium','First'] as const;

const airport=(v:unknown)=>typeof v==='string'&&/^[A-Z]{3}$/.test(v);
const date=(v:unknown)=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v);
const bytes=(text:string)=>new TextEncoder().encode(text).byteLength;
export function validAlaskaSearchQuery(v:unknown):v is AlaskaSearchQuery {
 return exactKeys(v,['origin','destination','depart','returnDate','adults','children','points','outboundFlight','outboundFare'])&&
  airport(v.origin)&&airport(v.destination)&&v.origin!==v.destination&&date(v.depart)&&(v.returnDate===null||date(v.returnDate))&&
  Number.isInteger(v.adults)&&Number(v.adults)>=1&&Number(v.adults)<=7&&Number.isInteger(v.children)&&Number(v.children)>=0&&Number(v.children)<=6&&
  typeof v.points==='boolean'&&
  (v.outboundFlight===null&&v.outboundFare===null||
   typeof v.outboundFlight==='string'&&/^[A-Z0-9]{2}\d{1,4}(?:,[A-Z0-9]{2}\d{1,4}){0,3}$/.test(v.outboundFlight)&&
   typeof v.outboundFare==='string'&&(alaskaFares as readonly string[]).includes(v.outboundFare)&&v.returnDate!==null);
}
export function validAlaskaSearchRequest(v:unknown):v is AlaskaSearchRequest {
 const secondary=!!v&&typeof v==='object'&&Object.hasOwn(v,'secondaryExpected');
 return exactKeys(v,['action','source','profile','expected','query',...(secondary?['secondaryExpected']:[])])&&
  v.action==='alaska-search'&&v.source==='alaska'&&typeof v.profile==='string'&&/^[a-z0-9_-]{1,32}$/.test(v.profile)&&
  validProof(v.expected)&&(!secondary||validProof(v.secondaryExpected))&&validAlaskaSearchQuery(v.query);
}
export function alaskaCaptureFits(results:string,returns:string|null):boolean {
 return bytes(results)+(returns===null?0:bytes(returns))<=alaskaCaptureLimit;
}
export function validAlaskaSearchResult(v:unknown):v is AlaskaSearchResult {
 if(exactKeys(v,['status','data'])&&v.status==='captured'){
  const data=v.data;
  return exactKeys(data,['results','returns'])&&typeof data.results==='string'&&data.results.length>0&&
   (data.returns===null||typeof data.returns==='string'&&data.returns.length>0)&&alaskaCaptureFits(data.results,data.returns as string|null);
 }
 if(exactKeys(v,['status','account'])&&v.status==='account-required')return validAccountCheck(v.account)&&v.account.status!=='authenticated';
 return exactKeys(v,['status','reason'])&&v.status==='search-error'&&typeof v.reason==='string'&&(alaskaSearchFailures as readonly string[]).includes(v.reason);
}
