import {performHyattActivationComparison} from './activation-flow.js';
import {performMarriottExistingEntry} from './existing-entry-flow.js';
import {HotelTabs,HotelFlowError,hotelPause,type HotelBrowserApi} from './tabs.js';
import {discoveryKind,validDiscoveryRequest,validDiscoveryEvidence,type HotelDiscoveryRequest,type HotelDiscoveryResult,type HotelDiscoveryOutcome,type HotelDiscoveryPhase} from './discovery-protocol.js';

export function emptyDiscovery(request:HotelDiscoveryRequest,outcome:HotelDiscoveryOutcome,phase:HotelDiscoveryPhase='initialization'):HotelDiscoveryResult {
 return {kind:discoveryKind,source:request.source,profile:request.profile,context:'unverified-browser',observedAt:Date.now(),outcome,phase,evidence:null,...(request.step==='entry-activation-check'?{comparison:null}:{}),...(request.step==='existing-entry'?{inspection:'existing-tab' as const}:{})};
}
export async function performHotelDiscovery(request:HotelDiscoveryRequest,api:HotelBrowserApi,signal:AbortSignal):Promise<{result:HotelDiscoveryResult;cleanupComplete:boolean}> {
 if(!validDiscoveryRequest(request))throw new HotelFlowError('site-changed');
 if(request.step==='entry-activation-check')return performHyattActivationComparison(request,api,signal);
 if(request.step==='existing-entry')return performMarriottExistingEntry(request,api,signal);
 const controller=new AbortController(),abort=()=>controller.abort();let timedOut=false;
 signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();
 const deadline=Date.now()+45000,timer=setTimeout(()=>{timedOut=true;controller.abort();},45000);
 const tabs=new HotelTabs(api,controller.signal,request.source);
 let phase:HotelDiscoveryPhase='initialization',result=emptyDiscovery(request,'site-changed');
 let controlsDeadline:number|null=null;
 try{
  await tabs.initialize();phase='entry-navigation';const id=await tabs.open('home');phase='entry-document';
  while(Date.now()<deadline){
   tabs.check();const read=await tabs.discoverEntry(id);
   if(read.state==='pending'){
    if(controlsDeadline!==null&&Date.now()>=controlsDeadline){result=emptyDiscovery(request,'timeout',phase);break;}
    await hotelPause(controlsDeadline===null?250:Math.min(500,controlsDeadline-Date.now()),controller.signal);continue;
   }
   phase='inspection';
   if(read.state==='ready'&&validDiscoveryEvidence(read.evidence,request.source)){
    // The HTML shell can finish before client-rendered search controls exist.
    // Unknown controls do not establish search readiness. Wait in this same
    // owned document; never keep metadata from an earlier read.
    if(!read.evidence.controls.some(control=>control.relevance==='search')){
     controlsDeadline??=Math.min(deadline,Date.now()+8000);
     if(Date.now()<controlsDeadline){await hotelPause(Math.min(500,controlsDeadline-Date.now()),controller.signal);continue;}
    }
    const useful=read.evidence.controls.length+read.evidence.links.length+read.evidence.scripts.length>0;
    result=useful?{...emptyDiscovery(request,'ready','completed'),evidence:read.evidence}:{...emptyDiscovery(request,'entry-unrecognized',phase),evidence:read.evidence.layout?read.evidence:null};
   }else result=emptyDiscovery(request,read.state==='ready'?'site-changed':read.state,phase);
   break;
  }
  if(Date.now()>=deadline)result=emptyDiscovery(request,'timeout',phase);
 }catch(error){result=emptyDiscovery(request,timedOut?'timeout':error instanceof HotelFlowError?error.reason:'network-error',phase);}
 finally{clearTimeout(timer);signal.removeEventListener('abort',abort);}
 const cleanupComplete=await tabs.close();
 return {result:cleanupComplete?result:emptyDiscovery(request,'cleanup-failed','cleanup'),cleanupComplete};
}
