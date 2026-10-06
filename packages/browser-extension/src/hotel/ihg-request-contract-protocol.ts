import {exactKeys} from '../protocol.js';
import type {AccountProof} from '../account-protocol.js';
import type {IhgSearchFormQuery} from './ihg-search-page.js';

export const ihgRequestContractVersion=1;
export const ihgRequestContractEndpoints=['hotel-info','offers'] as const;
export const ihgRequestContractFieldClasses=['query-derived','constant-enum','opaque','absent'] as const;
export const ihgRequestContractHeaderClasses=['standard','page-constant','session-token','unknown'] as const;
export const ihgRequestContractOriginClasses=['same-origin','same-site-cross-origin'] as const;
export const ihgRequestContractCredentialsModes=['omit','same-origin','include','unknown'] as const;
export const ihgRequestContractAuthClasses=['none','cookie','page-constant','cookie-page-constant','session-token','unknown'] as const;
export const ihgRequestContractStatusClasses=['pending','2xx','3xx','4xx','5xx','failed'] as const;
export type IhgRequestContractEndpoint=typeof ihgRequestContractEndpoints[number];
export type IhgRequestContractFieldClass=typeof ihgRequestContractFieldClasses[number];
export type IhgRequestContractHeaderClass=typeof ihgRequestContractHeaderClasses[number];
export type IhgRequestContractOriginClass=typeof ihgRequestContractOriginClasses[number];
export type IhgRequestContractCredentialsMode=typeof ihgRequestContractCredentialsModes[number];
export type IhgRequestContractAuthClass=typeof ihgRequestContractAuthClasses[number];
export type IhgRequestContractStatusClass=typeof ihgRequestContractStatusClasses[number];
export interface IhgRequestContractNameInventory {allowlisted:string[];safeOther:string[];otherCount:number}
export interface IhgRequestContractCounts {queryDerived:number;constantEnum:number;catalogCode:number;opaque:number;absent:number}
export interface IhgRequestContractHeaderCounts {standard:number;pageConstant:number;sessionToken:number;unknown:number}
export interface IhgRequestContractVerdict {
 endpoint:IhgRequestContractEndpoint;observed:boolean;duplicate:boolean;malformed:boolean;redirected:boolean;responseStatusClass:IhgRequestContractStatusClass;
 method:'GET'|'POST'|'OTHER';originClass:IhgRequestContractOriginClass|null;credentialsMode:IhgRequestContractCredentialsMode;
 fields:IhgRequestContractCounts;headers:IhgRequestContractHeaderCounts;graphql:{operationName:'constant-enum'|'opaque'|'absent';document:'constant-enum'|'opaque'|'absent';persistedHash:'constant-enum'|'opaque'|'absent'};
 fieldInventory:IhgRequestContractNameInventory;headerInventory:IhgRequestContractNameInventory;
 catalogChain:'not-required'|'pending'|'matched'|'unmatched';unexpectedFieldCount:number;unexpectedHeaderCount:number;queryDerivable:boolean;authClass:IhgRequestContractAuthClass;admitted:boolean;
}
export interface IhgRequestContractSnapshot {state:'watching'|'stopped';observations:IhgRequestContractVerdict[];unexpectedMatchingRequests:number;closed:boolean}
export interface IhgRequestContractRequest {source:'ihg';profile:string;nonce:string;mode:'observe'|'form-only'|'native-two-room';expected:AccountProof;query:IhgSearchFormQuery}

