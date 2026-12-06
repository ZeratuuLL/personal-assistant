import {AccountTab,AccountTabError,pause,type TabsApi} from './account-tabs.js';
import {alaskaDriver,runAccountFlow} from './account-flow.js';
import {alaskaSearchObserver,alaskaSearchPage,type AlaskaCapture,type AlaskaCaptureKind,type AlaskaPageInput,type AlaskaPageStep} from './alaska-search-page.js';
import {alaskaCaptureFits,validAlaskaSearchRequest,type AlaskaSearchFailure,type AlaskaSearchRequest,type AlaskaSearchResult} from './alaska-search-protocol.js';

class SearchFailure extends Error {constructor(readonly reason:AlaskaSearchFailure){super(reason);}}
// Main world: one same-origin read of the results data for the results page the
// form opened, used only when the page loaded it before the observer could see it.
export async function alaskaResultsData():Promise<{status:number;text:string}|null> {
 if(location.origin!=='https://www.alaskaair.com'||location.pathname!=='/search/results')return null;
 try{
  const response=await fetch('/search/results/__data.json'+location.search,{credentials:'include',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(5000)});
  const text=await response.text();
  return {status:response.status,text:text.length<=900_000?text:''};
 }catch{return {status:0,text:''};}
}
const display=(iso:string)=>`${iso.slice(5,7)}/${iso.slice(8,10)}/${iso.slice(0,4)}`;
// One Alaska search in a tab this extension owns. The account is checked against
// the proofs first; then the form is filled as the person would, and the responses
// the page itself receives are returned. The tab is closed at every ending.
export async function performAlaskaSearch(request:AlaskaSearchRequest,api:TabsApi,signal:AbortSignal,timeout=120000):Promise<AlaskaSearchResult> {
 if(!validAlaskaSearchRequest(request))return {status:'search-error',reason:'page-unrecognized'};
 const controller=new AbortController(),cancel=()=>controller.abort();signal.addEventListener('abort',cancel,{once:true});if(signal.aborted)cancel();
 let timedOut=false;const timer=setTimeout(()=>{timedOut=true;controller.abort();},timeout);
 let tab:AccountTab|undefined;
 try{
  tab=await AccountTab.open(api,'alaska',controller.signal,alaskaSearchObserver);const owned=tab;
  const check={action:'check' as const,source:'alaska' as const,profile:request.profile,expected:request.expected,...(request.secondaryExpected?{secondaryExpected:request.secondaryExpected}:{})};
  const account=await runAccountFlow(check,alaskaDriver(owned,check,controller.signal,undefined,()=>{}),controller.signal);
  if(account.status!=='authenticated')return {status:'account-required',account:{status:account.status,stage:account.stage,lastPageState:account.lastPageState}};
  const run=async(step:AlaskaPageStep,input:AlaskaPageInput={})=>{await owned.ready(10000);return owned.run('ISOLATED',alaskaSearchPage,step,input);};
  const until=async(step:AlaskaPageStep,input:AlaskaPageInput={},limit=10000,accept:string[]=['done'])=>{
   const end=Date.now()+limit;
   for(;;){
    const result=await run(step,input);
    if(accept.includes(result))return result;
    if(result!=='pending'&&result!=='more')throw new SearchFailure(result==='unavailable'?'selection-unavailable':'page-unrecognized');
    if(Date.now()>=end)throw new SearchFailure('page-unrecognized');
    await pause(250,controller.signal);
   }
  };
  const {query}=request;
  await until('trip',{roundTrip:query.returnDate!==null});
  for(const [field,code] of [['From',query.origin],['To',query.destination]] as const){
   await until('airport',{field,code});await until('pick-airport',{code});
  }
  await until('dates',{dates:[display(query.depart),...(query.returnDate?[display(query.returnDate)]:[])]});
  await until('open-passengers');await until('passengers',{counts:{adults:query.adults,children:query.children}},15000);await until('close-passengers');
  await until('options',{points:query.points});
  await until('submit');
  const capture=async(kind:AlaskaCaptureKind,fallback:boolean):Promise<string>=>{
   const end=Date.now()+60000;let fallbackAt=Date.now()+5000;
   for(;;){
    const records=await owned.run('MAIN',alaskaSearchObserver,'alaska','read',kind) as AlaskaCapture[];
    let found:AlaskaCapture|{status:number;text:string}|null|undefined=records.at(-1);
    if(!found&&fallback&&Date.now()>=fallbackAt){fallbackAt=Infinity;found=await owned.run('MAIN',alaskaResultsData);}
    if(found){
     if(found.status===429)throw new SearchFailure('rate-limited');
     if(found.status===403)throw new SearchFailure('forbidden');
     if(found.status===0)throw new SearchFailure('network-error');
     if(found.status!==200||!found.text)throw new SearchFailure('page-unrecognized');
     return found.text;
    }
    if(Date.now()>=end)throw new SearchFailure('timed-out');
    await pause(500,controller.signal);await owned.ready(10000);
   }
  };
  const results=await capture('results',true);
  let returns:string|null=null;
  if(query.outboundFlight){
   for(let expansion=0;;expansion++){
    const selected=await until('select-fare',{flight:query.outboundFlight,fare:query.outboundFare!},30000,['done','more']);
    if(selected==='done')break;
    if(expansion>=100)throw new SearchFailure('selection-unavailable');
    await pause(500,controller.signal);
   }
   // Saver has its own acknowledgement; Main and Premium may offer an upsell.
   // Continue only with the requested product; never select a return.
   const end=Date.now()+60000;let continued=false;
   for(;;){
    const records=await owned.run('MAIN',alaskaSearchObserver,'alaska','read','returns') as AlaskaCapture[];
    if(records.length){
     const last=records.at(-1)!;
     if(last.status===429)throw new SearchFailure('rate-limited');
     if(last.status===403)throw new SearchFailure('forbidden');
     if(last.status!==200||!last.text)throw new SearchFailure('page-unrecognized');
     returns=last.text;break;
    }
    if(Date.now()>=end)throw new SearchFailure('timed-out');
    // The acknowledgement is clicked at most once.
    if(!continued&&await run('continue-fare',{fare:query.outboundFare!})==='done')continued=true;
    await pause(500,controller.signal);
   }
  }
  if(!alaskaCaptureFits(results,returns))return {status:'search-error',reason:'page-unrecognized'};
  return {status:'captured',data:{results,returns}};
 }catch(error){
  if(timedOut)return {status:'search-error',reason:'timed-out'};
  if(error instanceof SearchFailure)return {status:'search-error',reason:error.reason};
  if(error instanceof AccountTabError){
   const reason:AlaskaSearchFailure=error.reason==='cancelled'?'cancelled':error.reason==='network-error'?'network-error':
    error.reason==='browser-required'||error.reason==='permission-required'?'browser-required':error.reason==='ready-timeout'?'timed-out':'page-unrecognized';
   return {status:'search-error',reason};
  }
  return {status:'search-error',reason:'page-unrecognized'};
 }finally{
  clearTimeout(timer);signal.removeEventListener('abort',cancel);
  try{await tab?.close();}catch{}
 }
}
