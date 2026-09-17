import {hotelDiscoveryPage} from './discovery-page.js';
import {discoveryBytes,validHotelEntryPageResult} from './discovery-protocol.js';
import {hotelBounded,hotelEntryDocument,hotelPause,HotelFlowError,type HotelBrowserApi} from './tabs.js';
import {hyattNativeResultDocument} from './hyatt-native-result-document.js';
import {hyattNativeSearchPage} from './hyatt-native-search-page.js';
import {publicHyattUrl,publicHyattResultUrl,projectHyattUrl} from './hyatt-native-search-url.js';
import {emptyHyattNativeSearch,hyattNativeSearchMatches,validHyattNativeSearchRequest,validHyattNativePageResult,type HyattNativeSearchRequest,type HyattNativeSearchResult,type HyattNativeStage,type HyattNativeReason,type HyattSettlingState} from './hyatt-native-search-protocol.js';
// No HotelTabs owner is constructed. Native submit is the only navigation action.
export async function performHyattNativeSearch(request:HyattNativeSearchRequest,api:HotelBrowserApi,signal:AbortSignal):Promise<{result:HyattNativeSearchResult;cleanupComplete:boolean}> {
 if(!validHyattNativeSearchRequest(request))throw new HotelFlowError('site-changed');
 const started=Date.now(),deadline=started+60000,id=request.tabId;let phase:HyattNativeStage='permission',reason:HyattNativeReason='read-failed';
 let result=emptyHyattNativeSearch(request,'site-changed'),readDeadline=deadline,settlingState:HyattSettlingState|null=null;
 const check=()=>{if(Date.now()>=readDeadline)throw new HotelFlowError('timeout');if(signal.aborted)throw new HotelFlowError('cancelled');if(Date.now()>=deadline)throw new HotelFlowError('timeout');};
 const read=async<T>(operation:()=>Promise<T>,ms:number,observeReadTimeout=true):Promise<T>=>{check();let value:T;try{value=await hotelBounded(operation(),Math.min(ms,readDeadline-Date.now()),signal);}catch(error){if(observeReadTimeout&&phase==='settling'&&error instanceof HotelFlowError&&error.reason==='timeout')settlingState='read-timeout';throw error;}check();return value;};
 const fail=(outcome:HyattNativeSearchResult['outcome'],why:HyattNativeReason=reason)=>({...emptyHyattNativeSearch(request,outcome,phase,why,Math.min(60000,Math.max(0,Date.now()-started)),settlingState),selection:result.selection,submission:result.submission,navigation:result.navigation});
 type Pin={href:string;documentId:string};
 const tab=async(resultDestination?:string)=>{
  const current=await read(()=>api.tabs.get(id),2000);reason='document-changed';
  if(!current||current.id!==id||current.pendingUrl||current.status==='loading'||typeof current.url!=='string')return null;
  reason='public-url';if(!(resultDestination===undefined?publicHyattUrl(current.url):publicHyattResultUrl(current.url,resultDestination)))throw new HotelFlowError('site-changed');return current.url;
 };
 const document=async(href:string,original?:Pin,resultDestination?:string):Promise<Pin|null>=>{
  reason='document-changed';
  const pins=await read(()=>api.scripting.executeScript({target:{tabId:id,...(original?{documentIds:[original.documentId]}:{})},world:'ISOLATED',injectImmediately:true,func:hotelEntryDocument,args:['hyatt']}),2500);
  if(!Array.isArray(pins)||pins.length!==1||typeof pins[0]?.documentId!=='string'||!pins[0].documentId||original&&pins[0].documentId!==original.documentId)throw new HotelFlowError('site-changed');
  if(pins[0].result==='loading')return null;if(pins[0].result!=='ready')throw new HotelFlowError('site-changed');
  if(await tab(resultDestination)!==href)throw new HotelFlowError('site-changed');return {href,documentId:pins[0].documentId};
 };
 const guard=async(original:Pin,resultDestination?:string)=>{if(await tab(resultDestination)!==original.href||!await document(original.href,original,resultDestination))throw new HotelFlowError('site-changed');};
 const resultTab=async(destination:string)=>{
  const current=await read(()=>api.tabs.get(id),2000);reason='document-changed';
  if(!current||current.id!==id||typeof current.url!=='string'){if(phase==='settling')settlingState='tab-unavailable';return null;}
  if(current.pendingUrl){if(phase==='settling')settlingState='pending-navigation';return null;}
  reason='public-url';if(!publicHyattResultUrl(current.url,destination))throw new HotelFlowError('site-changed');return current.url;
 };
 const resultDocument=async(href:string,destination:string,original?:Pin):Promise<Pin|null>=>{
  reason='document-changed';
  const pins=await read(()=>api.scripting.executeScript({target:{tabId:id,...(original?{documentIds:[original.documentId]}:{})},world:'ISOLATED',injectImmediately:true,func:hyattNativeResultDocument,args:[href]}),2500);
  if(!Array.isArray(pins)||pins.length!==1||typeof pins[0]?.documentId!=='string'||!pins[0].documentId||typeof pins[0].result!=='string'||!['ready','loading','untrusted'].includes(pins[0].result)||original&&pins[0].documentId!==original.documentId)throw new HotelFlowError('site-changed');
  const after=await resultTab(destination);if(!after){if(original)throw new HotelFlowError('site-changed');return null;}
  if(after!==href||pins[0].result==='untrusted'){if(original)throw new HotelFlowError('site-changed');if(phase==='settling')settlingState='awaiting-stability';return null;}
  if(pins[0].result==='loading'){if(phase==='settling')settlingState='document-loading';return null;}
  return {href,documentId:pins[0].documentId};
 };
 const resultGuard=async(original:Pin,destination:string)=>{if(await resultTab(destination)!==original.href||!await resultDocument(original.href,destination,original))throw new HotelFlowError('site-changed');};
 try{
  reason='permission-absent';if(!await read(()=>api.permissions.contains({permissions:['scripting'],origins:['https://www.hyatt.com/*']}),2000))throw new HotelFlowError('permission-required');
  phase='initial-pin';const href=await tab();if(!href)throw new HotelFlowError('site-changed');reason='public-url';if(!['/','/loyalty/en-US'].includes(new URL(href).pathname))throw new HotelFlowError('site-changed');
  const original=await document(href);if(!original)throw new HotelFlowError('site-changed');
  phase='selection';reason='page-result-invalid';
  const selectionDeadline=Math.min(deadline,Date.now()+18000);
  const selections=await read(()=>api.scripting.executeScript({target:{tabId:id,documentIds:[original.documentId]},world:'ISOLATED',injectImmediately:true,func:hyattNativeSearchPage,args:[request.destination,original.href,selectionDeadline,'select',null]}),18000);
  const selected=Array.isArray(selections)&&selections.length===1?selections[0]:undefined;
  if(selected?.documentId!==original.documentId||!validHyattNativePageResult(selected.result,'select'))throw new HotelFlowError('site-changed');
  if(selected.result.outcome!=='selection-ready'){
   result={...fail(selected.result.outcome==='submission-acknowledged'?'site-changed':selected.result.outcome,selected.result.reason??'page-result-invalid'),choices:selected.result.choices};
  }else{
   result.selection=selected.result.selection;phase='pre-submit-pin';await guard(original);
   phase='submission';reason='page-result-invalid';check();result.submission='unconfirmed';
   let acknowledgement:Awaited<ReturnType<HotelBrowserApi['scripting']['executeScript']>>|null=null;
   try{acknowledgement=await read(()=>api.scripting.executeScript({target:{tabId:id,documentIds:[original.documentId]},world:'ISOLATED',injectImmediately:true,func:hyattNativeSearchPage,args:[request.destination,original.href,Math.min(deadline,Date.now()+2000),'submit',result.selection]}),8000);}
   catch(error){if(signal.aborted||Date.now()>=deadline)throw error;/* Lost acknowledgement is observed, never replayed. */}
   const ack=Array.isArray(acknowledgement)&&acknowledgement.length===1?acknowledgement[0]:undefined;
   if(ack?.documentId===original.documentId&&validHyattNativePageResult(ack.result,'submit')){
    if(ack.result.outcome==='submission-acknowledged'){
     if(JSON.stringify(ack.result.selection)!==JSON.stringify(result.selection))throw new HotelFlowError('site-changed');result.submission='acknowledged';
    }else{result=fail(ack.result.outcome==='selection-ready'||ack.result.outcome==='selection-unverified'?'site-changed':ack.result.outcome,ack.result.reason??'page-result-invalid');check();if(!hyattNativeSearchMatches(result,request))throw new HotelFlowError('site-changed');return {result,cleanupComplete:true};}
   }
   const resultDestination=result.selection!.selectedLabel??request.destination;
   phase='settling';const settleEnd=Math.min(deadline,Date.now()+12000);readDeadline=settleEnd;let previous:Pin|null=null,settled:Pin|null=null;
   while(Date.now()<settleEnd){
    const currentHref=await resultTab(resultDestination);const pin=currentHref?await resultDocument(currentHref,resultDestination):null;
    if(Date.now()>=settleEnd)break;
    if(pin&&previous&&pin.href===previous.href&&pin.documentId===previous.documentId){settled=pin;break;}
    if(pin)settlingState='awaiting-stability';previous=pin;await read(()=>hotelPause(Math.min(250,Math.max(1,settleEnd-Date.now())),signal),1000,false);
   }
   reason='deadline';if(!settled)throw new HotelFlowError('timeout');readDeadline=deadline;
   result.navigation=settled.href===original.href&&settled.documentId===original.documentId?'retained-form':'observed';
   reason='public-url';const contract=projectHyattUrl(settled.href,resultDestination);if(!contract)throw new HotelFlowError('site-changed');
   phase='result-evidence';await resultGuard(settled,resultDestination);reason='evidence-invalid';
   const samples=await read(()=>api.scripting.executeScript({target:{tabId:id,documentIds:[settled.documentId]},world:'ISOLATED',injectImmediately:true,func:hotelDiscoveryPage,args:['hyatt']}),4000);
   const sample=Array.isArray(samples)&&samples.length===1?samples[0]:undefined;
   if(sample?.documentId!==settled.documentId||!validHotelEntryPageResult(sample.result,'hyatt')||discoveryBytes(sample.result.evidence)>23*1024)throw new HotelFlowError('site-changed');
   await resultGuard(settled,resultDestination);
   if(sample.result.state!=='ready')result=fail(sample.result.state==='pending'?'site-changed':sample.result.state,'refusal');
   else result={...result,outcome:result.navigation==='retained-form'?'retained-form':'native-contract',phase:'completed',diagnostic:null,contract,evidence:sample.result.evidence};
  }
  check();if(!hyattNativeSearchMatches(result,request)){reason='page-result-invalid';throw new HotelFlowError('site-changed');}
 }catch(error){result=fail(signal.aborted?'cancelled':Date.now()>=deadline?'timeout':error instanceof HotelFlowError?error.reason:'network-error',signal.aborted?'aborted':Date.now()>=deadline||error instanceof HotelFlowError&&error.reason==='timeout'?'deadline':error instanceof HotelFlowError?reason:'read-failed');}
 return {result,cleanupComplete:true};
}
