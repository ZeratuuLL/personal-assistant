import {HotelFlowError,hotelBounded,hotelPause,type HotelActivationPin,type HotelBrowserApi,type HotelTabs} from './tabs.js';
import {buildMarriottDirectResultsUrl,type MarriottPublicQuery} from './marriott-public-query.js';
import {marriottPublicPriceUrlsEquivalent} from './marriott-price-url-change.js';
import {matchesMarriottPointsUrl,marriottSemanticPointsUrl} from './marriott-points-url.js';
import {marriottNativePointsPage,validMarriottNativePointsPageResult,type MarriottNativePointsMode} from './marriott-points-native-page.js';
import {marriottPointsRenderedPage,validMarriottPointsRenderedPageResult,type MarriottPointsRenderedEvidence,type MarriottPointsRenderedRead} from './marriott-points-rendered-page.js';
import {unverifiedMarriottPoints,type MarriottPointsPart,type MarriottPointsProperty} from './marriott-public-price-protocol.js';

/** One displayed points label, strictly: optional "from", one integer, a points word,
 * optional "/ night" or "per night". Anything else (cash, plus, currency, averages,
 * totals, unknown words) is not a points quote. */
export function marriottPointsLabel(tokens:MarriottPointsRenderedEvidence['candidates'][number]['tokens']):{points:number;unit:MarriottPointsProperty['unit']}|null {
 let i=0;if(tokens[i]==='from')i++;
 const points=tokens[i++];if(typeof points!=='number'||!Number.isSafeInteger(points)||points<1||points>10_000_000)return null;
 if(!['points','pts','point'].includes(String(tokens[i++])))return null;
 const rest=tokens.slice(i);
 if(rest.length===0)return {points,unit:'unverified'};
 if(rest.length===2&&(rest[0]==='/'||rest[0]==='per')&&rest[1]==='night')return {points,unit:'per-night'};
 return null;
}
/** Pairs labels with verified cash names only; a name with two different labels is dropped. */
export function marriottPairedPoints(candidates:MarriottPointsRenderedEvidence['candidates'],cashNames:readonly string[]):MarriottPointsProperty[] {
 const found=new Map<string,MarriottPointsProperty|null>();
 for(const candidate of candidates){
  if(candidate.name===null||!cashNames.includes(candidate.name))continue;
  const label=marriottPointsLabel(candidate.tokens),prior=found.get(candidate.name);
  if(!label||prior===null){found.set(candidate.name,null);continue;}
  if(prior&&(prior.points!==label.points||prior.unit!==label.unit)){found.set(candidate.name,null);continue;}
  found.set(candidate.name,{name:candidate.name,...label});
 }
 return [...found.values()].filter((value):value is MarriottPointsProperty=>value!==null).slice(0,40);
}

