import {exactKeys} from '../protocol.js';
import {hotelFailures,type HotelBrowserFailure} from './protocol.js';
import type {HotelEntryEvidence,HotelEntryLayout,HotelEntryPageResult,HotelEntryComposition} from './discovery-page.js';

export const discoveryAction='dev-discover-hotel-entry-v2';
export const discoveryKind='hotel-entry-evidence-v2';
export const discoveryLimit=24*1024;
export const discoverySources=['marriott','hyatt'] as const;
export type HotelDiscoverySource=typeof discoverySources[number];
// Implementation revision includes the fixed entry, independent of evidence schema v2.
export const discoveryRevision=14;
export const discoveryEntries={marriott:'https://www.marriott.com/',hyatt:'https://www.hyatt.com/'} as const;
export const discoveryPhases=['initialization','entry-navigation','entry-document','inspection','activation','cleanup','completed'] as const;
export type HotelDiscoveryPhase=typeof discoveryPhases[number];
export type HotelDiscoveryOutcome=HotelBrowserFailure|'ready'|'entry-unrecognized'|'challenge'|'rate-limited'|'activation-unavailable';
export interface HotelDiscoveryRequest {source:HotelDiscoverySource;profile:string;action:typeof discoveryAction;step:'entry'|'entry-activation-check'|'existing-entry';tabId?:number}
export interface HotelActivationComparison {
 before:{visibility:'visible'|'hidden';searchControls:number;unknownControls:number;layout:HotelEntryLayout};
 afterVisibility:'visible'|'hidden';restoration:'restored'|'user-switched'|'prior-tab-unavailable';
}
export interface HotelDiscoveryResult {kind:typeof discoveryKind;source:HotelDiscoverySource;profile:string;context:'unverified-browser';observedAt:number;outcome:HotelDiscoveryOutcome;phase:HotelDiscoveryPhase;evidence:HotelEntryEvidence|null;comparison?:HotelActivationComparison|null;inspection?:'existing-tab'}
export const discoveryBytes=(value:unknown):number=>{try{return new TextEncoder().encode(JSON.stringify(value)).byteLength;}catch{return Infinity;}};
const safeText=(value:unknown,max:number,empty=false):value is string=>typeof value==='string'&&(empty||value.length>0)&&value.length<=max&&!/[\x00-\x1f\x7f]|[\w.+-]+@[\w.-]+\.[a-z]{2,}|bearer\s|(?:access|refresh|session)[_-]?token\s*[:=]|eyJ[A-Za-z0-9_-]{16}|\d{7,}/i.test(value);
const optional=(value:unknown)=>value===null||safeText(value,128);
const frameAccountText=/account|profile|password|passcode|credential|username|email|authenticat|sign[\s_-]?in|log[\s_-]?in|log[\s_-]?out|sign[\s_-]?out|register|enroll|member|loyalty|bonvoy|worldofhyatt|confirmation|payment|receipt/i;
const privateProse=/(?:api[\s_-]?key|token|secret|authorization)\s*[:=]|(?:access|refresh|session)[\s_-]?token|recent|history|saved|checkout|[<>]|https?:\/\//i;
const publicFrameLabel=(value:unknown)=>value===null||safeText(value,128)&&!frameAccountText.test(value);
export function validDiscoveryRequest(value:unknown):value is HotelDiscoveryRequest {
 const existing=!!value&&typeof value==='object'&&'step' in value&&value.step==='existing-entry';
 return exactKeys(value,['source','profile','action','step',...(existing?['tabId']:[])])&&discoverySources.includes(value.source as HotelDiscoverySource)&&typeof value.profile==='string'&&/^[a-z0-9_-]{1,32}$/.test(value.profile)&&value.action===discoveryAction&&(value.step==='entry'||value.source==='hyatt'&&value.step==='entry-activation-check'||existing&&Number.isSafeInteger(value.tabId)&&Number(value.tabId)>0&&Number(value.tabId)<=2147483647);
}
function validDiscoveryLayout(value:unknown):value is HotelEntryLayout {
 if(!exactKeys(value,['totalElements','nativeControls','visibleNativeControls','authExcludedControls','openShadowHosts','frames'])||Object.values(value).some(count=>!Number.isSafeInteger(count)||Number(count)<0||Number(count)>24000))return false;
 return Number(value.visibleNativeControls)<=Number(value.nativeControls)&&Number(value.nativeControls)<=Number(value.totalElements)&&Number(value.authExcludedControls)<=Number(value.visibleNativeControls)&&Number(value.openShadowHosts)<=Number(value.totalElements)&&Number(value.frames)<=Number(value.totalElements);
}
function validDiscoveryComposition(value:unknown):value is HotelEntryComposition {
 if(!exactKeys(value,['document','frames','scripts','bootstrap','nextMarkers','titleClass','bodyTextLengthClass'])||!exactKeys(value.document,['pathClass','navigationType','redirectCount','responseStatus','transfer'])||!exactKeys(value.frames,['count','hiddenCount','sameOrigin','marriottSubdomain','thirdParty'])||!exactKeys(value.scripts,['inline','external','sameOrigin','marriottSubdomain','thirdParty'])||!exactKeys(value.bootstrap,['scriptTags','resourceTiming','scriptResources'])||!exactKeys(value.bootstrap.scriptTags,['appAsset','otherSameOrigin'])||!exactKeys(value.bootstrap.scriptResources,['appAsset','otherSameOrigin']))return false;
 const count=(candidate:unknown)=>Number.isSafeInteger(candidate)&&Number(candidate)>=0&&Number(candidate)<=24000;
 const validBucket=(bucket:unknown)=>exactKeys(bucket,['total','status2xx','status3xx','status4xx','status5xx','statusUnknown','transferZero','transferNonzero'])&&Object.values(bucket).every(count)&&Number(bucket.status2xx)+Number(bucket.status3xx)+Number(bucket.status4xx)+Number(bucket.status5xx)+Number(bucket.statusUnknown)===Number(bucket.total)&&Number(bucket.transferZero)+Number(bucket.transferNonzero)===Number(bucket.total);
 const document=value.document;
 if(typeof document.pathClass!=='string'||!['homepage','search-results','other'].includes(document.pathClass)||document.navigationType!==null&&(typeof document.navigationType!=='string'||!['navigate','reload','back_forward','prerender'].includes(document.navigationType))||document.redirectCount!==null&&(!Number.isSafeInteger(document.redirectCount)||Number(document.redirectCount)<0||Number(document.redirectCount)>20)||document.responseStatus!==null&&(!Number.isInteger(document.responseStatus)||Number(document.responseStatus)<100||Number(document.responseStatus)>599)||document.transfer!==null&&(typeof document.transfer!=='string'||!['zero','nonzero'].includes(document.transfer))||document.navigationType===null&&(document.redirectCount!==null||document.responseStatus!==null||document.transfer!==null))return false;
 if(!Object.values(value.frames).every(count)||!Object.values(value.scripts).every(count)||!Object.values(value.bootstrap.scriptTags).every(count)||(typeof value.bootstrap.resourceTiming!=='string'||!['available','unavailable','possibly-truncated','oversized'].includes(value.bootstrap.resourceTiming))||!validBucket(value.bootstrap.scriptResources.appAsset)||!validBucket(value.bootstrap.scriptResources.otherSameOrigin)||typeof value.nextMarkers!=='boolean'||(typeof value.titleClass!=='string'||!['none','marriott','other-public','private-or-oversized','access-denied','challenge','rate-limited'].includes(value.titleClass))||(typeof value.bodyTextLengthClass!=='string'||!['none','short','long'].includes(value.bodyTextLengthClass)))return false;
 const frames=value.frames as Record<'count'|'hiddenCount'|'sameOrigin'|'marriottSubdomain'|'thirdParty',number>,scripts=value.scripts as Record<'inline'|'external'|'sameOrigin'|'marriottSubdomain'|'thirdParty',number>;
 const resources=value.bootstrap.scriptResources as {appAsset:{total:number};otherSameOrigin:{total:number}};
 return frames.hiddenCount<=frames.count&&frames.sameOrigin+frames.marriottSubdomain+frames.thirdParty<=frames.count-frames.hiddenCount&&scripts.inline+scripts.external<=24000&&scripts.sameOrigin+scripts.marriottSubdomain+scripts.thirdParty===scripts.external&&Number(value.bootstrap.scriptTags.appAsset)+Number(value.bootstrap.scriptTags.otherSameOrigin)===scripts.sameOrigin&&(value.bootstrap.resourceTiming==='available'||resources.appAsset.total===0&&resources.otherSameOrigin.total===0);
}
export function validActivationComparison(value:unknown):value is HotelActivationComparison {
 if(!exactKeys(value,['before','afterVisibility','restoration'])||!exactKeys(value.before,['visibility','searchControls','unknownControls','layout'])||(typeof value.before.visibility!=='string'||!['visible','hidden'].includes(value.before.visibility))||(typeof value.afterVisibility!=='string'||!['visible','hidden'].includes(value.afterVisibility))||(typeof value.restoration!=='string'||!['restored','user-switched','prior-tab-unavailable'].includes(value.restoration))||!validDiscoveryLayout(value.before.layout)||discoveryBytes(value)>1024)return false;
 const counts=[value.before.searchControls,value.before.unknownControls];
 return counts.every(count=>Number.isSafeInteger(count)&&Number(count)>=0&&Number(count)<=40)&&Number(counts[0])+Number(counts[1])<=40;
}
export function validDiscoveryEvidence(value:unknown,source:HotelDiscoverySource):value is HotelEntryEvidence {
 if(!discoverySources.includes(source)||!value||typeof value!=='object'||Array.isArray(value))return false;
 const origin=new URL(discoveryEntries[source]).origin;
 const optionalKeys=['layout','publicFrames','diagnostics','pageText','composition'].filter(key=>Object.hasOwn(value,key));
 if(!exactKeys(value,['readyState','controls','links','scripts','config',...optionalKeys])||typeof value.readyState!=='string'||!['interactive','complete'].includes(value.readyState)||!Array.isArray(value.controls)||value.controls.length>40||!Array.isArray(value.links)||value.links.length>15||!Array.isArray(value.scripts)||value.scripts.length>24)return false;
 if(Object.hasOwn(value,'layout')&&!validDiscoveryLayout(value.layout))return false;
 if(Object.hasOwn(value,'composition')&&(source!=='marriott'||!validDiscoveryComposition(value.composition)))return false;
 if(Object.hasOwn(value,'pageText')){
  if(source!=='marriott'||!Array.isArray(value.pageText)||value.pageText.length>12||discoveryBytes(value.pageText)>2048)return false;
  const seen=new Set<string>();
  if(value.pageText.some(row=>{
   if(!exactKeys(row,['kind','text'])||typeof row.kind!=='string'||!['title','heading','status','leaf'].includes(row.kind)||!safeText(row.text,160)||row.text.trim().length===0||frameAccountText.test(row.text)||privateProse.test(row.text))return true;
   const key=row.kind+'\n'+row.text;if(seen.has(key))return true;seen.add(key);return false;
  }))return false;
 }
 if(Object.hasOwn(value,'diagnostics')){
  const diagnostics=value.diagnostics,count=(value:unknown)=>Number.isSafeInteger(value)&&Number(value)>=0&&Number(value)<=24000;
  if(!exactKeys(diagnostics,['omittedControls','customHosts','frames'])||!exactKeys(diagnostics.omittedControls,['hidden','privateType','authContext','labelExcluded'])||!Object.values(diagnostics.omittedControls).every(count)||!Array.isArray(diagnostics.customHosts)||diagnostics.customHosts.length>(source==='marriott'?0:32)||!Array.isArray(diagnostics.frames)||diagnostics.frames.length>(source==='marriott'?4:8))return false;
  if(diagnostics.customHosts.some(host=>!exactKeys(host,['tag','openShadow','nativeControls','genericControls'])||!safeText(host.tag,128)||!/^[a-z][a-z0-9._-]*-[a-z0-9._-]+$/.test(host.tag)||frameAccountText.test(host.tag)||typeof host.openShadow!=='boolean'||!count(host.nativeControls)||!count(host.genericControls)))return false;
  if(diagnostics.frames.some(frame=>{
   if(!exactKeys(frame,['reason','origin'])||typeof frame.reason!=='string'||!['hidden','private-context','foreign-origin','path-rejected','public'].includes(frame.reason))return true;
   if(['hidden','private-context','path-rejected'].includes(frame.reason))return frame.origin!==null;
   if(frame.origin===null)return frame.reason==='foreign-origin';
   if(!safeText(frame.origin,256)||frameAccountText.test(frame.origin))return true;
   try{
    const url=new URL(frame.origin);
    return url.protocol!=='https:'||!!url.username||!!url.password||url.origin!==frame.origin||(frame.reason==='public'?url.origin!==origin:url.origin===origin);
   }catch{return true;}
  }))return false;
 }
 if(Object.hasOwn(value,'publicFrames')){
  if(source!=='hyatt'||!Array.isArray(value.publicFrames)||value.publicFrames.length>8||value.publicFrames.some(frame=>{
   if(!exactKeys(frame,['kind','path','id','title','visible'])||typeof frame.kind!=='string'||!['hyatt-src','srcdoc','blank'].includes(frame.kind)||frame.visible!==true||!publicFrameLabel(frame.id)||!publicFrameLabel(frame.title))return true;
   if(frame.kind!=='hyatt-src')return frame.path!==null;
   if(!safeText(frame.path,512)||!/^\/(?!\/)[A-Za-z0-9/_.~-]*$/.test(frame.path)||frameAccountText.test(frame.path)||/checkout/i.test(frame.path))return true;
   // The collector exports resolved pathnames, never a URL or dot-segment route.
   return new URL(frame.path,discoveryEntries.hyatt).pathname!==frame.path;
  }))return false;
 }
 if(value.controls.some(c=>!exactKeys(c,['tag','type','name','id','role','testId','label','relevance'])||typeof c.tag!=='string'||!['input','button','select','element'].includes(c.tag)||typeof c.relevance!=='string'||!['search','unknown'].includes(c.relevance)||[c.type,c.name,c.id,c.role,c.testId,c.label].some(v=>!optional(v))||['password','hidden','email'].includes(String(c.type).toLowerCase())||c.tag==='element'&&(source!=='hyatt'||c.type!==null||!['button','searchbox','combobox'].includes(String(c.role)))))return false;
 if(value.links.some(link=>!exactKeys(link,['label','path'])||!safeText(link.label,120)||!safeText(link.path,512)||!link.path.startsWith('/')||link.path.startsWith('//')||/[?#]|account|profile|confirmation|payment|checkout|receipt|password|sign.?in|login/i.test(link.path)||!/search|find|hotel|room|rate|destination/i.test(link.path)))return false;
 if(value.scripts.some(script=>{
  // Build hashes in public static paths may contain long digits; no query or fragment is exported.
  if(typeof script!=='string'||script.length>1024||/[\x00-\x1f\x7f]|@|eyJ[A-Za-z0-9_-]{16}/.test(script))return true;
  try{const url=new URL(script);return url.origin!==origin||!!url.username||!!url.password||!!url.search||!!url.hash||!url.pathname.endsWith('.js')||!/static|clientlib|assets|bundle|scripts|dist|chunks/i.test(url.pathname);}catch{return true;}
 }))return false;
 const config=value.config;
 if(!exactKeys(config,['nextData','nextRoot','envKeys'])||typeof config.nextData!=='boolean'||typeof config.nextRoot!=='boolean'||!Array.isArray(config.envKeys)||config.envKeys.length>20||!config.envKeys.every(key=>safeText(key,128)&&/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)))return false;
 if(Object.hasOwn(value,'composition')){
  const composition=value.composition as HotelEntryComposition,layout=value.layout as HotelEntryLayout|undefined;
  if(!layout||composition.frames.count!==layout.frames||composition.nextMarkers!==(config.nextData||config.nextRoot))return false;
 }
 return discoveryBytes(value)<=discoveryLimit;
}
export function validHotelEntryPageResult(value:unknown,source:HotelDiscoverySource):value is HotelEntryPageResult {
 if(!discoverySources.includes(source)||!exactKeys(value,['state','evidence'])||typeof value.state!=='string'||!['ready','pending','access-denied','challenge','rate-limited','site-changed'].includes(value.state))return false;
 return value.state==='ready'?validDiscoveryEvidence(value.evidence,source):value.evidence===null;
}
export function validDiscoveryResult(value:unknown):value is HotelDiscoveryResult {
 const compared=!!value&&typeof value==='object'&&Object.hasOwn(value,'comparison');
 const inspected=!!value&&typeof value==='object'&&Object.hasOwn(value,'inspection');
 if(!exactKeys(value,['kind','source','profile','context','observedAt','outcome','phase','evidence',...(compared?['comparison']:[]),...(inspected?['inspection']:[])])||value.kind!==discoveryKind||!discoverySources.includes(value.source as HotelDiscoverySource)||typeof value.profile!=='string'||!/^[a-z0-9_-]{1,32}$/.test(value.profile)||value.context!=='unverified-browser'||!Number.isSafeInteger(value.observedAt)||Number(value.observedAt)<=0||!discoveryPhases.includes(value.phase as HotelDiscoveryPhase)||![...hotelFailures,'ready','entry-unrecognized','challenge','rate-limited','activation-unavailable'].includes(value.outcome as HotelDiscoveryOutcome)||discoveryBytes(value)>discoveryLimit)return false;
 if(inspected&&(compared||value.inspection!=='existing-tab'||!['initialization','entry-document','inspection','completed'].includes(String(value.phase))||value.outcome==='cleanup-failed'||value.outcome==='activation-unavailable'||value.evidence!==null&&discoveryBytes(value.evidence)>23*1024))return false;
 if(compared){
  if(value.source!=='hyatt')return false;
  if(value.evidence!==null){if(!['ready','entry-unrecognized'].includes(String(value.outcome))||!validActivationComparison(value.comparison)||!validDiscoveryEvidence(value.evidence,'hyatt')||value.evidence.layout===undefined||discoveryBytes(value.evidence)>23*1024)return false;}
  else if(value.comparison!==null)return false;
 }else if(value.outcome==='activation-unavailable'||value.phase==='activation')return false;
 if(value.outcome==='activation-unavailable'&&value.phase!=='activation')return false;
 if(value.outcome==='ready')return value.phase==='completed'&&validDiscoveryEvidence(value.evidence,value.source as HotelDiscoverySource)&&!!(value.evidence.controls.length+value.evidence.links.length+value.evidence.scripts.length);
 if(value.outcome==='entry-unrecognized'&&value.evidence!==null)return value.phase==='inspection'&&validDiscoveryEvidence(value.evidence,value.source as HotelDiscoverySource)&&value.evidence.layout!==undefined&&value.evidence.controls.length+value.evidence.links.length+value.evidence.scripts.length===0;
 return value.evidence===null&&value.phase!=='completed'&&((value.outcome==='cleanup-failed')===(value.phase==='cleanup'));
}
export function discoveryMatchesRequest(result:unknown,request:HotelDiscoveryRequest):result is HotelDiscoveryResult {
 return validDiscoveryRequest(request)&&validDiscoveryResult(result)&&result.source===request.source&&result.profile===request.profile&&Object.hasOwn(result,'comparison')===(request.step==='entry-activation-check')&&Object.hasOwn(result,'inspection')===(request.step==='existing-entry');
}
