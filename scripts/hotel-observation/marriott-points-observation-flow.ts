import {exactKeys} from '../../packages/browser-extension/src/protocol.js';
import {HotelTabs,HotelFlowError,hotelBounded,type HotelBrowserApi,type HotelActivationPin} from '../../packages/browser-extension/src/hotel/tabs.js';
import {buildMarriottDirectResultsUrl,matchesMarriottRequestedUrl} from '../../packages/browser-extension/src/hotel/marriott-public-query.js';
import {marriottPublicPriceUrlsEquivalent} from '../../packages/browser-extension/src/hotel/marriott-price-url-change.js';
import {buildMarriottPointsUrl,matchesMarriottPointsUrl,marriottSemanticPointsUrl as sharedSemanticPointsUrl} from '../../packages/browser-extension/src/hotel/marriott-points-url.js';
import {validMarriottDestinationFailureContext,type MarriottDestinationFailureContext} from '../../packages/browser-extension/src/hotel/marriott-destination-protocol.js';
import {marriottPublicPricePage} from '../../packages/browser-extension/src/hotel/marriott-public-price-page.js';
import {validMarriottPublicPricePage,validMarriottPriceHints} from '../../packages/browser-extension/src/hotel/marriott-public-price-protocol.js';
import {validMarriottPointsObservationQuery,validMarriottPointsObservationRequest,validMarriottPointsQueryEvidence,type MarriottPointsReadiness,type MarriottPointsObservationQuery,type MarriottPointsObservationRequest,type MarriottPointsObservationResult,type MarriottPointsObservationOutcome} from './marriott-points-observation-protocol.js';

// The URL rules are shared with the ordinary Marriott points step.
export function buildMarriottPointsObservationUrl(query:MarriottPointsObservationQuery):string|null {
 return validMarriottPointsObservationQuery(query)?buildMarriottPointsUrl(query):null;
}
export function matchesMarriottPointsObservationUrl(href:string,query:MarriottPointsObservationQuery):boolean {
 return validMarriottPointsObservationQuery(query)&&matchesMarriottPointsUrl(href,query);
}

// The only navigation accepted by this local adapter is HotelTabs' first owned
// blank-to-cash update. Only the website may navigate onward to points.
export function marriottPointsObservationApi(api:HotelBrowserApi,query:MarriottPointsObservationQuery):HotelBrowserApi {
 const cash=buildMarriottDirectResultsUrl(query);
 if(!cash)throw new HotelFlowError('site-changed');
 let created=false,ownedId:number|undefined,navigated=false;
 return {
  permissions:api.permissions,windows:api.windows,scripting:api.scripting,runtime:api.runtime,
  tabs:{
   onCreated:api.tabs.onCreated,
   create:async options=>{
    if(created||options.url!=='about:blank'||options.active!==false)throw new HotelFlowError('site-changed');
    created=true;const tab=await api.tabs.create.call(api.tabs,options);
    if(Number.isSafeInteger(tab.id)&&Number(tab.id)>0)ownedId=tab.id;return tab;
   },
   update:async(id,options)=>{
    if(navigated||ownedId===undefined||id!==ownedId||!exactKeys(options,['url'])||options.url!==cash)throw new HotelFlowError('site-changed');
    navigated=true;return api.tabs.update.call(api.tabs,id,{url:cash});
   },
   query:api.tabs.query.bind(api.tabs),get:api.tabs.get.bind(api.tabs),remove:api.tabs.remove.bind(api.tabs),
  },
 };
}
import {marriottNativePointsPage,validMarriottNativePointsPageResult} from './marriott-points-native-page.js';
import {marriottTransitionManagedKeys,marriottTransitionFlowReasons,marriottPointsDateFormats,marriottPointsDateKeys,marriottPointsAddedName,validMarriottPointsRenderedEvidence,type MarriottExpiredDiagnostic,type MarriottPointsRenderedEvidence,type MarriottTransitionUrl,type MarriottTransitionEvidence,type MarriottPointsQueryEvidence,type MarriottPointsManagedValue} from './marriott-points-observation-protocol.js';
import {marriottPointsRenderedPage,validMarriottPointsRenderedPageResult,type MarriottPointsRenderedRead} from './marriott-points-rendered-page.js';

