import { HotelError } from './errors.js';

import type { HotelSource } from './sources.js';
import { distanceScanPolicies,validateHotelProfile as validate } from './sources.js';
import type { HotelQuery,Occupancy,PaymentKind,SearchCriteria,StaySelection } from './types.js';



export const paymentKinds:PaymentKind[]=['cash','points','cash_points'];
export const defaultIhgMaxDistanceKm=distanceScanPolicies.ihg.defaultMaxDistanceKm;
export const defaultMarriottMaxDistanceKm=distanceScanPolicies.marriott.defaultMaxDistanceKm;
export const marriottMaxDistanceKm=distanceScanPolicies.marriott.maxDistanceKm;
export function parseMaxDistance(value:string|undefined,unit:string|undefined):number|undefined {
 if((value===undefined)!==(unit===undefined)||unit!==undefined&&!['mi','km'].includes(unit))throw new HotelError('INVALID_SEARCH','max-distance');
 if(value===undefined)return undefined;
 const distance=Number(value);if(!value.trim()||!Number.isFinite(distance)||distance<=0)throw new HotelError('INVALID_SEARCH','max-distance');
 return unit==='mi'?distance*1.609344:distance;
}
export function parseOccupancy(input:{rooms?:string;adults?:string;roomAdults?:string;childAges?:string}):Occupancy {
 if(input.adults!==undefined&&input.roomAdults!==undefined)throw new HotelError('INVALID_OCCUPANCY');
 const adults=input.roomAdults===undefined?Array.from({length:boundedInteger(input.rooms??'1',1,1,'INVALID_OCCUPANCY')},()=>boundedInteger(input.adults??'1',1,3,'INVALID_OCCUPANCY')):input.roomAdults.split(',').map(value=>boundedInteger(value,1,3,'INVALID_OCCUPANCY'));
 if(input.rooms!==undefined&&Number(input.rooms)!==adults.length)throw new HotelError('INVALID_OCCUPANCY');
 let ages:unknown=adults.map(()=>[]);
 if(input.childAges!==undefined){try{ages=JSON.parse(input.childAges);}catch{throw new HotelError('INVALID_OCCUPANCY');}}
 if(!Array.isArray(ages)||ages.length!==adults.length)throw new HotelError('INVALID_OCCUPANCY');
 const result=adults.map((count,i)=>({adults:count,childAges:ages[i]}));
 validateOccupancy(result);return result;
}
export function validateOccupancy(value:unknown):asserts value is Occupancy {
 if(!Array.isArray(value)||value.length!==1||value.some(room=>!room||typeof room!=='object'||Object.keys(room).some(key=>!['adults','childAges'].includes(key))||!Number.isInteger(room.adults)||room.adults<1||room.adults>3||!Array.isArray(room.childAges)||room.childAges.length!==0||room.childAges.some((age:unknown)=>!Number.isInteger(age)||Number(age)<0||Number(age)>17)))throw new HotelError('INVALID_OCCUPANCY');
}
export function boundedInteger(value:string,min:number,max:number,code:'INVALID_OCCUPANCY'|'INVALID_SEARCH'='INVALID_SEARCH'):number {
 if(!/^\d+$/.test(value)||!Number.isSafeInteger(Number(value))||Number(value)<min||Number(value)>max)throw new HotelError(code);return Number(value);
}
export function parsePayments(value?:string):PaymentKind[]{
 const values=value===undefined?['cash','points']:value.split(',');
 if(values.includes('certificate'))throw new HotelError('PAYMENT_UNSUPPORTED','certificates-deferred');
 if(!values.length||values.some(kind=>!paymentKinds.includes(kind as PaymentKind))||new Set(values).size!==values.length)throw new HotelError('INVALID_PAYMENT');
 return paymentKinds.filter(kind=>values.includes(kind));
}
export function validateQuery(query:HotelQuery):void {
 validate(query.source,query.profile);validateOccupancy(query.occupancy);validateDate(query.checkIn);validateDate(query.checkOut);
 if('adults' in query||query.checkOut<=query.checkIn||query.checkIn<new Date().toISOString().slice(0,10)||typeof query.destination!=='string'||!query.destination.trim()||query.destination.length>75||/[\x00-\x1f\x7f]/.test(query.destination)||!/^[A-Z]{3}$/.test(query.currency))throw new HotelError('INVALID_SEARCH');
 if(!Array.isArray(query.payments)||!query.payments.length||query.payments.some(kind=>!paymentKinds.includes(kind))||new Set(query.payments).size!==query.payments.length)throw new HotelError('INVALID_PAYMENT');
}
export function validateCriteria(criteria:SearchCriteria):void {
 const record=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
 const allowed=(value:Record<string,unknown>,keys:string[])=>Object.keys(value).every(key=>keys.includes(key));
 // Callers may carry execution-only controls beside criteria; retained results
 // apply their own exact top-level allowlist before reaching this validator.
 if(!record(criteria))throw new HotelError('INVALID_SEARCH','criteria');
 for(const key of ['name','brand'] as const){const value=criteria[key];if(value!==undefined&&(typeof value!=='string'||!value.trim()||value.length>128))throw new HotelError('INVALID_SEARCH',key);}
 for(const [value,max] of [[criteria.limit,10],[criteria.roomLimit,10]] as const)if(value!==undefined&&(typeof value!=='number'||!Number.isInteger(value)||value<1||value>max))throw new HotelError('INVALID_SEARCH','limits');
 const maxDistance=criteria.maxDistanceKm;if(maxDistance!==undefined&&(typeof maxDistance!=='number'||!Number.isFinite(maxDistance)||maxDistance<=0))throw new HotelError('INVALID_SEARCH','max-distance');
 const budgets=criteria.budgets;
 if(budgets===undefined)return;
 if(!record(budgets)||!allowed(budgets,['cash','points']))throw new HotelError('INVALID_BUDGET');
 for(const kind of ['cash','points'] as const){
  const bound=budgets[kind];if(bound===undefined)continue;
  if(!record(bound)||!allowed(bound,kind==='cash'?['min','max']:['program','min','max']))throw new HotelError('INVALID_BUDGET');
  if(bound.min===undefined&&bound.max===undefined)throw new HotelError('INVALID_BUDGET');
  for(const key of ['min','max'] as const){const value=bound[key];if(value!==undefined&&(typeof value!=='number'||!Number.isFinite(value)||value<0||kind==='points'&&!Number.isSafeInteger(value)))throw new HotelError('INVALID_BUDGET');}
  if(typeof bound.min==='number'&&typeof bound.max==='number'&&bound.min>bound.max)throw new HotelError('INVALID_BUDGET');
  if(kind==='points'&&(typeof bound.program!=='string'||!bound.program.trim()))throw new HotelError('INVALID_BUDGET');
 }
}
/** Drop execution-only options such as signals while retaining every search input. */
export function retainedCriteria(criteria:SearchCriteria):SearchCriteria {
 validateCriteria(criteria);
 const retained:SearchCriteria={};
 for(const key of ['name','brand','maxDistanceKm','limit','roomLimit'] as const)if(criteria[key]!==undefined)(retained as Record<string,unknown>)[key]=criteria[key];
 if(criteria.budgets!==undefined)retained.budgets=structuredClone(criteria.budgets);
 return retained;
}
export function expandStays(selection:StaySelection):{checkIn:string;checkOut:string}[]{
 const exact=selection.checkIn!==undefined||selection.checkOut!==undefined;
 const flexible=selection.arrivalFrom!==undefined||selection.arrivalThrough!==undefined||selection.nights!==undefined;
 if(exact===flexible)throw new HotelError('INVALID_SEARCH','exact-or-flexible-dates');
 let stays:{checkIn:string;checkOut:string}[]=[];
 if(exact){validateDate(selection.checkIn??'');validateDate(selection.checkOut??'');if(selection.checkOut!<=selection.checkIn!)throw new HotelError('INVALID_SEARCH');stays=[{checkIn:selection.checkIn!,checkOut:selection.checkOut!}];}
 else {
  validateDate(selection.arrivalFrom??'');validateDate(selection.arrivalThrough??'');
  const count=(Date.parse(selection.arrivalThrough!)-Date.parse(selection.arrivalFrom!))/86400000+1;
  if(!Number.isSafeInteger(count)||count<1||count>31||!Number.isSafeInteger(selection.nights)||selection.nights!<1||selection.nights!>365)throw new HotelError('INVALID_SEARCH','flexible-date-bounds');
  stays=Array.from({length:count},(_,i)=>({checkIn:new Date(Date.parse(selection.arrivalFrom!)+i*86400000).toISOString().slice(0,10),checkOut:new Date(Date.parse(selection.arrivalFrom!)+(i+selection.nights!)*86400000).toISOString().slice(0,10)}));
 }
 if(selection.weekdaysOnly)stays=stays.filter(stay=>{for(let date=Date.parse(stay.checkIn);date<Date.parse(stay.checkOut);date+=86400000)if([5,6].includes(new Date(date).getUTCDay()))return false;return true;});
 if(!stays.length)throw new HotelError('INVALID_SEARCH','no-weekday-stays');
 return stays;
}
export function comparisonTargets(sources:string[],profiles:string[]):{source:HotelSource;profile:string}[]{
 if(!sources.length||sources.length>3||(profiles.length!==1&&profiles.length!==sources.length)||new Set(sources).size!==sources.length)throw new HotelError('INVALID_COMPARISON');
 return sources.map((source,i)=>{const profile=profiles.length===1?profiles[0]!:profiles[i]!;validate(source,profile);return {source:source as HotelSource,profile};});
}
export function occupancyLabel(occupancy:Occupancy):string {return `${occupancy.length} room(s); ${occupancy.map((room,i)=>`room ${i+1}: ${room.adults} adult(s), ${room.childAges.length} child(ren)${room.childAges.length?' ages '+room.childAges.join(','):''}`).join('; ')}`;}

function validateDate(iso:string):void {
 if (!/^\d{4}-\d{2}-\d{2}$/.test(iso) || !Number.isFinite(Date.parse(iso)) || new Date(iso).toISOString().slice(0,10) !== iso) throw new HotelError('INVALID_SEARCH');
}
