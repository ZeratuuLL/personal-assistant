export type HyattRoomSeedState='ready'|'site-changed'|'timeout'|'unavailable';
export type HyattRoomSeedShape='missing'|'empty'|'flattened-map'|'legacy-array'|'unsupported';
export type HyattRoomSeedCategory='CASH'|'POINTS'|'POINTS_CASH'|'CASH_POINTS';
export interface HyattRoomSeedQuery {spiritCode:string;checkIn:string;checkOut:string;adults:number;rooms?:number;rateFilter?:'standard'|'woh';currencyCode?:'USD'}
export interface HyattRoomSeedContext {
 spiritCode:string|null;name:string|null;isFuelProperty:boolean|null;rootIsFuelProperty:boolean|null;
 checkinDate:string|null;checkoutDate:string|null;numRooms:number|null;numAdults:number|null;numChildren:number|null;rateFilter:string|null;
 currencyCode:string|null;hotelCurrencyCode:string|null;allInPricing:boolean|null;includeAllTaxesAndFees:boolean|null;
}
export interface HyattRoomSeedPlan {
 id:string|null;name:string|null;ratePlanCategory:HyattRoomSeedCategory;rateFlags:string[];
 rate:number|null;points:number|null;rateAfterTax:number|null;
 paymentDescription:string|null;penaltyDescription:string|null;ratePlanDescription:string|null;
 guaranteeType:string|null;ratePlanType:string|null;mealPlan:string|null;
 rateFee:{value:number|null;transKey:string|null}|null;
}
export interface HyattRoomSeedRoom {code:string;currencyCode:string|null;title:string|null;plansShape:'array'|'missing'|'unsupported';plans:HyattRoomSeedPlan[]}
export type HyattNativeRoomOutcome='context-missing'|'context-mismatch'|'locale-unsupported'|'query-unsupported'|'request-failed'|'too-large'|'timeout'|'invalid-response'|'observed'|'observed-empty';
export interface HyattNativeRoomMetadata {
 attempted:boolean;outcome:HyattNativeRoomOutcome;httpStatus:number|null;
 contentType:'json'|'other'|'missing'|'unverified';receivedBytes:number;
 requestCorrelation:'matched'|'unverified';responseQueryEcho:'unverified';
}
export interface HyattRoomSeedResult {
 state:HyattRoomSeedState;contextStatus:'matched'|'missing'|'mismatch';shape:HyattRoomSeedShape;
 context:HyattRoomSeedContext;rooms:HyattRoomSeedRoom[];
 counts:{roomKeys:number;plansSeen:number;rejectedPlans:number;truncatedRooms:number;truncatedPlans:number};
 truncated:boolean;
 native:HyattNativeRoomMetadata|null;
 interpretation:{units:'unverified';taxesFees:'unverified';cancellation:'unverified';mealInclusion:'unverified';account:'unverified'};
}

