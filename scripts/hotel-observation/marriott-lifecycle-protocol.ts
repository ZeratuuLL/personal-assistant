import {exactKeys} from '../../packages/browser-extension/src/protocol.js';
import type {HotelEntryLayout} from '../../packages/browser-extension/src/hotel/discovery-page.js';
import {marriottDestinationReadiness,type MarriottDestinationProof,type MarriottPriceReadiness} from '../../packages/browser-extension/src/hotel/marriott-public-price-protocol.js';

export interface MarriottLifecyclePageResult {
 state:'ready'|'pending'|'context-changed';visibility:'visible'|'hidden'|'prerender'|null;focused:boolean|null;readyState:'interactive'|'complete'|null;
 scriptCount:number|null;hiddenFrames:number|null;nextData:boolean|null;layout:HotelEntryLayout|null;
}
export interface MarriottPriceProjection {status:'ready'|'query-unverified'|'pricing-unavailable'|'access-denied'|'challenge'|'rate-limited'|'site-changed';ratesParsed:boolean;candidateCount:number;propertyCount:number;destinationProof:MarriottDestinationProof|null;readiness:MarriottPriceReadiness;initialResponseStatus:number|null}
const integer=(value:unknown,max:number):value is number=>Number.isSafeInteger(value)&&Number(value)>=0&&Number(value)<=max;
export function validMarriottLifecycleLayout(value:unknown):value is HotelEntryLayout {
 if(!exactKeys(value,['totalElements','nativeControls','visibleNativeControls','authExcludedControls','openShadowHosts','frames'])||Object.values(value).some(count=>!integer(count,24000)))return false;
 return Number(value.visibleNativeControls)<=Number(value.nativeControls)&&Number(value.nativeControls)<=Number(value.totalElements)&&Number(value.authExcludedControls)<=Number(value.visibleNativeControls)&&Number(value.openShadowHosts)<=Number(value.totalElements)&&Number(value.frames)<=Number(value.totalElements);
}
export function validMarriottLifecyclePage(value:unknown):value is MarriottLifecyclePageResult {
 if(!exactKeys(value,['state','visibility','focused','readyState','scriptCount','hiddenFrames','nextData','layout'])||!['ready','pending','context-changed'].includes(value.state as string))return false;
 if(value.state!=='ready')return value.visibility===null&&value.focused===null&&value.readyState===null&&value.scriptCount===null&&value.hiddenFrames===null&&value.nextData===null&&value.layout===null;
 return ['visible','hidden','prerender'].includes(value.visibility as string)&&typeof value.focused==='boolean'&&['interactive','complete'].includes(value.readyState as string)&&integer(value.scriptCount,128)&&integer(value.hiddenFrames,512)&&typeof value.nextData==='boolean'&&validMarriottLifecycleLayout(value.layout);
}
export function validMarriottPriceProjection(value:unknown):value is MarriottPriceProjection {
 if(!exactKeys(value,['status','ratesParsed','candidateCount','propertyCount','destinationProof','readiness','initialResponseStatus'])||!['ready','query-unverified','pricing-unavailable','access-denied','challenge','rate-limited','site-changed'].includes(value.status as string)||typeof value.ratesParsed!=='boolean'||!integer(value.candidateCount,2048)||!integer(value.propertyCount,2048)||value.propertyCount>value.candidateCount||value.destinationProof!==null&&!['verified','missing','ambiguous','mismatch','unsafe'].includes(value.destinationProof as string)||value.initialResponseStatus!==null&&(!integer(value.initialResponseStatus,599)||value.initialResponseStatus<100))return false;
 const r=value.readiness;return exactKeys(r,['destination','destinationHint','rateHint','wait','waitMs','passes'])&&marriottDestinationReadiness.includes(r.destination as never)&&[null,true,false].includes(r.destinationHint as never)&&[null,true,false].includes(r.rateHint as never)&&['not-needed','hints-ready','expired','context-changed','budget-exhausted'].includes(r.wait as string)&&integer(r.waitMs,120000)&&typeof r.passes==='number'&&[1,2].includes(r.passes);
}
