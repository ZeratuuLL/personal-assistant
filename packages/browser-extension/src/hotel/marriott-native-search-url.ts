import {exactKeys} from '../protocol.js';
import {safeMarriottText} from './marriott-destination-protocol.js';
import {discoveryBytes} from './discovery-protocol.js';
export type MarriottUrlKind='date'|'integer'|'boolean'|'coordinate'|'submitted-label'|'omitted';
export interface MarriottUrlContract {pathname:string;parameters:{name:string;kind:MarriottUrlKind;value:string|null}[];unsafeNamesOmitted:number;rowsOmitted:number;dateValues:'observed'|'unavailable'}
const privateName=/account|profile|password|passcode|credential|username|email|auth|sign[_.-]?in|log[_.-]?in|member|loyalty|bonvoy|confirmation|reservation|payment|receipt|checkout|recent|history|saved|token|secret|api[_.-]?key/i;
export const marriottLabelNormalization=(value:string)=>value.normalize('NFKC').replace(/[^\p{L}\p{N}]/gu,'').toLowerCase();
export function publicMarriottPath(path:unknown):path is string {return typeof path==='string'&&path.length<=512&&/^\/(?!\/)[A-Za-z0-9/_.~-]*$/.test(path)&&!privateName.test(path)&&new URL(path,'https://www.marriott.com').pathname===path;}
const publicName=(name:unknown):name is string=>typeof name==='string'&&name.length<=64&&/^[A-Za-z0-9_.-]+$/.test(name)&&!privateName.test(name);
function calendarDate(value:string):boolean {
 let parts:RegExpMatchArray|null;
 if((parts=value.match(/^(\d{4})-(\d{2})-(\d{2})$/))||(parts=value.match(/^(\d{4})(\d{2})(\d{2})$/))){return validDate(+parts[1]!,+parts[2]!,+parts[3]!);}
 parts=value.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);return !!parts&&validDate(+parts[3]!,+parts[1]!,+parts[2]!);
}
function validDate(year:number,month:number,day:number){if(year<1||month<1||month>12||day<1)return false;const leap=year%4===0&&(year%100!==0||year%400===0);return day<=([31,leap?29:28,31,30,31,30,31,31,30,31,30,31][month-1]??0);}
export function marriottUrlValueKind(name:string,value:string,label:string):MarriottUrlKind {
 if(!publicName(name)||value.length>160)return 'omitted';
 if(calendarDate(value))return 'date';
 if(/^(?:0|[1-9]\d?)$/.test(value))return 'integer';
 if(value==='true'||value==='false')return 'boolean';
 if(['latitude','longitude','lat','lng','destinationAddress.latitude','destinationAddress.longitude'].includes(name)&&/^-?\d{1,3}(?:\.\d{1,12})?$/.test(value)&&Math.abs(Number(value))<=(['latitude','lat','destinationAddress.latitude'].includes(name)?90:180))return 'coordinate';
 if(safeMarriottText(value,160)&&marriottLabelNormalization(value)!==''&&marriottLabelNormalization(value)===marriottLabelNormalization(label))return 'submitted-label';
 return 'omitted';
}
export function projectMarriottUrl(href:string,label:string):MarriottUrlContract|null {
 if(typeof href!=='string'||new TextEncoder().encode(href).length>16*1024||!safeMarriottText(label,160))return null;
 let url:URL;try{url=new URL(href);}catch{return null;}
 if(url.origin!=='https://www.marriott.com'||url.username||url.password||!publicMarriottPath(url.pathname))return null;
 const occurrences=[...url.searchParams];if(occurrences.length>256)return null;
 const grouped=new Map<string,string[]>();let unsafeNamesOmitted=0;
 for(const [name,value] of occurrences){if(!publicName(name)){unsafeNamesOmitted++;continue;}const values=grouped.get(name)??[];values.push(value);grouped.set(name,values);}
 const rows=[...grouped].map(([name,values])=>{const value=values[0]!,kind=values.length===1?marriottUrlValueKind(name,value,label):'omitted';return {name,kind,value:kind==='omitted'?null:value};});
 const valued=rows.filter(row=>row.kind!=='omitted'),omitted=rows.filter(row=>row.kind==='omitted');
 const contract:MarriottUrlContract={pathname:url.pathname,parameters:valued,unsafeNamesOmitted,rowsOmitted:omitted.length,dateValues:valued.some(row=>row.kind==='date')?'observed':'unavailable'};
 if(valued.length>32||discoveryBytes(contract)>2048)return null;
 for(const row of omitted){if(contract.parameters.length>=32)break;const candidate={...contract,parameters:[...contract.parameters,row],rowsOmitted:contract.rowsOmitted-1};if(discoveryBytes(candidate)>2048)break;contract.parameters.push(row);contract.rowsOmitted--;}
 return contract;
}
export function validMarriottUrlContract(value:unknown,label:string):value is MarriottUrlContract {
 if(!exactKeys(value,['pathname','parameters','unsafeNamesOmitted','rowsOmitted','dateValues'])||!publicMarriottPath(value.pathname)||!Array.isArray(value.parameters)||value.parameters.length>32||discoveryBytes(value)>2048||!Number.isSafeInteger(value.unsafeNamesOmitted)||Number(value.unsafeNamesOmitted)<0||Number(value.unsafeNamesOmitted)>256||!Number.isSafeInteger(value.rowsOmitted)||Number(value.rowsOmitted)<0||Number(value.rowsOmitted)>256)return false;
 const seen=new Set<string>();let omitted=false,dates=false;
 for(const row of value.parameters){if(!exactKeys(row,['name','kind','value'])||!publicName(row.name)||seen.has(row.name))return false;seen.add(row.name);if(row.kind==='omitted'){if(row.value!==null)return false;omitted=true;}else{if(omitted||typeof row.value!=='string'||marriottUrlValueKind(row.name,row.value,label)!==row.kind||row.kind==='omitted')return false;if(row.kind==='date')dates=true;}}
 return value.dateValues===(dates?'observed':'unavailable');
}
