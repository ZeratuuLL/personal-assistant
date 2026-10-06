import {validHyattRoomSeedResult} from './hyatt-room-seed-protocol.js';
import type {HyattRoomSeedResult} from './hyatt-room-seed-protocol.js';

export const hyattRoomQuotesVersion=18;
export const hyattRoomQuotesLimit=128*1024;
export const hyattRoomQuotesAction='search-hyatt-room-quotes-v1';
export interface HyattRoomQuotesQuery {spiritCode:string;checkIn:string;checkOut:string;adults:number;rooms?:number;payments:('cash'|'points')[]}
export interface HyattRoomQuotesRequest {action:typeof hyattRoomQuotesAction;source:'hyatt';profile:string;query:HyattRoomQuotesQuery}
export type HyattRoomSummaryStatus='observed'|'unavailable'|'denied'|'timeout'|'invalid-response'|'budget-skipped'|'invalid-shape'|'invalid-category'|'invalid-flags'|'invalid-currency'|'invalid-points'|'invalid-dates'|'invalid-sums';
export interface HyattRoomQuoteSummary {
 currencyCode:'USD'|null;hotelCurrencyCode:string|null;ratePlanCategory:'CASH'|'POINTS';rateChanged:boolean|null;flagsScreened:true;
 nightly:{date:string;rate:number|null;points:number|null}[];
 totalBeforeTax:number|null;totalTax:number|null;totalAfterTax:number|null;totalPoints:number|null;
 taxes:{label:string;amount:number}[];
 mandatoryChargeCompleteness:'unknown';responseIdentity:'unverified';responseQueryEcho:'unverified';
}
export interface HyattRoomQuotesPage {
 state:'ready'|'site-changed'|'timeout'|'unavailable';list:HyattRoomSeedResult|null;selectedRoom:string|null;
 quotes:{roomCode:string;planId:string;payment:'cash'|'points';summaryStatus:HyattRoomSummaryStatus;summary:HyattRoomQuoteSummary|null}[];
 coverage:{summariesSelected:number;summariesAttempted:number;summariesSucceeded:number;summariesFailed:number;truncated:boolean};
 unsupported:{multiroom:'identical-rooms-only';mixed:'untested'};eligibility:'unverified';
}
export type HyattRoomQuotesStatus=HyattRoomQuotesPage['state']|'browser-required'|'permission-required'|'cancelled'|'network-error'|'cleanup-failed';
export interface HyattRoomQuotesResult {kind:'hyatt-room-quotes-v1';source:'hyatt';profile:string;query:HyattRoomQuotesQuery;status:HyattRoomQuotesStatus;page:HyattRoomQuotesPage|null;cleanupComplete:boolean}

