import {HotelFlowError,MarriottDestinationFlowError,hotelBounded,hotelPause,type HotelTabs,type HotelActivationPin} from './tabs.js';
import {matchesMarriottRequestedUrl,type MarriottPublicQuery} from './marriott-public-query.js';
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

// Direct entry has no native original pin or retained-form outcome.
export async function settleMarriottDirectResult(tabs:Pick<HotelTabs,'marriottDestinationDocument'>,id:number,query:MarriottPublicQuery,deadline:number,signal:AbortSignal):Promise<HotelActivationPin>{
 const until=Math.min(deadline,Date.now()+8000);let candidate:HotelActivationPin|null=null;
 while(Date.now()<until){
  const current=await hotelBounded(tabs.marriottDestinationDocument(id),until-Date.now(),signal);
  if(Date.now()>=until)throw new HotelFlowError('timeout');
  if(current){
   if(!matchesMarriottRequestedUrl(current.href,query.destination,query))throw new HotelFlowError('site-changed');
   if(candidate?.href===current.href&&candidate.documentId===current.documentId)return current;
   candidate=current;
  }else candidate=null;
  await hotelPause(Math.min(250,Math.max(1,until-Date.now())),signal);
 }
 throw new HotelFlowError('timeout');
}
