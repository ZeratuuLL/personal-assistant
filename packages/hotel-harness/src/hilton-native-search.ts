import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {Sessions} from './session.js';
import {HotelError} from './errors.js';
import {hasHotelConnection,readBoundHotelConnection,hotelBrowserError} from './browser-connection.js';
import {createHotelHost,type HotelHost} from '../../browser-extension/src/hotel/host.js';
import {priceResultMatchesRequest,type HiltonPriceRequest,type HiltonPriceResult} from '../../browser-extension/src/hotel/price-protocol.js';
import {hiltonBookingURL} from '../../browser-extension/src/hotel/price-flow.js';
import {normalizeHiltonNativeOffers,hiltonNativePaymentCoverage} from './hilton-native-offers.js';
import {aggregatePaymentCoverage} from './offers.js';
import type {HotelQuery,HotelOption,HotelResult,SearchCriteria} from './types.js';
import {validateQuery,validateCriteria,assertProviderQuerySupported} from './request.js';

export function hiltonResult(query:HotelQuery,raw:HiltonPriceResult,criteria:SearchCriteria,cached=false):HotelResult{
 const hotels:HotelOption[]=raw.hotels.map(h=>{
  const hotel:HotelOption={code:h.code,name:h.name,brand:h.brand,address:h.address,currency:query.currency,availability:h.prices.quotes.length?'OPEN':'UNVERIFIED',priceBasis:'unverified',
   roomLink:hiltonBookingURL(h.code,raw.query),scanned:true,roomsCapturedAt:new Date(raw.observedAt).toISOString(),roomsCached:cached,
   roomsCoverage:'One native room type per attempted rate strategy; returned selections cover the requested rooms and nights. Other room types and mixed-payment splits were not exhaustively checked.'};
  hotel.offers=normalizeHiltonNativeOffers(query,hotel,h.prices,criteria);
  hotel.paymentCoverage=hiltonNativePaymentCoverage(query,h.prices);
  if(!h.prices.quotes.length&&!['complete','unavailable'].includes(h.prices.status))hotel.roomsError=h.prices.status+' at '+h.prices.phase;
  return hotel;
 });
 const priced=hotels.filter(h=>h.offers?.length).length;
 return {version:5,query,resolvedDestination:raw.resolvedDestination??undefined,capturedAt:new Date(raw.observedAt).toISOString(),hotels,cached,
  coverage:`Bounded Hilton catalog: ${raw.catalogCount} returned; ${raw.plannedHotels} planned and ${hotels.length} scanned; ${priced} priced. ${raw.status==='partial'?'Some planned pricing did not complete. ':''}Catalog and room choices are not exhaustive. Prices may change before booking.`,
  paymentCoverage:aggregatePaymentCoverage(query,hotels),
  scan:{candidateHotels:raw.catalogCount,scannedHotels:hotels.length,pricedHotels:priced,eligibleHotels:hotels.filter(h=>h.offers?.some(o=>o.eligibility==='eligible')).length,
   scanLimit:raw.plannedHotels,truncated:raw.catalogCount>hotels.length,ranking:query.payments.includes('cash')?'cash total within priced set':query.payments.length===1&&query.payments[0]==='points'?'points within one loyalty program':'native payment alternatives; no price ranking',
   budgetUnverifiedOffers:hotels.reduce((sum,h)=>sum+(h.offers??[]).filter(o=>o.eligibility==='budget-unverified').length,0)}};
}
export async function searchHiltonOrdinary(query:HotelQuery,criteria:SearchCriteria&{refresh?:boolean;signal?:AbortSignal}={},dependencies:{sessions?:Sessions;hostFactory?:typeof createHotelHost}={}):Promise<HotelResult>{
 validateQuery(query);validateCriteria(criteria);
 if(query.source!=='hilton')throw new HotelError('INVALID_SEARCH');
 assertProviderQuerySupported(query);
 const sessions=dependencies.sessions??new Sessions();
 if(!hasHotelConnection('hilton',query.profile,sessions))throw new HotelError('HOTEL_BROWSER_SETUP_REQUIRED');
 const controller=new AbortController(),interrupt=()=>controller.abort(),signal=criteria.signal??controller.signal;
 if(!criteria.signal){process.once('SIGINT',interrupt);process.once('SIGTERM',interrupt);}
 try{return await sessions.locked('hilton',query.profile,async directory=>{
  const {connection,binding}=readBoundHotelConnection(directory,'hilton',query.profile);
  const {source,profile,...q}=query;
  const request:HiltonPriceRequest={source:'hilton',profile,action:'search-prices-v1',expected:{salt:binding.salt,identityDigest:binding.identityDigest},query:q,scanLimit:criteria.scanLimit??3,name:criteria.name??null,brand:criteria.brand??null};
  const bindingIdentity=JSON.stringify(binding),key=createHash('sha256').update(JSON.stringify([1,bindingIdentity,request])).digest('hex');
  const file=path.join(directory,'.hotel-cache','hilton-native',key+'.json');
  let cached:HiltonPriceResult|undefined;
  if(!criteria.refresh){
   try{const stat=fs.lstatSync(file);if(stat.isFile()&&!stat.isSymbolicLink()&&stat.size<=262144){const candidate=JSON.parse(fs.readFileSync(file,'utf8'));if(priceResultMatchesRequest(candidate,request)&&['complete','partial'].includes(candidate.status)&&Date.now()-candidate.observedAt>=0&&Date.now()-candidate.observedAt<900000)cached=candidate;}}catch{/* Read once from provider if absent/invalid. */}
  }
  if(cached)return hiltonResult(query,cached,criteria,true);
  let host:HotelHost|undefined,raw:HiltonPriceResult;
  try{host=await (dependencies.hostFactory??createHotelHost)(connection);await host.wait(signal);raw=await host.search(request,signal);}
  finally{await host?.close();}
  if(!priceResultMatchesRequest(raw!,request))throw new HotelError('UNEXPECTED_RESPONSE');
  if(!['complete','partial'].includes(raw!.status)){
   if(raw!.accountStage==='native-session-missing')throw new HotelError('HOTEL_SESSION_UNAVAILABLE','hilton-'+raw!.phase+'-native-session-missing');
   const code={ 'signed-out':'SIGNED_OUT','identity-mismatch':'IDENTITY_MISMATCH','access-denied':'ACCESS_DENIED','rate-limited':'ACCESS_DENIED',challenge:'VERIFICATION_REQUIRED','site-changed':'SITE_CHANGED','browser-required':'HOTEL_BROWSER_CONNECTION_REQUIRED','permission-required':'HOTEL_BROWSER_PERMISSION_REQUIRED',cancelled:'LOGIN_CANCELLED',timeout:'NETWORK_ERROR','network-error':'NETWORK_ERROR','cleanup-failed':'HOTEL_CLEANUP_FAILED','destination-unverified':'DESTINATION_AMBIGUOUS'} as const;
   throw new HotelError(code[raw!.status as keyof typeof code]??'SITE_CHANGED','hilton-'+raw!.phase+(raw!.accountStage?'-'+raw!.accountStage:'')+(raw!.nativeFailure?'-'+raw!.nativeFailure.status+'-'+raw!.nativeFailure.phase:'')+(raw!.status==='destination-unverified'&&raw!.resolvedDestination?': '+raw!.resolvedDestination:''));
  }
  if(JSON.stringify(readBoundHotelConnection(directory,'hilton',query.profile).binding)!==bindingIdentity)throw new HotelError('PROFILE_MISMATCH');
  const result=hiltonResult(query,raw!,criteria);
  fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});const temporary=file+'.'+randomUUID();
  try{fs.writeFileSync(temporary,JSON.stringify(raw!),{flag:'wx',mode:0o600});fs.renameSync(temporary,file);}finally{fs.rmSync(temporary,{force:true});}
  return result;
 });}catch(error){throw hotelBrowserError(error);}
 finally{if(!criteria.signal){process.removeListener('SIGINT',interrupt);process.removeListener('SIGTERM',interrupt);}}
}
