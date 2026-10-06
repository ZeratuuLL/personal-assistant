import {exactKeys} from '../../packages/browser-extension/src/protocol.js';
import {ihgDirectResultsUrl,ihgDirectParameterKeys} from '../../packages/browser-extension/src/hotel/ihg-direct-results-query.js';
import type {IhgSearchFormQuery} from '../../packages/browser-extension/src/hotel/ihg-search-page.js';
import {entryRoute,type EntrySample} from './ihg-entry-diagnostics.js';
import {validIhgStateSummary,type IhgStateSummary} from './ihg-state-page.js';
export const directReasons=['pending','none','route-mismatch','parameter-mismatch','duplicate-parameter','url-canonicalized','url-extra-parameters','url-unclassified','access-denied','rate-limited','challenge','login-context','untrusted','limit'] as const;
export interface IhgDirectUrlDelta {parameterOrder:'same'|'reordered';parameterEncoding:'identical'|'re-encoded';fragment:'none'|'present';extraParameterCount:number;extraParameterLengthClass:'none'|'short'|'long';documentContinuity:'same-document'|'new-document'|null}
export interface IhgDirectResult {route:EntrySample['route'];parameters:Record<typeof ihgDirectParameterKeys[number],'preserved'|'absent'|'changed'>|null;reason:typeof directReasons[number];urlDelta:IhgDirectUrlDelta|null;embeddedState:IhgStateSummary|null}
const decodeKey=(value:string)=>{try{return decodeURIComponent(value.replaceAll('+',' '));}catch{return null;}};
export function inspectIhgDirectUrl(href:unknown,query:IhgSearchFormQuery):IhgDirectResult {
 const out:IhgDirectResult={route:entryRoute(href),parameters:null,reason:'route-mismatch',urlDelta:null,embeddedState:null};
 if(href===undefined||href==='about:blank'){out.reason='pending';return out;}
 const expected=ihgDirectResultsUrl(query);if(!expected||out.route!=='results'||typeof href!=='string')return out;
 const actual=new URL(href),target=new URL(expected);let duplicate=false;
 out.parameters={} as NonNullable<IhgDirectResult['parameters']>;
 for(const key of ihgDirectParameterKeys){const values=actual.searchParams.getAll(key);duplicate||=values.length>1;out.parameters[key]=values.length===0?'absent':values.length===1&&values[0]===target.searchParams.get(key)?'preserved':'changed';}
 const allowed=new Set<string>(ihgDirectParameterKeys),actualKeys=[...actual.searchParams.keys()],expectedKeys=[...target.searchParams.keys()];
 const actualAllowedKeys=actualKeys.filter(key=>allowed.has(key));let extraCount=0,extraLong=false;
 for(const [key,value] of actual.searchParams){if(!allowed.has(key)){extraCount=Math.min(16,extraCount+1);if(value.length>16)extraLong=true;}}
 const rawPairs=(url:URL)=>url.search.slice(1).split('&').filter(Boolean),expectedRaw=new Map(rawPairs(target).map(pair=>[decodeKey(pair.split('=',1)[0]!),pair]));
 const actualRaw=rawPairs(actual),actualRawAllowed=new Map<string,string>();
 for(const pair of actualRaw){const key=decodeKey(pair.split('=',1)[0]!);if(key&&allowed.has(key)&&!actualRawAllowed.has(key))actualRawAllowed.set(key,pair);}
 out.urlDelta={parameterOrder:actualAllowedKeys.length===expectedKeys.length&&actualAllowedKeys.every((key,index)=>key===expectedKeys[index])?'same':'reordered',parameterEncoding:ihgDirectParameterKeys.every(key=>actualRawAllowed.get(key)===expectedRaw.get(key))?'identical':'re-encoded',fragment:actual.hash?'present':'none',extraParameterCount:extraCount,extraParameterLengthClass:extraCount===0?'none':extraLong?'long':'short',documentContinuity:null};
 // entryRoute already pins exact origin/path, so url-unclassified is a fail-closed
 // sentinel for future classifier changes rather than an expected current branch.
 out.reason=duplicate?'duplicate-parameter':Object.values(out.parameters).some(v=>v!=='preserved')?'parameter-mismatch':extraCount>0?'url-extra-parameters':actual.href===expected?'none':actual.origin===target.origin&&actual.pathname===target.pathname?'url-canonicalized':'url-unclassified';return out;
}
export function validIhgDirectResult(v:unknown):v is IhgDirectResult {
 if(!exactKeys(v,['route','parameters','reason','urlDelta','embeddedState'])||!(typeof v.route==='string'&&['blank','reservation','results','missing','malformed','other-origin','other-path'].includes(v.route))||!directReasons.includes(v.reason as never))return false;
 if(v.parameters!==null&&(!exactKeys(v.parameters,[...ihgDirectParameterKeys])||!Object.values(v.parameters).every(p=>typeof p==='string'&&['preserved','absent','changed'].includes(p))))return false;
 if(v.route==='results'&&(v.parameters===null||!exactKeys(v.urlDelta,['parameterOrder','parameterEncoding','fragment','extraParameterCount','extraParameterLengthClass','documentContinuity'])||!['same','reordered'].includes(v.urlDelta.parameterOrder)||!['identical','re-encoded'].includes(v.urlDelta.parameterEncoding)||!['none','present'].includes(v.urlDelta.fragment)||!Number.isInteger(v.urlDelta.extraParameterCount)||v.urlDelta.extraParameterCount<0||v.urlDelta.extraParameterCount>16||!['none','short','long'].includes(v.urlDelta.extraParameterLengthClass)||v.urlDelta.documentContinuity!==null&&!['same-document','new-document'].includes(v.urlDelta.documentContinuity)))return false;
 if(v.route!=='results'&&(v.parameters!==null||v.urlDelta!==null))return false;
 if(v.reason==='none'&&(v.route!=='results'||!v.parameters||Object.values(v.parameters).some(p=>p!=='preserved')||!v.urlDelta||v.urlDelta.parameterOrder!=='same'||v.urlDelta.parameterEncoding!=='identical'||v.urlDelta.fragment!=='none'||v.urlDelta.extraParameterCount!==0))return false;
 if(v.urlDelta&&(v.urlDelta.extraParameterCount===0)!==(v.urlDelta.extraParameterLengthClass==='none'))return false;
 if(v.reason==='url-canonicalized'&&(v.route!=='results'||!v.parameters||Object.values(v.parameters).some(p=>p!=='preserved')||!v.urlDelta||v.urlDelta.extraParameterCount!==0))return false;
 if(v.reason==='url-extra-parameters'&&(!v.urlDelta||v.urlDelta.extraParameterCount===0))return false;
 if(v.embeddedState!==null&&!['none','url-canonicalized'].includes(v.reason))return false;
 return v.embeddedState===null||validIhgStateSummary(v.embeddedState)&&v.embeddedState.state==='ready';
}