// Wire validation is independent of the serialized MAIN reader. No page data
// or diagnostic snapshot is promoted to a response/query/eligibility proof.
export function validHyattRoomSeedResult(input:unknown,query:HyattRoomSeedQuery={spiritCode:'miarm',checkIn:'2026-11-23',checkOut:'2026-11-26',adults:2}):input is HyattRoomSeedResult {
 const object=(x:unknown):x is Record<string,unknown>=>x!==null&&typeof x==='object'&&!Array.isArray(x);
 const keys=(x:unknown,wanted:string[]):x is Record<string,unknown>=>object(x)&&Reflect.ownKeys(x).length===wanted.length&&wanted.every(k=>{const d=Object.getOwnPropertyDescriptor(x,k);return !!d&&Object.hasOwn(d,'value');});
 const enumeration=(x:unknown,values:string[])=>typeof x==='string'&&values.includes(x);
 const privateText=/(?:[^\s@]+@[^\s@]+|\b[0-9a-f]{24,}\b|\b[A-Za-z0-9_-]{32,}\b|\b\d{12,}\b)/i;
 const text=(x:unknown,limit:number)=>x===null||typeof x==='string'&&x.length<=limit&&!privateText.test(x)&&!/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(x);
 const number=(x:unknown)=>x===null||typeof x==='number'&&Number.isFinite(x)&&x>=0&&x<=1e12;
 const counter=(x:unknown,max:number)=>typeof x==='number'&&Number.isInteger(x)&&x>=0&&x<=max;
 const bool=(x:unknown)=>x===null||typeof x==='boolean';
 const contextKeys=['spiritCode','name','isFuelProperty','rootIsFuelProperty','checkinDate','checkoutDate','numRooms','numAdults','numChildren','rateFilter','currencyCode','hotelCurrencyCode','allInPricing','includeAllTaxesAndFees'];
 const contextStatus=(c:Record<string,unknown>)=>{
  const filter=query.rateFilter??'standard';const checks=[c.spiritCode===null?null:c.spiritCode===query.spiritCode,c.checkinDate===null?null:c.checkinDate===query.checkIn,c.checkoutDate===null?null:c.checkoutDate===query.checkOut,c.numRooms===null?null:c.numRooms===(query.rooms??1),c.numAdults===null?null:c.numAdults===query.adults,c.numChildren===null?null:c.numChildren===0,filter==='standard'?c.rateFilter===null||c.rateFilter==='standard':c.rateFilter===null?null:c.rateFilter==='woh'];
  if(query.currencyCode!==undefined)checks.push(c.currencyCode===null?null:c.currencyCode===query.currencyCode);
  return checks.includes(false)?'mismatch':checks.includes(null)?'missing':'matched';
 };
 try {
  if(query.rooms!==undefined&&query.rooms!==1&&query.rooms!==2||typeof query.spiritCode!=='string'||!/^[a-z0-9]{3,12}$/.test(query.spiritCode)||typeof query.checkIn!=='string'||typeof query.checkOut!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(query.checkIn)||!/^\d{4}-\d{2}-\d{2}$/.test(query.checkOut)||!Number.isInteger(query.adults)||query.adults<1||query.adults>4||!(query.rateFilter===undefined||query.rateFilter==='standard'||query.rateFilter==='woh'))return false;
  if(!keys(input,['state','contextStatus','shape','context','rooms','counts','truncated','native','interpretation'])||!enumeration(input.state,['ready','site-changed','timeout','unavailable'])||!enumeration(input.contextStatus,['matched','missing','mismatch'])||!enumeration(input.shape,['missing','empty','flattened-map','legacy-array','unsupported'])||typeof input.truncated!=='boolean')return false;
  const c=input.context;if(!keys(c,contextKeys)||!text(c.spiritCode,80)||!text(c.name,160)||!bool(c.isFuelProperty)||!bool(c.rootIsFuelProperty)||!text(c.checkinDate,10)||!text(c.checkoutDate,10)||!text(c.rateFilter,80)||!text(c.currencyCode,3)||!text(c.hotelCurrencyCode,3)||!bool(c.allInPricing)||!bool(c.includeAllTaxesAndFees)||!['numRooms','numAdults','numChildren'].every(k=>c[k]===null||counter(c[k],99)))return false;
  const expected=contextStatus(c);if(input.contextStatus!==expected&&!(input.contextStatus==='missing'&&expected==='matched'&&c.rateFilter===null))return false;
  for(const k of ['currencyCode','hotelCurrencyCode'])if(c[k]!==null&&!/^[A-Z]{3}$/.test(c[k] as string))return false;
  const labels=input.interpretation;if(!keys(labels,['units','taxesFees','cancellation','mealInclusion','account'])||Object.values(labels).some(v=>v!=='unverified'))return false;
  const counts=input.counts;if(!keys(counts,['roomKeys','plansSeen','rejectedPlans','truncatedRooms','truncatedPlans'])||!counter(counts.roomKeys,256)||!counter(counts.plansSeen,40)||!counter(counts.rejectedPlans,40)||!counter(counts.truncatedRooms,256)||!counter(counts.truncatedPlans,1000000)||!Array.isArray(input.rooms)||input.rooms.length>12)return false;
  const n=input.native;if(n!==null){
   if(!keys(n,['attempted','outcome','httpStatus','contentType','receivedBytes','requestCorrelation','responseQueryEcho'])||typeof n.attempted!=='boolean'||!enumeration(n.outcome,['context-missing','context-mismatch','locale-unsupported','query-unsupported','request-failed','too-large','timeout','invalid-response','observed','observed-empty'])||!(n.httpStatus===null||counter(n.httpStatus,599))||!enumeration(n.contentType,['json','other','missing','unverified'])||!counter(n.receivedBytes,2097153)||!enumeration(n.requestCorrelation,['matched','unverified'])||n.responseQueryEcho!=='unverified')return false;
   if(n.requestCorrelation==='matched'&&(!n.attempted||n.httpStatus!==200||n.contentType!=='json')||n.requestCorrelation==='unverified'&&n.receivedBytes!==0)return false;
   if(!n.attempted&&(n.httpStatus!==null||n.contentType!=='unverified'||n.receivedBytes!==0||!enumeration(n.outcome,['context-missing','context-mismatch','locale-unsupported','query-unsupported','timeout'])&&!(n.outcome==='invalid-response'&&input.state==='site-changed')))return false;
   if(enumeration(n.outcome,['context-missing','context-mismatch','locale-unsupported','query-unsupported'])&&n.attempted)return false;
   if(enumeration(n.outcome,['observed','observed-empty'])&&(!n.attempted||n.httpStatus!==200||n.contentType!=='json'||Number(n.receivedBytes)<1||Number(n.receivedBytes)>2097152||n.requestCorrelation!=='matched'||input.state!=='ready'||input.contextStatus!=='matched'||(n.outcome==='observed-empty'?input.shape!=='empty':input.shape!=='flattened-map')))return false;
   if(!enumeration(n.outcome,['observed','observed-empty'])&&(input.rooms.length!==0||Object.values(counts).some(v=>v!==0)||input.truncated))return false;
   if(n.outcome==='context-missing'&&(input.contextStatus!=='missing'||input.state!=='ready')||n.outcome==='context-mismatch'&&(input.state!=='ready'||input.contextStatus!=='mismatch'&&c.isFuelProperty!==true&&c.rootIsFuelProperty!==true))return false;
   if(n.outcome==='too-large'&&n.receivedBytes!==2097153)return false;
   if(n.outcome==='timeout'&&input.state!=='timeout')return false;
   if(enumeration(n.outcome,['request-failed','too-large'])&&(input.state!=='ready'||input.contextStatus!=='matched'||input.shape!=='missing'))return false;
   if(n.outcome==='invalid-response'&&input.state==='ready'&&(input.contextStatus!=='matched'||!enumeration(input.shape,['missing','legacy-array','unsupported'])))return false;
  }
  if(!input.truncated&&(counts.truncatedRooms!==0||counts.truncatedPlans!==0)||input.rooms.length+Number(counts.truncatedRooms)>Number(counts.roomKeys))return false;
  let plans=0;const codes=new Set<string>();
  for(const room of input.rooms){
   if(!keys(room,['code','currencyCode','title','plansShape','plans'])||typeof room.code!=='string'||!/^[A-Za-z0-9]{4}$/.test(room.code)||codes.has(room.code)||!text(room.currencyCode,3)||room.currencyCode!==null&&!/^[A-Z]{3}$/.test(room.currencyCode as string)||!text(room.title,160)||!enumeration(room.plansShape,['array','missing','unsupported'])||!Array.isArray(room.plans)||room.plansShape!=='array'&&room.plans.length!==0)return false;codes.add(room.code);
   for(const p of room.plans){
    if(++plans>40||!keys(p,['id','name','ratePlanCategory','rateFlags','rate','points','rateAfterTax','paymentDescription','penaltyDescription','ratePlanDescription','guaranteeType','ratePlanType','mealPlan','rateFee'])||!text(p.id,80)||!text(p.name,160)||!enumeration(p.ratePlanCategory,['CASH','POINTS','POINTS_CASH','CASH_POINTS'])||!Array.isArray(p.rateFlags)||p.rateFlags.length>8||p.rateFlags.some(v=>typeof v!=='string'||!['MEMBER_DISCOUNT','CONFIDENTIAL'].includes(v))||new Set(p.rateFlags).size!==p.rateFlags.length||!number(p.rate)||!number(p.points)||!number(p.rateAfterTax)||!['paymentDescription','penaltyDescription','ratePlanDescription'].every(k=>text(p[k],2048))||!['guaranteeType','ratePlanType','mealPlan'].every(k=>text(p[k],80)))return false;
    if(p.rateFlags.includes('CONFIDENTIAL')&&(p.ratePlanCategory!=='POINTS'||p.rate!==null||p.rateAfterTax!==null||p.rateFee!==null))return false;
    if(p.rateFee!==null&&(!keys(p.rateFee,['value','transKey'])||!number(p.rateFee.value)||!text(p.rateFee.transKey,80)))return false;
   }
  }
  if(plans+Number(counts.rejectedPlans)>Number(counts.plansSeen)||Number(counts.plansSeen)>plans+Number(counts.rejectedPlans)+Number(counts.truncatedPlans)||Number(counts.plansSeen)-plans-Number(counts.rejectedPlans)>1)return false;
  if(input.rooms.length>0&&(input.state!=='ready'||input.contextStatus!=='matched'||input.shape!=='flattened-map'||c.isFuelProperty===true||c.rootIsFuelProperty===true))return false;
  if((c.isFuelProperty===true||c.rootIsFuelProperty===true)&&input.state==='ready'&&input.shape!=='unsupported')return false;
  if(input.state!=='ready'&&(input.shape!=='missing'||input.contextStatus!=='missing'||Object.values(c).some(v=>v!==null)||input.rooms.length!==0||Object.values(counts).some(v=>v!==0)||input.truncated))return false;
  if(input.shape!=='flattened-map'&&(input.rooms.length!==0||Object.values(counts).some(v=>v!==0)||input.truncated&&input.shape!=='unsupported'))return false;
  if(input.shape==='flattened-map'&&(counts.roomKeys===0||input.rooms.length+Number(counts.truncatedRooms)!==counts.roomKeys))return false;
  if(input.state==='ready'&&input.contextStatus!=='matched'&&(input.shape!==(c.isFuelProperty===true||c.rootIsFuelProperty===true?'unsupported':'missing')||input.truncated||Object.values(counts).some(v=>v!==0)))return false;
  if((c.isFuelProperty===true||c.rootIsFuelProperty===true)&&input.truncated)return false;
  return new TextEncoder().encode(JSON.stringify(input)).byteLength<=95*1024;
 }catch{return false;}
}
