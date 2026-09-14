import {HotelFlowError,HotelTabs,hotelPause,type HotelBrowserApi} from './tabs.js';
import {hotelAccountProof} from './proof.js';
import {hotelAccountStages,type HotelAccountStage} from './protocol.js';
import {observationKind,validObservationRequest,validObservationPageResult,observationMatchesRequest,type HiltonObservationRequest,type HiltonObservationResult,type HiltonObservationOutcome,type HiltonObservationPhase} from './observation-protocol.js';

export function emptyObservation(request:HiltonObservationRequest,outcome:HiltonObservationOutcome,phase:HiltonObservationPhase=outcome==='cleanup-failed'?'cleanup':'initialization',stage?:HotelAccountStage):HiltonObservationResult{
 return {kind:observationKind,stay:request.stay,proof:request.expected,observedAt:Date.now(),outcome,phase,...(stage&&hotelAccountStages.includes(stage)?{stage}:{}),evidence:null};
}
export async function performHiltonObservation(request:HiltonObservationRequest,api:HotelBrowserApi,signal:AbortSignal):Promise<{result:HiltonObservationResult;cleanupComplete:boolean}>{
 // The worker validates before entry; this still prevents browser work if reused.
 if(!validObservationRequest(request))throw new HotelFlowError('site-changed');
 const controller=new AbortController(),abort=()=>controller.abort();let timedOut=false;
 signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();
 const deadline=Date.now()+120000,timer=setTimeout(()=>{timedOut=true;controller.abort();},120000);
 const tabs=new HotelTabs(api,controller.signal);let result=emptyObservation(request,'site-changed');
 let phase:HiltonObservationPhase='initialization',stage:HotelAccountStage|undefined;
 const entering=(next:HiltonObservationPhase)=>{phase=next;stage=undefined;};
 async function identity(tab:number,documentId?:string):Promise<string>{
  const end=Math.min(deadline,Date.now()+20000);
  while(Date.now()<end){
   if(documentId)await tabs.searchDocument(tab,documentId);
   const state=await tabs.inspect(tab);
   stage=state.state==='authenticated'?undefined:state.stage;
   if(documentId)await tabs.searchDocument(tab,documentId);
   if(state.state==='authenticated'){
    const actual=await hotelAccountProof(request.expected.salt,state.identity);
    if(actual.identityDigest!==request.expected.identityDigest)throw new HotelFlowError('identity-mismatch');
    return state.identity;
   }
   if(state.state!=='pending')throw new HotelFlowError(state.state,state.stage);
   await hotelPause(100,controller.signal);
  }
  throw new HotelFlowError('site-changed',stage);
 }
 try{
  await tabs.initialize();entering('home-navigation');const tab=await tabs.open('home');
  entering('initial-account');await identity(tab);
  entering('entry-navigation');
  await tabs.navigate(tab,'search-entry');
  // SDK/readiness may initialize locally. First verify it, then pin the exact
  // search document and verify again so navigation cannot smuggle another peer.
  entering('entry-account');await identity(tab);
  entering('document-pinning');const documentId=await tabs.searchDocument(tab);
  entering('search-account');const member=await identity(tab,documentId);
  entering('controls-capture');
  const capture=await tabs.observeSearch(tab,documentId,request.stay,member,deadline);
  // Owned-tab cleanup belongs to this flow, never to a page-supplied result.
  if(!validObservationPageResult(capture)||capture.outcome==='cleanup-failed')throw new HotelFlowError('site-changed');
  if(capture.outcome==='captured'){
   entering('final-account');
   await identity(tab,documentId);await tabs.searchDocument(tab,documentId);
   entering('final-proof');
   const candidate={...emptyObservation(request,'captured','completed'),evidence:capture.evidence};
   if(!observationMatchesRequest(candidate,request))throw new HotelFlowError('site-changed');
   result=candidate;
  }else result={...emptyObservation(request,capture.outcome,phase),...(capture.control?{control:capture.control}:{})};
 }catch(error){result=emptyObservation(request,timedOut?'timeout':error instanceof HotelFlowError?error.reason:'capture-unavailable',phase,(error instanceof HotelFlowError?error.stage:undefined)??stage);}
 finally{clearTimeout(timer);signal.removeEventListener('abort',abort);}
 const cleanupComplete=await tabs.close();
 return {result:cleanupComplete?result:{...emptyObservation(request,'cleanup-failed','cleanup',result.stage),...(result.control?{control:result.control}:{})},cleanupComplete};
}
