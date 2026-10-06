import type {HyattRoomSeedContext,HyattRoomSeedPlan,HyattRoomSeedQuery,HyattRoomSeedResult,HyattRoomSeedRoom} from './hyatt-room-seed-protocol.js';
import type {HyattRoomQuoteSummary,HyattRoomQuotesPage,HyattRoomQuotesQuery} from './hyatt-room-quotes-protocol.js';

// Serialized alone in MAIN. Constants and own-data-descriptor reads are inline;
// no getters, page methods, whole-state enumeration or account paths. Native
// mode permits only the one source-grounded, canonically rebuilt room GET.
export function hyattRoomSeedPage(mode?:'seed'|'native',query?:HyattRoomSeedQuery):Promise<HyattRoomSeedResult>;
export function hyattRoomSeedPage(mode:'quotes',query:HyattRoomQuotesQuery,executionBudgetMs?:number):Promise<HyattRoomQuotesPage>;
export async function hyattRoomSeedPage(mode:'seed'|'native'|'quotes'='seed',queryInput?:HyattRoomSeedQuery|HyattRoomQuotesQuery,executionBudgetMs?:number):Promise<HyattRoomSeedResult|HyattRoomQuotesPage> {
 let original:Document;const start=Date.now(),totalEnd=start+(mode==='quotes'?executionBudgetMs??32000:mode==='native'?24000:4000),encoder=new TextEncoder();let end=mode==='quotes'?Math.min(totalEnd,start+10000):mode==='native'?start+20000:totalEnd;
 let expected:HyattRoomSeedQuery={spiritCode:'miarm',checkIn:'2026-11-23',checkOut:'2026-11-26',adults:2,rateFilter:'standard'},payments:('cash'|'points')[]=['cash'];
 let fixed='https://www.hyatt.com/shop/rooms/miarm?checkinDate=2026-11-23&checkoutDate=2026-11-26&adults=2&rooms=1';
 const fresh=():HyattRoomSeedResult=>({state:'ready',contextStatus:'missing',shape:'missing',context:{spiritCode:null,name:null,isFuelProperty:null,rootIsFuelProperty:null,checkinDate:null,checkoutDate:null,numRooms:null,numAdults:null,numChildren:null,rateFilter:null,currencyCode:null,hotelCurrencyCode:null,allInPricing:null,includeAllTaxesAndFees:null},rooms:[],counts:{roomKeys:0,plansSeen:0,rejectedPlans:0,truncatedRooms:0,truncatedPlans:0},truncated:false,native:null,interpretation:{units:'unverified',taxesFees:'unverified',cancellation:'unverified',mealInclusion:'unverified',account:'unverified'}});
 const result=fresh();
 const pageFresh=(state:HyattRoomQuotesPage['state']='ready'):HyattRoomQuotesPage=>({state,list:null,selectedRoom:null,quotes:[],coverage:{summariesSelected:0,summariesAttempted:0,summariesSucceeded:0,summariesFailed:0,truncated:false},unsupported:{multiroom:'identical-rooms-only',mixed:'untested'},eligibility:'unverified'});
 const quotePage=pageFresh(),localFlags=new Map<string,string[]>();
 const guard=()=>{if(document!==original||location.href!==fixed||location.origin!=='https://www.hyatt.com'||!['interactive','complete'].includes(document.readyState))throw 'site-changed';if(Date.now()>=Math.min(end,totalEnd))throw 'timeout';};
 const object=(x:unknown):x is Record<string,unknown>=>x!==null&&typeof x==='object'&&!Array.isArray(x);
 const own=(x:unknown,k:string):unknown=>{guard();if(x===null||(typeof x!=='object'&&typeof x!=='function'))return undefined;const d=Object.getOwnPropertyDescriptor(x,k);guard();return d&&Object.hasOwn(d,'value')?d.value:undefined;};
 const privateText=/(?:[^\s@]+@[^\s@]+|\b[0-9a-f]{24,}\b|\b[A-Za-z0-9_-]{32,}\b|\b\d{12,}\b)/i;
 const text=(x:unknown,limit:number):string|null=>typeof x==='string'&&x.length<=limit&&!privateText.test(x)&&!/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(x)?x:null;
 const bool=(x:unknown):boolean|null=>typeof x==='boolean'?x:null;
 const currency=(x:unknown):string|null=>typeof x==='string'&&/^[A-Z]{3}$/.test(x)?x:null;
 const amount=(x:unknown):number|null=>{
  if(typeof x==='string'){if(x.length>80||!/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(x))return null;x=Number(x);}
  return typeof x==='number'&&Number.isFinite(x)&&x>=0&&x<=1e12?x:null;
 };
 const counter=(x:unknown):number|null=>{
  if(typeof x==='string'){if(!/^(?:0|[1-9]\d?)$/.test(x))return null;x=Number(x);}
  return typeof x==='number'&&Number.isInteger(x)&&x>=0&&x<=99?x:null;
 };
 const bytes=()=>{guard();const serialized=JSON.stringify(result);guard();const n=encoder.encode(serialized).byteLength;guard();return n;};
 // 1KiB is reserved inside the 95KiB seed cap for final counter growth;
 // the flow separately retains 1KiB within its 96KiB result envelope cap.
 const fits=()=>bytes()<=94*1024;
 const truncatePlans=(n:number)=>{result.truncated=true;result.counts.truncatedPlans=Math.min(1000000,result.counts.truncatedPlans+n);};
 const flags=(x:unknown,category:unknown):{output:string[];raw:string[]}|null=>{
  if(!Array.isArray(x))return null;const length=own(x,'length');if(typeof length!=='number'||!Number.isInteger(length)||length<0||length>8)return null;
  const output:string[]=[],raw:string[]=[];
  for(let i=0;i<length;i++){const flag=own(x,String(i));if(typeof flag!=='string'||flag.length>80||!text(flag,80)||['QUALIFIED_RATE','GROUP_RATE','EMPLOYEE_COMP','OWNER','FRIENDS_AND_FAMILY'].includes(flag)||flag==='CONFIDENTIAL'&&!(mode==='quotes'&&category==='POINTS')||mode==='quotes'&&!/^[A-Z][A-Z0-9_]{0,79}$/.test(flag))return null;raw.push(flag);if((flag==='MEMBER_DISCOUNT'||flag==='CONFIDENTIAL')&&!output.includes(flag))output.push(flag);}
  return {output,raw};
 };
 const readContext=()=>{
  const store=own(window,'STORE');if(!object(store))return {store,context:fresh().context,contextStatus:'missing' as const};
  const detail=own(store,'hotelDetail'),info=own(detail,'info'),quickbook=own(store,'quickbook'),q=own(quickbook,'quickbook'),cur=own(store,'currency');
  const c:HyattRoomSeedContext=fresh().context;
  c.spiritCode=text(own(info,'spiritCode'),80);c.name=text(own(info,'name'),160);c.isFuelProperty=bool(own(info,'isFuelProperty'));c.rootIsFuelProperty=bool(own(store,'isFuelProperty'));
  c.checkinDate=text(own(q,'checkinDate'),10);c.checkoutDate=text(own(q,'checkoutDate'),10);c.numRooms=counter(own(q,'numRooms'));c.numAdults=counter(own(q,'numAdults'));c.numChildren=counter(own(q,'numChildren'));const filter=own(q,'rateFilter'),filterDescriptor=object(q)?Object.getOwnPropertyDescriptor(q,'rateFilter'):undefined;guard();const filterAccessor=filterDescriptor!==undefined&&!Object.hasOwn(filterDescriptor,'value');c.rateFilter=text(filter,80);
  c.currencyCode=currency(own(cur,'currencyCode'));c.hotelCurrencyCode=currency(own(cur,'hotelCurrencyCode'));c.allInPricing=bool(own(store,'allInPricing'));c.includeAllTaxesAndFees=bool(own(store,'includeAllTaxesAndFees'));
  const filterMatches=expected.rateFilter==='woh'?filter==='woh':filter===undefined||filter===null||filter==='standard';const checks=[c.spiritCode===null?null:c.spiritCode===expected.spiritCode,c.checkinDate===null?null:c.checkinDate===expected.checkIn,c.checkoutDate===null?null:c.checkoutDate===expected.checkOut,c.numRooms===null?null:c.numRooms===(expected.rooms??1),c.numAdults===null?null:c.numAdults===expected.adults,c.numChildren===null?null:c.numChildren===0,filterAccessor?null:filterMatches?true:c.rateFilter===null?null:false,mode==='quotes'?c.currencyCode===null?null:c.currencyCode==='USD':true];
  return {store,context:c,contextStatus:(checks.includes(false)?'mismatch':checks.includes(null)?'missing':'matched') as HyattRoomSeedResult['contextStatus']};
 };
 const nativeInputs=(store:unknown)=>{
  const data=(x:unknown,k:string)=>{guard();if(!object(x))return {value:undefined,accessor:false};const d=Object.getOwnPropertyDescriptor(x,k);guard();return {value:d&&Object.hasOwn(d,'value')?d.value:undefined,accessor:!!d&&!Object.hasOwn(d,'value')};};
  const q=own(store,'quickbook'),filters=data(store,'roomRateFilters');return {query:data(q,'queryString'),locale:data(store,'locale'),rtl:data(store,'isRightToLeft'),accessible:filters.accessor?{value:undefined,accessor:true}:data(filters.value,'accessible')};
 };
 let contextPin='',inputsPin='';
 const correlated=()=>{guard();const current=readContext();if(JSON.stringify(current.context)!==contextPin||current.contextStatus!=='matched'||JSON.stringify(nativeInputs(current.store))!==inputsPin)throw 'site-changed';guard();};
 try {
  if(mode!=='seed'&&mode!=='native'&&mode!=='quotes'){const failure=fresh();failure.state='unavailable';return failure;}
  if(mode==='quotes'&&executionBudgetMs!==undefined&&(!Number.isInteger(executionBudgetMs)||executionBudgetMs<4000||executionBudgetMs>32000))return pageFresh('unavailable');
  if(queryInput!==undefined||mode==='quotes'){
   const arg=queryInput as unknown,required=mode==='quotes'?['spiritCode','checkIn','checkOut','adults','payments']:['spiritCode','checkIn','checkOut','adults'];
   const data=(k:string)=>{const d=arg!==null&&typeof arg==='object'?Object.getOwnPropertyDescriptor(arg,k):undefined;return d&&Object.hasOwn(d,'value')?d.value:undefined;};
   const names=arg!==null&&typeof arg==='object'?Reflect.ownKeys(arg):[],code=data('spiritCode'),checkIn=data('checkIn'),checkOut=data('checkOut'),adults=data('adults'),filter=data('rateFilter'),requested=data('payments'),rooms=data('rooms');
   const date=(x:unknown):x is string=>typeof x==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(x)&&Number.isFinite(Date.parse(x+'T00:00:00Z'))&&new Date(x+'T00:00:00Z').toISOString().slice(0,10)===x;
   const valid=names.every(k=>typeof k==='string'&&(required.includes(k)||k==='rooms'||mode!=='quotes'&&k==='rateFilter'))&&required.every(k=>data(k)!==undefined)&&(!names.includes('rooms')||rooms===1||rooms===2)&&typeof code==='string'&&/^[a-z0-9]{3,12}$/.test(code)&&date(checkIn)&&date(checkOut)&&typeof adults==='number'&&Number.isInteger(adults)&&adults>=1&&adults<=4&&(Date.parse(checkOut)-Date.parse(checkIn))/86400000>=1&&(Date.parse(checkOut)-Date.parse(checkIn))/86400000<=30&&(mode==='quotes'?Array.isArray(requested)&&requested.length>=1&&requested.length<=2&&requested.every(p=>p==='cash'||p==='points')&&new Set(requested).size===requested.length&&!(rooms===2&&requested.includes('points')):filter===undefined||filter==='standard'||filter==='woh');
   if(!valid)return mode==='quotes'?pageFresh('unavailable'):{...fresh(),state:'unavailable'};
   if(mode==='quotes')payments=requested as ('cash'|'points')[];expected={spiritCode:code as string,checkIn:checkIn as string,checkOut:checkOut as string,adults:adults as number,rooms:rooms===undefined?1:rooms as number,rateFilter:mode==='quotes'?payments.includes('points')?'woh':'standard':filter as 'standard'|'woh'|undefined??'standard'};
   fixed='https://www.hyatt.com/shop/rooms/'+expected.spiritCode+'?'+new URLSearchParams({checkinDate:expected.checkIn,checkoutDate:expected.checkOut,adults:String(expected.adults),rooms:String(expected.rooms??1),currency:'USD',rateFilter:expected.rateFilter!}).toString();
  }
  original=document;
  if(mode!=='seed')result.native={attempted:false,outcome:'context-missing',httpStatus:null,contentType:'unverified',receivedBytes:0,requestCorrelation:'unverified',responseQueryEcho:'unverified'};
  guard();const initial=readContext();result.context=initial.context;result.contextStatus=initial.contextStatus;const c=result.context;
  if(c.isFuelProperty===true||c.rootIsFuelProperty===true){result.shape='unsupported';if(result.native)result.native.outcome='context-mismatch';return done();}
  if(result.contextStatus!=='matched'){if(result.native)result.native.outcome=result.contextStatus==='missing'?'context-missing':'context-mismatch';return done();}
  if(mode==='seed')return project(own(initial.store,'roomRatesService'));
  const n=result.native!,inputs=nativeInputs(initial.store),locale=inputs.locale.value,rtl=inputs.rtl.value,accessible=inputs.accessible.value;
  if(inputs.locale.accessor||!(locale===undefined||locale===null||locale===''||locale==='en-US')||inputs.rtl.accessor||!(rtl===undefined||rtl===null||rtl===false)){n.outcome='locale-unsupported';return done();}
  if(inputs.accessible.accessor||!(accessible===undefined||accessible===null||accessible===false)||inputs.query.accessor||typeof inputs.query.value!=='string'||inputs.query.value.length>4096){n.outcome='query-unsupported';return done();}
  const query=new URLSearchParams(inputs.query.value),allowed=['checkinDate','checkoutDate','rooms','adults','kids','currency','rateFilter','rate','spiritCode','roomTypeCode','accessibilityCheck'],seen=new Set<string>();
  for(const [key] of query){guard();if(!allowed.includes(key)||seen.has(key)){n.outcome='query-unsupported';return done();}seen.add(key);}
  const matches=query.get('checkinDate')===expected.checkIn&&query.get('checkoutDate')===expected.checkOut&&query.get('rooms')===String(expected.rooms??1)&&query.get('adults')===String(expected.adults)&&(!query.has('kids')||query.get('kids')==='0')&&(!query.has('currency')||c.currencyCode!==null&&query.get('currency')===c.currencyCode)&&(!query.has('rateFilter')||query.get('rateFilter')===expected.rateFilter)&&(!query.has('rate')||['','Standard','standard'].includes(query.get('rate')!))&&(!query.has('spiritCode')||query.get('spiritCode')===expected.spiritCode)&&(!query.has('roomTypeCode')||/^[A-Za-z0-9]{4}$/.test(query.get('roomTypeCode')!))&&(!query.has('accessibilityCheck')||query.get('accessibilityCheck')==='false');
  if(!matches){n.outcome='query-unsupported';return done();}
  const rebuilt=new URLSearchParams();rebuilt.set('spiritCode',expected.spiritCode);for(const key of ['checkinDate','checkoutDate','rooms','adults','kids','currency','rateFilter','rate','accessibilityCheck'])if(query.has(key))rebuilt.set(key,query.get(key)!);rebuilt.set('suiteUpgrade','true');
  const requestUrl='https://www.hyatt.com/en-US/shop/service/rooms/roomrates/'+expected.spiritCode+'?'+rebuilt.toString();contextPin=JSON.stringify(c);inputsPin=JSON.stringify(inputs);correlated();
  const controller=new AbortController();let reader:ReadableStreamDefaultReader<Uint8Array>|undefined,timer:ReturnType<typeof setTimeout>|undefined;
  try {
   const stop=new Promise<never>((_,reject)=>{timer=setTimeout(()=>{controller.abort();reject('timeout');},Math.max(0,end-Date.now()));});
   n.attempted=true;n.outcome='request-failed';
   const response=await Promise.race([fetch(requestUrl,{method:'GET',credentials:'same-origin',redirect:'error',signal:controller.signal}),stop]);correlated();
   if(Number.isInteger(response.status)&&response.status>=0&&response.status<=599)n.httpStatus=response.status;
   const mime=response.headers.get('content-type');n.contentType=mime===null?'missing':mime.length<=256&&/^application\/(?:json|[a-z0-9.-]+\+json)(?:\s*;|\s*$)/i.test(mime.trim())?'json':'other';
   if(response.status!==200||response.redirected||response.url!==requestUrl||n.contentType!=='json'||!response.body)throw 'request-failed';
   n.requestCorrelation='matched';
   reader=response.body.getReader();const buffer=new Uint8Array(2097152);let offset=0;
   while(true){correlated();const chunk=await Promise.race([reader.read(),stop]);correlated();if(chunk.done)break;if(!(chunk.value instanceof Uint8Array))throw 'invalid-response';const next=offset+chunk.value.byteLength;n.receivedBytes=Math.min(2097153,next);if(next>2097152)throw 'too-large';buffer.set(chunk.value,offset);offset=next;}
   correlated();if(offset===0)throw 'invalid-response';let payload:unknown;try{const decoded=new TextDecoder('utf-8',{fatal:true}).decode(buffer.subarray(0,offset));correlated();payload=JSON.parse(decoded);correlated();}catch(error){if(error==='timeout'||error==='site-changed')throw error;throw 'invalid-response';}
   if(!object(payload))throw 'invalid-response';end=Math.min(totalEnd,Date.now()+(mode==='quotes'?3000:4000));correlated();project(own(payload,'roomRates'));correlated();
   if(result.shape==='empty')n.outcome='observed-empty';else if(result.shape==='flattened-map')n.outcome='observed';else {n.outcome='invalid-response';result.rooms=[];result.counts=fresh().counts;result.truncated=false;}
   finish();
  }finally {if(timer!==undefined)clearTimeout(timer);controller.abort();if(reader){try{void reader.cancel().catch(()=>{});}catch{}try{reader.releaseLock();}catch{}}}
  correlated();if(mode==='quotes'&&n.outcome==='observed')return await enrich(query);return done();
 }catch(error){
  if(mode!=='seed'&&contextPin&&error!=='timeout'&&error!=='site-changed'){try{correlated();}catch(changed){error=changed;}}
  const n=result.native;if(n){n.outcome=error==='timeout'?'timeout':error==='too-large'?'too-large':error==='invalid-response'||error==='site-changed'?'invalid-response':n.attempted?'request-failed':'query-unsupported';}
  if(error==='timeout'||error==='site-changed'||mode==='seed'){const failure=fresh();failure.state=error==='timeout'?'timeout':error==='site-changed'?'site-changed':'unavailable';failure.native=n;return mode==='quotes'?pageFresh(failure.state):failure;}
  result.rooms=[];result.counts=fresh().counts;result.truncated=false;result.shape='missing';return mode==='quotes'?pageFresh('unavailable'):result;
 }
 function project(container:unknown):HyattRoomSeedResult {
  if(container===undefined||container===null)return finish();
  if(Array.isArray(container)){result.shape='legacy-array';return finish();}
  if(!object(container)){result.shape='unsupported';return finish();}
  const nested=Object.getOwnPropertyDescriptor(container,'roomRates');guard();
  if(nested){result.shape=Object.hasOwn(nested,'value')&&Array.isArray(nested.value)?'legacy-array':'unsupported';return finish();}
  const names=Reflect.ownKeys(container);guard();
  if(names.length>256){result.shape='unsupported';result.truncated=true;return finish();}
  const codes:string[]=[];for(const name of names){guard();if(typeof name==='string'&&/^[A-Za-z0-9]{4}$/.test(name))codes.push(name);}
  result.counts.roomKeys=codes.length;result.shape=codes.length?'flattened-map':'empty';
  let full=false;
  for(const code of codes){
   guard();if(full||result.rooms.length===12){result.truncated=true;result.counts.truncatedRooms++;continue;}
   const room=own(container,code);if(!object(room)){result.truncated=true;result.counts.truncatedRooms++;continue;}
   const type=own(room,'roomType'),roomResult:HyattRoomSeedRoom={code,currencyCode:currency(own(room,'currencyCode')),title:text(own(type,'title'),160),plansShape:'missing',plans:[]};
   result.rooms.push(roomResult);if(!fits()){result.rooms.pop();result.truncated=true;result.counts.truncatedRooms++;full=true;continue;}
   const plansDescriptor=Object.getOwnPropertyDescriptor(room,'ratePlans');guard();
   if(plansDescriptor&&!Object.hasOwn(plansDescriptor,'value')){roomResult.plansShape='unsupported';continue;}
   const plans=own(room,'ratePlans');roomResult.plansShape=plans===undefined||plans===null?'missing':Array.isArray(plans)?'array':'unsupported';if(!Array.isArray(plans))continue;
   const length=own(plans,'length');if(typeof length!=='number'||!Number.isInteger(length)||length<0){roomResult.plansShape='unsupported';continue;}
   for(let i=0;i<length;i++){
    guard();if(full||result.counts.plansSeen===40){truncatePlans(length-i);break;}
    result.counts.plansSeen++;
    const plan=own(plans,String(i));if(!object(plan)){result.counts.rejectedPlans++;continue;}
    const category=own(plan,'ratePlanCategory');if(category!=='CASH'&&category!=='POINTS'&&category!=='POINTS_CASH'&&category!=='CASH_POINTS'){result.counts.rejectedPlans++;continue;}
    const safeFlags=flags(own(plan,'rateFlags'),category);if(safeFlags===null){result.counts.rejectedPlans++;continue;}
    const purePoints=mode==='quotes'&&category==='POINTS',fee=purePoints?undefined:own(plan,'rateFee');
    const p:HyattRoomSeedPlan={id:text(own(plan,'id'),80),name:text(own(plan,'name'),160),ratePlanCategory:category,rateFlags:safeFlags.output,rate:purePoints?null:amount(own(plan,'rate')),points:amount(own(plan,'points')),rateAfterTax:purePoints?null:amount(own(plan,'rateAfterTax')),paymentDescription:text(own(plan,'paymentDescription'),2048),penaltyDescription:text(own(plan,'penaltyDescription'),2048),ratePlanDescription:text(own(plan,'ratePlanDescription'),2048),guaranteeType:text(own(plan,'guaranteeType'),80),ratePlanType:text(own(plan,'ratePlanType'),80),mealPlan:text(own(plan,'mealPlan'),80),rateFee:object(fee)?{value:amount(own(fee,'value')),transKey:text(own(fee,'transKey'),80)}:null};
    if(mode==='quotes'&&p.id!==null)localFlags.set(code+'/'+p.id,safeFlags.raw);
    roomResult.plans.push(p);if(!fits()){roomResult.plans.pop();truncatePlans(length-i);full=true;break;}
   }
  }
  return finish();
 }
 function finish():HyattRoomSeedResult {guard();if(bytes()>95*1024)throw 'unavailable';if(mode!=='seed'&&contextPin)correlated();guard();return result;}
 function done():HyattRoomSeedResult|HyattRoomQuotesPage {finish();if(mode!=='quotes')return result;if(!['observed','observed-empty'].includes(result.native?.outcome??''))return pageFresh('unavailable');quotePage.list=result;quotePage.coverage.truncated=result.truncated;return quotePage;}
 async function enrich(params:URLSearchParams):Promise<HyattRoomQuotesPage> {
  end=totalEnd;correlated();quotePage.list=result;quotePage.coverage.truncated=result.truncated;
  const cents=(x:unknown):number|null=>{if(typeof x!=='number'||!Number.isFinite(x)||x<0||x>1e10)return null;const n=x*100,r=Math.round(n);return Math.abs(n-r)<1e-6&&Number.isSafeInteger(r)?r:null;};
  const points=(x:unknown):number|null=>typeof x==='number'&&Number.isSafeInteger(x)&&x>=0&&x<=1e12?x:null;
  const meal=(p:HyattRoomSeedPlan)=>p.mealPlan==='ROOM_ONLY'?0:p.mealPlan===null?1:2;
  const eligible=(room:HyattRoomSeedRoom,p:HyattRoomSeedPlan,payment:'cash'|'points')=>room.currencyCode==='USD'&&p.id!==null&&/^[A-Za-z0-9_-]{1,80}$/.test(p.id)&&!p.rateFlags.includes('MEMBER_DISCOUNT')&&p.ratePlanCategory===(payment==='cash'?'CASH':'POINTS')&&(payment==='cash'?cents(p.rate)!==null:points(p.points)!==null);
  const candidates=result.rooms.map(room=>({room,plans:room.plans.filter(p=>eligible(room,p,payments.includes('cash')?'cash':'points'))})).filter(x=>x.plans.length>0);
  const value=(p:HyattRoomSeedPlan,payment:'cash'|'points')=>payment==='cash'?cents(p.rate)!:points(p.points)!;
  const objective=payments.includes('cash')?'cash':'points';
  candidates.sort((a,b)=>Math.min(...a.plans.map(p=>value(p,objective)))-Math.min(...b.plans.map(p=>value(p,objective)))||a.room.code.localeCompare(b.room.code));
  const selected=candidates[0]?.room;if(!selected)return finalPage();quotePage.selectedRoom=selected.code;
  const seen=new Set<string>(),policies=new Set<string>();
  for(const payment of payments){const sorted=selected.plans.filter(p=>eligible(selected,p,payment)).sort((a,b)=>meal(a)-meal(b)||value(a,payment)-value(b,payment)||a.id!.localeCompare(b.id!));let count=0;
   for(const plan of sorted){correlated();const id=plan.id!;if(seen.has(id)||selected.plans.filter(p=>p.id===id).length!==1)continue;const policy=(plan.penaltyDescription??'').trim().replace(/\s+/g,' ').toUpperCase();if(payment==='cash'&&policies.has(policy))continue;if(count===(payment==='cash'?2:1))break;seen.add(id);if(payment==='cash')policies.add(policy);count++;quotePage.quotes.push({roomCode:selected.code,planId:id,payment,summaryStatus:'budget-skipped',summary:null});}
  }
  quotePage.coverage.summariesSelected=quotePage.quotes.length;
  for(const quote of quotePage.quotes){correlated();if(totalEnd-Date.now()<9000){quotePage.coverage.truncated=true;continue;}
   const raw=localFlags.get(quote.roomCode+'/'+quote.planId);if(!raw){quotePage.coverage.truncated=true;continue;}
   const query=new URLSearchParams(params);query.delete('suiteUpgrade');query.set('rateFlags',raw.join(','));
   const url='https://www.hyatt.com/shop/rooms/summaryofcharges/'+expected.spiritCode+'/'+quote.roomCode+'/'+quote.planId+'?'+query.toString();
   const controller=new AbortController();let reader:ReadableStreamDefaultReader<Uint8Array>|undefined,timer:ReturnType<typeof setTimeout>|undefined;end=Math.min(totalEnd,Date.now()+6000);quotePage.coverage.summariesAttempted++;
   try{
    const stop=new Promise<never>((_,reject)=>{timer=setTimeout(()=>{controller.abort();reject('summary-timeout');},Math.max(0,end-Date.now()));});
    const response=await Promise.race([fetch(url,{method:'GET',credentials:'same-origin',redirect:'error',signal:controller.signal}),stop]);correlated();
    if(response.status===401||response.status===403)throw 'denied';
    const mime=response.headers.get('content-type');if(response.status!==200||response.redirected||response.url!==url||mime===null||mime.length>256||!/^application\/(?:json|[a-z0-9.-]+\+json)(?:\s*;|\s*$)/i.test(mime.trim())||!response.body)throw 'unavailable';
    reader=response.body.getReader();const buffer=new Uint8Array(2097152);let offset=0;
    while(true){correlated();const chunk=await Promise.race([reader.read(),stop]);correlated();if(chunk.done)break;if(!(chunk.value instanceof Uint8Array)||offset+chunk.value.byteLength>buffer.length)throw 'invalid-response';buffer.set(chunk.value,offset);offset+=chunk.value.byteLength;}
    let payload:unknown;try{payload=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(buffer.subarray(0,offset)));}catch{throw 'invalid-response';}correlated();
    quote.summary=summary(payload,quote.payment);quote.summaryStatus='observed';quotePage.coverage.summariesSucceeded++;
   }catch(error){if(error==='site-changed')throw error;if(Date.now()>=totalEnd)throw 'timeout';end=totalEnd;correlated();quote.summary=null;quote.summaryStatus=error==='timeout'||error==='summary-timeout'?'timeout':error==='denied'?'denied':error==='unavailable'?'unavailable':error==='invalid-shape'?'invalid-shape':error==='invalid-category'?'invalid-category':error==='invalid-flags'?'invalid-flags':error==='invalid-currency'?'invalid-currency':error==='invalid-points'?'invalid-points':error==='invalid-dates'?'invalid-dates':error==='invalid-sums'?'invalid-sums':'invalid-response';quotePage.coverage.summariesFailed++;}
   finally{if(timer!==undefined)clearTimeout(timer);controller.abort();if(reader){try{void reader.cancel().catch(()=>{});}catch{}try{reader.releaseLock();}catch{}}end=totalEnd;}
  }
  return finalPage();
  function summary(payload:unknown,payment:'cash'|'points'):HyattRoomQuoteSummary {
   const detail=own(payload,'rateDetail');if(!object(detail))throw 'invalid-shape';
   const category=own(detail,'ratePlanCategory'),purePoints=category==='POINTS';if(category!==(payment==='cash'?'CASH':'POINTS'))throw 'invalid-category';
   screenFlags(detail,false);
   for(const key of ['stayConfidential','allConfidential']){const d=Object.getOwnPropertyDescriptor(detail,key);guard();if(d&&(!Object.hasOwn(d,'value')||!(d.value===false||d.value===null||d.value===undefined||purePoints&&d.value===true)))throw 'invalid-flags';}
   if(!purePoints&&own(detail,'currencyCode')!=='USD')throw 'invalid-currency';
   const rows=own(detail,'roomRates'),taxRows=purePoints?[]:own(detail,'taxes');if(!Array.isArray(rows)||rows.length>30||!Array.isArray(taxRows)||taxRows.length>20)throw 'invalid-shape';
   const number=(x:unknown,kind:'cash'|'points')=>{if(x===null||x===undefined)return null;if((kind==='cash'?cents(x):points(x))===null)throw kind==='cash'?'invalid-shape':'invalid-points';return x as number;};
   const out:HyattRoomQuoteSummary={currencyCode:purePoints?null:'USD',hotelCurrencyCode:purePoints?null:currency(own(detail,'hotelCurrencyCode')),ratePlanCategory:payment==='cash'?'CASH':'POINTS',rateChanged:bool(own(detail,'rateChanged')),flagsScreened:true,nightly:[],totalBeforeTax:purePoints?null:number(own(detail,'totalBeforeTax'),'cash'),totalTax:purePoints?null:number(own(detail,'totalTax'),'cash'),totalAfterTax:purePoints?null:number(own(detail,'totalAfterTax'),'cash'),totalPoints:number(own(detail,'totalPoints'),'points'),taxes:[],mandatoryChargeCompleteness:'unknown',responseIdentity:'unverified',responseQueryEcho:'unverified'};
   const days=new Set<string>(),first=Date.parse(expected.checkIn),last=Date.parse(expected.checkOut);let cashSum=0,pointsSum=0,taxSum=0;
   for(let i=0;i<rows.length;i++){const row=own(rows,String(i));if(purePoints){const d=object(row)?Object.getOwnPropertyDescriptor(row,'ratePlanCategory'):undefined;guard();if(d&&(!Object.hasOwn(d,'value')||!(d.value===undefined||d.value===null||d.value==='POINTS')))throw 'invalid-category';}screenFlags(row,true);const date=own(row,'date');if(typeof date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(Date.parse(date))||new Date(date).toISOString().slice(0,10)!==date||days.has(date)||Date.parse(date)<first||Date.parse(date)>=last)throw 'invalid-dates';days.add(date);const rate=purePoints?null:number(own(row,'rate'),'cash'),point=number(own(row,'points'),'points');if(payment==='cash'&&rate===null)throw 'invalid-shape';if(payment==='points'&&point===null)throw 'invalid-points';if(rate!==null)cashSum+=cents(rate)!;if(point!==null)pointsSum+=point;out.nightly.push({date,rate,points:point});}
   for(let i=0;i<taxRows.length;i++){const row=own(taxRows,String(i)),label=text(own(row,'taxDescription'),160),amount=number(own(row,'taxAmount'),'cash');if(!label||amount===null)throw 'invalid-shape';taxSum+=cents(amount)!;out.taxes.push({label,amount});}
   const before=cents(out.totalBeforeTax),tax=cents(out.totalTax),after=cents(out.totalAfterTax);
   if(out.nightly.length!==(last-first)/86400000)throw 'invalid-dates';if(![cashSum,pointsSum,taxSum].every(Number.isSafeInteger))throw 'invalid-sums';
   if(payment==='cash'){if(before===null||tax===null||after===null)throw 'invalid-shape';if(cashSum!==before||before+tax!==after||taxSum!==tax)throw 'invalid-sums';}
   if(payment==='points'){if(out.totalPoints===null)throw 'invalid-points';if(pointsSum!==out.totalPoints)throw 'invalid-sums';}return out;
   function screenFlags(container:unknown,optional:boolean){if(!object(container))throw 'invalid-shape';const descriptor=Object.getOwnPropertyDescriptor(container,'rateFlags');guard();if(!descriptor&&optional)return;if(!descriptor||!Object.hasOwn(descriptor,'value')||!object(descriptor.value))throw 'invalid-flags';const flags=descriptor.value,names=Reflect.ownKeys(flags);guard();if(names.length>64)throw 'invalid-flags';for(const key of names){if(typeof key!=='string'||!/^[A-Z][A-Z0-9_]{0,79}$/.test(key))throw 'invalid-flags';const d=Object.getOwnPropertyDescriptor(flags,key);guard();if(!d||!Object.hasOwn(d,'value')||typeof d.value!=='boolean'||d.value&&(['QUALIFIED_RATE','GROUP_RATE','EMPLOYEE_COMP','OWNER','FRIENDS_AND_FAMILY','MEMBER_DISCOUNT'].includes(key)||key==='CONFIDENTIAL'&&!purePoints))throw 'invalid-flags';}}
  }
  function finalPage():HyattRoomQuotesPage {end=Math.min(totalEnd,Date.now()+3000);correlated();const serialized=JSON.stringify(quotePage);correlated();if(encoder.encode(serialized).byteLength>125*1024)throw 'unavailable';correlated();return quotePage;}
 }
}
