import {HotelFlowError,MarriottDestinationFlowError,hotelBounded,hotelPause,type HotelActivationPin,type HotelBrowserApi,type HotelTabs} from './tabs.js';
import {marriottPublicPriceUrlsEquivalent} from './marriott-price-url-change.js';
import {marriottRateLinkPage,validMarriottRateLinkPageResult} from './marriott-rate-link-page.js';
import {marriottRateLandingPath,unverifiedMarriottRates,type MarriottRatesPart} from './marriott-public-price-protocol.js';
import {performMarriottRoomRates} from './marriott-room-rates.js';
import type {MarriottRoomRatesQuery} from './marriott-room-rates-page.js';

// After proven cash on `cash`: read the verified hotel's own rate link once (its
// "View Rates" or verified-`amount` nightly price anchor),
// navigate the same owned inactive tab to exactly that link once, settle one new
// same-origin document (two identical reads 250ms apart) and capture it read-only
// with the existing bounded public reader. On the public room page only, the room step
// then shows taxes and expands one room's rates (marriott-room-rates.ts). No step
// repeats, and every outcome keeps cash; only cancellation throws.
// `reached.pin` is set to the room page the cash room step ran on (internal only; the
// returned part is unchanged). A later room-points step may use it, never the part.
export async function performMarriottRateLanding(tabs:HotelTabs,api:HotelBrowserApi,id:number,cash:HotelActivationPin,name:string,amount:number,query:MarriottRoomRatesQuery,end:number,signal:AbortSignal,reached?:{pin:HotelActivationPin|null}):Promise<MarriottRatesPart>{
 const quiet=(error:unknown)=>{if(signal.aborted)throw error;};
 const timeout=(error:unknown)=>error instanceof HotelFlowError&&error.reason==='timeout';
 try{
  await tabs.marriottDestinationDocument(id,cash,'final-pin',undefined,marriottPublicPriceUrlsEquivalent,end);
  let href:string;
  try{
   const budget=Math.min(3000,end-Date.now());if(budget<=0)return unverifiedMarriottRates('context-changed');
   const rows=await hotelBounded(api.scripting.executeScript({target:{tabId:id,documentIds:[cash.documentId]},injectImmediately:true,world:'ISOLATED',func:marriottRateLinkPage,args:[cash.href,name,amount]}),budget,signal);
   const row=Array.isArray(rows)&&rows.length===1?rows[0]:undefined,value:unknown=row?.result;
   if(row?.documentId!==cash.documentId||!validMarriottRateLinkPageResult(value))return unverifiedMarriottRates('context-changed');
   if(value.outcome!=='found')return unverifiedMarriottRates(value.outcome==='not-found'?'link-not-found':value.outcome==='ambiguous'?'link-ambiguous':'context-changed');
   href=value.href;
  }catch(error){quiet(error);return unverifiedMarriottRates('context-changed');}
  // One navigation; a lost acknowledgement may still have navigated, so only observe after it.
  let navigated=true;
  try{await tabs.marriottRateNavigation(id,cash,href,Math.min(end,Date.now()+5000));}catch(error){quiet(error);navigated=false;if(!(error instanceof HotelFlowError&&error.reason==='timeout'))return unverifiedMarriottRates('navigation-unverified');}
  const settleEnd=Math.min(end,Date.now()+12000);let candidate:HotelActivationPin|null=null,landing:HotelActivationPin|null=null,moved=false;
  while(Date.now()<settleEnd){
   let doc:HotelActivationPin|null=null;
   try{doc=await tabs.marriottDestinationDocument(id,undefined,'initial-pin',undefined,undefined,settleEnd);}
   catch(error){
    quiet(error);if(timeout(error))break;
    return unverifiedMarriottRates(error instanceof MarriottDestinationFlowError&&error.diagnostic.reason==='origin-mismatch'?'foreign-landing':'landing-unverified');
   }
   if(doc===null){moved=true;candidate=null;}
   else if(doc.documentId!==cash.documentId){
    moved=true;
    if(candidate?.documentId===doc.documentId&&candidate.href===doc.href){landing=doc;break;}
    candidate=doc;
   }else candidate=null;
   await hotelPause(250,signal);
  }
  if(!landing)return unverifiedMarriottRates(moved?'landing-unverified':navigated?'no-navigation':'navigation-unverified');
  const pathClass=marriottRateLandingPath(landing.href);
  if(pathClass==='sign-in')return {status:'unverified',reason:'sign-in-landing',landing:{pathClass},context:null};
  // Only public room selection is captured, never a downstream guest/payment page.
  if(/guest|payment|checkout|review|confirm|book/i.test(new URL(landing.href).pathname))return unverifiedMarriottRates('landing-unverified');
  let context:MarriottRatesPart['context']=null;
  // A committed interactive document may still be the room application's loading shell.
  // Sample the same pinned page at most three times inside one fixed read budget;
  // this never repeats the rate-link navigation or extends its deadline.
  const captureEnd=Math.min(end,Date.now()+8000);
  try{for(let pass=0;pass<3;pass++){
   const next=await tabs.marriottFailureContext(id,landing,captureEnd,undefined,true);
   if(next.status!=='captured'){if(context?.status!=='captured'||next.status==='pin-changed')context=next;break;}
   context=next;
   const evidence=context.page.evidence;
   if(evidence?.readyState==='complete'&&(evidence.layout?.visibleNativeControls??0)>0)break;
   if(pass===2||captureEnd-Date.now()<1500)break;
   await hotelPause(1000,signal);
  }}catch(error){quiet(error);context=null;}
  if(new URL(landing.href).pathname!=='/reservation/rateListMenu.mi'||context?.status!=='captured')return {status:'unverified',reason:'reader-pending',landing:{pathClass},context};
  if(reached)reached.pin=landing;
  const step=await performMarriottRoomRates(tabs,api,id,landing,{checkIn:query.checkIn,checkOut:query.checkOut,adults:query.adults},name,end,signal);
  if(step.reason==='context-changed')return unverifiedMarriottRates('context-changed');
  return {status:'unverified',reason:step.reason,landing:{pathClass},context,...(step.room?{room:step.room}:{})};
 }catch(error){quiet(error);return unverifiedMarriottRates('context-changed');}
}
