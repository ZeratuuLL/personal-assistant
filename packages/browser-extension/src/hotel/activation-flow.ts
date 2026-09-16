import {HotelTabs,HotelFlowError,hotelPause,type HotelBrowserApi,type HotelActivationPin,type HotelActivationSample} from './tabs.js';
import {emptyDiscovery} from './discovery-flow.js';
import {discoveryBytes,validDiscoveryEvidence,validDiscoveryRequest,discoveryMatchesRequest,type HotelDiscoveryRequest,type HotelDiscoveryResult,type HotelDiscoveryPhase} from './discovery-protocol.js';

export async function performHyattActivationComparison(request:HotelDiscoveryRequest,api:HotelBrowserApi,signal:AbortSignal):Promise<{result:HotelDiscoveryResult;cleanupComplete:boolean}> {
 if(!validDiscoveryRequest(request)||request.source!=='hyatt'||request.step!=='entry-activation-check')throw new HotelFlowError('site-changed');
 const controller=new AbortController(),abort=()=>controller.abort();let timedOut=false;
 signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();
 const deadline=Date.now()+45000,timer=setTimeout(()=>{timedOut=true;controller.abort();},45000);
 const tabs=new HotelTabs(api,controller.signal,'hyatt');
 let phase:HotelDiscoveryPhase='initialization',result=emptyDiscovery(request,'site-changed');
 let before:HotelActivationSample|undefined,after:HotelActivationSample|undefined;
 // Match ordinary discovery's single eight-second control-readiness allowance.
 // Only the final inactive sample supplies the pin frozen across activation.
 const settle=async(id:number,pin?:HotelActivationPin):Promise<HotelActivationSample>=>{
  let controlsDeadline:number|null=null;
  while(Date.now()<deadline){
   tabs.check();const sample=await tabs.readHyattActivationSample(id,pin);
   if(!sample||sample.read.state==='pending'){
    if(controlsDeadline!==null&&Date.now()>=controlsDeadline)throw new HotelFlowError('timeout');
    await hotelPause(controlsDeadline===null?250:Math.min(500,controlsDeadline-Date.now()),controller.signal);continue;
   }
   phase='inspection';
   if(sample.read.state!=='ready')return sample;
   const evidence=sample.read.evidence;
   if(!validDiscoveryEvidence(evidence,'hyatt')||!evidence.layout)throw new HotelFlowError('site-changed');
   if(!evidence.controls.some(control=>control.relevance==='search')){
    controlsDeadline??=Math.min(deadline,Date.now()+8000);
    if(Date.now()<controlsDeadline){await hotelPause(Math.min(500,controlsDeadline-Date.now()),controller.signal);continue;}
   }
   return sample;
  }
  throw new HotelFlowError('timeout');
 };
 try{
  await tabs.initialize();phase='entry-navigation';const id=await tabs.open('home');phase='entry-document';
  before=await settle(id);
  if(before.read.state!=='ready')result=emptyDiscovery(request,before.read.state==='pending'?'site-changed':before.read.state,phase);
  else{
   phase='activation';
   if(!await tabs.activateHyattComparison(id,before.pin))result=emptyDiscovery(request,'activation-unavailable',phase);
   else{
    after=await settle(id,before.pin);
    if(after.read.state!=='ready')result=emptyDiscovery(request,after.read.state==='pending'?'site-changed':after.read.state,phase);
    else if(!after.read.evidence||discoveryBytes(after.read.evidence)>23*1024)result=emptyDiscovery(request,'site-changed',phase);
    else{
     const useful=after.read.evidence.controls.length+after.read.evidence.links.length+after.read.evidence.scripts.length>0;
     result={...emptyDiscovery(request,useful?'ready':'entry-unrecognized',useful?'completed':'inspection'),evidence:after.read.evidence};
    }
   }
  }
  if(Date.now()>=deadline)result=emptyDiscovery(request,'timeout',phase);
 }catch(error){result=emptyDiscovery(request,timedOut?'timeout':error instanceof HotelFlowError?error.reason:'network-error',phase);}
 finally{clearTimeout(timer);signal.removeEventListener('abort',abort);}
 // The operation signal may already be aborted. This owner always settles or
 // bounds raw activation/restoration work before independently closing its tabs.
 const cleanup=await tabs.finishHyattComparison();
 if(!cleanup.cleanupComplete)return {result:emptyDiscovery(request,'cleanup-failed','cleanup'),cleanupComplete:false};
 if(result.evidence&&before?.read.evidence?.layout&&after&&cleanup.restoration){
  result.comparison={before:{visibility:before.visibility,searchControls:before.read.evidence.controls.filter(control=>control.relevance==='search').length,unknownControls:before.read.evidence.controls.filter(control=>control.relevance==='unknown').length,layout:before.read.evidence.layout},afterVisibility:after.visibility,restoration:cleanup.restoration};
 }
 if(!discoveryMatchesRequest(result,request))result=emptyDiscovery(request,'site-changed',phase);
 return {result,cleanupComplete:true};
}
