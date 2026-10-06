import {exactKeys} from '../protocol.js';
import {discoveryBytes} from './discovery-protocol.js';
export const normalizeHyattPlace=(value:string)=>value.normalize('NFKC').replace(/[^\p{L}\p{N}]/gu,'').toLowerCase();
const privateName=/account|profile|password|passcode|credential|username|email|auth|sign[_.-]?(?:in|out)|log[_.-]?(?:in|out)|member|loyalty|worldofhyatt|confirmation|reservation|payment|receipt|checkout|recent|history|saved|token|secret|api[_.-]?key/i;
export const safeHyattText=(value:unknown,max=160):value is string=>typeof value==='string'&&value.trim().length>0&&value.length<=max&&!/[\x00-\x1f\x7f<>]|https?:\/\/|[\w.+-]+@[\w.-]+\.[a-z]{2,}|bearer\s|(?:api[_-]?key|token|secret|authorization)\s*[:=]|(?:access|refresh|session)[_-]?token|eyJ[A-Za-z0-9_-]{16}|\d{7,}/i.test(value)&&!privateName.test(value);
export function publicHyattPath(path:unknown):path is string {return typeof path==='string'&&path.length<=512&&/^\/(?!\/)[A-Za-z0-9/_.~-]*$/.test(path)&&(path==='/loyalty/en-US'||!privateName.test(path)&&!/^\/res(?:\/|$)/i.test(path))&&new URL(path,'https://www.hyatt.com').pathname===path;}
export function publicHyattUrl(href:unknown):URL|null {
 if(typeof href!=='string'||new TextEncoder().encode(href).length>16*1024)return null;
 try{const url=new URL(href);return url.origin==='https://www.hyatt.com'&&!url.username&&!url.password&&publicHyattPath(url.pathname)?url:null;}catch{return null;}
}
// The observed result route is distinct from the unchanged entry predicate.
export function publicHyattResultPath(path:unknown,destination:string):path is string {
 if(typeof path!=='string'||path.length>512||!safeHyattText(destination))return false;
 if(!path.startsWith('/search/hotels/'))return publicHyattPath(path);
 const prefix='/search/hotels/en-US/';if(!path.startsWith(prefix))return false;
 const segment=path.slice(prefix.length);
 if(!/^(?:[A-Za-z0-9,_.~'-]|%[A-Fa-f0-9]{2})+$/.test(segment)||new URL(path,'https://www.hyatt.com').pathname!==path)return false;
 try{
  const decoded=decodeURIComponent(segment);
  return !/[\/\\%\p{Cc}]/u.test(decoded)&&safeHyattText(decoded)&&normalizeHyattPlace(decoded)!==''&&normalizeHyattPlace(decoded)===normalizeHyattPlace(destination);
 }catch{return false;}
}
export function publicHyattResultUrl(href:unknown,destination:string):URL|null {
 if(typeof href!=='string'||new TextEncoder().encode(href).length>16*1024)return null;
 try{const url=new URL(href);return url.origin==='https://www.hyatt.com'&&!url.username&&!url.password&&publicHyattResultPath(url.pathname,destination)?url:null;}catch{return null;}
}
const publicName=(value:unknown):value is string=>typeof value==='string'&&value.length>0&&value.length<=64&&/^[A-Za-z0-9_.-]+$/.test(value)&&(!privateName.test(value)||/^check[_.-]?out[_.-]?date$/i.test(value));
function date(value:string):boolean {
 const match=value.match(/^(\d{4})-?(\d{2})-?(\d{2})$/);if(!match)return false;
 const [year,month,day]=match.slice(1).map(Number);const leap=year!%4===0&&(year!%100!==0||year!%400===0);
 return year!>=1&&month!>=1&&month!<=12&&day!>=1&&day!<=([31,leap?29:28,31,30,31,30,31,31,30,31,30,31][month!-1]??0);
}
export type HyattUrlValueKind='date'|'count'|'submitted-destination'|'omitted';
export interface HyattUrlProjection {pathname:string;parameters:{name:string;kind:HyattUrlValueKind;value:string|null}[];rowsOmitted:number}
export function hyattUrlValueKind(name:string,value:string,destination:string):HyattUrlValueKind {
 if(!publicName(name)||value.length>160)return 'omitted';
 if(/date|check[_.-]?in|check[_.-]?out|arrival|departure|start|end/i.test(name)&&date(value))return 'date';
 if(/adult|child|kids|room|guest|occup|count|night/i.test(name)&&/^(?:0|[1-9]\d?)$/.test(value))return 'count';
 if(safeHyattText(value)&&normalizeHyattPlace(value)!==''&&normalizeHyattPlace(value)===normalizeHyattPlace(destination))return 'submitted-destination';
 return 'omitted';
}
export function projectHyattUrl(href:string,destination:string):HyattUrlProjection|null {
 const url=publicHyattResultUrl(href,destination);if(!url)return null;
 const rows=[...url.searchParams];if(rows.length>256)return null;
 const publicRows=rows.filter(([name])=>publicName(name));
 const parameters=publicRows.slice(0,32).map(([name,value])=>{const kind=hyattUrlValueKind(name,value,destination);return {name,kind,value:kind==='omitted'?null:value};});
 return {pathname:url.pathname,parameters,rowsOmitted:rows.length-parameters.length};
}
export function validHyattUrlProjection(value:unknown,destination:string):value is HyattUrlProjection {
 if(!exactKeys(value,['pathname','parameters','rowsOmitted'])||!publicHyattResultPath(value.pathname,destination)||!Array.isArray(value.parameters)||value.parameters.length>32||!Number.isSafeInteger(value.rowsOmitted)||Number(value.rowsOmitted)<0||Number(value.rowsOmitted)+value.parameters.length>256||discoveryBytes(value)>8*1024)return false;
 return !value.parameters.some(row=>!exactKeys(row,['name','kind','value'])||!publicName(row.name)||!['date','count','submitted-destination','omitted'].includes(String(row.kind))||(row.kind==='omitted'?row.value!==null:typeof row.value!=='string'||hyattUrlValueKind(row.name,row.value,destination)!==row.kind));
}