// After proven cash on `cash`, one native select -> confirm -> submit (never repeated
// once possibly issued), the website's own transition, then a bounded read of
// property-paired points labels. Every outcome keeps cash; only cancellation throws.
export async function performMarriottPointsStep(tabs:HotelTabs,api:HotelBrowserApi,id:number,cash:HotelActivationPin,query:MarriottPublicQuery,cashNames:readonly string[],end:number,signal:AbortSignal):Promise<MarriottPointsPart>{
 const bounded=<T>(work:Promise<T>,ms:number)=>{const budget=Math.min(ms,end-Date.now());if(budget<=0)throw new HotelFlowError('timeout');return hotelBounded(work,budget,signal);};
 const quiet=(error:unknown)=>{if(signal.aborted)throw error;};
 // The region an unexpected (non-timeout) error came from names its finite reason.
 let stage:'cash-pin'|'actions'|'settle'|'read'|'final'='cash-pin';
 try{
  await tabs.marriottDestinationDocument(id,cash,'final-pin',undefined,marriottPublicPriceUrlsEquivalent,end);
  stage='actions';
  const native=async(mode:MarriottNativePointsMode):Promise<string>=>{
   try{
    const rows=await bounded(api.scripting.executeScript({target:{tabId:id,documentIds:[cash.documentId]},injectImmediately:true,world:'ISOLATED',func:marriottNativePointsPage,args:[cash.href,Math.min(end,Date.now()+2500),mode]}),2500);
    const row=Array.isArray(rows)&&rows.length===1?rows[0]:undefined;
    return row?.documentId===cash.documentId&&validMarriottNativePointsPageResult(row.result,mode)?row.result.outcome:'invalid';
   }catch(error){quiet(error);return 'lost';} // A dispatched action may have happened; never repeat it.
  };
  const stillCash=async()=>{try{const now=await tabs.marriottDestinationDocument(id,cash,'final-pin',undefined,marriottPublicPriceUrlsEquivalent,end);return now?.documentId===cash.documentId;}catch(error){quiet(error);return false;}};
  const selected=await native('select-points');
  if(selected==='controls-unverified')return unverifiedMarriottPoints('controls-unverified');
  if(selected==='invalid')return unverifiedMarriottPoints('site-changed');
  if(selected==='issued'&&await stillCash()){
   const confirmed=await native('confirm-points');
   if(confirmed==='invalid')return unverifiedMarriottPoints('site-changed');
   if(confirmed==='confirmed'){
    if(await stillCash()){const submitted=await native('submit');if(submitted==='controls-unverified')return unverifiedMarriottPoints('controls-unverified');if(submitted==='invalid')return unverifiedMarriottPoints('site-changed');}
   }else if(!['lost','context-changed','timeout'].includes(confirmed)&&await stillCash())return unverifiedMarriottPoints(confirmed==='controls-unverified'?'controls-unverified':'actuation-unverified');
  }
  // The website's own points document: two identical accepted reads, 250ms apart.
  stage='settle';
  const cashHref=buildMarriottDirectResultsUrl(query)!,accept=(href:string)=>matchesMarriottPointsUrl(href,query)||marriottSemanticPointsUrl(href,cashHref,query);
  // Null when no accepted document settles in time or a foreign URL appears. While
  // `cashWaits`, the unchanged cash address means the transition is still pending;
  // otherwise it is a refusal too.
  const settle=async(until:number,cashWaits:boolean):Promise<HotelActivationPin|null>=>{
   let candidate:HotelActivationPin|null=null;
   while(Date.now()<until){
    let doc:HotelActivationPin|null=null;
    try{doc=await tabs.marriottDestinationDocument(id,undefined,'initial-pin',undefined,undefined,until);}catch(error){quiet(error);if(error instanceof HotelFlowError&&error.reason==='timeout')break;return null;}
    if(doc&&accept(doc.href)){if(candidate?.href===doc.href&&candidate.documentId===doc.documentId)return doc;candidate=doc;}
    else if(doc&&!(cashWaits&&marriottPublicPriceUrlsEquivalent(cash.href,doc.href)))return null;
    else candidate=null;
    await hotelPause(250,signal);
   }
   return null;
  };
  const settled=await settle(Math.min(end,Date.now()+8000),true);
  if(!settled)return unverifiedMarriottPoints('transition-unverified');
  let pin:HotelActivationPin=settled,adopted=false;
  // Same document; the URL may differ only by the cash presentation pairs or #/0/.
  const sameUrl=(before:string,current:string|undefined)=>before===current||marriottPublicPriceUrlsEquivalent(before,current);
  // Bounded readiness: the same document (presentation-only URL changes) until paired labels render.
  const readEnd=Math.min(end,Date.now()+20000);let rendered=false;
  while(Date.now()<readEnd){
   stage='read';
   const rows=await bounded(api.scripting.executeScript({target:{tabId:id,documentIds:[pin.documentId]},injectImmediately:true,world:'ISOLATED',func:marriottPointsRenderedPage,args:[pin.href,query,'evidence']}),2500);
   const row=Array.isArray(rows)&&rows.length===1?rows[0]:undefined,read:unknown=row?.result;
   if(row?.documentId!==pin.documentId||!validMarriottPointsRenderedPageResult(read,'evidence'))return unverifiedMarriottPoints('site-changed');
   const value=read as MarriottPointsRenderedRead;
   if(value.state==='context-changed'){
    // Read-only metadata check: an unchanged document and address mean the reader
    // rejected a stable context (no navigation is proven), so nothing is retried.
    let stable=false;
    try{const now=await tabs.marriottDestinationDocument(id,pin,'final-pin',undefined,sameUrl,readEnd);stable=now?.documentId===pin.documentId&&sameUrl(pin.href,now.href);}
    catch(error){quiet(error);if(error instanceof HotelFlowError&&error.reason==='timeout')throw error;}
    if(stable)return unverifiedMarriottPoints('points-read-failed');
    // An actual change: adopt at most one stable accepted points document within the
    // same read deadline. Earlier evidence is discarded; no action is repeated.
    if(adopted)return unverifiedMarriottPoints('points-page-changed');
    const next=await settle(Math.min(readEnd,Date.now()+8000),false);
    if(!next)return unverifiedMarriottPoints('points-page-changed');
    if(next.documentId===pin.documentId&&sameUrl(pin.href,next.href))return unverifiedMarriottPoints('points-read-failed');
    pin=next;adopted=true;rendered=false;continue;
   }
   const evidence=value.evidence,checks=['equal','not-equal','unavailable'];
   if(!evidence||typeof evidence!=='object'||![evidence.destination,evidence.checkIn,evidence.checkOut,evidence.guests].every(check=>checks.includes(check))||!Number.isSafeInteger(evidence.candidateCount)||!Array.isArray(evidence.candidates)||evidence.candidates.length>10||
    !evidence.candidates.every(candidate=>candidate&&(candidate.name===null||typeof candidate.name==='string')&&Array.isArray(candidate.tokens)&&candidate.tokens.length<=24))return unverifiedMarriottPoints('site-changed');
   if([evidence.destination,evidence.checkIn,evidence.checkOut,evidence.guests].includes('not-equal'))return unverifiedMarriottPoints('header-mismatch');
   if(evidence.candidateCount>0)rendered=true;
   const paired=marriottPairedPoints(evidence.candidates,cashNames);
   if(paired.length){
    stage='final';const after=await tabs.marriottDestinationDocument(id,pin,'final-pin',undefined,sameUrl,end);
    if(after?.documentId!==pin.documentId||!sameUrl(pin.href,after.href))return unverifiedMarriottPoints('final-pin-changed');
    return {status:'captured',reason:null,properties:paired};
   }
   if(Date.now()+1000>=readEnd)break;
   await hotelPause(1000,signal);
  }
  return unverifiedMarriottPoints(rendered?'no-paired-points':'readiness-expired');
 }catch(error){
  quiet(error);if(error instanceof HotelFlowError&&error.reason==='timeout')return unverifiedMarriottPoints('readiness-expired');
  return unverifiedMarriottPoints(stage==='cash-pin'?'cash-pin-changed':stage==='read'?'points-read-failed':stage==='final'?'final-pin-changed':'transition-unverified');
 }
}
