import {HotelFlowError,MarriottDestinationFlowError,hotelPause,type HotelTabs,type HotelActivationPin} from './tabs.js';
import {publicMarriottPath} from './marriott-native-search-url.js';
// Post-action observation only. No submit or navigation is replayed here.
export async function settleMarriottResult(tabs:Pick<HotelTabs,'marriottDestinationDocument'>,id:number,original:HotelActivationPin,deadline:number,signal:AbortSignal):Promise<{pin:HotelActivationPin;navigation:'observed'|'retained-form'}>{
 const until=Math.min(deadline,Date.now()+8000);let candidate:HotelActivationPin|null=null,originalSamples=0,transitionSeen=false;
 while(Date.now()<until){
  const current=await tabs.marriottDestinationDocument(id);
  if(Date.now()>=until)throw new HotelFlowError('timeout');
  if(current){
   const url=new URL(current.href);
   if(url.origin!=='https://www.marriott.com'||url.username||url.password||!publicMarriottPath(url.pathname))throw new MarriottDestinationFlowError({stage:'final-pin',reason:'context-account'});
   if(current.href===original.href&&current.documentId===original.documentId){candidate=null;originalSamples++;}
   else{
    transitionSeen=true;originalSamples=0;
    if(candidate?.href===current.href&&candidate.documentId===current.documentId)return {pin:current,navigation:'observed'};
    candidate=current;
   }
  }else{candidate=null;originalSamples=0;}
  await hotelPause(Math.min(250,Math.max(1,until-Date.now())),signal);
 }
 if(!transitionSeen&&originalSamples>=2)return {pin:original,navigation:'retained-form'};
 if(!transitionSeen)throw new HotelFlowError('timeout');
 throw new HotelFlowError('site-changed');
}
