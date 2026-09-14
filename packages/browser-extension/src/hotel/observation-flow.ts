import {HotelFlowError,HotelTabs,hotelPause,type HotelBrowserApi} from './tabs.js';
import {hotelAccountProof} from './proof.js';
import {observationKind,validObservationRequest,observationMatchesRequest,type HiltonObservationRequest,type HiltonObservationResult,type HiltonObservationOutcome} from './observation-protocol.js';

export function emptyObservation(request:HiltonObservationRequest,outcome:HiltonObservationOutcome):HiltonObservationResult{
 return {kind:observationKind,stay:request.stay,proof:request.expected,observedAt:Date.now(),outcome,evidence:null};
}
export async function performHiltonObservation(request:HiltonObservationRequest,api:HotelBrowserApi,signal:AbortSignal):Promise<{result:HiltonObservationResult;cleanupComplete:boolean}>{
 // The worker validates before entry; this still prevents browser work if reused.
 if(!validObservationRequest(request))throw new HotelFlowError('site-changed');
 const controller=new AbortController(),abort=()=>controller.abort();let timedOut=false;
 signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();
 const deadline=Date.now()+120000,timer=setTimeout(()=>{timedOut=true;controller.abort();},120000);
 const tabs=new HotelTabs(api,controller.signal);let result=emptyObservation(request,'site-changed');
 async function identity(tab:number,documentId?:string):Promise<string>{
  const end=Math.min(deadline,Date.now()+20000);
  while(Date.now()<end){
   if(documentId)await tabs.searchDocument(tab,documentId);
   const state=await tabs.inspect(tab);
   if(documentId)await tabs.searchDocument(tab,documentId);
   if(state.state==='authenticated'){
    const actual=await hotelAccountProof(request.expected.salt,state.identity);
    if(actual.identityDigest!==request.expected.identityDigest)throw new HotelFlowError('identity-mismatch');
    return state.identity;
   }
   if(state.state!=='pending')throw new HotelFlowError(state.state);
   await hotelPause(100,controller.signal);
  }
  throw new HotelFlowError('site-changed');
 }
 try{
  await tabs.initialize();const tab=await tabs.open('home');await identity(tab);
  await tabs.navigate(tab,'search-entry');
  // SDK/readiness may initialize locally. First verify it, then pin the exact
  // search document and verify again so navigation cannot smuggle another peer.
  await identity(tab);const documentId=await tabs.searchDocument(tab);
  const member=await identity(tab,documentId);
  const capture=await tabs.observeSearch(tab,documentId,request.stay,member,deadline);
  result={...emptyObservation(request,capture.outcome),evidence:capture.evidence};
  if(capture.outcome==='captured'){
   await identity(tab,documentId);await tabs.searchDocument(tab,documentId);
   if(!observationMatchesRequest(result,request))result=emptyObservation(request,'site-changed');
  }else result.evidence=null;
 }catch(error){result=emptyObservation(request,timedOut?'timeout':error instanceof HotelFlowError?error.reason:'capture-unavailable');}
 finally{clearTimeout(timer);signal.removeEventListener('abort',abort);}
 const cleanupComplete=await tabs.close();
 return {result:cleanupComplete?result:emptyObservation(request,'cleanup-failed'),cleanupComplete};
}
