import {HotelTabs,HotelFlowError,hotelPause,type HotelBrowserApi} from './tabs.js';
import {settleMarriottDirectResult,settleMarriottResult} from './marriott-result-settling.js';
import {matchesMarriottRequestedUrl} from './marriott-public-query.js';
import {emptyMarriottPublicPrices,validMarriottPublicPriceRequest,marriottPublicPricesMatch,type MarriottPublicPriceRequest,type MarriottPublicPriceResult,type MarriottPublicPriceDiagnostic} from './marriott-public-price-protocol.js';
function publicFailure(status:string):MarriottPublicPriceResult['status'] {
 switch(status){case 'access-denied':case 'challenge':case 'rate-limited':case 'site-changed':case 'browser-required':case 'permission-required':case 'cancelled':case 'timeout':case 'network-error':case 'cleanup-failed':return status;default:return 'site-changed';}
}
class PublicFailure extends Error {constructor(readonly status:MarriottPublicPriceResult['status']){super(status);}}
export async function performMarriottPublicPriceSearch(request:MarriottPublicPriceRequest,api:HotelBrowserApi,signal:AbortSignal):Promise<{result:MarriottPublicPriceResult;cleanupComplete:boolean}>{
 if(!validMarriottPublicPriceRequest(request))throw new HotelFlowError('site-changed');
 const controller=new AbortController(),abort=()=>controller.abort();signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();
 const started=Date.now();let stage:MarriottPublicPriceDiagnostic['stage']='initialize',stageStarted=started;
 const enter=(next:typeof stage)=>{stage=next;stageStarted=Date.now();};
 const diagnostic=():MarriottPublicPriceDiagnostic=>{const now=Date.now(),elapsedMs=Math.min(120000,Math.max(0,now-started));return {stage,elapsedMs,stageElapsedMs:Math.min(elapsedMs,Math.max(0,now-stageStarted))};};
 const deadline=started+60000,timer=setTimeout(abort,60000),tabs=new HotelTabs(api,controller.signal,'marriott');let result=emptyMarriottPublicPrices(request,'site-changed');
 try{
  await tabs.initialize();
  if(request.action==='search-public-prices-direct-v1'){
   enter('direct-navigation');const id=await tabs.openMarriottResults(request.query);
   enter('direct-settle');const queryPin=await settleMarriottDirectResult(tabs,id,request.query,deadline,controller.signal);
   enter('price-read');const page=await tabs.marriottPublicPrices(id,queryPin,request.query.destination,request.query,request.scanLimit,deadline);
   result={...emptyMarriottPublicPrices(request,page.status),page};
  }else{
  enter('open-home');const id=await tabs.open('home');enter('initial-document');let original:Awaited<ReturnType<HotelTabs['marriottDestinationDocument']>>=null;
  while(!original&&Date.now()<deadline){original=await tabs.marriottDestinationDocument(id);if(!original)await hotelPause(250,controller.signal);}
  if(!original||Date.now()>=deadline)throw new HotelFlowError('timeout');
  enter('select-execution');const selected=await tabs.marriottPublicSelect(id,original,request.query.destination,deadline);
  if(selected.outcome!=='selection-verified'||!selected.optionLabel){
   result=emptyMarriottPublicPrices(request,selected.outcome==='selection-unverified'?(['no-option','ambiguous'].includes(selected.selectionReason??'')&&selected.choices.length>0?'destination-ambiguous':'selection-unverified'):selected.outcome==='submission-acknowledged'?'site-changed':publicFailure(selected.outcome));
   if(result.status==='destination-ambiguous')result.choices=selected.choices;
  }else{
   const label=selected.optionLabel;
   enter('pre-submit-pin');await tabs.marriottDestinationDocument(id,original,'final-pin');if(Date.now()>=deadline)throw new HotelFlowError('timeout');
   enter('submit-execution');const ack=await tabs.marriottNativePage(id,original,request.query.destination,label,deadline,'submit');
   if(ack&&ack.outcome!=='submission-acknowledged')throw new PublicFailure(publicFailure(ack.outcome));
   enter('default-settle');const defaultResult=await settleMarriottResult(tabs,id,original,deadline,controller.signal);
   if(defaultResult.navigation!=='observed')throw new HotelFlowError('site-changed');
   let queryPin=defaultResult.pin;
   if(!matchesMarriottRequestedUrl(queryPin.href,label,request.query)){
    enter('requested-navigation');await tabs.marriottRequestedNavigation(id,queryPin,label,request.query,deadline);
    enter('requested-settle');const final=await settleMarriottResult(tabs,id,queryPin,deadline,controller.signal);
    if(final.navigation!=='observed'||!matchesMarriottRequestedUrl(final.pin.href,label,request.query))throw new HotelFlowError('site-changed');
    queryPin=final.pin;
   }
   enter('price-read');const page=await tabs.marriottPublicPrices(id,queryPin,label,request.query,request.scanLimit,deadline);
   result={...emptyMarriottPublicPrices(request,page.status),resolvedDestination:label,page};
  }
  }
  if(result.status!=='ready')result.diagnostic=diagnostic();
  if(!marriottPublicPricesMatch(result,request)){enter('result-validation');result={...emptyMarriottPublicPrices(request,'site-changed'),diagnostic:diagnostic()};}
 }catch(error){result=emptyMarriottPublicPrices(request,Date.now()>=deadline?'timeout':error instanceof PublicFailure?error.status:error instanceof HotelFlowError?publicFailure(error.reason):'network-error');result.diagnostic=diagnostic();}
 finally{clearTimeout(timer);signal.removeEventListener('abort',abort);}
 enter('cleanup');const cleanupComplete=await tabs.close();return {result:cleanupComplete?result:{...emptyMarriottPublicPrices(request,'cleanup-failed'),diagnostic:diagnostic()},cleanupComplete};
}
