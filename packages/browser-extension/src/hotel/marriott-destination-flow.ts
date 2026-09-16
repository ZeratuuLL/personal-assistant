import {HotelTabs,HotelFlowError,MarriottDestinationFlowError,hotelPause,type HotelBrowserApi} from './tabs.js';
import {emptyMarriottDestination,validMarriottDestinationRequest,validMarriottDestinationResult,type MarriottDestinationRequest,type MarriottDestinationResult,type MarriottDestinationPhase} from './marriott-destination-protocol.js';

export async function performMarriottDestination(request:MarriottDestinationRequest,api:HotelBrowserApi,signal:AbortSignal):Promise<{result:MarriottDestinationResult;cleanupComplete:boolean}> {
 if(!validMarriottDestinationRequest(request))throw new HotelFlowError('site-changed');
 const controller=new AbortController(),abort=()=>controller.abort();let timedOut=false;
 signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();
 const deadline=Date.now()+45000,timer=setTimeout(()=>{timedOut=true;controller.abort();},45000);
 const tabs=new HotelTabs(api,controller.signal,'marriott');
 let phase:MarriottDestinationPhase='initialization',result=emptyMarriottDestination(request,'site-changed');
 try{
  await tabs.initialize();phase='entry-navigation';const id=await tabs.open('home');phase='document-pinning';
  while(Date.now()<deadline){
   const pin=await tabs.marriottDestinationDocument(id);
   if(!pin){await hotelPause(250,controller.signal);continue;}
   phase='destination';const read=await tabs.observeMarriottDestination(id,pin,request.destination,deadline);
   const captured={...emptyMarriottDestination(request,read.outcome,['catalog','structure'].includes(read.outcome)?'completed':phase,read.diagnostic),evidence:read.evidence};
   result=validMarriottDestinationResult(captured)?captured:emptyMarriottDestination(request,'site-changed',phase);
   break;
  }
  if(Date.now()>=deadline)result=emptyMarriottDestination(request,'timeout',phase);
 }catch(error){result=emptyMarriottDestination(request,timedOut?'timeout':error instanceof HotelFlowError?error.reason:'network-error',phase,error instanceof MarriottDestinationFlowError?error.diagnostic:null);}
 finally{clearTimeout(timer);signal.removeEventListener('abort',abort);}
 const cleanupComplete=await tabs.close();
 return {result:cleanupComplete?result:emptyMarriottDestination(request,'cleanup-failed','cleanup'),cleanupComplete};
}