const integer=(value:unknown,max:number):value is number=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=0&&value<=max;
const counts=(value:unknown,keys:string[]):boolean=>exactKeys(value,keys)&&keys.every(key=>integer((value as Record<string,unknown>)[key],256));
export function validIhgRequestContractVerdict(value:unknown):value is IhgRequestContractVerdict {
 if(!exactKeys(value,['endpoint','observed','duplicate','malformed','redirected','responseStatusClass','method','originClass','credentialsMode','fields','headers','graphql','fieldInventory','headerInventory','catalogChain','unexpectedFieldCount','unexpectedHeaderCount','queryDerivable','authClass','admitted']))return false;
 const v=value as unknown as IhgRequestContractVerdict;
 if(!ihgRequestContractEndpoints.includes(v.endpoint)||typeof v.observed!=='boolean'||typeof v.duplicate!=='boolean'||typeof v.malformed!=='boolean'||typeof v.redirected!=='boolean'||!ihgRequestContractStatusClasses.includes(v.responseStatusClass)||!['GET','POST','OTHER'].includes(v.method)||v.originClass!==null&&!ihgRequestContractOriginClasses.includes(v.originClass)||!ihgRequestContractCredentialsModes.includes(v.credentialsMode)||!counts(v.fields,['queryDerived','constantEnum','catalogCode','opaque','absent'])||!counts(v.headers,['standard','pageConstant','sessionToken','unknown']))return false;
 const inventory=(raw:unknown,allowed:string[],safe:RegExp)=>exactKeys(raw,['allowlisted','safeOther','otherCount'])&&Array.isArray(raw.allowlisted)&&raw.allowlisted.length<=allowed.length&&raw.allowlisted.every(name=>typeof name==='string'&&allowed.includes(name))&&new Set(raw.allowlisted).size===raw.allowlisted.length&&Array.isArray(raw.safeOther)&&raw.safeOther.length<=32&&raw.safeOther.every(name=>typeof name==='string'&&safe.test(name)&&!allowed.includes(name))&&new Set(raw.safeOther).size===raw.safeOther.length&&integer(raw.otherCount,256);
 if(!exactKeys(v.graphql,['operationName','document','persistedHash'])||!['constant-enum','opaque','absent'].includes(v.graphql.operationName)||!['constant-enum','opaque','absent'].includes(v.graphql.document)||!['constant-enum','opaque','absent'].includes(v.graphql.persistedHash)||!inventory(v.fieldInventory,['destination','qDest','checkIn','checkOut','startDate','endDate','arrivalDate','departureDate','adults','children','rooms','currency','locale','language','month','year','day','nights','variables','extensions','hotelCode','hotelCodes','hotelMnemonic','hotelMnemonics','catalogCode','products','guestCounts','otaCode','count'],/^[A-Za-z][A-Za-z0-9_]{0,63}$/)||!inventory(v.headerInventory,['x-ihg-api-key','ihg-api-key','x-client-id','x-ihg-client-id','authorization','proxy-authorization','cookie'],/^[a-z][a-z0-9-]{0,63}$/)||!['not-required','pending','matched','unmatched'].includes(v.catalogChain)||!integer(v.unexpectedFieldCount,256)||!integer(v.unexpectedHeaderCount,256)||typeof v.queryDerivable!=='boolean'||!ihgRequestContractAuthClasses.includes(v.authClass)||typeof v.admitted!=='boolean')return false;
 if((v.fields.catalogCode===0)!==(v.catalogChain==='not-required')||v.endpoint==='hotel-info'&&v.catalogChain!=='not-required')return false;
 const blocks=v.duplicate||v.malformed||v.redirected||v.responseStatusClass!=='2xx'||v.method==='OTHER'||v.originClass===null||v.credentialsMode==='unknown'||v.fields.opaque>0||v.catalogChain==='pending'||v.catalogChain==='unmatched'||v.headers.sessionToken>0||v.headers.unknown>0||v.unexpectedFieldCount>0||v.unexpectedHeaderCount>0;
 if(v.queryDerivable===blocks||v.admitted!==(v.observed&&v.responseStatusClass==='2xx'&&v.queryDerivable&&['cookie','page-constant','cookie-page-constant'].includes(v.authClass)))return false;
 if(!v.observed&&(v.responseStatusClass!=='pending'||v.method!=='OTHER'||v.originClass!==null||v.credentialsMode!=='unknown'||v.admitted))return false;
 return true;
}
// Native-two-room scope (developer only): numeric relations of the site's own offers
// request and response to the form input, never amounts, codes or field text. A
// relation names arithmetic only (matches the input, or the input times rooms;
// a stay total as the nightly average times nights, or times nights times rooms);
// it is not a semantic claim. Interpretation needs the native quantity/unit too.
export const ihgNativeTotalRateKeys=['amountAfterTax','amountBeforeTax','average','baseAmount','feeTaxSubTotals','totalAmount','totalAmountAfterTax'] as const;
type Tally<K extends string>={[key in K]:number};
export interface IhgNativeOffersScope {
 request:{state:'absent'|'parsed'|'unparsed';products:'0'|'1'|'2'|'3+';quantity:Tally<'one'|'two'|'other'>;adults:Tally<'matchesInput'|'matchesInputTimesRooms'|'other'>;children:'absent'|'zero'|'nonzero'};
 response:{state:'pending'|'projected'|'non-2xx'|'too-large'|'failed';hotels:'0'|'1'|'2+';offers:number;truncated:boolean;rewardSkipped:number;
  quantity:Tally<'one'|'two'|'other'|'absent'>;adults:Tally<'matchesInput'|'matchesInputTimesRooms'|'other'|'absent'>;
  frequency:Tally<'perNight'|'other'|'absent'>;method:Tally<'perProduct'|'other'|'absent'>;
  stay:Tally<'averageTimesNights'|'averageTimesNightsTimesRooms'|'other'|'absent'>;taxDifference:Tally<'nights'|'nightsTimesRooms'|'other'|'absent'>;
  totalRateKeys:{allowlisted:string[];otherCount:number}};
}
export function validIhgNativeOffersScope(value:unknown):value is IhgNativeOffersScope {
 const tally=(raw:unknown,keys:string[],max:number,total?:number)=>{if(!exactKeys(raw,keys)||!keys.every(key=>integer((raw as Record<string,unknown>)[key],max)))return false;const sum=keys.reduce((n,key)=>n+Number((raw as Record<string,unknown>)[key]),0);return total===undefined?sum<=max:sum===total;};
 if(!exactKeys(value,['request','response']))return false;const q=value.request,r=value.response;
 if(!exactKeys(q,['state','products','quantity','adults','children'])||!['absent','parsed','unparsed'].includes(String(q.state))||!['0','1','2','3+'].includes(String(q.products))||!['absent','zero','nonzero'].includes(String(q.children))||
  !tally(q.quantity,['one','two','other'],8)||!tally(q.adults,['matchesInput','matchesInputTimesRooms','other'],8))return false;
 const requestCount=Object.values(q.quantity as Record<string,number>).reduce((n,v)=>n+v,0);
 if(q.state!=='parsed'&&(requestCount!==0||q.products!=='0'||q.children!=='absent')||!tally(q.adults,['matchesInput','matchesInputTimesRooms','other'],8,requestCount))return false;
 if(!exactKeys(r,['state','hotels','offers','truncated','rewardSkipped','quantity','adults','frequency','method','stay','taxDifference','totalRateKeys'])||!['pending','projected','non-2xx','too-large','failed'].includes(String(r.state))||!['0','1','2+'].includes(String(r.hotels))||
  !integer(r.offers,20)||typeof r.truncated!=='boolean'||!integer(r.rewardSkipped,256))return false;
 const n=Number(r.offers);
 if(!tally(r.quantity,['one','two','other','absent'],20,n)||!tally(r.adults,['matchesInput','matchesInputTimesRooms','other','absent'],20,n)||!tally(r.frequency,['perNight','other','absent'],20,n)||!tally(r.method,['perProduct','other','absent'],20,n)||
  !tally(r.stay,['averageTimesNights','averageTimesNightsTimesRooms','other','absent'],20,n)||!tally(r.taxDifference,['nights','nightsTimesRooms','other','absent'],20,n))return false;
 const keys=r.totalRateKeys;if(!exactKeys(keys,['allowlisted','otherCount'])||!Array.isArray(keys.allowlisted)||keys.allowlisted.length>ihgNativeTotalRateKeys.length||!keys.allowlisted.every(key=>ihgNativeTotalRateKeys.includes(key as never))||new Set(keys.allowlisted).size!==keys.allowlisted.length||!integer(keys.otherCount,256))return false;
 // Nothing is claimed about a response that was not projected.
 if(r.state!=='projected'&&(n!==0||r.truncated||r.rewardSkipped!==0||r.hotels!=='0'||keys.allowlisted.length||keys.otherCount))return false;
 return new TextEncoder().encode(JSON.stringify(value)).byteLength<=2048;
}
export function validIhgRequestContractSnapshot(value:unknown):value is IhgRequestContractSnapshot {
 if(!exactKeys(value,['state','observations','unexpectedMatchingRequests','closed']))return false;
 const v=value as unknown as IhgRequestContractSnapshot;if(!['watching','stopped'].includes(v.state)||!Array.isArray(v.observations)||v.observations.length!==2||v.observations[0]?.endpoint!=='hotel-info'||v.observations[1]?.endpoint!=='offers'||!v.observations.every(validIhgRequestContractVerdict)||!integer(v.unexpectedMatchingRequests,256)||typeof v.closed!=='boolean')return false;
 const shouldClose=v.unexpectedMatchingRequests>0||v.observations.some(row=>row.duplicate||row.malformed||row.redirected||row.headers.sessionToken>0||row.headers.unknown>0||row.fields.opaque>0);
 return v.closed===shouldClose&&new TextEncoder().encode(JSON.stringify(v)).byteLength<=8192;
}
