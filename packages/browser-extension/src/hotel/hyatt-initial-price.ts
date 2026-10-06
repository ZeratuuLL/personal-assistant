import {exactKeys} from '../protocol.js';
import {normalizeHyattPlace,safeHyattText} from './hyatt-native-search-url.js';
import {hyattPublicResultsUrl,hyattPublicPaymentParametersMatch,type HyattPublicQuery,type HyattPublicPayment} from './hyatt-public-query.js';
import {validFlightPropsPage,type FlightPropsPageResult} from './hyatt-initial-data-protocol.js';
import type {HyattPublicProofState,HyattPublicPriceRequest} from './hyatt-public-price-protocol.js';

interface HyattInitialPropertyBase {code:string;name:string;amount:number;unit:'per_room_night'|'unverified';unitSource:'initial-props';reference:string}
export type HyattInitialProperty=(HyattInitialPropertyBase&{payment:'cash';currency:'USD';modifier:'from-average';nightlyIncludingFeesBeforeTaxes?:number;nightlyAfterTax?:number})|(HyattInitialPropertyBase&{payment:'points';program:'World of Hyatt';modifier:'from'});
export type HyattInitialProofs={destination:HyattPublicProofState;dates:HyattPublicProofState;occupancy:HyattPublicProofState;paymentMode:HyattPublicProofState;denomination:HyattPublicProofState};
export const hyattInitialRejections=['status','identity','duplicate','brand','currency','amount'] as const;
export interface HyattInitialPriceData {kind:'initial-props';payment:HyattPublicPayment;status:'ready'|'query-unverified'|'pricing-unavailable'|'site-changed';proof:HyattInitialProofs;properties:HyattInitialProperty[];candidateCount:number;scannedCount:number;rejections:{reason:typeof hyattInitialRejections[number];count:number}[];observedAt:number;parserTruncated:boolean;scanTruncated:boolean}
const numeric=/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/;
function amount(value:unknown):number|undefined {const n=typeof value==='number'?value:typeof value==='string'&&value.length<=80&&numeric.test(value)?Number(value):NaN;return Number.isFinite(n)&&n>0&&n<100000?n:undefined;}
function integer(value:unknown):number|undefined {return typeof value==='number'&&Number.isSafeInteger(value)?value:typeof value==='string'&&/^\d{1,2}$/.test(value)?Number(value):undefined;}
function pointsAmount(value:unknown):number|undefined {const n=typeof value==='number'?value:typeof value==='string'&&value.length<=80&&numeric.test(value)?Number(value):NaN;return Number.isSafeInteger(n)&&n>0?n:undefined;}
const missing=():HyattInitialProofs=>({destination:'missing',dates:'missing',occupancy:'missing',paymentMode:'missing',denomination:'missing'});
const bounded=(value:unknown,max:number)=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=0&&value<=max;

