import type {HotelAccountStage} from './protocol.js';
import {HotelTabs,HotelFlowError,hotelBounded,hotelPause,type HotelBrowserApi} from './tabs.js';
import {hiltonDocument} from './page.js';
import {hotelAccountProof} from './proof.js';
import {hiltonCatalogPage,type HiltonCatalog} from './native-catalog.js';
import {hiltonNativePrices} from './native-prices.js';
import {validHiltonNativePriceResult} from './native-prices-types.js';
import {validHiltonPriceRequest,priceResultMatchesRequest,nativeRequestBound,type HiltonPriceRequest,type HiltonPriceResult} from './price-protocol.js';
export function emptyPriceResult(req:HiltonPriceRequest,status:HiltonPriceResult['status'],phase:HiltonPriceResult['phase']='initialization'):HiltonPriceResult{
 return {kind:'hotel-prices-v1',status,phase,proof:req.expected,query:req.query,observedAt:Date.now(),resolvedDestination:null,hotels:[],catalogCount:0,plannedHotels:0,requestCount:0,bounded:true,nativeFailure:null,accountStage:null};
}
export function hiltonBookingURL(code:string,q:HiltonPriceRequest['query']):string{
 const url=new URL('https://www.hilton.com/en/book/reservation/rooms/');
 url.searchParams.set('ctyhocn',code);url.searchParams.set('arrivalDate',q.checkIn);url.searchParams.set('departureDate',q.checkOut);
 q.occupancy.forEach((r,i)=>url.searchParams.set('room'+(i+1)+'NumAdults',String(r.adults)));
 url.searchParams.set('displayCurrency',q.currency);return url.href;
}
export function hiltonPriceURLMatches(actual:string|undefined,expected:string):boolean{
 try{
  if(!actual)return false;const current=new URL(actual),wanted=new URL(expected);
  if(current.origin!==wanted.origin||current.origin!=='https://www.hilton.com'||current.pathname!==wanted.pathname||current.username||current.password)return false;
  for(const [key,value] of wanted.searchParams)if(current.searchParams.getAll(key).length!==1||current.searchParams.get(key)!==value)return false;
  return true;
 }catch{return false;}
}
export async function performHiltonPriceSearch(req:HiltonPriceRequest,api:HotelBrowserApi,signal:AbortSignal):Promise<{result:HiltonPriceResult;cleanupComplete:boolean}>{
 if(!validHiltonPriceRequest(req))throw new HotelFlowError('site-changed');
 const controller=new AbortController(),abort=()=>controller.abort();signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();
 const deadline=Date.now()+240000,timer=setTimeout(abort,240000),tabs=new HotelTabs(api,controller.signal);
 let phase:HiltonPriceResult['phase']='initialization',result=emptyPriceResult(req,'site-changed');
 const within=()=>Math.max(1,deadline-Date.now());
 async function identity(id:number){
  const end=Math.min(deadline,Date.now()+20000);let lastStage:HotelAccountStage|undefined;
  while(Date.now()<end){
   let state;try{state=await hotelBounded(tabs.inspect(id),Math.min(20000,end-Date.now()),controller.signal);}catch(error){if(error instanceof HotelFlowError&&error.reason==='timeout')throw new HotelFlowError('timeout',lastStage);throw error;}
   if(state.state==='pending')lastStage=state.stage;
   if(state.state==='authenticated'){const proof=await hotelAccountProof(req.expected.salt,state.identity);if(proof.identityDigest!==req.expected.identityDigest)throw new HotelFlowError('identity-mismatch');return;}
   if(state.state!=='pending')throw new HotelFlowError(state.state,state.stage);
   await hotelPause(150,controller.signal);
  }throw new HotelFlowError('timeout',lastStage);
 }
 async function pin(id:number,expectedURL:string,expectedDocument?:string){
  const t=await hotelBounded(api.tabs.get(id),2000,controller.signal);
  if(t.pendingUrl||t.url==='about:blank')return null;
  if(!hiltonPriceURLMatches(t.url,expectedURL))throw new HotelFlowError('site-changed');
  const found=await hotelBounded(api.scripting.executeScript({target:{tabId:id,...(expectedDocument?{documentIds:[expectedDocument]}:{})},injectImmediately:true,world:'ISOLATED',func:hiltonDocument,args:[]}),2500,controller.signal);
  if(found.length!==1||!found[0]?.documentId||expectedDocument&&found[0].documentId!==expectedDocument)throw new HotelFlowError('site-changed');
  if(found[0].result==='loading')return null;if(found[0].result!=='ready')throw new HotelFlowError('site-changed');
  const again=await hotelBounded(api.tabs.get(id),2000,controller.signal);
  return !again.pendingUrl&&hiltonPriceURLMatches(again.url,expectedURL)?found[0].documentId:null;
 }
 async function navigate(id:number,url:string){
  await hotelBounded(api.tabs.update(id,{url}),5000,controller.signal);
  const end=Math.min(deadline-25000,Date.now()+30000);
  while(Date.now()<end){const document=await pin(id,url);if(document)return document;await hotelPause(150,controller.signal);}
  throw new HotelFlowError('timeout');
 }
 try{
  await tabs.initialize();const tab=await tabs.open('home');phase='initial-account';await identity(tab);
  phase='catalog';const searchURL='https://www.hilton.com/en/search/?query='+encodeURIComponent(req.query.destination);
  const searchDocument=await navigate(tab,searchURL);let catalog:HiltonCatalog|undefined;const readyEnd=Math.min(deadline-25000,Date.now()+20000);
  while(Date.now()<readyEnd){
   const rows=await hotelBounded(api.scripting.executeScript({target:{tabId:tab,documentIds:[searchDocument]},injectImmediately:true,world:'MAIN',func:hiltonCatalogPage,args:[req.query.destination]}),17000,controller.signal);
   if(rows.length!==1||rows[0]?.documentId!==searchDocument||!rows[0].result||await pin(tab,searchURL,searchDocument)!==searchDocument)throw new HotelFlowError('site-changed');
   catalog=rows[0].result;if(catalog.status!=='pending')break;await hotelPause(150,controller.signal);
  }
  if(!catalog||catalog.status==='pending')throw new HotelFlowError('timeout');
  if(catalog.status!=='ok'){
   result=emptyPriceResult(req,catalog.status,phase);
   if(catalog.status==='destination-unverified')result.resolvedDestination=catalog.resolvedDestination;
  }else{
   result={...emptyPriceResult(req,'complete','completed'),resolvedDestination:catalog.resolvedDestination,catalogCount:catalog.hotels.length};
   const candidates=catalog.hotels.filter(h=>(!req.name||h.name.toLowerCase().includes(req.name.toLowerCase()))&&(!req.brand||h.brand.toLowerCase().includes(req.brand.toLowerCase())));
   const selected=candidates.slice(0,Math.min(req.scanLimit,10,Math.floor(120/nativeRequestBound(req.query))));
   result.plannedHotels=selected.length;
   for(const hotel of selected){
    if(within()<45000){result.status='partial';break;}
    phase='booking';const booking=hiltonBookingURL(hotel.code,req.query);const document=await navigate(tab,booking);
    phase='pricing';const {destination,...query}=req.query;
    const read=await hotelBounded(api.scripting.executeScript({target:{tabId:tab,documentIds:[document]},injectImmediately:true,world:'MAIN',func:hiltonNativePrices,args:[{...query,ctyhocn:hotel.code,timeoutMs:Math.max(1000,within()-25000)}]}),Math.max(1000,within()-23000),controller.signal);
    if(read.length!==1||read[0]?.documentId!==document||!validHiltonNativePriceResult(read[0].result)||await pin(tab,booking,document)!==document)throw new HotelFlowError('site-changed');
    const prices=read[0].result!;
    const fatal:{[key:string]:HiltonPriceResult['status']}={'session-required':'signed-out','account-changed':'identity-mismatch','access-denied':'access-denied','rate-limited':'rate-limited','challenge':'challenge','site-changed':'site-changed','query-unverified':'site-changed','oversized':'site-changed','config-unsupported':'site-changed','invalid-input':'site-changed'};
    if(fatal[prices.status]){result=emptyPriceResult(req,fatal[prices.status]!,phase);result.nativeFailure={status:prices.status,phase:prices.phase,...prices.reason?{reason:prices.reason}:{}};break;}
    result.hotels.push({...hotel,prices});result.requestCount+=prices.requestCount;
    if(!['complete','unavailable'].includes(prices.status))result.status='partial';
    if(prices.status==='timeout'||prices.coverage.some(c=>c.reason!==undefined))break;
   }
   if(['complete','partial'].includes(result.status)){
    phase='final-account';await tabs.navigate(tab,'home');await identity(tab);phase='completed';
    result.phase='completed';result.observedAt=Date.now();
    if(!priceResultMatchesRequest(result,req))throw new HotelFlowError('site-changed');
   }
  }
 }catch(error){result=emptyPriceResult(req,signal.aborted?'cancelled':Date.now()>=deadline?'timeout':error instanceof HotelFlowError?error.reason:'site-changed',phase);result.accountStage=error instanceof HotelFlowError?error.stage??null:null;}
 finally{clearTimeout(timer);signal.removeEventListener('abort',abort);}
 const cleanupComplete=await tabs.close();
 return {result:cleanupComplete?result:emptyPriceResult(req,'cleanup-failed','cleanup'),cleanupComplete};
}
