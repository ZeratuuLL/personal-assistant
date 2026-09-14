import {HotelTabs,HotelFlowError,hotelPause,type HotelBrowserApi} from './tabs.js';
import {discoveryKind,validDiscoveryRequest,validDiscoveryEvidence,type HotelDiscoveryRequest,type HotelDiscoveryResult,type HotelDiscoveryOutcome,type HotelDiscoveryPhase} from './discovery-protocol.js';

export function emptyDiscovery(request:HotelDiscoveryRequest,outcome:HotelDiscoveryOutcome,phase:HotelDiscoveryPhase='initialization'):HotelDiscoveryResult {
 return {kind:discoveryKind,source:request.source,profile:request.profile,context:'unverified-browser',observedAt:Date.now(),outcome,phase,evidence:null};
}
export async function performHotelDiscovery(request:HotelDiscoveryRequest,api:HotelBrowserApi,signal:AbortSignal):Promise<{result:HotelDiscoveryResult;cleanupComplete:boolean}> {
 if(!validDiscoveryRequest(request))throw new HotelFlowError('site-changed');
 const controller=new AbortController(),abort=()=>controller.abort();let timedOut=false;
 signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();
 const deadline=Date.now()+45000,timer=setTimeout(()=>{timedOut=true;controller.abort();},45000);
 const tabs=new HotelTabs(api,controller.signal,request.source);
 let phase:HotelDiscoveryPhase='initialization',result=emptyDiscovery(request,'site-changed');
 try{
  await tabs.initialize();phase='entry-navigation';const id=await tabs.open('home');phase='entry-document';
  while(Date.now()<deadline){
   tabs.check();const read=await tabs.discoverEntry(id);
   if(read.state==='pending'){await hotelPause(250,controller.signal);continue;}
   phase='inspection';
   if(read.state==='ready'&&validDiscoveryEvidence(read.evidence,request.source)){
    const useful=read.evidence.controls.length+read.evidence.links.length+read.evidence.scripts.length>0;
    result=useful?{...emptyDiscovery(request,'ready','completed'),evidence:read.evidence}:emptyDiscovery(request,'entry-unrecognized',phase);
   }else result=emptyDiscovery(request,read.state==='ready'?'site-changed':read.state,phase);
   break;
  }
  if(Date.now()>=deadline)result=emptyDiscovery(request,'timeout',phase);
 }catch(error){result=emptyDiscovery(request,timedOut?'timeout':error instanceof HotelFlowError?error.reason:'network-error',phase);}
 finally{clearTimeout(timer);signal.removeEventListener('abort',abort);}
 const cleanupComplete=await tabs.close();
 return {result:cleanupComplete?result:emptyDiscovery(request,'cleanup-failed','cleanup'),cleanupComplete};
}