const keys=(x:unknown,wanted:string[]):x is Record<string,unknown>=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&Reflect.ownKeys(x).length===wanted.length&&wanted.every(k=>{const d=Object.getOwnPropertyDescriptor(x,k);return !!d&&Object.hasOwn(d,'value');});
const integer=(x:unknown,max:number):x is number=>typeof x==='number'&&Number.isSafeInteger(x)&&x>=0&&x<=max;
const enumeration=(x:unknown,values:string[]):x is string=>typeof x==='string'&&values.includes(x);
const publicText=(x:unknown,limit:number):x is string=>typeof x==='string'&&x.length<=limit&&!/(?:[^\s@]+@[^\s@]+|\b[0-9a-f]{24,}\b|\b[A-Za-z0-9_-]{32,}\b|\b\d{12,}\b|[\u0000-\u0008\u000b\u000c\u000e-\u001f])/i.test(x);
const date=(x:unknown):x is string=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&Number.isFinite(Date.parse(x+'T00:00:00Z'))&&new Date(x+'T00:00:00Z').toISOString().slice(0,10)===x;
export function validHyattRoomQuotesQuery(x:unknown):x is HyattRoomQuotesQuery {
 if(!keys(x,['spiritCode','checkIn','checkOut','adults','payments',...(x&&typeof x==='object'&&Object.hasOwn(x,'rooms')?['rooms']:[])])||Object.hasOwn(x,'rooms')&&x.rooms!==1&&x.rooms!==2||typeof x.spiritCode!=='string'||!/^[a-z0-9]{3,12}$/.test(x.spiritCode)||!date(x.checkIn)||!date(x.checkOut)||!integer(x.adults,4)||x.adults<1||!Array.isArray(x.payments)||x.payments.length<1||x.payments.length>2||!x.payments.every(p=>p==='cash'||p==='points')||new Set(x.payments).size!==x.payments.length)return false;
 if(x.rooms===2&&x.payments.includes('points'))return false;
 const nights=(Date.parse(x.checkOut)-Date.parse(x.checkIn))/86400000;return Number.isInteger(nights)&&nights>=1&&nights<=30;
}
export function validHyattRoomQuotesRequest(x:unknown):x is HyattRoomQuotesRequest {return keys(x,['action','source','profile','query'])&&x.action===hyattRoomQuotesAction&&x.source==='hyatt'&&typeof x.profile==='string'&&/^[a-z0-9_-]{1,32}$/.test(x.profile)&&validHyattRoomQuotesQuery(x.query);}
export function hyattRoomQuotesUrl(q:HyattRoomQuotesQuery):string {
 if(!validHyattRoomQuotesQuery(q))throw new Error('Invalid Hyatt room query');
 const params=new URLSearchParams({checkinDate:q.checkIn,checkoutDate:q.checkOut,adults:String(q.adults),rooms:String(q.rooms??1),currency:'USD',rateFilter:q.payments.includes('points')?'woh':'standard'});return 'https://www.hyatt.com/shop/rooms/'+q.spiritCode+'?'+params.toString();
}
// Strict conversion rejects meaningful sub-cent amounts while tolerating binary
// representation tails. Bounds precede rounding and every sum stays safe.
export function hyattUsdCents(x:unknown):number|null {if(typeof x!=='number'||!Number.isFinite(x)||x<0||x>1e10)return null;const cents=x*100,rounded=Math.round(cents);return Math.abs(cents-rounded)<1e-6&&Number.isSafeInteger(rounded)?rounded:null;}
export function validHyattRoomQuoteSummary(x:unknown,q:HyattRoomQuotesQuery,payment:'cash'|'points'):x is HyattRoomQuoteSummary {
 if(!validHyattRoomQuotesQuery(q)||!keys(x,['currencyCode','hotelCurrencyCode','ratePlanCategory','rateChanged','flagsScreened','nightly','totalBeforeTax','totalTax','totalAfterTax','totalPoints','taxes','mandatoryChargeCompleteness','responseIdentity','responseQueryEcho'])||(payment==='cash'?x.currencyCode!=='USD'||!(x.hotelCurrencyCode===null||typeof x.hotelCurrencyCode==='string'&&/^[A-Z]{3}$/.test(x.hotelCurrencyCode)):x.currencyCode!==null||x.hotelCurrencyCode!==null)||x.ratePlanCategory!==(payment==='cash'?'CASH':'POINTS')||!(x.rateChanged===null||typeof x.rateChanged==='boolean')||x.flagsScreened!==true||x.mandatoryChargeCompleteness!=='unknown'||x.responseIdentity!=='unverified'||x.responseQueryEcho!=='unverified'||!Array.isArray(x.nightly)||x.nightly.length>30||!Array.isArray(x.taxes)||x.taxes.length>20)return false;
 const start=Date.parse(q.checkIn),nights=(Date.parse(q.checkOut)-start)/86400000;if(x.nightly.length!==nights)return false;
 let cash=0,points=0,taxes=0;const days=new Set<string>();
 for(const row of x.nightly){if(!keys(row,['date','rate','points'])||!date(row.date)||days.has(row.date)||Date.parse(row.date)<start||Date.parse(row.date)>=Date.parse(q.checkOut)||!(row.rate===null||hyattUsdCents(row.rate)!==null)||!(row.points===null||integer(row.points,1e12)))return false;days.add(row.date);if(payment==='cash'&&row.rate===null||payment==='points'&&row.points===null)return false;if(row.rate!==null)cash+=hyattUsdCents(row.rate)!;if(row.points!==null)points+=Number(row.points);}
 for(const tax of x.taxes){if(!keys(tax,['label','amount'])||!publicText(tax.label,160)||tax.label.length===0||hyattUsdCents(tax.amount)===null)return false;taxes+=hyattUsdCents(tax.amount)!;}
 const before=hyattUsdCents(x.totalBeforeTax),tax=hyattUsdCents(x.totalTax),after=hyattUsdCents(x.totalAfterTax);
 if(![cash,points,taxes].every(Number.isSafeInteger)||!(x.totalPoints===null||integer(x.totalPoints,1e12)))return false;
 if(payment==='cash'&&(before===null||tax===null||after===null||cash!==before||before+tax!==after||taxes!==tax))return false;
 if(payment==='points'&&(x.totalPoints===null||points!==x.totalPoints))return false;
 if(payment==='points'){
  if([x.totalBeforeTax,x.totalTax,x.totalAfterTax].some(v=>v!==null)||x.taxes.length>0||x.nightly.some(r=>r.rate!==null))return false;
 }
 return true;
}
export function validHyattRoomQuotesPage(x:unknown,q:HyattRoomQuotesQuery):x is HyattRoomQuotesPage {
 try {
  if(!validHyattRoomQuotesQuery(q)||!keys(x,['state','list','selectedRoom','quotes','coverage','unsupported','eligibility'])||!enumeration(x.state,['ready','site-changed','timeout','unavailable'])||!keys(x.unsupported,['multiroom','mixed'])||x.unsupported.multiroom!=='identical-rooms-only'||x.unsupported.mixed!=='untested'||x.eligibility!=='unverified'||!Array.isArray(x.quotes)||x.quotes.length>3||!keys(x.coverage,['summariesSelected','summariesAttempted','summariesSucceeded','summariesFailed','truncated'])||!['summariesSelected','summariesAttempted','summariesSucceeded','summariesFailed'].every(k=>integer((x.coverage as Record<string,unknown>)[k],3))||typeof x.coverage.truncated!=='boolean')return false;
  const expected={spiritCode:q.spiritCode,checkIn:q.checkIn,checkOut:q.checkOut,adults:q.adults,rooms:q.rooms??1,currencyCode:'USD' as const,rateFilter:q.payments.includes('points')?'woh' as const:'standard' as const};
  if(x.list!==null&&!validHyattRoomSeedResult(x.list,expected))return false;
  if(x.list!==null&&x.list.rooms.some(room=>room.plans.some(plan=>plan.ratePlanCategory==='POINTS'&&(plan.rate!==null||plan.rateAfterTax!==null||plan.rateFee!==null))))return false;
  if(x.state==='ready'&&(!x.list||x.list.state!=='ready'||x.list.contextStatus!=='matched'||x.list.native?.requestCorrelation!=='matched'||!['observed','observed-empty'].includes(x.list.native.outcome)))return false;
  if(!(x.selectedRoom===null||typeof x.selectedRoom==='string'&&/^[A-Za-z0-9]{4}$/.test(x.selectedRoom)))return false;
  const c=x.coverage;if(c.summariesSelected!==x.quotes.length)return false;
  let attempted=0,succeeded=0,cash=0,points=0;const ids=new Set<string>(),policies=new Set<string>();
  for(const quote of x.quotes){
   if(!keys(quote,['roomCode','planId','payment','summaryStatus','summary'])||quote.roomCode!==x.selectedRoom||!publicText(quote.planId,80)||quote.planId.length===0||!enumeration(quote.payment,['cash','points'])||!q.payments.includes(quote.payment as 'cash'|'points')||!enumeration(quote.summaryStatus,['observed','unavailable','denied','timeout','invalid-response','budget-skipped','invalid-shape','invalid-category','invalid-flags','invalid-currency','invalid-points','invalid-dates','invalid-sums'])||ids.has(quote.planId))return false;ids.add(quote.planId);
   const room=(x.list as HyattRoomSeedResult|null)?.rooms.find(r=>r.code===quote.roomCode),plan=room?.plans.find(p=>p.id===quote.planId);if(!room||room.currencyCode!=='USD'||!plan||room.plans.filter(p=>p.id===quote.planId).length!==1||plan.rateFlags.includes('MEMBER_DISCOUNT')||plan.ratePlanCategory!==(quote.payment==='cash'?'CASH':'POINTS')||(quote.payment==='cash'?hyattUsdCents(plan.rate)===null:!integer(plan.points,1e12)))return false;
   if(quote.payment==='cash'){if(++cash>2)return false;const policy=(plan.penaltyDescription??'').trim().replace(/\s+/g,' ').toUpperCase();if(policies.has(policy))return false;policies.add(policy);}else if(++points>1)return false;
   if(quote.summaryStatus!=='budget-skipped')attempted++;
   if(quote.summaryStatus==='observed'){if(!validHyattRoomQuoteSummary(quote.summary,q,quote.payment as 'cash'|'points'))return false;succeeded++;}else if(quote.summary!==null)return false;
  }
  if(c.summariesAttempted!==attempted||c.summariesSucceeded!==succeeded||c.summariesFailed!==attempted-succeeded)return false;
  if(x.selectedRoom!==null&&!(x.list as HyattRoomSeedResult|null)?.rooms.some(r=>r.code===x.selectedRoom))return false;
  if(x.quotes.length>0&&(x.state!=='ready'||(x.list as HyattRoomSeedResult|null)?.native?.outcome!=='observed'))return false;
  if(x.state!=='ready'&&(x.list!==null||x.selectedRoom!==null||x.quotes.length!==0||Object.values(c).some(v=>v!==0&&v!==false)))return false;
  return new TextEncoder().encode(JSON.stringify(x)).byteLength<=125*1024;
 }catch{return false;}
}
export function emptyHyattRoomQuotes(request:HyattRoomQuotesRequest,status:HyattRoomQuotesStatus):HyattRoomQuotesResult {return {kind:'hyatt-room-quotes-v1',source:'hyatt',profile:request.profile,query:{...request.query,payments:[...request.query.payments]},status,page:null,cleanupComplete:status!=='cleanup-failed'};}
export function hyattRoomQuotesMatch(x:unknown,request:HyattRoomQuotesRequest):x is HyattRoomQuotesResult {
 if(!validHyattRoomQuotesRequest(request)||!keys(x,['kind','source','profile','query','status','page','cleanupComplete'])||x.kind!=='hyatt-room-quotes-v1'||x.source!=='hyatt'||x.profile!==request.profile||!validHyattRoomQuotesQuery(x.query)||JSON.stringify(x.query)!==JSON.stringify(request.query)||!enumeration(x.status,['ready','site-changed','timeout','unavailable','browser-required','permission-required','cancelled','network-error','cleanup-failed'])||typeof x.cleanupComplete!=='boolean'||x.cleanupComplete!==(x.status!=='cleanup-failed'))return false;
 if(x.page!==null&&(!validHyattRoomQuotesPage(x.page,request.query)||x.status!==x.page.state))return false;
 return (x.status!=='ready'||x.page!==null)&&new TextEncoder().encode(JSON.stringify(x)).byteLength<=hyattRoomQuotesLimit;
}