// Diagnostic semantic acceptance of the website's own points document: same origin
// and path, exactly one useRewardsPoints=true, the destination and occupancy keys
// (and lengthOfStay) exactly as in the cash URL, and every redundant date field once
// with the requested date in its observed format, so no stale field can contradict
// another. Used for the transition and readiness reacquisition. Never managedUrlVerified.
export function marriottSemanticPointsUrl(href:string,cashHref:string,query:MarriottPointsObservationQuery):boolean {
 return validMarriottPointsObservationQuery(query)&&sharedSemanticPointsUrl(href,cashHref,query);
}
// Query evidence of an accepted points URL: classes for the fixed managed keys
// (values only within a strict grammar), requested-date format matches for the four
// date keys, and added key names only when safe; nothing else.
export function marriottPointsQueryEvidence(href:string,cashHref:string,query:MarriottPointsObservationQuery):MarriottPointsQueryEvidence {
 const url=new URL(href),cash=new URL(cashHref);
 const classOf=(values:string[]):{valueClass:MarriottPointsManagedValue['valueClass'];value:string|null}=>{
  if(values.length===0)return {valueClass:'absent',value:null};if(values.length>1)return {valueClass:'repeated',value:null};
  const value=values[0]!;
  if(value==='')return {valueClass:'empty',value:null};
  if(/^(?=.*\d)[0-9/.-]{6,10}$/.test(value))return {valueClass:'date-like',value};
  if(/^\d+$/.test(value))return {valueClass:'integer',value:/^(?:0|[1-9]\d?)$/.test(value)?value:null};
  if(value==='true'||value==='false')return {valueClass:'boolean',value};
  return {valueClass:'other',value:null};
 };
 const render=(format:typeof marriottPointsDateFormats[number],date:string)=>{
  const [y,m,d]=[date.slice(0,4),date.slice(5,7),date.slice(8,10)];
  return format==='MM/DD/YYYY'?`${m}/${d}/${y}`:format==='M/D/YYYY'?`${Number(m)}/${Number(d)}/${y}`:format==='YYYY-MM-DD'?`${y}-${m}-${d}`:`${d}/${m}/${y}`;
 };
 const managed=marriottTransitionManagedKeys.map(key=>{
  const read=classOf(url.searchParams.getAll(key));
  const date=key==='fromDate'||key==='t-start'?query.checkIn:query.checkOut;
  const formats=marriottPointsDateKeys.includes(key as never)?(read.valueClass==='date-like'?marriottPointsDateFormats.filter(format=>render(format,date)===url.searchParams.get(key)):[]):null;
  return {key,valueClass:read.valueClass,value:read.value,formats};
 });
 const added=[...new Set([...url.searchParams.keys()])].filter(key=>!cash.searchParams.has(key)&&!marriottTransitionManagedKeys.includes(key as never));
 const safeNames=added.filter(marriottPointsAddedName).sort(),named=safeNames.slice(0,12);
 return {managed,added:{named:named.map(name=>({name,valueClass:classOf(url.searchParams.getAll(name)).valueClass})),unnamed:Math.min(200,added.length-named.length)}};
}
import {MarriottDestinationFlowError} from '../../packages/browser-extension/src/hotel/tabs.js';
class ObservationFailure extends Error {constructor(readonly outcome:MarriottPointsObservationOutcome){super(outcome);}}

