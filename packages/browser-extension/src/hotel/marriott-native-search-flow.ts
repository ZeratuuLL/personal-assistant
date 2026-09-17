import {settleMarriottResult} from './marriott-result-settling.js';
import {discoveryBytes} from './discovery-protocol.js';
import {HotelTabs,HotelFlowError,MarriottDestinationFlowError,hotelPause,type HotelBrowserApi} from './tabs.js';
import {emptyMarriottNativeSearch,marriottNativeFailureContextEligible,marriottNativeSearchLimit,validMarriottNativeSearchRequest,validMarriottNativeSearchResult,type MarriottNativeSearchRequest,type MarriottNativeSearchResult,type MarriottNativeSearchPhase} from './marriott-native-search-protocol.js';
import {projectMarriottUrl} from './marriott-native-search-url.js';
export async function performMarriottNativeSearch(request:MarriottNativeSearchRequest,api:HotelBrowserApi,signal:AbortSignal):Promise<{result:MarriottNativeSearchResult;cleanupComplete:boolean}> {
 if(!validMarriottNativeSearchRequest(request))throw new HotelFlowError('site-changed');
 const controller=new AbortController(),abort=()=>controller.abort();let timedOut=false;
 signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();
 const deadline=Date.now()+60000,timer=setTimeout(()=>{timedOut=true;controller.abort();},60000),tabs=new HotelTabs(api,controller.signal,'marriott',false,request.tabId);
 let phase:MarriottNativeSearchPhase='initialization',result=emptyMarriottNativeSearch(request,'site-changed'),preservePrimary=false,contextRead=false;
 const captureContext=(id:number,pin:{documentId:string;href:string})=>{
  if(contextRead)throw new HotelFlowError('site-changed');contextRead=true;
  return tabs.marriottFailureContext(id,pin,deadline);
 };
 const fail=(outcome:MarriottNativeSearchResult['outcome'],diagnostic:MarriottNativeSearchResult['diagnostic']=null)=>({...emptyMarriottNativeSearch(request,outcome,phase,diagnostic),selectionVerified:result.selectionVerified,submission:result.submission,navigation:result.navigation});
 try{
  await tabs.initialize();phase='entry-navigation';const id=request.tabId??await tabs.open('home');phase='document-pinning';
  let original:Awaited<ReturnType<HotelTabs['marriottDestinationDocument']>>=null;
  while(!original&&Date.now()<deadline){original=await tabs.marriottDestinationDocument(id);if(!original)await hotelPause(250,controller.signal);}
  if(!original)throw new HotelFlowError('timeout');
  if(request.tabId!==undefined&&!['/','/default.mi'].includes(new URL(original.href).pathname))throw new MarriottDestinationFlowError({stage:'initial-pin',reason:'url-changed'});
  if(Date.now()>=deadline)throw new HotelFlowError('timeout');
  phase='selection';const selection=await tabs.marriottNativePage(id,original,request.destination,request.optionLabel,deadline,'select');
  if(selection?.outcome!=='selection-verified'){
   result=selection?.outcome==='selection-unverified'?{...emptyMarriottNativeSearch(request,'selection-unverified','completed'),selectionReason:selection.selectionReason,selectionEvidence:selection.selectionEvidence}:fail(selection?.outcome==='submission-acknowledged'?'site-changed':selection?.outcome??'site-changed',selection?.diagnostic);
   if(marriottNativeFailureContextEligible(result)){
    preservePrimary=true;
    const context=await captureContext(id,original);
    result={...result,failureContext:timedOut||Date.now()>=deadline?{status:'timeout',page:null}:context};
    if(discoveryBytes(result)>marriottNativeSearchLimit)result={...result,failureContext:{status:'omitted-size',page:null}};
   }else if(result.outcome==='selection-unverified'){
    const context=await captureContext(id,original);tabs.check();
    if(context.status==='captured'&&context.page){
     if(context.page.state==='ready')result.controls=context.page.evidence?.controls??null;
     else result=fail(context.page.state==='pending'?'site-changed':context.page.state);
    }else result=fail(context.status==='timeout'?'timeout':'site-changed');
   }
  }else{
   result.selectionVerified=true;phase='submission';if(Date.now()>=deadline)throw new HotelFlowError('timeout');
   // Finish both URL and original document checks before the single injection.
   await tabs.marriottDestinationDocument(id,original,'final-pin');
   if(Date.now()>=deadline)throw new HotelFlowError('timeout');
   result.submission='unconfirmed';
   const acknowledgement=await tabs.marriottNativePage(id,original,request.destination,request.optionLabel,deadline,'submit');
   if(acknowledgement?.outcome==='submission-acknowledged')result.submission='acknowledged';
   if(acknowledgement&&acknowledgement.outcome!=='submission-acknowledged'){
    result=fail(acknowledgement.outcome==='selection-unverified'||acknowledgement.outcome==='selection-verified'?'site-changed':acknowledgement.outcome,acknowledgement.diagnostic);
   }else{
    phase='result-observation';const observation=await settleMarriottResult(tabs,id,original,deadline,controller.signal);
    const settled=observation.pin;result.navigation=observation.navigation;
    const context=await captureContext(id,settled);tabs.check();
    if(context.status!=='captured'||!context.page)result=fail(context.status==='timeout'?'timeout':'site-changed');
    else if(context.page.state!=='ready')result=fail(context.page.state==='pending'?'site-changed':context.page.state);
    else if(result.navigation==='retained-form')result={...fail('retained-form'),phase:'completed',diagnostic:null,controls:context.page.evidence?.controls??null};
    else{
     // Result-page evidence (including text, links and scripts) is discarded.
     const contract=projectMarriottUrl(settled.href,request.optionLabel);
     result={...fail(contract?'url-contract':'contract-unavailable'),phase:'completed',diagnostic:null,contract};
    }
   }
  }
  if(!validMarriottNativeSearchResult(result as unknown))result=preservePrimary?{...result,failureContext:{status:'read-failed',page:null}}:fail('site-changed');
 }catch(error){
  if(preservePrimary)result={...result,failureContext:{status:timedOut||Date.now()>=deadline?'timeout':'read-failed',page:null}};
  else result=fail(timedOut?'timeout':error instanceof HotelFlowError?error.reason:'network-error',error instanceof MarriottDestinationFlowError?error.diagnostic:null);
 }
 finally{clearTimeout(timer);signal.removeEventListener('abort',abort);}
 const cleanupComplete=await tabs.close();
 return {result:cleanupComplete?result:emptyMarriottNativeSearch(request,'cleanup-failed','cleanup'),cleanupComplete};
}