export function normalizeHyattInitialPrices(capture:FlightPropsPageResult,request:HyattPublicPriceRequest,observedAt:number):HyattInitialPriceData {
 const result:HyattInitialPriceData={kind:'initial-props',payment:request.query.payment??'cash',status:'site-changed',proof:missing(),properties:[],candidateCount:0,scannedCount:0,rejections:[],observedAt,parserTruncated:false,scanTruncated:false};
 if(!validFlightPropsPage(capture)||capture.status!=='captured'||!capture.props)return result;
 const {props:p,counters}=capture,q=request.query,s=p.searchParams,b=p.quickbookModel,a=p.aiDefaults;
 result.candidateCount=counters.totalSummaries;result.parserTruncated=counters.cappedSummaries>0;result.scanTruncated=p.hotelData.hotelSummaries.length>request.scanLimit;
 const match=(required:unknown[],ok:boolean):HyattInitialProofs['dates']=>required.some(value=>value===null)?'missing':ok?'verified':'mismatch';
 let place:string|null=null;try{if(p.destination!==null)place=decodeURIComponent(p.destination);}catch{result.proof.destination='unsafe';}
 if(result.proof.destination!=='unsafe')result.proof.destination=match([p.destination,b.searchQuery],typeof place==='string'&&typeof b.searchQuery==='string'&&normalizeHyattPlace(place)===normalizeHyattPlace(q.destination)&&normalizeHyattPlace(b.searchQuery)===normalizeHyattPlace(q.destination));
 const nights=(Date.parse(q.checkOut+'T00:00:00Z')-Date.parse(q.checkIn+'T00:00:00Z'))/86400000;
 result.proof.dates=match([s.checkinDate,s.checkoutDate,b.fromDateString,b.toDateString,p.isDatedSearch,p.lengthOfStay],s.checkinDate===q.checkIn&&s.checkoutDate===q.checkOut&&b.fromDateString===q.checkIn&&b.toDateString===q.checkOut&&p.isDatedSearch===true&&integer(p.lengthOfStay)===nights);
 result.proof.occupancy=match([s.rooms,s.adults,b.rooms,b.adultsPerRoom,b.children],integer(s.rooms)===(q.rooms??1)&&integer(s.adults)===q.adults&&integer(b.rooms)===(q.rooms??1)&&integer(b.adultsPerRoom)===q.adults&&integer(b.children)===0&&(s.kids===null||integer(s.kids)===0));
 const points=result.payment==='points';
 result.proof.paymentMode=match([b.isUsingPoints,a.isSearchingWithPoints,a.defaultCostRateType],b.isUsingPoints===points&&a.isSearchingWithPoints===points&&a.defaultCostRateType==='PER_NIGHT'&&hyattPublicPaymentParametersMatch(result.payment,s.usePoints,s.rateFilter));
 // Cash settings must not contradict USD; points come only from the separate raw points field.
 result.proof.denomination=points||[s.currency,a.currencyCode].every(value=>value===null||value==='USD')?'verified':'mismatch';
 if(Object.values(result.proof).some(value=>value!=='verified')){result.status='query-unverified';return result;}
 const seen=new Set<string>(),counts=new Map<typeof hyattInitialRejections[number],number>();
 const reject=(reason:typeof hyattInitialRejections[number])=>counts.set(reason,(counts.get(reason)??0)+1);
 for(const summary of p.hotelData.hotelSummaries.slice(0,request.scanLimit)){
  result.scannedCount++;const d=summary.hotelDetail,r=summary.leadingRate;
  if(!d||typeof d.spiritCode!=='string'||!/^[a-z0-9]{3,10}$/.test(d.spiritCode)||!safeHyattText(d.name,160)){reject('identity');continue;}
  const code='hyatt-'+d.spiritCode;if(seen.has(code)){reject('duplicate');continue;}
  if(summary.bookabilityStatus!=='BOOKABLE'||r?.status!=='BOOKABLE'){reject('status');continue;}
  const common={code,name:d.name,unit:(q.rooms??1)===1?'per_room_night' as const:'unverified' as const,unitSource:'initial-props' as const,reference:hyattPublicResultsUrl(q)!};
  if(points){
   if(!safeHyattText(d.brand,80)||d.brand==='mr_mrs_smith'){reject('brand');continue;}
   const rate=pointsAmount(r.points);if(rate===undefined){reject('amount');continue;}
   result.properties.push({...common,payment:'points',amount:rate,program:'World of Hyatt',modifier:'from'});
  }else{
   if(r.currencyCode!=='USD'){reject('currency');continue;}
   const rate=amount(r.rate);if(rate===undefined){reject('amount');continue;}
   const fees=amount(r.rateIncludingFeesBeforeTaxes),tax=amount(r.rateAfterTax);
   result.properties.push({...common,payment:'cash',amount:rate,currency:'USD',modifier:'from-average',...(fees===undefined?{}:{nightlyIncludingFeesBeforeTaxes:fees}),...(tax===undefined?{}:{nightlyAfterTax:tax})});
  }
  seen.add(code);
 }
 result.rejections=hyattInitialRejections.filter(reason=>counts.has(reason)).map(reason=>({reason,count:counts.get(reason)!}));result.status=result.properties.length?'ready':'pricing-unavailable';return result;
}