// Finite classes of an already-read transition pin URL against the expected cash
// URL: no URL, value, document ID or unknown key name leaves. Bounded parsing; a
// malformed or oversized URL is `unavailable`.
export function classifyMarriottTransitionUrl(actualHref:string,expectedCashHref:string):MarriottTransitionUrl {
 const unavailable:MarriottTransitionUrl={status:'unavailable'};
 if(typeof actualHref!=='string'||typeof expectedCashHref!=='string'||actualHref.length>8192||expectedCashHref.length>8192)return unavailable;
 let actual:URL,expected:URL;try{actual=new URL(actualHref);expected=new URL(expectedCashHref);}catch{return unavailable;}
 const keysOf=(url:URL)=>{const keys=[...new Set([...url.searchParams.keys()])];return keys.length>200?null:keys;};
 const actualKeys=keysOf(actual),expectedKeys=keysOf(expected);if(!actualKeys||!expectedKeys)return unavailable;
 const values=(url:URL,key:string)=>JSON.stringify(url.searchParams.getAll(key));
 const added=actualKeys.filter(key=>!expected.searchParams.has(key)),removed=expectedKeys.filter(key=>!actual.searchParams.has(key)),
  changed=actualKeys.filter(key=>expected.searchParams.has(key)&&values(actual,key)!==values(expected,key));
 const bucket=(count:number)=>count===0?'0' as const:count===1?'1' as const:count<=4?'2-4' as const:'5+' as const;
 const rewards=actual.searchParams.getAll('useRewardsPoints');
 const touched=new Set([...added,...removed,...changed]);
 // Presentation keys: absent, exactly the comparator's fixed default, or `other`.
 const presentation=<T extends string>(key:string,fixed:T):'absent'|T|'other'=>{const found=actual.searchParams.getAll(key);return found.length===0?'absent':found.length===1&&found[0]===fixed?fixed:'other';};
 return {status:'classified',origin:actual.origin===expected.origin?'same':'other',
  path:actual.pathname==='/search/findHotels.mi'?'cash':actual.pathname==='/sign-in.mi'?'sign-in':actual.pathname.startsWith('/search/')?'other-search':'other',
  rewardsParam:rewards.length===0?'absent':rewards.length>1?'repeated':rewards[0]==='true'?'true':rewards[0]==='false'?'false':'other',
  added:bucket(added.length),removed:bucket(removed.length),changed:bucket(changed.length),
  knownChanged:marriottTransitionManagedKeys.filter(key=>touched.has(key)),
  presentation:{deviceType:presentation('deviceType','desktop-web'),view:presentation('view','list')}};
}
export async function performMarriottPointsObservation(request:MarriottPointsObservationRequest,api:HotelBrowserApi,signal:AbortSignal):Promise<MarriottPointsObservationResult> {
 if(!validMarriottPointsObservationRequest(request))throw new HotelFlowError('site-changed');
 const started=Date.now(),deadline=started+150000,controller=new AbortController(),abort=()=>controller.abort();
 signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();const watchdog=setTimeout(abort,150000);
 const result:MarriottPointsObservationResult={kind:'marriott-points-observation-v1',source:'marriott',profile:request.profile,query:{...request.query},outcome:'network-error',stage:'initialize',elapsedMs:0,cleanupComplete:false,cashQueryVerified:false,cashStatus:null,nativeActions:{selection:'not-attempted',submission:'not-attempted',transition:'not-attempted'},managedUrlVerified:false,readiness:null,failureContext:null,transitionEvidence:null,pointsQuery:null,pointsRendered:null,cashSettleEvidence:null,expiredDiagnostic:null};
 // How the website's points document was accepted (strict managed URL or the
 // diagnostic semantic query fields); later guards keep using the same rule.
 let acceptedKind:'verified'|'semantic'='verified';
 const pointsAccepted=(href:string,kind:'verified'|'semantic')=>kind==='verified'?matchesMarriottPointsObservationUrl(href,request.query):marriottSemanticPointsUrl(href,buildMarriottDirectResultsUrl(request.query)!,request.query);
 let owner:HotelTabs|undefined;
 const check=(end=deadline)=>{if(signal.aborted)throw new ObservationFailure('cancelled');if(controller.signal.aborted||Date.now()>=Math.min(end,deadline))throw new ObservationFailure('timeout');};
 const read=async<T>(operation:()=>Promise<T>,limit:number,end=deadline):Promise<T>=>{
  check(end);const operationEnd=Math.min(end,deadline,Date.now()+limit),budget=operationEnd-Date.now();if(budget<=0)throw new ObservationFailure('timeout');
  const value=await hotelBounded(operation(),budget,controller.signal);check(operationEnd);return value;
 };
 const pause=async(ms:number,end:number)=>{let timer:ReturnType<typeof setTimeout>|undefined;try{await read(()=>new Promise<void>(resolve=>{timer=setTimeout(resolve,Math.min(ms,Math.max(1,end-Date.now())));}),end-Date.now(),end);}finally{clearTimeout(timer);}};
 const cashHref=buildMarriottDirectResultsUrl(request.query)!;
 const cashMatch=(href:string)=>matchesMarriottRequestedUrl(href,request.query.destination,request.query)&&marriottPublicPriceUrlsEquivalent(cashHref,href);
 // Cash and the verified points document keep the cash presentation comparator; a
 // semantic points document is held to its exact settled href (the default exact
 // comparator) and the same document ID.
 const pinned=async(id:number,pin:HotelActivationPin,end=deadline,exact=false)=>{
  const current=await read(()=>owner!.marriottDestinationDocument(id,pin,'final-pin',undefined,exact?undefined:marriottPublicPriceUrlsEquivalent,end),6500,end);
  if(!current||current.documentId!==pin.documentId||exact&&current.href!==pin.href)throw new ObservationFailure('context-changed');
  return current;
 };
 const pointsPinned=(id:number,pin:HotelActivationPin,end:number)=>pinned(id,pin,end,acceptedKind==='semantic');
 // The first failed settle read of each phase, from data already read: the points
 // transition (`transitionEvidence`) or the initial cash settle
 // (`cashSettleEvidence`). Later failures cannot overwrite it, and evidence never
 // changes the outcome, a guard or a read.
 const evidence=(points:boolean,value:MarriottTransitionEvidence)=>{
  if(points){if(result.transitionEvidence===null)result.transitionEvidence=value;}
  else if(result.cashSettleEvidence===null)result.cashSettleEvidence=value;
 };
 const flowEvidence=(points:boolean,error:unknown)=>{
  // Timeouts and cancellation are already the outcome; they are not evidence.
  if(error instanceof ObservationFailure||signal.aborted||controller.signal.aborted||error instanceof HotelFlowError&&['timeout','cancelled'].includes(error.reason))return;
  const reason=error instanceof MarriottDestinationFlowError?error.diagnostic.reason:'unknown';
  evidence(points,{reason:'flow-error',url:null,flowReason:marriottTransitionFlowReasons.includes(reason as never)?reason as MarriottTransitionEvidence['flowReason']:'unknown'});
 };
 const settle=async(id:number,points:boolean,cash?:HotelActivationPin):Promise<HotelActivationPin>=>{
  const end=Math.min(deadline,Date.now()+8000);let lastCash=false;
  try{while(true){
   check(end);let candidate:HotelActivationPin|null=null,candidateKind:'verified'|'semantic'='verified';
   for(let sample=0;sample<2;sample++){
    let pin:HotelActivationPin|null;
    try{pin=await read(()=>owner!.marriottDestinationDocument(id,undefined,'initial-pin',undefined,undefined,end),end-Date.now(),end);}
    catch(error){flowEvidence(points,error);throw error;}
    if(!pin){lastCash=false;break;}
    if(!pin.documentId){evidence(points,{reason:'document-unidentified',url:null,flowReason:null});throw new ObservationFailure('context-changed');}
    if(points&&cashMatch(pin.href)){
     if(!cash||pin.documentId!==cash.documentId||!marriottPublicPriceUrlsEquivalent(cash.href,pin.href)){evidence(true,{reason:'cash-document-replaced',url:null,flowReason:null});throw new ObservationFailure('context-changed');}
     lastCash=true;break;
    }
    lastCash=false;
    const kind=points?(pointsAccepted(pin.href,'verified')?'verified':pointsAccepted(pin.href,'semantic')?'semantic':null):cashMatch(pin.href)?'verified':null;
    if(kind===null){
     evidence(points,{reason:'url-mismatch',url:classifyMarriottTransitionUrl(pin.href,cashHref),flowReason:null});
     throw new ObservationFailure('context-changed');
    }
    if(candidate?.href===pin.href&&candidate.documentId===pin.documentId&&candidateKind===kind){if(points)acceptedKind=kind;return pin;}
    candidate=pin;candidateKind=kind;
   }
   await pause(250,end);
  }}catch(error){
   check();
   if(points&&lastCash&&Date.now()>=end&&(error instanceof HotelFlowError&&error.reason==='timeout'||error instanceof ObservationFailure&&error.outcome==='timeout'))throw new ObservationFailure('transition-unverified');
   throw error;
  }
 };
 // Readiness with bounded passive reacquisition. Within the same window, sample cap
 // and reserve, a benign settle of the accepted points document (href rewrite,
 // document replacement or pending navigation) is re-pinned by the settle rule; no
 // navigation, injection retry or native action is repeated. Ready needs one coherent
 // observation: a stable pin, both hints on it, then the same exact pin. Without it
 // the run ends here; an old pin is never treated as ready.
 const hints=async(id:number,initial:HotelActivationPin,windowMs:number):Promise<HotelActivationPin>=>{
  check();if(deadline-Date.now()<=19000)throw new ObservationFailure('insufficient-reserve');
  const loopStart=Date.now(),end=Math.min(loopStart+windowMs,deadline-19000);
  const progress:MarriottPointsReadiness={state:'waiting',destinationHint:null,rateHint:null,elapsedMs:0,samples:0,reacquired:0,lastRestart:null,stop:null};
  result.readiness=progress;
  // Verified keeps the ordinary cash hints; semantic uses the read-only points hints
  // mode with exact continuity. Same window, samples, pause and reserves for both.
  const semantic=acceptedKind==='semantic';let pin=initial,coherent:HotelActivationPin|null=null;
  const passing=(error:unknown)=>error instanceof ObservationFailure||error instanceof HotelFlowError&&['timeout','cancelled'].includes(error.reason);
  const stop=(reason:NonNullable<MarriottPointsReadiness['stop']>,error:unknown):never=>{progress.stop=reason;throw error;};
  // The accepted rule of the transition; a cash URL means points mode was lost.
  const target=(href:string)=>{
   if(cashMatch(href))stop('cash-reverted',new ObservationFailure('context-changed'));
   if(!pointsAccepted(href,acceptedKind))stop('acceptor-rejected',new ObservationFailure('context-changed'));
  };
  // Credential-free tab read; any provider-flow failure (origin, account, script) is fatal.
  const current=async()=>{
   try{return await read(()=>owner!.marriottDestinationDocument(id,undefined,'initial-pin',undefined,undefined,end),6500,end);}
   catch(error){if(passing(error))throw error;return stop('flow-error',error);}
  };
  // The settle rule: two identical target reads separated by a pause.
  const settled=async():Promise<HotelActivationPin>=>{
   let candidate:HotelActivationPin|null=null;
   while(true){
    check(end);const next=await current();
    if(next){target(next.href);if(candidate?.href===next.href&&candidate.documentId===next.documentId)return next;}
    candidate=next;await pause(250,end);
   }
  };
  // One follow-up read decides whether a failed check was a settle. An injection
  // failure recovers only on another document; a page or pin signal only on a changed
  // href or document or a pending (absent) document, never on the unchanged pin.
  const recover=async(signal:'pin'|'page'|'injection',error:unknown)=>{
   const next=await current();
   const replaced=next!==null&&next.documentId!==pin.documentId,moved=next!==null&&next.href!==pin.href;
   if(signal==='injection'&&!replaced)stop('script-failure',error);
   if(signal!=='injection'&&next!==null&&!replaced&&!moved)stop('unconfirmed-change',error);
   if(next)target(next.href);
   if(progress.reacquired>=3)stop('restart-limit',new ObservationFailure('context-changed'));
   progress.reacquired++;progress.lastRestart=next===null?'document-absent':replaced?'document-replaced':'href-changed';
   pin=await settled();
  };
  type Signal={signal:'page'|'injection';error:unknown};
  const sample=async():Promise<{destinationHint:boolean;rateHint:boolean}|Signal>=>{
   const changed:Signal={signal:'page',error:new ObservationFailure('context-changed')};
   let rows:Awaited<ReturnType<HotelBrowserApi['scripting']['executeScript']>>;
   try{
    const where={tabId:id,documentIds:[pin.documentId]};
    rows=semantic?await read(()=>api.scripting.executeScript({target:where,injectImmediately:true,world:'ISOLATED',func:marriottPointsRenderedPage,args:[pin.href,request.query,'hints']}),2500,end):
     await read(()=>api.scripting.executeScript({target:where,injectImmediately:true,world:'ISOLATED',func:marriottPublicPricePage,args:[pin.href,request.query,request.query.destination,40,'hints',false]}),2500,end);
   }catch(error){if(passing(error)||error instanceof HotelFlowError)throw error;return {signal:'injection',error};}
   if(!Array.isArray(rows)||rows.length!==1)throw new ObservationFailure('invalid-response');
   const row=rows[0];if(row?.documentId!==pin.documentId)return changed;
   const sampled:unknown=row.result;
   if(semantic?!validMarriottPointsRenderedPageResult(sampled,'hints'):!validMarriottPriceHints(sampled))throw new ObservationFailure('invalid-response');
   const hint=sampled as {state:'context-changed'}|{state:string;destinationHint:boolean;rateHint:boolean};
   if(hint.state==='context-changed'||!('destinationHint' in hint))return changed;
   return {destinationHint:hint.destinationHint,rateHint:hint.rateHint};
  };
  // The exact pin after a sample: only these three pin-check reasons are settle signals.
  const unchanged=async():Promise<true|Error>=>{
   try{
    const now=await read(()=>owner!.marriottDestinationDocument(id,pin,'final-pin',undefined,semantic?undefined:marriottPublicPriceUrlsEquivalent,end),6500,end);
    return now!==null&&now.documentId===pin.documentId&&(!semantic||now.href===pin.href)&&pointsAccepted(now.href,acceptedKind)?true:new ObservationFailure('context-changed');
   }catch(error){
    if(error instanceof MarriottDestinationFlowError&&['url-changed','document-changed','document-not-ready'].includes(error.diagnostic.reason))return error;
    if(passing(error))throw error;return stop('flow-error',error);
   }
  };
  try{
   while(progress.samples<30){
    check();if(Date.now()>=end)break;
    const hint=await sample();
    if('signal' in hint){await recover(hint.signal,hint.error);continue;}
    const after=await unchanged();
    if(after!==true){await recover('pin',after);continue;}
    progress.samples++;progress.destinationHint=hint.destinationHint;progress.rateHint=hint.rateHint;coherent=pin;
    if(progress.destinationHint&&progress.rateHint){progress.state='ready';break;}
    if(progress.samples===30)break;
    await pause(1000,end);
   }
   if(progress.state!=='ready')progress.state='expired';
  }catch(error){
   check();if(progress.stop===null&&Date.now()>=end&&(error instanceof HotelFlowError&&error.reason==='timeout'||error instanceof ObservationFailure&&error.outcome==='timeout'))progress.state='expired';else throw error;
  }finally{progress.elapsedMs=Math.min(30000,Math.max(0,Math.round(Date.now()-loopStart)));}
  if(progress.state!=='ready'){
   // Only a coherent expiry whose last sample showed the destination and no rate
   // anchor, still on that sample's exact pin, may be diagnosed; the outcome stays
   // a readiness timeout either way.
   if(progress.stop===null&&progress.samples>0&&progress.destinationHint===true&&progress.rateHint===false)await expiredCapture(id,coherent===pin?pin:null);
   throw new ObservationFailure('timeout');
  }
  return pin;
 };
 const expiredCapture=async(id:number,candidate:HotelActivationPin|null)=>{
  const diagnostic:MarriottExpiredDiagnostic={status:'skipped-reserve',rendered:null,context:null};result.expiredDiagnostic=diagnostic;
  const end=(status:MarriottExpiredDiagnostic['status'])=>{diagnostic.status=status;diagnostic.rendered=null;diagnostic.context=null;};
  if(deadline-Date.now()<18000+2500)return;
  if(!candidate)return end('skipped-pin');
  const pin=candidate;
  // Exact pin (same document, exact href) still satisfying the full accepted target.
  const exact=async(until:number)=>{
   const now=await read(()=>owner!.marriottDestinationDocument(id,pin,'final-pin',undefined,undefined,until),2500,until);
   return now!==null&&now.documentId===pin.documentId&&now.href===pin.href&&pointsAccepted(now.href,acceptedKind);
  };
  const quiet=(error:unknown)=>{if(signal.aborted||error instanceof ObservationFailure&&error.outcome==='cancelled'||error instanceof HotelFlowError&&error.reason==='cancelled')throw error;
   return error instanceof ObservationFailure&&error.outcome==='timeout'||error instanceof HotelFlowError&&error.reason==='timeout'?'timeout':null;};
  const readEnd=Math.min(deadline-18000,Date.now()+2500);
  try{if(!await exact(readEnd))return end('skipped-pin');}catch(error){return end(quiet(error)??'skipped-pin');}
  let rendered:MarriottPointsRenderedEvidence;
  try{
   const rows=await read(()=>api.scripting.executeScript({target:{tabId:id,documentIds:[pin.documentId]},injectImmediately:true,world:'ISOLATED',func:marriottPointsRenderedPage,args:[pin.href,request.query,'evidence']}),2500,readEnd);
   if(!Array.isArray(rows)||rows.length!==1||rows[0]?.documentId!==pin.documentId)return end('pin-changed');
   const read0:unknown=rows[0]!.result;
   if(!validMarriottPointsRenderedPageResult(read0,'evidence'))return end('read-failed');
   if(read0.state==='context-changed')return end('pin-changed');
   if(!validMarriottPointsRenderedEvidence(read0.evidence))return end('read-failed');
   rendered=read0.evidence;
  }catch(error){return end(quiet(error)??'read-failed');}
  // The existing public context with its own 18s reserve and exact before/after pins.
  if(deadline-Date.now()<18000)return end('skipped-reserve');
  const captureEnd=Math.min(deadline,Date.now()+18000);
  let context:MarriottDestinationFailureContext;
  try{context=await read(()=>owner!.marriottFailureContext(id,pin,captureEnd),18000,captureEnd);}catch(error){return end(quiet(error)??'read-failed');}
  if(!validMarriottDestinationFailureContext(context))return end('read-failed');
  if(context.status!=='captured')return end(context.status==='pin-changed'?'pin-changed':context.status==='timeout'?'timeout':'read-failed');
  diagnostic.status='captured';diagnostic.rendered=rendered;diagnostic.context=context;
 };
 try{
  owner=new HotelTabs(marriottPointsObservationApi(api,request.query),controller.signal,'marriott');await read(()=>owner!.initialize(),6000);
  result.stage='navigation';const id=await read(()=>owner!.openMarriottResults(request.query),8000);
  result.stage='cash-settle';const cash=await settle(id,false);
  result.stage='cash-gate';const cashEnd=Math.min(deadline,Date.now()+55000);
  const {page}=await read(()=>owner!.marriottPublicPrices(id,cash,request.query.destination,request.query,40,cashEnd),55000,cashEnd);
  if(!validMarriottPublicPricePage(page))throw new ObservationFailure('invalid-response');
  result.cashStatus=page.status;
  // The gate proves the requested query, not cash availability: `pricing-unavailable`
  // (zero priced properties) carries the same URL, destination, date and guest proof
  // as `ready`. Every other status, or a missing proof, stops before native actions.
  if(!['ready','pricing-unavailable'].includes(page.status)||page.destinationProof!=='verified'||!page.ratesParsed)throw new ObservationFailure('cash-query-unverified');
  result.cashQueryVerified=true;
  const transition=async()=>{
   result.stage='transition';result.nativeActions.transition='unverified';const next=await settle(id,true,cash);
   const pointsQuery=marriottPointsQueryEvidence(next.href,cashHref,request.query);
   if(!validMarriottPointsQueryEvidence(pointsQuery))throw new ObservationFailure('invalid-response');
   result.nativeActions.transition=acceptedKind;result.managedUrlVerified=acceptedKind==='verified';result.pointsQuery=pointsQuery;return next;
  };
  // One read-only rendered-evidence injection on the accepted points document,
  // guarded by the same pin before and after; skipped if the capture reserve
  // plus one injection does not remain. It never produces an accepted quote.
  const rendered=async(pin:HotelActivationPin)=>{
   check();if(deadline-Date.now()<18000+2500)return;
   const end=Math.min(deadline-18000,Date.now()+2500);
   await pointsPinned(id,pin,end);
   const rows=await read(()=>api.scripting.executeScript({target:{tabId:id,documentIds:[pin.documentId]},injectImmediately:true,world:'ISOLATED',func:marriottPointsRenderedPage,args:[pin.href,request.query,'evidence']}),2500,end);
   if(!Array.isArray(rows)||rows.length!==1||rows[0]?.documentId!==pin.documentId||!validMarriottPointsRenderedPageResult(rows[0]?.result,'evidence'))throw new ObservationFailure('invalid-response');
   const read0=rows[0]!.result as MarriottPointsRenderedRead;if(read0.state==='context-changed')throw new ObservationFailure('context-changed');
   if(!validMarriottPointsRenderedEvidence(read0.evidence))throw new ObservationFailure('invalid-response');
   const current=await pointsPinned(id,pin,end);if(!pointsAccepted(current.href,acceptedKind))throw new ObservationFailure('context-changed');
   result.pointsRendered=read0.evidence;
  };
  const native=async(mode:'select-points'|'confirm-points'|'submit')=>{
   const end=Math.min(deadline,Date.now()+2500);let reads:Awaited<ReturnType<HotelBrowserApi['scripting']['executeScript']>>;
   try{reads=await read(()=>api.scripting.executeScript({target:{tabId:id,documentIds:[cash.documentId]},injectImmediately:true,world:'ISOLATED',func:marriottNativePointsPage,args:[cash.href,end,mode]}),2500,end);}
   catch{check();return null;} // A dispatched action may have happened; never repeat it.
   if(!Array.isArray(reads)||reads.length!==1||reads[0]?.documentId!==cash.documentId||!validMarriottNativePointsPageResult(reads[0]?.result,mode))throw new ObservationFailure('invalid-response');
   return reads[0]!.result!;
  };
  const stillCash=async()=>{try{const current=await pinned(id,cash);return cashMatch(current.href);}catch{check();return false;}};
  let points:HotelActivationPin|undefined;
  result.stage='selection';await pinned(id,cash);check();result.nativeActions.selection='attempted';
  const selected=await native('select-points');
  if(selected?.outcome==='controls-unverified')throw new ObservationFailure('controls-unverified');
  if(!selected||selected.outcome!=='issued'||!await stillCash())points=await transition();
  else{
   result.stage='confirmation';const confirmed=await native('confirm-points');
   if(!confirmed||confirmed.outcome==='context-changed'||confirmed.outcome==='timeout'||!await stillCash())points=await transition();
   else if(confirmed.outcome!=='confirmed')throw new ObservationFailure(confirmed.outcome==='controls-unverified'?'controls-unverified':'actuation-unverified');
   else{
    result.nativeActions.selection='confirmed';result.stage='submission';
    if(!await stillCash())points=await transition();
    else{
     check();result.nativeActions.submission='attempted';const submitted=await native('submit');
     if(submitted?.outcome==='controls-unverified')throw new ObservationFailure('controls-unverified');
     points=await transition();
    }
   }
  }
  result.stage='readiness';const ready=await hints(id,points,15000);
  // Query evidence describes the document whose evidence is read: recomputed only
  // for a reacquired, coherently ready pin.
  if(result.readiness!.reacquired>0){const pointsQuery=marriottPointsQueryEvidence(ready.href,cashHref,request.query);if(!validMarriottPointsQueryEvidence(pointsQuery))throw new ObservationFailure('invalid-response');result.pointsQuery=pointsQuery;}
  points=ready;
  result.stage='evidence';await rendered(points);
  result.stage='capture';check();if(deadline-Date.now()<18000)throw new ObservationFailure('insufficient-reserve');
  const captureEnd=Math.min(deadline,Date.now()+18000);
  const context=await read(()=>owner!.marriottFailureContext(id,points,captureEnd),18000,captureEnd);
  if(!validMarriottDestinationFailureContext(context))throw new ObservationFailure('invalid-response');
  result.failureContext=context;
  result.outcome=context.status==='captured'?(acceptedKind==='verified'?'observed':'observed-semantic'):context.status==='pin-changed'?'context-changed':context.status==='timeout'?'timeout':'context-unavailable';
 }catch(error){
  result.outcome=signal.aborted?'cancelled':Date.now()>=deadline?'timeout':error instanceof ObservationFailure?error.outcome:error instanceof HotelFlowError?(error.reason==='site-changed'?'context-changed':['permission-required','browser-required','cancelled','timeout'].includes(error.reason)?error.reason as MarriottPointsObservationOutcome:'network-error'):'network-error';
 }finally{
  clearTimeout(watchdog);signal.removeEventListener('abort',abort);controller.abort();result.cleanupComplete=owner?await owner.close(10000):true;
 }
 if(!result.cleanupComplete){result.outcome='cleanup-failed';result.stage='cleanup';result.failureContext=null;result.managedUrlVerified=false;result.transitionEvidence=null;result.cashSettleEvidence=null;result.expiredDiagnostic=null;}
 else if(signal.aborted||result.outcome==='cancelled'){result.outcome='cancelled';result.stage='cleanup';result.failureContext=null;result.managedUrlVerified=false;result.transitionEvidence=null;result.cashSettleEvidence=null;result.expiredDiagnostic=null;}
 else if(result.outcome==='observed'||result.outcome==='observed-semantic')result.stage='complete';
 // Evidence describes only a failure of its own phase that ended in a matching
 // outcome (for example not a simultaneous global timeout); otherwise it is dropped.
 const matching=(kept:MarriottTransitionEvidence)=>(kept.reason==='flow-error'?['context-changed','network-error','permission-required','browser-required']:['context-changed']).includes(result.outcome);
 const kept=result.transitionEvidence;
 if(kept&&(result.stage!=='transition'||result.nativeActions.transition!=='unverified'||!matching(kept)))result.transitionEvidence=null;
 const cashKept=result.cashSettleEvidence;
 if(cashKept&&(result.stage!=='cash-settle'||result.cashStatus!==null||!matching(cashKept)))result.cashSettleEvidence=null;
 result.elapsedMs=Math.min(160000,Math.max(0,Math.round(Date.now()-started)));
 // Prioritize the query and rate-label evidence over generic page context.
 // Only trim rendered candidates if the remaining result still exceeds the cap.
 const size=()=>new TextEncoder().encode(JSON.stringify(result)).byteLength;
 if(size()>26*1024&&result.failureContext?.status==='captured'){
  result.failureContext={status:'omitted-size',page:null};
  result.outcome='context-unavailable';result.stage='capture';
 }
 const trim=(rendered:MarriottPointsRenderedEvidence|null|undefined)=>{
  while(rendered&&rendered.unanchored.labels.length>0&&size()>26*1024){rendered.unanchored.labels.pop();rendered.unanchored.truncated=true;}
  while(rendered&&rendered.candidates.length>0&&size()>26*1024){rendered.candidates.pop();rendered.truncated=true;}
 };
 trim(result.pointsRendered);
 // The expired diagnostic explains only its own readiness timeout. The context is
 // dropped first; rendered labels are trimmed only if still over the cap.
 const expired=result.expiredDiagnostic;
 if(expired&&(result.outcome!=='timeout'||result.stage!=='readiness'||result.readiness?.state!=='expired'))result.expiredDiagnostic=null;
 else if(expired?.status==='captured'&&size()>26*1024){expired.status='omitted-size';expired.context=null;}
 trim(result.expiredDiagnostic?.rendered);
 return result;
}
