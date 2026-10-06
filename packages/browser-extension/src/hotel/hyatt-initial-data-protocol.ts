import {exactKeys} from '../protocol.js';
export type FlightPropScalar=string|number|boolean|null;
export type FlightPropAmount=string|number|null;
export interface FlightPropsCounters {scripts:number;flightScripts:number;channel1Scripts:number;metadataScripts:number;skippedScripts:number;inputBytes:number;rows:number;nodes:number;candidates:number;unresolvedReferences:number;totalSummaries:number;cappedSummaries:number;cappedTaxes:number}
export type FlightPropsStatus='captured'|'not-found'|'parse-incomplete'|'ambiguous'|'script-budget'|'script-bytes'|'total-bytes'|'row-budget'|'node-budget'|'depth-budget'|'reference-budget'|'string-budget'|'output-budget'|'context-changed';
export type FlightPublicRefusal='access-denied'|'challenge'|'rate-limited';
export interface FlightPublicPage {navigationStatus:number|null;headings:FlightPublicRefusal|'none'|'conflict'|'bounded-out'|'unavailable'}
export function validFlightPublicPage(value:unknown):value is FlightPublicPage {
 return exactKeys(value,['navigationStatus','headings'])&&(value.navigationStatus===null||Number.isInteger(value.navigationStatus)&&Number(value.navigationStatus)>=100&&Number(value.navigationStatus)<=599)&&typeof value.headings==='string'&&['access-denied','challenge','rate-limited','none','conflict','bounded-out','unavailable'].includes(value.headings);
}
export function flightPublicRefusal(value:FlightPublicPage|undefined):FlightPublicRefusal|null {
 if(!value||['conflict','bounded-out','unavailable'].includes(value.headings))return null;
 const navigation=value.navigationStatus===403?'access-denied':value.navigationStatus===429?'rate-limited':null,heading=value.headings==='none'?null:value.headings as FlightPublicRefusal;
 return navigation&&heading&&navigation!==heading?null:heading??navigation;
}
export interface FlightPropsTax {taxCode:string|null;taxAmount:FlightPropAmount}
export interface FlightPropsSummary {
 hotelDetail:{spiritCode:string|null;name:string|null;country:string|null;region:string|null;brand:string|null}|null;
 bookabilityStatus:string|null;
 leadingRate:{rate:FlightPropAmount;currencyCode:string|null;points:FlightPropAmount;status:string|null;rateAfterTax:FlightPropAmount;rateIncludingFeesBeforeTaxes:FlightPropAmount;ratePlanCode:string|null;rateFee:{value:FlightPropAmount;transKey:string|null}|null;taxes:FlightPropsTax[]|null}|null;
}
export interface FlightPropsProjection {
 searchParams:{checkinDate:FlightPropScalar;checkoutDate:FlightPropScalar;rooms:FlightPropScalar;adults:FlightPropScalar;kids:FlightPropScalar;currency:FlightPropScalar;usePoints:FlightPropScalar;rateFilter:FlightPropScalar};
 quickbookModel:{searchQuery:FlightPropScalar;fromDateString:FlightPropScalar;toDateString:FlightPropScalar;adultsPerRoom:FlightPropScalar;rooms:FlightPropScalar;children:FlightPropScalar;isUsingPoints:FlightPropScalar;isAccessible:FlightPropScalar;spiritCode:FlightPropScalar};
 destination:string|null;locale:string|null;lengthOfStay:FlightPropScalar;isDatedSearch:FlightPropScalar;
 aiDefaults:{currencyCode:FlightPropScalar;defaultCostRateType:FlightPropScalar;isSearchingWithPoints:FlightPropScalar};
 hotelData:{hotelSummaries:FlightPropsSummary[];responseInfo:'hotelBeyondInitialRadius'|'qualifiedRateUnavailable'|'exceedsNormalLOS'|null;responseInfoUnknown:boolean};
}
export interface FlightPropsPageResult {state:'ready'|'context-changed';status:FlightPropsStatus;counters:FlightPropsCounters;props:FlightPropsProjection|null;publicPage?:FlightPublicPage}
const statuses:FlightPropsStatus[]=['captured','not-found','parse-incomplete','ambiguous','script-budget','script-bytes','total-bytes','row-budget','node-budget','depth-budget','reference-budget','string-budget','output-budget','context-changed'];
const scalar=(value:unknown,limit=80):value is FlightPropScalar=>value===null||typeof value==='boolean'||typeof value==='number'&&Number.isFinite(value)||typeof value==='string'&&value.length<=limit;
const string=(value:unknown,limit=80)=>value===null||typeof value==='string'&&value.length<=limit;
const amount=(value:unknown)=>value===null||typeof value==='number'&&Number.isFinite(value)||typeof value==='string'&&value.length<=80&&/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value);
function scalars(value:unknown,keys:string[],wide?:string):boolean{return exactKeys(value,keys)&&keys.every(key=>scalar(value[key],key===wide?200:80));}
function validProps(value:unknown):value is FlightPropsProjection {
 if(!exactKeys(value,['searchParams','quickbookModel','destination','locale','lengthOfStay','isDatedSearch','aiDefaults','hotelData'])||!scalars(value.searchParams,['checkinDate','checkoutDate','rooms','adults','kids','currency','usePoints','rateFilter'])||!scalars(value.quickbookModel,['searchQuery','fromDateString','toDateString','adultsPerRoom','rooms','children','isUsingPoints','isAccessible','spiritCode'],'searchQuery')||!string(value.destination,200)||!string(value.locale)||!scalar(value.lengthOfStay)||!scalar(value.isDatedSearch)||!scalars(value.aiDefaults,['currencyCode','defaultCostRateType','isSearchingWithPoints']))return false;
 const data=value.hotelData;if(!exactKeys(data,['hotelSummaries','responseInfo','responseInfoUnknown'])||!Array.isArray(data.hotelSummaries)||data.hotelSummaries.length>50||!(data.responseInfo===null||['hotelBeyondInitialRadius','qualifiedRateUnavailable','exceedsNormalLOS'].includes(data.responseInfo as string))||typeof data.responseInfoUnknown!=='boolean'||data.responseInfo!==null&&data.responseInfoUnknown)return false;
 for(const summary of data.hotelSummaries){
  if(!exactKeys(summary,['hotelDetail','bookabilityStatus','leadingRate'])||!string(summary.bookabilityStatus))return false;
  const detail=summary.hotelDetail;if(detail!==null&&(!exactKeys(detail,['spiritCode','name','country','region','brand'])||!string(detail.spiritCode)||!string(detail.name,160)||!string(detail.country)||!string(detail.region)||!string(detail.brand)))return false;
  const rate=summary.leadingRate;if(rate===null)continue;
  if(!exactKeys(rate,['rate','currencyCode','points','status','rateAfterTax','rateIncludingFeesBeforeTaxes','ratePlanCode','rateFee','taxes'])||!amount(rate.rate)||!string(rate.currencyCode)||!amount(rate.points)||!string(rate.status)||!amount(rate.rateAfterTax)||!amount(rate.rateIncludingFeesBeforeTaxes)||!string(rate.ratePlanCode))return false;
  if(rate.rateFee!==null&&(!exactKeys(rate.rateFee,['value','transKey'])||!amount(rate.rateFee.value)||!string(rate.rateFee.transKey)))return false;
  if(rate.taxes!==null&&(!Array.isArray(rate.taxes)||rate.taxes.length>20||!rate.taxes.every(tax=>exactKeys(tax,['taxCode','taxAmount'])&&string(tax.taxCode)&&amount(tax.taxAmount))))return false;
 }
 return true;
}
export function validFlightPropsPage(value:unknown):value is FlightPropsPageResult {
 const publicPage=typeof value==='object'&&value!==null&&Object.hasOwn(value,'publicPage');
 if(!exactKeys(value,['state','status','counters','props',...(publicPage?['publicPage']:[])])||!['ready','context-changed'].includes(value.state as string)||!statuses.includes(value.status as FlightPropsStatus)||publicPage&&(value.state!=='ready'||value.status!=='not-found'||!validFlightPublicPage(value.publicPage)))return false;
 const c=value.counters;if(!exactKeys(c,['scripts','flightScripts','channel1Scripts','metadataScripts','skippedScripts','inputBytes','rows','nodes','candidates','unresolvedReferences','totalSummaries','cappedSummaries','cappedTaxes']))return false;
 const limits:Record<string,number>={scripts:256,flightScripts:256,channel1Scripts:256,metadataScripts:256,skippedScripts:256,inputBytes:4194304,rows:4096,nodes:100000,candidates:2,unresolvedReferences:100000,totalSummaries:4194304,cappedSummaries:4194304,cappedTaxes:100000};
 if(Object.entries(c).some(([key,number])=>typeof number!=='number'||!Number.isInteger(number)||number<0||number>limits[key]!)||Number(c.flightScripts)+Number(c.skippedScripts)>Number(c.scripts)||Number(c.channel1Scripts)+Number(c.metadataScripts)>Number(c.flightScripts))return false;
 if(value.state==='context-changed'){if(value.status!=='context-changed'||value.props!==null||Object.values(c).some(number=>number!==0))return false;}
 else {if(value.status==='context-changed')return false;if(value.status==='captured'){if(!validProps(value.props)||c.candidates!==1)return false;}else if(value.props!==null)return false;}
 if(value.status==='captured'){
  const props=value.props as FlightPropsProjection;if(c.totalSummaries!==props.hotelData.hotelSummaries.length+Number(c.cappedSummaries)||props.hotelData.hotelSummaries.length!==Math.min(50,Number(c.totalSummaries)))return false;
 }
 if(value.status==='not-found'&&c.candidates!==0||value.status==='ambiguous'&&c.candidates!==2)return false;
 try{return new TextEncoder().encode(JSON.stringify(value)).byteLength<=127*1024;}catch{return false;}
}
