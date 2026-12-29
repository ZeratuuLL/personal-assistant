import { visitorValue } from '../../flight-harness/src/default-profile.js';
import { HotelError } from './errors.js';
import type { LayerTarget } from './layers/request.js';
import { isHotelSource,validateHotelProfile as validate } from './sources.js';
import type { PaymentKind,StaySelection } from './types.js';

const paymentKinds:PaymentKind[]=['cash','points','cash_points'];
export function parseMaxDistance(value:string|undefined,unit:string|undefined):number|undefined {
 if((value===undefined)!==(unit===undefined)||unit!==undefined&&!['mi','km'].includes(unit))throw new HotelError('INVALID_SEARCH','max-distance');
 if(value===undefined)return undefined;
 const distance=Number(value);if(!value.trim()||!Number.isFinite(distance)||distance<=0)throw new HotelError('INVALID_SEARCH','max-distance');
 return unit==='mi'?distance*1.609344:distance;
}
export function boundedInteger(value:string,min:number,max:number,code:'INVALID_OCCUPANCY'|'INVALID_SEARCH'|'INVALID_INPUT'='INVALID_SEARCH'):number {
 if(!/^\d+$/.test(value)||!Number.isSafeInteger(Number(value))||Number(value)<min||Number(value)>max)throw new HotelError(code);return Number(value);
}
export function parsePayments(value?:string):PaymentKind[]{
 const values=value===undefined?['cash','points']:value.split(',');
 if(values.includes('certificate'))throw new HotelError('PAYMENT_UNSUPPORTED','certificates-deferred');
 if(!values.length||values.some(kind=>!paymentKinds.includes(kind as PaymentKind))||new Set(values).size!==values.length)throw new HotelError('INVALID_PAYMENT');
 return paymentKinds.filter(kind=>values.includes(kind));
}
/** `--name`/`--brand`: optional non-empty text. */
export function validateNames(names:{name?:unknown;brand?:unknown}):void {
 for(const value of [names.name,names.brand])if(value!==undefined&&(typeof value!=='string'||!value.trim()||value.length>128))throw new HotelError('INVALID_SEARCH');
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
/** `--source`/`--profile` pairs: up to three distinct sources, one profile for all or one per source.
 * No `--profile` at all, or an empty one in a source's place, names no account for that source: its
 * target has no `profile`, and dispatch uses the one saved. `@visitor` in its place asks for a visitor. */
export function comparisonTargets(sources:string[],profiles:string[]):LayerTarget[]{
 if(!sources.length||sources.length>3||(profiles.length>1&&profiles.length!==sources.length)||new Set(sources).size!==sources.length)throw new HotelError('INVALID_COMPARISON');
 return sources.map((source,i)=>{
  const profile=profiles.length===1?profiles[0]!:profiles[i];
  if(!isHotelSource(source))throw new HotelError('INVALID_INPUT');
  if(profile===undefined||profile==='')return {source};
  if(profile===visitorValue)return {source,visitor:true};
  validate(source,profile);return {source,profile};
 });
}

function validateDate(iso:string):void {
 if (!/^\d{4}-\d{2}-\d{2}$/.test(iso) || !Number.isFinite(Date.parse(iso)) || new Date(iso).toISOString().slice(0,10) !== iso) throw new HotelError('INVALID_SEARCH');
}
