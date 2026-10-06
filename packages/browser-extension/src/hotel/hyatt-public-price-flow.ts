import {HotelTabs,HotelFlowError,hotelBounded,hotelEntryDocument,hotelPause,type HotelBrowserApi} from './tabs.js';
import {hyattNativeResultDocument} from './hyatt-native-result-document.js';
import {publicHyattUrl,publicHyattResultUrl} from './hyatt-native-search-url.js';
import {hyattPublicResultsUrl,hyattPublicQueryUrl} from './hyatt-public-query.js';
import {hyattPublicCurrencyPage} from './hyatt-public-currency-page.js';
import {hyattPublicGuestsPage} from './hyatt-public-guests-page.js';
import {hyattPublicPricePage} from './hyatt-public-price-page.js';
import {emptyHyattPublicPrices,validHyattCurrencyOperation,validHyattGuestOperation,validHyattPublicPriceRequest,validHyattPublicPricePage,validHyattPublicPriceReadiness,hyattPublicPricesMatch,type HyattPublicPriceRequest,type HyattPublicPriceResult,type HyattPublicPriceDiagnostic,type HyattPublicPricePage,type HyattPublicReadDiagnostic} from './hyatt-public-price-protocol.js';
import type {HyattSettlingState} from './hyatt-native-search-protocol.js';
import {performHyattInitialPriceSearch} from './hyatt-initial-price-flow.js';
export async function performHyattPublicPriceSearch(request:HyattPublicPriceRequest,api:HotelBrowserApi,signal:AbortSignal):Promise<{result:HyattPublicPriceResult;cleanupComplete:boolean}> {
 if(!validHyattPublicPriceRequest(request))throw new HotelFlowError('site-changed');
 return request.tabId===undefined?performHyattInitialPriceSearch(request,api,signal):performHyattDomPriceSearch(request,api,signal);
}
export async function performHyattDomPriceSearch(request:HyattPublicPriceRequest,api:HotelBrowserApi,signal:AbortSignal):Promise<{result:HyattPublicPriceResult;cleanupComplete:boolean}> {
 if(!validHyattPublicPriceRequest(request)||request.query.payment==='points'||(request.query.rooms??1)!==1)throw new HotelFlowError('site-changed');
 const started=Date.now(),deadline=started+60000,controller=new AbortController(),abort=()=>controller.abort();signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();
 const timer=setTimeout(abort,60000);let owner:HotelTabs|undefined,result=emptyHyattPublicPrices(request,'site-changed'),stage:HyattPublicPriceDiagnostic['stage']='initialize',reason:HyattPublicPriceDiagnostic['reason']='read-failed',stageStarted=started,readDeadline=deadline,settlingState:HyattSettlingState|null=null;
 const operations:HyattPublicPriceResult['operations']={currency:null,guests:null};let bindingEvidence:HyattPublicPriceResult['bindingEvidence']=null;
 type ReadObservation=Omit<HyattPublicReadDiagnostic,'elapsedMs'>&{started:number};let currentRead:ReadObservation|null=null;
 const settling=()=>stage==='result-settle'||stage==='currency-settle';
 const enter=(next:typeof stage)=>{currentRead=null;stage=next;stageStarted=Date.now();};
 const diagnostic=():HyattPublicPriceDiagnostic=>{const now=Date.now(),elapsedMs=Math.min(60000,Math.max(0,now-started));return {stage,reason,elapsedMs,stageElapsedMs:Math.min(elapsedMs,Math.max(0,now-stageStarted)),settlingState:settling()?settlingState:null,read:currentRead?{operation:currentRead.operation,settlement:currentRead.settlement,elapsedMs:Math.min(60000,Math.max(0,now-currentRead.started)),budgetMs:currentRead.budgetMs}:null};};
 const check=()=>{if(Date.now()>=readDeadline||Date.now()>=deadline)throw new HotelFlowError('timeout');if(controller.signal.aborted)throw new HotelFlowError(signal.aborted?'cancelled':'timeout');};
 const read=async<T>(name:HyattPublicReadDiagnostic['operation'],operation:()=>Promise<T>,ms:number,observeTimeout=true):Promise<T>=>{
  currentRead=null;check();const readStarted=Date.now(),budgetMs=Math.max(1,Math.min(ms,readDeadline-readStarted));
  const observation:ReadObservation={operation:name,settlement:'pending',started:readStarted,budgetMs};currentRead=observation;let value:T;
  try{
   let pending:Promise<T>;try{pending=operation();}catch(error){observation.settlement='rejected';throw error;}
   void pending.then(()=>{observation.settlement='resolved';},()=>{observation.settlement='rejected';});
   value=await hotelBounded(pending,budgetMs,controller.signal);
  }catch(error){if(observeTimeout&&settling()&&error instanceof HotelFlowError&&error.reason==='timeout')settlingState='read-timeout';throw error;}
  check();return value;
 };
 type Pin={href:string;documentId:string};let id=request.tabId,entryHref:string|undefined;
 const entryTab=async()=>{reason='entry-changed';const tab=await read('entry-tab',()=>api.tabs.get(id!),2000);if(!tab||tab.id!==id||tab.pendingUrl||tab.status==='loading'||!publicHyattUrl(tab.url)||!['/','/loyalty/en-US'].includes(new URL(tab.url!).pathname))throw new HotelFlowError('site-changed');return tab.url!;};
 const entryPin=async(original?:Pin):Promise<Pin>=>{const href=await entryTab();if(original&&href!==original.href)throw new HotelFlowError('site-changed');
  const pins=await read('entry-document',()=>api.scripting.executeScript({target:{tabId:id!,...(original?{documentIds:[original.documentId]}:{})},world:'ISOLATED',injectImmediately:true,func:hotelEntryDocument,args:['hyatt']}),2500);
  const pin=pins.length===1?pins[0]:undefined;if(!pin?.documentId||pin.result!=='ready'||original&&pin.documentId!==original.documentId||await entryTab()!==href)throw new HotelFlowError('site-changed');return {href,documentId:pin.documentId};};
 const resultTab=async()=>{reason='document-changed';let tab;try{tab=await read('result-tab',()=>api.tabs.get(id!),2000);}catch(error){if(settling()&&!(error instanceof HotelFlowError&&['timeout','cancelled'].includes(error.reason)))settlingState='tab-unavailable';throw error;}
  if(!tab||tab.id!==id||typeof tab.url!=='string'){if(settling())settlingState='tab-unavailable';return null;}
  if(tab.pendingUrl||stage==='result-settle'&&(tab.url==='about:blank'||entryHref!==undefined&&tab.url===entryHref)){if(settling())settlingState='pending-navigation';return null;}
  reason='public-url';if(!publicHyattResultUrl(tab.url,request.query.destination)||!hyattPublicQueryUrl(tab.url,request.query))throw new HotelFlowError('site-changed');return tab.url;
 };
 const resultPin=async(href:string,original?:Pin):Promise<Pin|null>=>{reason='document-changed';const pins=await read('result-document',()=>api.scripting.executeScript({target:{tabId:id!,...(original?{documentIds:[original.documentId]}:{})},world:'ISOLATED',injectImmediately:true,func:hyattNativeResultDocument,args:[href]}),2500);
  const pin=pins.length===1?pins[0]:undefined;if(!pin?.documentId||!['ready','loading','untrusted'].includes(String(pin.result))||original&&pin.documentId!==original.documentId)throw new HotelFlowError('site-changed');
  const after=await resultTab();if(!after){if(original)throw new HotelFlowError('site-changed');return null;}
  if(after!==href||pin.result==='untrusted'){if(original)throw new HotelFlowError('site-changed');if(settling())settlingState='awaiting-stability';return null;}
  if(pin.result==='loading'){if(settling())settlingState='document-loading';return null;}return {href,documentId:pin.documentId};
 };
 const guard=async(pin:Pin)=>{if(await resultTab()!==pin.href||!await resultPin(pin.href,pin))throw new HotelFlowError('site-changed');};
 try{
  reason='permission-absent';if(!await read('permissions',()=>api.permissions.contains({permissions:['scripting'],origins:['https://www.hyatt.com/*']}),2000))throw new HotelFlowError('permission-required');
  const fixed=hyattPublicResultsUrl(request.query);if(!fixed)throw new HotelFlowError('site-changed');
  if(id===undefined){reason='read-failed';owner=new HotelTabs(api,controller.signal,'hyatt');await read('initialize',()=>owner!.initialize(),6000);enter('navigation');id=await read('navigation',()=>owner!.openHyattResults(request.query),8000);}
  else{enter('entry-pin');const original=await entryPin();entryHref=original.href;await entryPin(original);enter('navigation');reason='read-failed';await read('navigation',()=>api.tabs.update(id!,{url:fixed}),5000);}
  const settle=async(next:'result-settle'|'currency-settle'):Promise<Pin>=>{
   enter(next);settlingState=null;const end=Math.min(deadline,Date.now()+12000);readDeadline=end;let previous:Pin|null=null;
   while(Date.now()<end){const href=await resultTab(),pin=href?await resultPin(href):null;if(Date.now()>=end)break;if(pin&&previous&&pin.href===previous.href&&pin.documentId===previous.documentId){readDeadline=deadline;return pin;}if(pin)settlingState='awaiting-stability';previous=pin;await read('pause',()=>hotelPause(Math.min(250,Math.max(1,end-Date.now())),controller.signal),1000,false);}
   reason='deadline';throw new HotelFlowError('timeout');
  };
  const collect=async(pin:Pin):Promise<HyattPublicPricePage>=>{await guard(pin);reason='page-invalid';const pages=await read('price-page',()=>api.scripting.executeScript({target:{tabId:id!,documentIds:[pin.documentId]},world:'ISOLATED',injectImmediately:true,func:hyattPublicPricePage,args:[pin.href,request.query,request.scanLimit]}),4000);const page=pages.length===1?pages[0]:undefined;if(page?.documentId!==pin.documentId||!validHyattPublicPricePage(page.result,request.query))throw new HotelFlowError('site-changed');await guard(pin);return {...page.result,properties:[],occupancyCounters:null,proof:{...page.result.proof,occupancy:page.result.proof.occupancy==='verified'?'missing' as const:page.result.proof.occupancy},status:page.result.status==='ready'?'query-unverified' as const:page.result.status};};
  let pin=await settle('result-settle');
  stages:{
   enter('binding-read');const first=await collect(pin);bindingEvidence={cardProofs:first.cardProofs,structure:first.structure,cardEvidence:first.cardEvidence,candidateCount:first.candidateCount,propertyCount:first.propertyCount};
   const finish=(page:typeof first)=>{bindingEvidence=null;result={...emptyHyattPublicPrices(request,page.status),page,operations,bindingEvidence,diagnostic:page.status==='ready'?null:diagnostic()};};
   if(['access-denied','challenge','rate-limited','site-changed'].includes(first.status)){reason='refusal';finish(first);break stages;}
   enter('currency');await guard(pin);reason='page-invalid';const currencies=await read('currency-page',()=>api.scripting.executeScript({target:{tabId:id!,documentIds:[pin.documentId]},world:'ISOLATED',injectImmediately:true,func:hyattPublicCurrencyPage,args:[pin.href,Math.min(deadline,Date.now()+4000)]}),4000);const currency=currencies.length===1?currencies[0]:undefined;
   if(currency?.documentId!==pin.documentId||!validHyattCurrencyOperation(currency.result))throw new HotelFlowError('site-changed');operations.currency=currency.result;
   if(currency.result.outcome!=='already-usd'&&currency.result.outcome!=='selected'){reason='query-proof';result={...emptyHyattPublicPrices(request,currency.result.outcome==='unverified'?'query-unverified':currency.result.outcome),operations,bindingEvidence,diagnostic:diagnostic()};break stages;}
   if(currency.result.outcome==='selected')pin=await settle('currency-settle');else await guard(pin);
   const emptyCards=first.priceBindings.length===0&&first.candidateCount===0&&first.unavailableCount===0&&first.failures.length===0&&['destination','dates','cashMode'].every(key=>first.proof[key as 'destination'|'dates'|'cashMode']==='verified');
   if(emptyCards){
    enter('price-ready');const cutoff=Math.min(stageStarted+12000,deadline-20000),pauseEnd=cutoff+2000;
    try{
     for(let count=0;count<12&&Date.now()<cutoff;count++){
      readDeadline=pauseEnd;const pauseMs=Math.min(1000,cutoff-Date.now());if(pauseMs<=0)break;
      reason='deadline';await read('pause',()=>hotelPause(pauseMs,controller.signal),pauseEnd-Date.now(),false);
      if(Date.now()>=cutoff)break;
      readDeadline=cutoff;reason='page-invalid';let dispatched=false,pages;
      try{pages=await read('price-readiness',()=>{if(Date.now()>=cutoff)throw new HotelFlowError('timeout');dispatched=true;return api.scripting.executeScript({target:{tabId:id!,documentIds:[pin.documentId]},world:'ISOLATED',injectImmediately:true,func:hyattPublicPricePage,args:[pin.href,request.query,request.scanLimit,'readiness']});},2500);}
      catch(error){if(!dispatched&&error instanceof HotelFlowError&&error.reason==='timeout'&&Date.now()>=cutoff){readDeadline=pauseEnd;check();break;}throw error;}
      const hint=pages.length===1?pages[0]:undefined;
      if(hint?.documentId!==pin.documentId||!validHyattPublicPriceReadiness(hint.result))throw new HotelFlowError('site-changed');
      if(hint.result.state==='context-changed')throw new HotelFlowError('site-changed');
      if(hint.result.pricedMapLabel&&hint.result.ratesLink)break;
     }
    }finally{readDeadline=deadline;}
   }
   enter('price-read');const page=await collect(pin);bindingEvidence={cardProofs:page.cardProofs,structure:page.structure,cardEvidence:page.cardEvidence,candidateCount:page.candidateCount,propertyCount:page.propertyCount};
   if(['access-denied','challenge','rate-limited','site-changed'].includes(page.status)){reason='refusal';finish(page);break stages;}
   enter('guests');await guard(pin);reason='page-invalid';const disclosures=await read('guest-page',()=>api.scripting.executeScript({target:{tabId:id!,documentIds:[pin.documentId]},world:'ISOLATED',injectImmediately:true,func:hyattPublicGuestsPage,args:[pin.href,request.query.adults,Math.min(deadline,Date.now()+12000)]}),12000);const guest=disclosures.length===1?disclosures[0]:undefined;
   if(guest?.documentId&&guest.documentId!==pin.documentId)bindingEvidence=null;
   if(guest?.documentId!==pin.documentId||!validHyattGuestOperation(guest.result))throw new HotelFlowError('site-changed');operations.guests=guest.result;
   if(guest.result.outcome==='site-changed'&&guest.result.reason==='document')bindingEvidence=null;
   try{await guard(pin);}catch(error){if(error instanceof HotelFlowError&&error.reason==='site-changed'){reason='document-changed';bindingEvidence=null;operations.guests={...guest.result,outcome:'site-changed',reason:'document',rooms:null,adults:null,children:null,rows:[]};}throw error;}
   if(!['verified','unverified'].includes(guest.result.outcome)){reason=guest.result.outcome==='timeout'?'deadline':guest.result.outcome==='site-changed'?(guest.result.reason==='document'?'document-changed':'page-invalid'):'refusal';result={...emptyHyattPublicPrices(request,guest.result.outcome as HyattPublicPriceResult['status']),operations,bindingEvidence,diagnostic:diagnostic()};break stages;}
   if(guest.result.outcome==='verified'&&guest.result.adults===request.query.adults&&page.structure.occupancy.header==='verified'&&['missing','zero'].includes(page.structure.occupancy.kids)){page.occupancyCounters={rooms:1,adults:request.query.adults,children:0};page.proof.occupancy='verified';}
   const proved=Object.values(page.proof).every(proof=>proof==='verified')&&guest.result.outcome==='verified'&&guest.result.adults===request.query.adults;
   if(proved){page.properties=page.priceBindings.map(binding=>({...binding,currency:'USD' as const}));page.status=page.properties.length?'ready':'pricing-unavailable';}else page.status='query-unverified';
   reason=page.status==='query-unverified'?'query-proof':page.status==='pricing-unavailable'?'price-proof':'refusal';finish(page);
  }
  if(!hyattPublicPricesMatch(result,request)){enter('result-validation');reason='page-invalid';throw new HotelFlowError('site-changed');}

 }catch(error){const status=signal.aborted?'cancelled':Date.now()>=deadline?'timeout':error instanceof HotelFlowError?error.reason:'network-error';reason=signal.aborted?'aborted':status==='timeout'?'deadline':error instanceof HotelFlowError?reason:'read-failed';result={...emptyHyattPublicPrices(request,['permission-required','cancelled','timeout','network-error','browser-required'].includes(status)?status as HyattPublicPriceResult['status']:'site-changed'),diagnostic:diagnostic(),operations,bindingEvidence};}
 finally{clearTimeout(timer);signal.removeEventListener('abort',abort);controller.abort();}
 const cleanupComplete=owner?await owner.close():true;
 if(!cleanupComplete){enter('cleanup');reason='cleanup';result={...emptyHyattPublicPrices(request,'cleanup-failed'),diagnostic:diagnostic(),operations,bindingEvidence:null};}
 return {result,cleanupComplete};
}
