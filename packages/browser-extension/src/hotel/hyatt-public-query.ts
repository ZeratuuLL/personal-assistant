import {exactKeys} from '../protocol.js';
import {normalizeHyattPlace,publicHyattResultPath,safeHyattText} from './hyatt-native-search-url.js';
export type HyattPublicPayment='cash'|'points';
export interface HyattPublicQuery {destination:string;checkIn:string;checkOut:string;adults:number;rooms?:number;payment?:HyattPublicPayment}
export function hyattPublicPaymentParametersMatch(payment:HyattPublicPayment,usePoints:unknown,rateFilter:unknown):boolean {
 const points=payment==='points';
 return (usePoints===null||usePoints===points||usePoints===String(points))&&(rateFilter===null||(points?rateFilter==='woh':rateFilter===''));
}
const date=(value:unknown):value is string=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value+'T00:00:00Z'))&&new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;
export function validHyattPublicQuery(value:unknown):value is HyattPublicQuery {
 const optional=['payment','rooms'].filter(key=>typeof value==='object'&&value!==null&&Object.hasOwn(value,key));
 return exactKeys(value,['destination','checkIn','checkOut','adults',...optional])&&(!Object.hasOwn(value,'rooms')||value.rooms===1||value.rooms===2)&&(!Object.hasOwn(value,'payment')||value.payment==='cash'||value.payment==='points')&&safeHyattText(value.destination,120)&&!/[\/\\%\p{Cc}]/u.test(value.destination)&&normalizeHyattPlace(value.destination)!==''&&date(value.checkIn)&&date(value.checkOut)&&value.checkIn>=new Date().toISOString().slice(0,10)&&value.checkOut>value.checkIn&&Number.isInteger(value.adults)&&Number(value.adults)>=1&&Number(value.adults)<=4;
}
export function hyattPublicResultsUrl(query:HyattPublicQuery):string|null {
 if(!validHyattPublicQuery(query))return null;
 const path='/search/hotels/en-US/'+encodeURIComponent(query.destination);
 if(!publicHyattResultPath(path,query.destination))return null;
 return 'https://www.hyatt.com'+path+'?'+new URLSearchParams({checkinDate:query.checkIn,checkoutDate:query.checkOut,rooms:String(query.rooms??1),adults:String(query.adults),...(query.payment==='points'?{rateFilter:'woh'}:{})}).toString();
}
// Managed keys are constructed assertions; occupancy additionally requires genuine public counters.
export function hyattPublicQueryUrl(href:unknown,query:HyattPublicQuery,requireKids=false):URL|null {
 if(!validHyattPublicQuery(query)||typeof href!=='string'||href.length>16*1024)return null;
 try{
  const url=new URL(href);if(url.origin!=='https://www.hyatt.com'||url.username||url.password||!url.pathname.startsWith('/search/hotels/en-US/')||!publicHyattResultPath(url.pathname,query.destination)||[...url.searchParams].length>256)return null;
  const managed={checkinDate:query.checkIn,checkoutDate:query.checkOut,rooms:String(query.rooms??1),adults:String(query.adults)};
  if(Object.entries(managed).some(([key,value])=>url.searchParams.getAll(key).length!==1||url.searchParams.get(key)!==value))return null;
  if(['usePoints','rateFilter'].some(key=>url.searchParams.getAll(key).length>1)||!hyattPublicPaymentParametersMatch(query.payment??'cash',url.searchParams.get('usePoints'),url.searchParams.get('rateFilter'))||query.payment==='points'&&url.searchParams.get('rateFilter')!=='woh')return null;
  if(requireKids&&(url.searchParams.getAll('kids').length!==1||url.searchParams.get('kids')!=='0'))return null;
  return url;
 }catch{return null;}
}