export function validHyattInitialPriceData(value:unknown,query:HyattPublicQuery,scanLimit:number):value is HyattInitialPriceData {
 if(!exactKeys(value,['kind','payment','status','proof','properties','candidateCount','scannedCount','rejections','observedAt','parserTruncated','scanTruncated'])||value.kind!=='initial-props'||value.payment!==(query.payment??'cash')||!['ready','query-unverified','pricing-unavailable','site-changed'].includes(String(value.status))||!exactKeys(value.proof,['destination','dates','occupancy','paymentMode','denomination'])||Object.values(value.proof).some(v=>!['verified','missing','mismatch','ambiguous','unsafe'].includes(String(v)))||!Array.isArray(value.properties)||value.properties.length>scanLimit||!bounded(value.candidateCount,4194304)||!bounded(value.scannedCount,Math.min(scanLimit,Number(value.candidateCount),50))||!Array.isArray(value.rejections)||value.rejections.length>hyattInitialRejections.length||typeof value.parserTruncated!=='boolean'||typeof value.scanTruncated!=='boolean'||!Number.isSafeInteger(value.observedAt)||Number(value.observedAt)<=0)return false;
 if(value.parserTruncated!==(Number(value.candidateCount)>50)||value.scanTruncated!==(Math.min(Number(value.candidateCount),50)>scanLimit))return false;
 const codes=new Set<string>(),reasons=new Set<string>();let rejected=0;
 for(const p of value.properties){
  if(!p||typeof p!=='object')return false;
  const keys=['code','name','amount','payment','unit','unitSource','modifier','reference'];
  if(p.payment==='cash'){keys.push('currency');for(const key of ['nightlyIncludingFeesBeforeTaxes','nightlyAfterTax'])if(Object.hasOwn(p,key))keys.push(key);}
  else if(p.payment==='points')keys.push('program');else return false;
  if(!exactKeys(p,keys)||p.payment!==value.payment||typeof p.code!=='string'||!/^hyatt-[a-z0-9]{3,10}$/.test(p.code)||codes.has(p.code)||!safeHyattText(p.name,160)||typeof p.amount!=='number'||p.unit!==((query.rooms??1)===1?'per_room_night':'unverified')||p.unitSource!=='initial-props'||p.reference!==hyattPublicResultsUrl(query))return false;
  if(p.payment==='cash'?(amount(p.amount)===undefined||p.currency!=='USD'||p.modifier!=='from-average'||['nightlyIncludingFeesBeforeTaxes','nightlyAfterTax'].some(key=>Object.hasOwn(p,key)&&(typeof p[key]!=='number'||amount(p[key])===undefined))):(pointsAmount(p.amount)===undefined||p.program!=='World of Hyatt'||p.modifier!=='from'))return false;
  codes.add(p.code);
 }
 for(const r of value.rejections){if(!exactKeys(r,['reason','count'])||!hyattInitialRejections.includes(r.reason as any)||reasons.has(String(r.reason))||!bounded(r.count,scanLimit)||r.count===0)return false;reasons.add(String(r.reason));rejected+=Number(r.count);}
 const verified=Object.values(value.proof).every(v=>v==='verified');
 if(['ready','pricing-unavailable'].includes(String(value.status))){if(!verified||value.scannedCount!==Math.min(Number(value.candidateCount),scanLimit,50)||value.properties.length+rejected!==value.scannedCount)return false;}
 else if(value.properties.length||value.scannedCount!==0||rejected||value.status==='query-unverified'&&verified)return false;
 return value.status==='ready'?value.properties.length>0:value.properties.length===0;
}
