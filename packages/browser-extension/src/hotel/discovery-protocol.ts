import {exactKeys} from '../protocol.js';
import {hotelFailures,type HotelBrowserFailure} from './protocol.js';
import type {HotelEntryEvidence,HotelEntryLayout} from './discovery-page.js';

export const discoveryAction='dev-discover-hotel-entry-v2';
export const discoveryKind='hotel-entry-evidence-v2';
export const discoveryLimit=24*1024;
export const discoverySources=['marriott','hyatt'] as const;
export type HotelDiscoverySource=typeof discoverySources[number];
// Implementation revision includes the fixed entry, independent of evidence schema v2.
export const discoveryRevision=4;
export const discoveryEntries={marriott:'https://www.marriott.com/',hyatt:'https://www.hyatt.com/en-US/home?searchLang=en'} as const;
export const discoveryPhases=['initialization','entry-navigation','entry-document','inspection','cleanup','completed'] as const;
export type HotelDiscoveryPhase=typeof discoveryPhases[number];
export type HotelDiscoveryOutcome=HotelBrowserFailure|'ready'|'entry-unrecognized'|'challenge'|'rate-limited';
export interface HotelDiscoveryRequest {source:HotelDiscoverySource;profile:string;action:typeof discoveryAction;step:'entry'}
export interface HotelDiscoveryResult {kind:typeof discoveryKind;source:HotelDiscoverySource;profile:string;context:'unverified-browser';observedAt:number;outcome:HotelDiscoveryOutcome;phase:HotelDiscoveryPhase;evidence:HotelEntryEvidence|null}
export const discoveryBytes=(value:unknown):number=>{try{return new TextEncoder().encode(JSON.stringify(value)).byteLength;}catch{return Infinity;}};
const safeText=(value:unknown,max:number,empty=false):value is string=>typeof value==='string'&&(empty||value.length>0)&&value.length<=max&&!/[\x00-\x1f\x7f]|[\w.+-]+@[\w.-]+\.[a-z]{2,}|bearer\s|(?:access|refresh|session)[_-]?token\s*[:=]|eyJ[A-Za-z0-9_-]{16}|\d{7,}/i.test(value);
const optional=(value:unknown)=>value===null||safeText(value,128);
export function validDiscoveryRequest(value:unknown):value is HotelDiscoveryRequest {
 return exactKeys(value,['source','profile','action','step'])&&discoverySources.includes(value.source as HotelDiscoverySource)&&typeof value.profile==='string'&&/^[a-z0-9_-]{1,32}$/.test(value.profile)&&value.action===discoveryAction&&value.step==='entry';
}
function validDiscoveryLayout(value:unknown):value is HotelEntryLayout {
 if(!exactKeys(value,['totalElements','nativeControls','visibleNativeControls','authExcludedControls','openShadowHosts','frames'])||Object.values(value).some(count=>!Number.isSafeInteger(count)||Number(count)<0||Number(count)>24000))return false;
 return Number(value.visibleNativeControls)<=Number(value.nativeControls)&&Number(value.nativeControls)<=Number(value.totalElements)&&Number(value.authExcludedControls)<=Number(value.visibleNativeControls)&&Number(value.openShadowHosts)<=Number(value.totalElements)&&Number(value.frames)<=Number(value.totalElements);
}
export function validDiscoveryEvidence(value:unknown,source:HotelDiscoverySource):value is HotelEntryEvidence {
 if(!(exactKeys(value,['readyState','controls','links','scripts','config'])||exactKeys(value,['readyState','controls','links','scripts','config','layout']))||!['interactive','complete'].includes(String(value.readyState))||!Array.isArray(value.controls)||value.controls.length>40||!Array.isArray(value.links)||value.links.length>15||!Array.isArray(value.scripts)||value.scripts.length>24)return false;
 if(Object.hasOwn(value,'layout')&&!validDiscoveryLayout(value.layout))return false;
 if(value.controls.some(c=>!exactKeys(c,['tag','type','name','id','role','testId','label','relevance'])||typeof c.tag!=='string'||!['input','button','select','element'].includes(c.tag)||typeof c.relevance!=='string'||!['search','unknown'].includes(c.relevance)||[c.type,c.name,c.id,c.role,c.testId,c.label].some(v=>!optional(v))||['password','hidden','email'].includes(String(c.type).toLowerCase())||c.tag==='element'&&(source!=='hyatt'||c.type!==null||!['button','searchbox','combobox'].includes(String(c.role)))))return false;
 const origin=new URL(discoveryEntries[source]).origin;
 if(value.links.some(link=>!exactKeys(link,['label','path'])||!safeText(link.label,120)||!safeText(link.path,512)||!link.path.startsWith('/')||link.path.startsWith('//')||/[?#]|account|profile|confirmation|payment|checkout|receipt|password|sign.?in|login/i.test(link.path)||!/search|find|hotel|room|rate|destination/i.test(link.path)))return false;
 if(value.scripts.some(script=>{
  // Build hashes in public static paths may contain long digits; no query or fragment is exported.
  if(typeof script!=='string'||script.length>1024||/[\x00-\x1f\x7f]|@|eyJ[A-Za-z0-9_-]{16}/.test(script))return true;
  try{const url=new URL(script);return url.origin!==origin||!!url.username||!!url.password||!!url.search||!!url.hash||!url.pathname.endsWith('.js')||!/static|clientlib|assets|bundle|scripts|dist|chunks/i.test(url.pathname);}catch{return true;}
 }))return false;
 const config=value.config;
 return exactKeys(config,['nextData','nextRoot','envKeys'])&&typeof config.nextData==='boolean'&&typeof config.nextRoot==='boolean'&&Array.isArray(config.envKeys)&&config.envKeys.length<=20&&config.envKeys.every(key=>safeText(key,128)&&/^[A-Za-z_][A-Za-z0-9_]*$/.test(key))&&discoveryBytes(value)<=discoveryLimit;
}
export function validDiscoveryResult(value:unknown):value is HotelDiscoveryResult {
 if(!exactKeys(value,['kind','source','profile','context','observedAt','outcome','phase','evidence'])||value.kind!==discoveryKind||!discoverySources.includes(value.source as HotelDiscoverySource)||typeof value.profile!=='string'||!/^[a-z0-9_-]{1,32}$/.test(value.profile)||value.context!=='unverified-browser'||!Number.isSafeInteger(value.observedAt)||Number(value.observedAt)<=0||!discoveryPhases.includes(value.phase as HotelDiscoveryPhase)||![...hotelFailures,'ready','entry-unrecognized','challenge','rate-limited'].includes(value.outcome as HotelDiscoveryOutcome)||discoveryBytes(value)>discoveryLimit)return false;
 if(value.outcome==='ready')return value.phase==='completed'&&validDiscoveryEvidence(value.evidence,value.source as HotelDiscoverySource)&&!!(value.evidence.controls.length+value.evidence.links.length+value.evidence.scripts.length);
 if(value.outcome==='entry-unrecognized'&&value.evidence!==null)return value.phase==='inspection'&&validDiscoveryEvidence(value.evidence,value.source as HotelDiscoverySource)&&value.evidence.layout!==undefined&&value.evidence.controls.length+value.evidence.links.length+value.evidence.scripts.length===0;
 return value.evidence===null&&value.phase!=='completed'&&((value.outcome==='cleanup-failed')===(value.phase==='cleanup'));
}
export function discoveryMatchesRequest(result:unknown,request:HotelDiscoveryRequest):result is HotelDiscoveryResult {
 return validDiscoveryRequest(request)&&validDiscoveryResult(result)&&result.source===request.source&&result.profile===request.profile;
}
