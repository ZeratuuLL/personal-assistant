import {exactKeys} from '../protocol.js';
import {safeMarriottText} from './marriott-destination-protocol.js';
import {validMarriottNativeSearchPageResult,type MarriottNativeSearchPageResult} from './marriott-native-search-protocol.js';
import {validMarriottPublicQuery,type MarriottPublicQuery} from './marriott-public-query.js';
export const marriottPublicPriceVersion=3,marriottPublicPriceLimit=128*1024;
export interface MarriottPublicPriceRequest {source:'marriott';profile:string;action:'search-public-prices-v1'|'search-public-prices-direct-v1';query:MarriottPublicQuery;scanLimit:number}
export type MarriottPublicSelection=MarriottNativeSearchPageResult&{optionLabel:string|null;choices:string[]};
export const marriottCardFailures=['name-missing','name-ambiguous','rate-ambiguous','private-context','ancestor-limit','invalid-rate'] as const;
export interface MarriottPublicProperty {name:string;amount:number;reference:string}
export type MarriottDestinationProof='verified'|'missing'|'ambiguous'|'mismatch'|'unsafe';
export interface MarriottPublicPricePage {status:'ready'|'query-unverified'|'pricing-unavailable'|'access-denied'|'challenge'|'rate-limited'|'site-changed';destinationProof:MarriottDestinationProof|null;properties:MarriottPublicProperty[];failures:{reason:typeof marriottCardFailures[number];count:number}[];candidateCount:number;propertyCount:number;truncated:boolean;observedAt:number}
export const marriottPublicPriceStages=['initialize','open-home','initial-document','select-execution','pre-submit-pin','submit-execution','default-settle','requested-navigation','requested-settle','direct-navigation','direct-settle','price-read','result-validation','cleanup'] as const;
export interface MarriottPublicPriceDiagnostic {stage:typeof marriottPublicPriceStages[number];elapsedMs:number;stageElapsedMs:number}
export function validMarriottPublicPriceDiagnostic(v:unknown):v is MarriottPublicPriceDiagnostic {
 return exactKeys(v,['stage','elapsedMs','stageElapsedMs'])&&marriottPublicPriceStages.includes(v.stage as any)&&Number.isSafeInteger(v.elapsedMs)&&Number(v.elapsedMs)>=0&&Number(v.elapsedMs)<=120000&&Number.isSafeInteger(v.stageElapsedMs)&&Number(v.stageElapsedMs)>=0&&Number(v.stageElapsedMs)<=Number(v.elapsedMs);
}
export interface MarriottPublicPriceResult {kind:'marriott-public-prices-v1'|'marriott-public-prices-direct-v1';source:'marriott';profile:string;query:MarriottPublicQuery;status:MarriottPublicPricePage['status']|'destination-ambiguous'|'selection-unverified'|'browser-required'|'permission-required'|'cancelled'|'timeout'|'network-error'|'cleanup-failed';resolvedDestination:string|null;choices:string[];page:MarriottPublicPricePage|null;diagnostic:MarriottPublicPriceDiagnostic|null}
export function validMarriottPublicSelection(v:unknown):v is MarriottPublicSelection {
 if(!exactKeys(v,['outcome','diagnostic','selectionReason','selectionEvidence','optionLabel','choices']))return false;
 const {optionLabel,choices,...native}=v;
 return validMarriottNativeSearchPageResult(native,'select')&&(optionLabel===null||safeMarriottText(optionLabel,160))&&Array.isArray(choices)&&choices.length<=12&&choices.every(x=>safeMarriottText(x,160))&&new Set(choices).size===choices.length&&(v.outcome!=='selection-verified'||optionLabel!==null&&choices.length===1&&choices[0]===optionLabel);
}
export function validMarriottPublicPriceRequest(v:unknown):v is MarriottPublicPriceRequest {
 return exactKeys(v,['source','profile','action','query','scanLimit'])&&v.source==='marriott'&&['search-public-prices-v1','search-public-prices-direct-v1'].includes(String(v.action))&&typeof v.profile==='string'&&/^[a-z0-9_-]{1,32}$/.test(v.profile)&&exactKeys(v.query,['destination','checkIn','checkOut','adults'])&&safeMarriottText(v.query.destination,120)&&validMarriottPublicQuery(v.query as unknown as MarriottPublicQuery)&&Number.isInteger(v.scanLimit)&&Number(v.scanLimit)>=1&&Number(v.scanLimit)<=40;
}
export function validMarriottPublicPricePage(v:unknown):v is MarriottPublicPricePage {
 if(!exactKeys(v,['status','destinationProof','properties','failures','candidateCount','propertyCount','truncated','observedAt'])||!['ready','query-unverified','pricing-unavailable','access-denied','challenge','rate-limited','site-changed'].includes(String(v.status))||!Array.isArray(v.properties)||v.properties.length>40||!Array.isArray(v.failures)||v.failures.length>marriottCardFailures.length||!Number.isSafeInteger(v.candidateCount)||Number(v.candidateCount)<0||Number(v.candidateCount)>2048||!Number.isSafeInteger(v.propertyCount)||Number(v.propertyCount)<0||Number(v.propertyCount)>Number(v.candidateCount)||typeof v.truncated!=='boolean'||!Number.isSafeInteger(v.observedAt)||Number(v.observedAt)<=0)return false;
 if(v.destinationProof!==null&&!['verified','missing','ambiguous','mismatch','unsafe'].includes(String(v.destinationProof))||['ready','pricing-unavailable'].includes(String(v.status))&&v.destinationProof!=='verified'||v.destinationProof!==null&&v.destinationProof!=='verified'&&v.status!=='query-unverified')return false;
 const names=new Set<string>(),reasons=new Set<string>();
 for(const h of v.properties){if(!exactKeys(h,['name','amount','reference'])||!safeMarriottText(h.name,256)||names.has(h.name)||typeof h.amount!=='number'||!Number.isFinite(h.amount)||h.amount<=0||h.amount>100000||h.reference!=='https://www.marriott.com/search/availabilityCalendar.mi')return false;names.add(h.name);}
 for(const f of v.failures){if(!exactKeys(f,['reason','count'])||!marriottCardFailures.includes(f.reason as any)||reasons.has(String(f.reason))||!Number.isSafeInteger(f.count)||Number(f.count)<=0||Number(f.count)>2048)return false;reasons.add(String(f.reason));}
 return (v.status==='ready'?v.properties.length>0:v.properties.length===0)&&v.properties.length<=Number(v.propertyCount)&&new TextEncoder().encode(JSON.stringify(v)).length<=marriottPublicPriceLimit;
}
export function emptyMarriottPublicPrices(req:MarriottPublicPriceRequest,status:MarriottPublicPriceResult['status']):MarriottPublicPriceResult {return {kind:req.action==='search-public-prices-direct-v1'?'marriott-public-prices-direct-v1':'marriott-public-prices-v1',source:'marriott',profile:req.profile,query:req.query,status,resolvedDestination:null,choices:[],page:null,diagnostic:null};}
export function marriottPublicPricesMatch(v:unknown,req:MarriottPublicPriceRequest):v is MarriottPublicPriceResult {
 if(!validMarriottPublicPriceRequest(req)||!exactKeys(v,['kind','source','profile','query','status','resolvedDestination','choices','page','diagnostic'])||v.kind!==(req.action==='search-public-prices-direct-v1'?'marriott-public-prices-direct-v1':'marriott-public-prices-v1')||v.source!==req.source||v.profile!==req.profile||JSON.stringify(v.query)!==JSON.stringify(req.query)||!['ready','query-unverified','pricing-unavailable','access-denied','challenge','rate-limited','site-changed','destination-ambiguous','selection-unverified','browser-required','permission-required','cancelled','timeout','network-error','cleanup-failed'].includes(String(v.status))||v.resolvedDestination!==null&&!safeMarriottText(v.resolvedDestination,160)||!Array.isArray(v.choices)||v.choices.length>12||v.choices.some(x=>!safeMarriottText(x,160))||new Set(v.choices).size!==v.choices.length||v.page!==null&&!validMarriottPublicPricePage(v.page))return false;
 if(v.diagnostic!==null&&!validMarriottPublicPriceDiagnostic(v.diagnostic)||v.status==='ready'&&v.diagnostic!==null)return false;
 if(v.status==='destination-ambiguous'&&v.choices.length===0)return false;
 if(req.action==='search-public-prices-direct-v1'&&(v.resolvedDestination!==null||v.choices.length!==0||['destination-ambiguous','selection-unverified'].includes(String(v.status))))return false;
 if(v.status==='ready'&&((req.action==='search-public-prices-v1'&&v.resolvedDestination===null)||v.page===null||v.page.status!=='ready'||v.page.properties.length>req.scanLimit))return false;
 if(v.page!==null&&v.page.status!==v.status||v.status!=='destination-ambiguous'&&v.choices.length!==0)return false;
 return new TextEncoder().encode(JSON.stringify(v)).length<=marriottPublicPriceLimit;
}
