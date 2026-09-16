import {HotelTabs,HotelFlowError,hotelPause,type HotelBrowserApi} from './tabs.js';
import {validStaticCacheRequest,validStaticCacheFiles,emptyStaticCache,type HotelStaticCacheRequest} from './static-cache-protocol.js';

export async function performHotelStaticCache(request:HotelStaticCacheRequest,api:HotelBrowserApi,signal:AbortSignal){
 if(!validStaticCacheRequest(request))throw new HotelFlowError('site-changed');
 const controller=new AbortController(),abort=()=>controller.abort();let timedOut=false;
 signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();
 const timer=setTimeout(()=>{timedOut=true;controller.abort();},60000);
 const tabs=new HotelTabs(api,controller.signal,request.source);let result=emptyStaticCache(request,'site-changed');
 try{
  await tabs.initialize();const id=await tabs.open('home');const readyDeadline=Date.now()+8000;
  while(true){
   const read=await tabs.readStaticCache(id);
   if(read.state==='pending'){
    if(Date.now()>=readyDeadline){result=emptyStaticCache(request,'timeout');break;}
    await hotelPause(Math.min(250,readyDeadline-Date.now()),controller.signal);continue;
   }
   result=read.state==='ready'&&validStaticCacheFiles(read.files,request.source)?{...emptyStaticCache(request,'ready'),files:read.files}:emptyStaticCache(request,read.state==='ready'?'site-changed':read.state);break;
  }
 }catch(error){result=emptyStaticCache(request,timedOut?'timeout':error instanceof HotelFlowError?error.reason:'network-error');}
 finally{clearTimeout(timer);signal.removeEventListener('abort',abort);}
 const cleanupComplete=await tabs.close();
 return {result:cleanupComplete?result:emptyStaticCache(request,'cleanup-failed'),cleanupComplete};
}
