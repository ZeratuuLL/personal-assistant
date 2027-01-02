import {validCaptureScope,type CaptureScope,type Tier} from '../../capture-scope.js';
import {validUnitedResponseComparisons,type UnitedResponseComparison} from './comparison.js';
import {exactKeys} from '../../../../browser-extension/src/protocol.js';
import {validReadinessDiagnostic,type ReadinessDiagnostic,validScope,validProof,validAccountCheck,type AccountProof,type AccountCheck} from '../../../../flight-transport/src/account-protocol.js';
export const unitedProducts={
 'Economy Basic':'ECO-BASIC','Economy Standard':'ECONOMY','Economy Flexible':'ECONOMY-UNRESTRICTED',
 'Economy Plus Standard':'ECONOMY-MERCH-EPLUS','Economy Plus Flexible':'ECONOMY-UNRESTRICTED-MERCH-EPLUS',
 'Premium Plus Standard':'ECO-PREMIUM','Premium Plus Flexible':'ECO-PREMIUM-UNRESTRICTED',
 'First Base':'MIN-BUSINESS-OR-FIRST-BASIC','First Standard':'MIN-BUSINESS-OR-FIRST','First Flexible':'MIN-BUSINESS-OR-FIRST-UNRESTRICTED',
} as const;
export const unitedProductTier=(product:UnitedProduct):Tier=>product==='Economy Basic'?'Saver':product.startsWith('First')?'First':'Main';
export const unitedProductCabin=(product:UnitedProduct):UnitedCabin=>{const family=unitedProducts[product];return family.startsWith('MIN-')?'MIN-BUSINESS-OR-FIRST':family.includes('EPLUS')?'ECONOMY-MERCH-EPLUS':family.startsWith('ECO-PREMIUM')?'ECO-PREMIUM':'ECO-BASIC';};
export type UnitedProduct=keyof typeof unitedProducts;
export const unitedCabins=['ECO-BASIC','ECONOMY-MERCH-EPLUS','ECO-PREMIUM','MIN-BUSINESS-OR-FIRST'] as const;
export type UnitedCabin=typeof unitedCabins[number];
export interface UnitedSearchQuery {origin:string;destination:string;depart:string;returnDate:string|null;outboundFlight:string|null;outboundFare:UnitedProduct|null}
export interface UnitedSearchRequest {action:'united-search';source:'united';profile:string;/** null: signed out, no account check (route-search.ts). */expected:AccountProof|null;query:UnitedSearchQuery;captureFilters?:CaptureScope}
export interface UnitedRow {key:string;origin:string;destination:string;departureTime:string;arrivalTime:string;arrivalDate:string;durationMinutes:number;stops:number;cabins:UnitedCabin[];/** Codes of available columns whose fares cannot be read (page-policy/united-fares.ts). */columnsNotRead?:string[]}
export interface UnitedSegment {origin:string;destination:string;departureTime:string;arrivalTime:string;arrivalDayOffset:number;durationMinutes:number;connectionMinutes:number|null;flightNumber:string;operatingAirline:string|null}
export interface UnitedFare {product:UnitedProduct;amount:number;from:boolean}
export interface UnitedOption extends UnitedRow {segments:UnitedSegment[];fares:UnitedFare[]}
export interface UnitedCapture {captureFilters?:CaptureScope;phase:'outbound'|'return';options:UnitedOption[];selectedOutbound:UnitedOption|null}
export const unitedPending=['results-loading','results-count-missing','results-count-multiple','results-rows-incomplete'] as const;
export type UnitedPending=typeof unitedPending[number];
export const unitedSearchFailures=['browser-required','cancelled','network-error','query-mismatch','page-unrecognized','incomplete-results','results-count-partial','results-limit','results-duplicate-rows','results-changed','unsupported-products','date-unrecognized','fare-unrecognized','selection-unavailable','timed-out','invalid-response','no-results','provider-unavailable'] as const;
export type UnitedSearchFailure=typeof unitedSearchFailures[number];
export const unitedListLabels=['show-more','view-more','load-more','show-all','view-all','more-flights','other'] as const;
export interface UnitedListDiagnostic {reveal?:{guard:'invalid-count'|'row-count'|'button-count'|'disabled';matchingButtons:number};displayed:number;total:number;visibleRows:number;truncated:boolean;controls:{label:typeof unitedListLabels[number];enabled:boolean;counterDepth:number}[]}
export function validUnitedListDiagnostic(v:unknown):v is UnitedListDiagnostic {
 return exactKeys(v,['displayed','total','visibleRows','truncated','controls',...(v&&typeof v==='object'&&Object.hasOwn(v,'reveal')?['reveal']:[])])&&(!Object.hasOwn(v,'reveal')||exactKeys(v.reveal,['guard','matchingButtons'])&&['invalid-count','row-count','button-count','disabled'].includes(String(v.reveal.guard))&&Number.isInteger(v.reveal.matchingButtons)&&Number(v.reveal.matchingButtons)>=0&&Number(v.reveal.matchingButtons)<=10000)&&['displayed','total','visibleRows'].every(k=>Number.isInteger(v[k])&&Number(v[k])>=0&&Number(v[k])<=10000)&&typeof v.truncated==='boolean'&&Array.isArray(v.controls)&&v.controls.length<=8&&v.controls.every(c=>exactKeys(c,['label','enabled','counterDepth'])&&unitedListLabels.includes(c.label as typeof unitedListLabels[number])&&typeof c.enabled==='boolean'&&Number.isInteger(c.counterDepth)&&Number(c.counterDepth)>=0&&Number(c.counterDepth)<=5);
}
/** `siteShowsSignedIn`: a signed-out search's one sample saw an account signed in (visitor-sample.ts). */
export type UnitedSearchResult={status:'captured';data:UnitedCapture;timings?:UnitedTiming[];cost?:UnitedCost;responseComparison?:UnitedResponseComparison[];siteShowsSignedIn?:true}|{status:'account-required';account:Exclude<AccountCheck,{status:'authenticated'}>}|{status:'search-error';reason:UnitedSearchFailure;readiness?:ReadinessDiagnostic;list?:UnitedListDiagnostic;execution?:UnitedExecution;timings?:UnitedTiming[];cost?:UnitedCost;responseComparison?:UnitedResponseComparison[]};
export const unitedTimingStages=['account-before','search-navigation','outbound-capture','return-capture','account-after'] as const;
export interface UnitedTiming {stage:typeof unitedTimingStages[number];elapsedMs:number}
export function validUnitedTimings(value:unknown,phase?:UnitedCapture['phase']):value is UnitedTiming[] {
 if(!Array.isArray(value)||(value.length!==4&&value.length!==5))return false;
 const expected=(phase??(value.length===5?'return':'outbound'))==='return'?unitedTimingStages:unitedTimingStages.filter(s=>s!=='return-capture');
 return value.length===expected.length&&value.every((v,i)=>exactKeys(v,['stage','elapsedMs'])&&v.stage===expected[i]&&Number.isSafeInteger(v.elapsedMs)&&Number(v.elapsedMs)>=0&&(i===0||Number(v.elapsedMs)>=value[i-1].elapsedMs));
}
// Failed operations retain only completed milestones, never a fabricated final mark.
export function validUnitedTimingPrefix(value:unknown):value is UnitedTiming[] {
 if(!Array.isArray(value)||value.length>5)return false;
 const sequences=[unitedTimingStages,unitedTimingStages.filter(s=>s!=='return-capture')];
 return sequences.some(expected=>value.length<=expected.length&&value.every((v,i)=>exactKeys(v,['stage','elapsedMs'])&&v.stage===expected[i]&&Number.isSafeInteger(v.elapsedMs)&&Number(v.elapsedMs)>=0&&(i===0||Number(v.elapsedMs)>=value[i-1].elapsedMs)));
}
export interface UnitedCost {calls:number;readyMs:number;runMs:number;pollMs:number}
export function validUnitedCost(value:unknown):value is UnitedCost {
 return exactKeys(value,['calls','readyMs','runMs','pollMs'])&&Number.isSafeInteger(value.calls)&&Number(value.calls)>=0&&['readyMs','runMs','pollMs'].every(k=>Number.isSafeInteger(value[k])&&Number(value[k])>=0);
}
function keysWithOptional(v:unknown,required:string[],optional:string[]):v is Record<string,unknown> {
 return !!v&&typeof v==='object'&&!Array.isArray(v)&&required.every(k=>Object.hasOwn(v,k))&&Object.keys(v).every(k=>required.includes(k)||optional.includes(k));
}
export const unitedPageActions=['state','show-all-results','open-details','read-details','open-fares','read-fares','capture-details','capture-fares','acknowledge-basic','select'] as const;
export type UnitedPageAction=typeof unitedPageActions[number];
export const unitedExecutionStages=['account-before','search-navigation','account-after','validate-capture',...(['outbound','return'] as const).flatMap(phase=>unitedPageActions.flatMap(action=>(['ready','run'] as const).map(part=>`${phase}-${action}-${part}` as const)))] as const;
export const unitedExecutionCauses=[...unitedSearchFailures,...unitedPending,'ready-timeout','flow-timeout','injection-failed','permission-required','contract-unobserved','identity-mismatch',...(['pending-navigation','document-loading','probe-timeout','initializer-pending','unobserved'] as const).map(c=>`ready-timeout-${c}` as const),'unexpected-error'] as const;
export interface UnitedExecution {stage:typeof unitedExecutionStages[number];cause:typeof unitedExecutionCauses[number]}
export function validUnitedExecution(value:unknown):value is UnitedExecution {
 return exactKeys(value,['stage','cause'])&&unitedExecutionStages.includes(value.stage as UnitedExecution['stage'])&&unitedExecutionCauses.includes(value.cause as UnitedExecution['cause']);
}
// The page reports native facts only; `flight-harness/src/page-policy/united-fares.ts`
// names products and cabins and decides which columns and fare groups are supported.
export type UnitedFareCode=typeof unitedProducts[UnitedProduct];
export const validUnitedFareCode=(v:unknown):v is UnitedFareCode=>typeof v==='string'&&(Object.values(unitedProducts) as string[]).includes(v);
// A result-grid column as its cell names it. Unknown codes travel so that the
// local policy, not the page, refuses them.
export const validUnitedColumnCode=(v:unknown):v is string=>typeof v==='string'&&/^[A-Z][A-Z0-9-]{0,63}$/.test(v);
export const unitedColumnStates=['available','not-available','malformed'] as const;
export interface UnitedColumn {code:string;state:typeof unitedColumnStates[number]}
export type UnitedPageRow=Omit<UnitedRow,'cabins'|'columnsNotRead'>&{columns:UnitedColumn[]};
// `acknowledged` is null when the group has no acknowledgement checkbox.
export interface UnitedFareGroup {code:UnitedFareCode;amount:number;from:boolean;acknowledged:boolean|null}
// Panel waits default to 5 s (local policy), never exceed this and are always armed.
export const unitedPanelWaitMaxMs=10000;
export interface UnitedPageInput {query:UnitedSearchQuery;phase:'outbound'|'return';key?:string;column?:string;groups?:UnitedFareCode[];group?:UnitedFareCode;waitMs?:number}
export type UnitedPageResult={state:'waiting';pending?:UnitedPending}|{state:'acted'}|{state:'error';reason:UnitedSearchFailure;list?:UnitedListDiagnostic}|{state:'rows';rows:UnitedPageRow[]}|{state:'details';segments:UnitedSegment[]}|{state:'fares';groups:UnitedFareGroup[]};
const arr=(v:unknown,max:number,check:(v:unknown)=>boolean,min=0)=>Array.isArray(v)&&v.length>=min&&v.length<=max&&v.every(value=>check(value));
const text=(v:unknown,max=160)=>typeof v==='string'&&v.length>0&&v.length<=max&&!/[\x00-\x1f\x7f-\x9f]/.test(v);
const code=(v:unknown)=>typeof v==='string'&&/^[A-Z]{3}$/.test(v);
const date=(v:unknown)=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v;
const integer=(v:unknown,min:number,max:number)=>typeof v==='number'&&Number.isInteger(v)&&v>=min&&v<=max;
const time=(v:unknown)=>typeof v==='string'&&/^([01]\d|2[0-3]):[0-5]\d$/.test(v);
export const validUnitedProduct=(v:unknown):v is UnitedProduct=>typeof v==='string'&&Object.hasOwn(unitedProducts,v);
export function validUnitedQuery(v:unknown):v is UnitedSearchQuery {
 return exactKeys(v,['origin','destination','depart','returnDate','outboundFlight','outboundFare'])&&code(v.origin)&&code(v.destination)&&v.origin!==v.destination&&date(v.depart)&&(v.returnDate===null||date(v.returnDate)&&String(v.returnDate)>=String(v.depart))&&
  (v.outboundFlight===null&&v.outboundFare===null||v.returnDate!==null&&typeof v.outboundFlight==='string'&&/^[A-Z0-9]{2}\d{1,4}(?:,[A-Z0-9]{2}\d{1,4}){0,3}$/.test(v.outboundFlight)&&validUnitedProduct(v.outboundFare));
}
export function validUnitedSearchRequest(v:unknown):v is UnitedSearchRequest {return keysWithOptional(v,['action','source','profile','expected','query'],['captureFilters'])&&(!('captureFilters' in v)||validCaptureScope(v.captureFilters))&&v.action==='united-search'&&v.source==='united'&&validScope(v)&&(v.expected===null||validProof(v.expected))&&validUnitedQuery(v.query);}
const rowKeys=['key','origin','destination','departureTime','arrivalTime','arrivalDate','durationMinutes','stops'];
const validRowSummary=(v:Record<string,unknown>)=>text(v.key,600)&&code(v.origin)&&code(v.destination)&&v.origin!==v.destination&&time(v.departureTime)&&time(v.arrivalTime)&&date(v.arrivalDate)&&integer(v.durationMinutes,1,10080)&&integer(v.stops,0,3);
// Only an option may have columns that were not read, and then it needs no cabin and no fare. A row
// with one is no valid row for the response path (candidate.ts), which could not say so.
const unreadColumns=(v:unknown):boolean=>!!v&&typeof v==='object'&&Object.hasOwn(v,'columnsNotRead');
export function validUnitedRow(v:unknown,option=false):v is UnitedRow {
 const unread=option&&unreadColumns(v);
 return exactKeys(v,option?[...rowKeys,'cabins','segments','fares',...(unread?['columnsNotRead']:[])]:[...rowKeys,'cabins'])&&validRowSummary(v)&&(!unread||arr(v.columnsNotRead,8,validUnitedColumnCode,1)&&new Set(v.columnsNotRead as unknown[]).size===(v.columnsNotRead as unknown[]).length)&&arr(v.cabins,4,c=>unitedCabins.includes(c as UnitedCabin),unread?0:1)&&new Set(v.cabins as unknown[]).size===(v.cabins as unknown[]).length;
}
export const validUnitedRows=(v:unknown):v is UnitedRow[]=>arr(v,250,r=>validUnitedRow(r),1);
export function validUnitedPageRow(v:unknown):v is UnitedPageRow {
 return exactKeys(v,[...rowKeys,'columns'])&&validRowSummary(v)&&arr(v.columns,8,c=>exactKeys(c,['code','state'])&&validUnitedColumnCode(c.code)&&unitedColumnStates.includes(c.state as UnitedColumn['state']));
}
// Exactly the fields each page action uses.
const unitedInputFields:Record<UnitedPageAction,string[]>={
 state:[],'show-all-results':[],'open-details':['key'],'read-details':['key'],'capture-details':['key','waitMs'],
 'open-fares':['key','column'],'read-fares':['key','column','groups'],'capture-fares':['key','column','groups','waitMs'],
 'acknowledge-basic':['key','column','groups','group'],select:['key','column','groups','group'],
};
export function validUnitedPageInput(action:UnitedPageAction,v:unknown):v is UnitedPageInput {
 const fields=unitedInputFields[action];
 return exactKeys(v,['query','phase',...fields])&&validUnitedQuery(v.query)&&['outbound','return'].includes(String(v.phase))&&
  (!fields.includes('key')||text(v.key,600))&&(!fields.includes('column')||validUnitedColumnCode(v.column))&&
  (!fields.includes('groups')||arr(v.groups,3,validUnitedFareCode,1)&&new Set(v.groups as unknown[]).size===(v.groups as unknown[]).length)&&
  (!fields.includes('group')||validUnitedFareCode(v.group)&&(v.groups as unknown[]).includes(v.group))&&
  (!fields.includes('waitMs')||integer(v.waitMs,1,unitedPanelWaitMaxMs));
}
export function validUnitedFareGroup(v:unknown):v is UnitedFareGroup {
 return exactKeys(v,['code','amount','from','acknowledged'])&&validUnitedFareCode(v.code)&&typeof v.amount==='number'&&Number.isFinite(v.amount)&&v.amount>=0&&v.amount<=1000000&&typeof v.from==='boolean'&&(v.acknowledged===null||typeof v.acknowledged==='boolean');
}
export function validUnitedSegment(v:unknown):v is UnitedSegment {
 return exactKeys(v,['origin','destination','departureTime','arrivalTime','arrivalDayOffset','durationMinutes','connectionMinutes','flightNumber','operatingAirline'])&&code(v.origin)&&code(v.destination)&&v.origin!==v.destination&&time(v.departureTime)&&time(v.arrivalTime)&&integer(v.arrivalDayOffset,-1,3)&&integer(v.durationMinutes,1,10080)&&(v.connectionMinutes===null||integer(v.connectionMinutes,0,10080))&&typeof v.flightNumber==='string'&&/^[A-Z0-9]{2}\d{1,4}$/.test(v.flightNumber)&&(v.operatingAirline===null||text(v.operatingAirline));
}
export function validUnitedFare(v:unknown):v is UnitedFare {return exactKeys(v,['product','amount','from'])&&validUnitedProduct(v.product)&&typeof v.amount==='number'&&Number.isFinite(v.amount)&&v.amount>=0&&v.amount<=1000000&&typeof v.from==='boolean';}
export function validUnitedOption(v:unknown):v is UnitedOption {return validUnitedRow(v,true)&&arr((v as UnitedOption).segments,4,validUnitedSegment,1)&&arr((v as UnitedOption).fares,10,validUnitedFare,unreadColumns(v)?0:1)&&new Set((v as UnitedOption).fares.map(f=>f.product)).size===(v as UnitedOption).fares.length;}
// Leave room for the bounded response envelope below the 1 MB host frame cap.
export function unitedCaptureFitsTransport(v:UnitedCapture):boolean {return new TextEncoder().encode(JSON.stringify(v)).byteLength<=900000;}
export function validUnitedCapture(v:unknown):v is UnitedCapture {
 return keysWithOptional(v,['phase','options','selectedOutbound'],['captureFilters'])&&(!('captureFilters' in v)||validCaptureScope(v.captureFilters))&&['outbound','return'].includes(String(v.phase))&&arr(v.options,250,validUnitedOption,0)&&new Set((v.options as UnitedOption[]).map(o=>o.key)).size===(v.options as UnitedOption[]).length&&(v.phase==='outbound'?v.selectedOutbound===null:validUnitedOption(v.selectedOutbound))&&unitedCaptureFitsTransport(v as unknown as UnitedCapture);
}
export function unitedResultFitsTransport(v:unknown):boolean {try{const json=JSON.stringify(v);return typeof json==='string'&&new TextEncoder().encode(json).byteLength<990000;}catch{return false;}}
export function validUnitedSearchResult(v:unknown):v is UnitedSearchResult {
 if(keysWithOptional(v,['status','data'],['timings','cost','responseComparison','siteShowsSignedIn'])&&v.status==='captured')return (!('siteShowsSignedIn' in v)||v.siteShowsSignedIn===true)&&validUnitedCapture(v.data)&&unitedResultFitsTransport(v)&&(!('timings' in v)||validUnitedTimings(v.timings,v.data.phase))&&(!('cost' in v)||validUnitedCost(v.cost))&&(!('responseComparison' in v)||validUnitedResponseComparisons(v.responseComparison));
 if(exactKeys(v,['status','account'])&&v.status==='account-required')return validAccountCheck(v.account)&&v.account.status!=='authenticated';
 return keysWithOptional(v,['status','reason'],['execution','timings','cost','responseComparison','list','readiness'])&&v.status==='search-error'&&unitedSearchFailures.includes(v.reason as UnitedSearchFailure)&&(!('readiness' in v)||v.reason==='page-unrecognized'&&validUnitedExecution(v.execution)&&v.execution.cause.startsWith('ready-timeout')&&validReadinessDiagnostic(v.readiness))&&(!('list' in v)||v.reason==='results-count-partial'&&validUnitedListDiagnostic(v.list))&&(!('execution' in v)||validUnitedExecution(v.execution))&&(!('timings' in v)||validUnitedTimingPrefix(v.timings))&&(!('cost' in v)||validUnitedCost(v.cost))&&(!('responseComparison' in v)||validUnitedResponseComparisons(v.responseComparison));
}
export function unitedSearchUrl(q:UnitedSearchQuery):string {
 if(!validUnitedQuery(q))throw Error('Invalid United query');
 return 'https://www.united.com/en/us/fsr/choose-flights?'+new URLSearchParams({f:q.origin,t:q.destination,d:q.depart,...(q.returnDate===null?{tt:'1'}:{r:q.returnDate}),sc:q.returnDate===null?'7':'7,7',st:'bestmatches',cbm:'-1',cbm2:'-1',ft:'0',cp:'0',ct:'0',px:'1,0,0,0,0,0,0,0',taxng:'1',clm:'7',tqp:'R'});
}
export function validUnitedPageResult(v:unknown):v is UnitedPageResult {
 if(exactKeys(v,['state'])&&['waiting','acted'].includes(String(v.state)))return true;
 if(exactKeys(v,['state','pending'])&&v.state==='waiting')return unitedPending.includes(v.pending as UnitedPending);
 if(keysWithOptional(v,['state','reason'],['list'])&&v.state==='error')return unitedSearchFailures.includes(v.reason as UnitedSearchFailure)&&(!('list' in v)||v.reason==='results-count-partial'&&validUnitedListDiagnostic(v.list));
 if(exactKeys(v,['state','rows'])&&v.state==='rows')return arr(v.rows,250,validUnitedPageRow,1);
 if(exactKeys(v,['state','segments'])&&v.state==='details')return arr(v.segments,4,validUnitedSegment,1);
 if(exactKeys(v,['state','groups'])&&v.state==='fares')return arr(v.groups,3,validUnitedFareGroup,1)&&new Set((v.groups as UnitedFareGroup[]).map(g=>g.code)).size===(v.groups as unknown[]).length;
 return false;
}
