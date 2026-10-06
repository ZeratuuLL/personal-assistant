import {exactKeys} from '../../packages/browser-extension/src/protocol.js';

export const ihgListSurfaceReasons=['none','untrusted-document','document-changed','href-changed','href-limit','root-missing','root-limit','unsafe-context','dom-limit','deadline','unmapped'] as const;
export const ihgListSurfaceParameterKeys=['qDest','qCiD','qCoD','qCiMy','qCoMy','qAdlt','qRms','qChld','qRtP'] as const;
export type IhgListSurfaceReason=typeof ihgListSurfaceReasons[number];
export type IhgListSurfaceClass='rendered-list'|'network-observed'|'quiet'|'active'|'inconclusive';
export interface IhgListSurfaceEndpoint {count:number;firstStartedMs:number|null;initiators:{fetch:number;xhr:number;other:number}}
export interface IhgListSurfaceSample {
 elapsedMs:number;sinceNavigationMs:number;readyState:'loading'|'interactive'|'complete';documentVisibility:'visible'|'hidden'|'other';documentFocus:boolean;rootEpoch:number;hrefEpoch:number;
 elements:number;scanIncomplete:boolean;jsonScripts:number;
 links:{property:number;propertyCodes:number;detail:number;total:number};
 indicators:{progress:number;live:number;alerts:number;passwordInputs:number;challengeFrames:number;forms:number;main:'none'|'one'|'multiple'};
 resources:{entries:number;bufferLikelyFull:boolean;offers:IhgListSurfaceEndpoint;hotelInfo:IhgListSurfaceEndpoint};
 mutationsSince:{records:number;added:number;removed:number};
}
export interface IhgListSurfaceResult {kind:'ihg-list-surface-v2';status:'observed'|'stopped';reason:IhgListSurfaceReason;samples:IhgListSurfaceSample[];transitions:{hrefRewrites:number;rootReplacements:number;rootSwapRecords:number;firstMs:number|null;lastMs:number|null};mutations:{records:number;added:number;removed:number;lastAtMs:number|null};incomplete:boolean}
const integer=(v:unknown,max:number)=>Number.isInteger(v)&&Number(v)>=0&&Number(v)<=max;
const member=(v:unknown,values:readonly string[])=>typeof v==='string'&&values.includes(v);
const endpoint=(v:unknown)=>exactKeys(v,['count','firstStartedMs','initiators'])&&integer(v.count,24)&&(v.firstStartedMs===null||integer(v.firstStartedMs,600000))&&exactKeys(v.initiators,['fetch','xhr','other'])&&Object.values(v.initiators).every(n=>integer(n,24))&&Number(v.initiators.fetch)+Number(v.initiators.xhr)+Number(v.initiators.other)===v.count;
export function validIhgListSurfaceResult(v:unknown):v is IhgListSurfaceResult {
 if(!exactKeys(v,['kind','status','reason','samples','transitions','mutations','incomplete'])||v.kind!=='ihg-list-surface-v2'||!member(v.status,['observed','stopped'])||!member(v.reason,ihgListSurfaceReasons)||(v.status==='observed')!==(v.reason==='none')||typeof v.incomplete!=='boolean'||!Array.isArray(v.samples)||v.samples.length>4)return false;
 let rootEpoch=0,hrefEpoch=0;if(!v.samples.every(s=>{if(!exactKeys(s,['elapsedMs','sinceNavigationMs','readyState','documentVisibility','documentFocus','rootEpoch','hrefEpoch','elements','scanIncomplete','jsonScripts','links','indicators','resources','mutationsSince'])||!integer(s.elapsedMs,32000)||!integer(s.sinceNavigationMs,600000)||!member(s.readyState,['loading','interactive','complete'])||!member(s.documentVisibility,['visible','hidden','other'])||typeof s.documentFocus!=='boolean'||!integer(s.rootEpoch,4)||!integer(s.hrefEpoch,4)||s.rootEpoch<rootEpoch||s.hrefEpoch<hrefEpoch)return false;rootEpoch=s.rootEpoch;hrefEpoch=s.hrefEpoch;return integer(s.elements,16384)&&typeof s.scanIncomplete==='boolean'&&integer(s.jsonScripts,64)&&exactKeys(s.links,['property','propertyCodes','detail','total'])&&integer(s.links.property,512)&&integer(s.links.propertyCodes,512)&&integer(s.links.detail,512)&&integer(s.links.total,4096)&&Number(s.links.propertyCodes)<=Number(s.links.property)&&exactKeys(s.indicators,['progress','live','alerts','passwordInputs','challengeFrames','forms','main'])&&[s.indicators.progress,s.indicators.live,s.indicators.alerts].every(n=>integer(n,512))&&[s.indicators.passwordInputs,s.indicators.challengeFrames,s.indicators.forms].every(n=>integer(n,64))&&member(s.indicators.main,['none','one','multiple'])&&exactKeys(s.resources,['entries','bufferLikelyFull','offers','hotelInfo'])&&integer(s.resources.entries,256)&&typeof s.resources.bufferLikelyFull==='boolean'&&endpoint(s.resources.offers)&&endpoint(s.resources.hotelInfo)&&exactKeys(s.mutationsSince,['records','added','removed'])&&[s.mutationsSince.records,s.mutationsSince.added,s.mutationsSince.removed].every(n=>integer(n,65535));}))return false;
 if(!exactKeys(v.transitions,['hrefRewrites','rootReplacements','rootSwapRecords','firstMs','lastMs'])||!integer(v.transitions.hrefRewrites,4)||!integer(v.transitions.rootReplacements,4)||!integer(v.transitions.rootSwapRecords,65535)||(v.transitions.firstMs===null)!==(v.transitions.lastMs===null)||v.transitions.firstMs!==null&&(!integer(v.transitions.firstMs,32000)||!integer(v.transitions.lastMs,32000)||v.transitions.firstMs>v.transitions.lastMs)||v.transitions.firstMs===null&&(v.transitions.hrefRewrites!==0||v.transitions.rootReplacements!==0)||rootEpoch>v.transitions.rootReplacements||hrefEpoch>v.transitions.hrefRewrites)return false;
 if(!exactKeys(v.mutations,['records','added','removed','lastAtMs'])||![v.mutations.records,v.mutations.added,v.mutations.removed].every(n=>integer(n,65535))||v.mutations.lastAtMs!==null&&!integer(v.mutations.lastAtMs,32000))return false;
 if(v.status==='observed'&&v.samples.length!==4)return false;
 return JSON.stringify(v).length<=24000;
}
export function classifyIhgListSurface(v:IhgListSurfaceResult):IhgListSurfaceClass {
 if(!validIhgListSurfaceResult(v)||v.status!=='observed'||v.incomplete)return 'inconclusive';
 const last=v.samples.at(-1)!;
 if(last.links.property>0||last.links.detail>0)return 'rendered-list';
 if(last.resources.offers.count>0||last.resources.hotelInfo.count>0)return 'network-observed';
 if(last.resources.bufferLikelyFull||last.scanIncomplete)return 'inconclusive';
 if(last.indicators.progress>0||last.mutationsSince.records>0)return 'active';
 return 'quiet';
}
