import {exactKeys} from '../../../../browser-extension/src/protocol.js';
import {validProof,validScope,validAccountCheck,type AccountProof,type AccountCheck} from '../../../../flight-transport/src/account-protocol.js';
export interface DeltaSearchQuery {origin:string;destination:string;depart:string;returnDate:string|null;adults:number}
export interface DeltaSearchRequest {action:'delta-search';source:'delta';profile:string;expected:AccountProof;query:DeltaSearchQuery}
export interface DeltaSearchLeg {origin:string;destination:string;departure:string;arrival:string;marketingCarrier:string|null;operatingCarrier:string|null;durationMinutes:number|null}
export interface DeltaSearchSegment extends DeltaSearchLeg {flightNumber:string|null;legs:DeltaSearchLeg[]}
export interface DeltaSearchTrip {origin:string;destination:string;departure:string;arrival:string;stops:number|null;durationMinutes:number|null;segments:DeltaSearchSegment[]}
export interface DeltaSearchFare {offered:boolean|null;soldOut:boolean|null;refundable:boolean|null;brandCodes:string[];prices:{amount:number|null;label:string|null}[]}
export interface DeltaOffersCapture {
 context:{legs:{origin:string;destination:string;departure:string}[];adults:number;priceMode:'CURRENCY';tripIndex:number;page:number|null;pageSize:number|null};
 offers:{trips:DeltaSearchTrip[];fares:DeltaSearchFare[]}[];
 currencyCodes:string[];tripType:string|null;page:number|null;pageResultCount:number|null;resultsPerRequest:number|null;
}
export const deltaSearchFailures=['browser-required','cancelled','network-error','query-mismatch','form-unrecognized','provider-error','capture-missing','invalid-response','capture-too-large'] as const;
export type DeltaSearchFailure=typeof deltaSearchFailures[number];
export type DeltaSearchResult={status:'captured';data:DeltaOffersCapture}|{status:'account-required';account:Exclude<AccountCheck,{status:'authenticated'}>}|{status:'search-error';reason:DeltaSearchFailure};
const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const array=(v:unknown,max:number,check:(v:unknown)=>boolean,min=0)=>Array.isArray(v)&&v.length>=min&&v.length<=max&&v.every(check);
const airport=(v:unknown)=>typeof v==='string'&&/^[A-Z]{3}$/.test(v);
const code=(v:unknown)=>typeof v==='string'&&/^[A-Z0-9_-]{1,32}$/.test(v);
const stamp=(v:unknown)=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})?$/.test(v);
const date=(v:unknown)=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v;
const integer=(v:unknown,max=10000)=>Number.isInteger(v)&&typeof v==='number'&&v>=0&&v<=max;
const optional=(v:unknown,check:(v:unknown)=>boolean)=>v===null||check(v);
const bool=(v:unknown)=>typeof v==='boolean';
export function validDeltaQuery(v:unknown):v is DeltaSearchQuery {
 return exactKeys(v,['origin','destination','depart','returnDate','adults'])&&airport(v.origin)&&airport(v.destination)&&v.origin!==v.destination&&date(v.depart)&&(v.returnDate===null||date(v.returnDate)&&String(v.returnDate)>=String(v.depart))&&integer(v.adults,9)&&Number(v.adults)>0;
}
export function validDeltaSearchRequest(v:unknown):v is DeltaSearchRequest {
 return exactKeys(v,['action','source','profile','expected','query'])&&v.action==='delta-search'&&v.source==='delta'&&validScope(v)&&validProof(v.expected)&&validDeltaQuery(v.query);
}
const legKeys=['origin','destination','departure','arrival','marketingCarrier','operatingCarrier','durationMinutes'];
function leg(v:unknown,segment=false):boolean {
 if(!exactKeys(v,segment?[...legKeys,'flightNumber','legs']:legKeys))return false;
 return airport(v.origin)&&airport(v.destination)&&stamp(v.departure)&&stamp(v.arrival)&&optional(v.marketingCarrier,code)&&optional(v.operatingCarrier,code)&&optional(v.durationMinutes,integer)&&(!segment||optional(v.flightNumber,x=>typeof x==='string'&&/^\d{1,5}$/.test(x))&&array(v.legs,8,x=>leg(x),1));
}
function trip(v:unknown):boolean {
 return exactKeys(v,['origin','destination','departure','arrival','stops','durationMinutes','segments'])&&airport(v.origin)&&airport(v.destination)&&stamp(v.departure)&&stamp(v.arrival)&&optional(v.stops,x=>integer(x,8))&&optional(v.durationMinutes,integer)&&array(v.segments,8,x=>leg(x,true),1);
}
function fare(v:unknown):boolean {
 return exactKeys(v,['offered','soldOut','refundable','brandCodes','prices'])&&optional(v.offered,bool)&&optional(v.soldOut,bool)&&optional(v.refundable,bool)&&array(v.brandCodes,32,code)&&array(v.prices,32,p=>exactKeys(p,['amount','label'])&&optional(p.amount,n=>typeof n==='number'&&Number.isFinite(n)&&n>=0&&n<=1000000)&&optional(p.label,l=>typeof l==='string'&&/^[\p{Sc}A-Z\d.,\s-]{1,40}$/u.test(l)));
}
export function validDeltaCapture(v:unknown):v is DeltaOffersCapture {
 if(!exactKeys(v,['context','offers','currencyCodes','tripType','page','pageResultCount','resultsPerRequest'])||!exactKeys(v.context,['legs','adults','priceMode','tripIndex','page','pageSize']))return false;
 const c=v.context;
 return array(c.legs,2,l=>exactKeys(l,['origin','destination','departure'])&&airport(l.origin)&&airport(l.destination)&&stamp(l.departure),1)&&integer(c.adults,9)&&Number(c.adults)>0&&c.priceMode==='CURRENCY'&&integer(c.tripIndex,1)&&optional(c.page,integer)&&optional(c.pageSize,integer)&&
  array(v.offers,250,o=>exactKeys(o,['trips','fares'])&&array(o.trips,2,trip,1)&&array(o.fares,100,fare))&&array(v.currencyCodes,5,x=>typeof x==='string'&&/^[A-Z]{3}$/.test(x))&&optional(v.tripType,code)&&optional(v.page,integer)&&optional(v.pageResultCount,integer)&&optional(v.resultsPerRequest,integer);
}
export function deltaCaptureMatches(data:DeltaOffersCapture,q:DeltaSearchQuery,tripIndex=0):boolean {
 const [a,b]=data.context.legs;
 if(q.returnDate===null&&(tripIndex!==0||data.context.legs.length!==1)||q.returnDate!==null&&data.context.legs.length!==2)return false;
 return data.context.tripIndex===tripIndex&&data.context.adults===q.adults&&a?.origin===q.origin&&a.destination===q.destination&&a.departure.slice(0,10)===q.depart&&(q.returnDate===null||b?.origin===q.destination&&b.destination===q.origin&&b.departure.slice(0,10)===q.returnDate);
}
export function validDeltaSearchResult(v:unknown):v is DeltaSearchResult {
 if(!object(v))return false;
 if(v.status==='captured')return exactKeys(v,['status','data'])&&validDeltaCapture(v.data);
 if(v.status==='account-required')return exactKeys(v,['status','account'])&&validAccountCheck(v.account)&&v.account.status!=='authenticated';
 return exactKeys(v,['status','reason'])&&v.status==='search-error'&&deltaSearchFailures.includes(v.reason as DeltaSearchFailure);
}
export function deltaSearchUrl(q:DeltaSearchQuery):string {
 if(!validDeltaQuery(q))throw Error('Invalid Delta query');
 const us=(d:string)=>d.slice(5,7)+'/'+d.slice(8,10)+'/'+d.slice(0,4);
 return 'https://www.delta.com/flightsearch/book-a-flight?'+new URLSearchParams({tripType:q.returnDate===null?'ONE_WAY':'ROUND_TRIP',originCity:q.origin,destinationCity:q.destination,departureDate:us(q.depart),...(q.returnDate===null?{}:{returnDate:us(q.returnDate)}),paxCount:String(q.adults)});
}
