import {withVerifiedMarriottAccount} from './marriott-account-connect.js';
import {attestHotelResult} from './account-attestation.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {createHotelHost,HotelHostError,type HotelHost} from '../../browser-extension/src/hotel/host.js';
import {marriottPublicPricesMatch,marriottPublicStaticShell,type MarriottPointsPart,type MarriottRatesPart,type MarriottRoomPointsPart,type MarriottPublicPriceRequest,type MarriottPublicPriceResult} from '../../browser-extension/src/hotel/marriott-public-price-protocol.js';
import {loyaltyPrograms} from './quotes.js';
import {readMarriottPublicRoute} from './marriott-public-route.js';
import {readHotelDevelopmentConnection,hotelBrowserError} from './browser-connection.js';
import {Sessions} from './session.js';
import {HotelError} from './errors.js';
import {validateQuery,validateCriteria} from './request.js';
import {validateOffer,offerEligibility} from './offers.js';
import {marriottTimedDeadline,parseMarriottRoomOffers,parseMarriottRoomPoints,type MarriottRoomParseFailure,type MarriottRoomPointsParseFailure} from './marriott-room-offers.js';
import type {HotelQuery,HotelResult,SearchCriteria,HotelOffer,PaymentCoverage} from './types.js';
export function assertMarriottPublicQuery(query:HotelQuery):void {
 validateQuery(query);if(query.source!=='marriott')throw new HotelError('INVALID_INPUT');
 if(query.occupancy.length!==1||query.occupancy[0]!.adults<1||query.occupancy[0]!.adults>4||query.occupancy[0]!.childAges.length)throw new HotelError('OCCUPANCY_UNSUPPORTED');
 if(query.currency!=='USD')throw new HotelError('CURRENCY_UNSUPPORTED');
 // Cash and/or displayed points; points always run on top of an internal cash proof.
 if(!query.payments.length||query.payments.some(payment=>payment!=='cash'&&payment!=='points'))throw new HotelError('PAYMENT_UNSUPPORTED');
}
const pointsUnitDetail={'per-night':'per night as displayed','unverified':'displayed unit unverified'} as const;
const pointsReasonDetail:Record<MarriottPointsPart['reason']&string,string>={'cash-not-ready':'cash results were not proven first','controls-unverified':'the native Use Points/Awards control was not verified','actuation-unverified':'the native points selection was not confirmed','transition-unverified':'the website points results document was not verified','context-changed':'the points results document changed','readiness-expired':'points labels did not render in time','no-paired-points':'no displayed points label paired with a verified property','site-changed':'the points page shape was not recognized',
 'cash-pin-changed':'the cash results document changed before points selection','points-read-failed':'the points results document could not be read','points-page-changed':'the points page reported a changed document or address','header-mismatch':'the points page header did not match the requested stay','final-pin-changed':'the points results document changed after reading'};
const ratesReasonDetail:Record<MarriottRatesPart['reason'],string>={'cash-not-ready':'cash results were not proven first','link-not-found':'the hotel card showed no unique View Rates link','link-ambiguous':'the hotel card showed more than one View Rates link','context-changed':'the page changed during the room-rate lookup','navigation-unverified':'the rate link navigation was not confirmed','no-navigation':'the rate link did not open a new page','foreign-landing':'the rate link left www.marriott.com','sign-in-landing':'the rate link opened a sign-in page','landing-unverified':'the rate page did not settle in time','reader-pending':'the rate page was reached; its room rates are not read yet','header-mismatch':'the room page did not show the verified hotel, dates and occupancy','controls-unverified':'the room page tax or points controls were not the expected public controls','points-mode-active':'the room page was showing points, not cash','tax-toggle-unverified':'prices with taxes and fees could not be shown','room-missing':'no public room card with a View Rates button was found','room-replaced':'the selected room card was replaced and could not be found again','expand-unverified':'the selected room card did not settle into new text after View Rates','rates-unparsed':'taxes and fees were shown and the selected room card\'s text was captured but not parsed yet'};
const roomPointsReasonDetail:Record<MarriottRoomPointsPart['reason'],string>={'cash-not-ready':'cash results were not proven first','rates-not-reached':'the cash room step did not verify a room page','header-mismatch':'the room page did not show the verified hotel, dates and occupancy','points-control-unverified':'the required native points search controls were not available','points-actuation-unverified':'a native points search action was not confirmed','points-mode-unverified':'the room page did not settle in the site\'s points mode','landing-unverified':'the points mode did not settle on one room page','foreign-landing':'the points mode left www.marriott.com','room-missing':'no named reward room card with a View Rates button was found','room-replaced':'the reward room card was replaced and could not be found again','expand-unverified':'the reward room card did not settle into new text','context-changed':'the page changed during the room points lookup','timeout':'the room points step ran out of time','points-unparsed':'reward room text captured but not parsed yet'};
const roomParseDetail:Record<MarriottRoomParseFailure,string>={'room-unnamed':'the selected room card had no unique room name','rows-incomplete':'the room card text was incomplete','preface-mismatch':'the room card did not start with its name and one Hide Rates control','segment-shape':'a rate plan did not have the expected price, unit and fee lines','no-flexible-rate':'no member or non-member rate with a dated or timed free-cancellation line was shown'};
const rewardParseDetail:Record<MarriottRoomPointsParseFailure,string>={'room-unnamed':'the reward room card had no unique room name','rows-incomplete':'the reward room card text was incomplete','preface-mismatch':'the reward room card did not start with its name and one Hide Rates control','segment-shape':'a reward card segment was neither the displayed Member Rate points per stay nor a recognized cash rate','no-reward-rate':'no Member Rate reward with displayed points per stay and a dated or timed free-cancellation line was shown'};
// Accurate to the parsed rates: date-only deadlines, hotel-local cutoffs, or both.
function cancellationCoverage(deadlines:string[]):string {
 const timed=deadlines.filter(marriottTimedDeadline).length;
 return timed===0?'cancellation deadlines are dates as displayed (time of day and time zone not stated)':
  timed===deadlines.length?'cancellation cutoffs are hotel local times as displayed (UTC offset not stated)':
  'cancellation deadlines are as displayed: dates without a time of day, or hotel local times without a UTC offset';
}
export function normalizeMarriottPublicPrices(response:MarriottPublicPriceResult,query:HotelQuery,criteria:SearchCriteria={}):HotelResult {
 assertMarriottPublicQuery(query);validateCriteria(criteria);
 const action=response.kind==='marriott-public-prices-v1'?'search-public-prices-v1':'search-public-prices-direct-v1';
 const wantsCash=query.payments.includes('cash'),wantsPoints=query.payments.includes('points');
 const request:MarriottPublicPriceRequest={source:'marriott',profile:query.profile,action,query:{destination:query.destination,checkIn:query.checkIn,checkOut:query.checkOut,adults:query.occupancy[0]!.adults},scanLimit:criteria.scanLimit??40,...(Object.hasOwn(response,'points')?{points:true as const}:{}),...(Object.hasOwn(response,'rates')?{rates:true as const}:{}),...(Object.hasOwn(response,'roomPoints')?{roomPoints:true as const}:{})};
 if(!marriottPublicPricesMatch(response,request)||response.status!=='ready')throw new HotelError('UNEXPECTED_RESPONSE');
 // Room points never travel without a points request, and are never a price yet.
 if(response.roomPoints&&!wantsPoints)throw new HotelError('UNEXPECTED_RESPONSE');
 // Room rates (first verified hotel only): the selected room card's text becomes offers
 // only through the strict parser; any other outcome stays a finite status.
 const rates=response.rates,first=response.page!.properties[0]!.name;
 const parsed=wantsCash&&rates?.reason==='rates-unparsed'&&rates.room&&query.occupancy[0]!.adults<=3?parseMarriottRoomOffers(rates.room,query):null;
 const roomRates=!wantsCash||!rates?'':parsed?.status==='parsed'?` Room rates for ${first} (${parsed.room}): ${parsed.rates.length} flexible stay total(s) read from the room page with taxes and fees shown`+(parsed.skipped?`; ${parsed.skipped} other displayed rate plan(s) not normalized`:'')+'; other room types not read.':
  parsed?` Room rates for ${first}: not normalized (${roomParseDetail[parsed.reason]}).`:
  ` Room rates for ${first}: not read (${ratesReasonDetail[rates.reason]}${rates.landing?'; landing '+rates.landing.pathClass:''}).`;
 const roomOffers=parsed?.status==='parsed';
 const capturedAt=new Date(response.page!.observedAt).toISOString();
 // Card points run only on the direct path; room points may run on either path's room page.
 const points=wantsPoints?response.points??{status:'unverified' as const,reason:null,properties:[]}:null;
 const pointsByName=new Map((points?.properties??[]).map(item=>[item.name,item]));
 const roomPoints=response.roomPoints;
 // Reward room points (first verified hotel only): the reward card's text becomes offers
 // only through the strict points parser; no cash part is ever attached to them.
 const reward=wantsPoints&&roomPoints?.reason==='points-unparsed'&&roomPoints.room&&query.occupancy[0]!.adults<=3?parseMarriottRoomPoints(roomPoints.room,query):null;
 const rewardRead=reward?.status==='parsed'?reward:null;
 const rewardDetail=rewardRead?`Reward room points for ${first} (${rewardRead.room}, ${rewardRead.match==='cash-room'?'the same room as the cash room rates':'a different room from the cash room rates'}): ${rewardRead.rates.length} flexible reward rate(s) as displayed "Points / Stay" for the full stay; additional cash taxes/fees unverified; other reward rooms not read`:null;
 const pointsCoverage:PaymentCoverage['points']=!points?{status:'not-requested'}:rewardDetail?{status:'available',detail:rewardDetail}:reward&&reward.status!=='parsed'?{status:'unverified',detail:`Room points for ${first}: the site's points mode was on and a reward room was read, but its reward rates were not normalized (${rewardParseDetail[reward.reason]})`}:roomPoints?{status:'unverified',detail:roomPoints.room?`Room points for ${first}: the site's points mode was on and ${roomPoints.room.match==='cash-room'?'the same room':'another room ('+roomPoints.room.name+')'} was read, but reward rates are not parsed yet`+(roomPoints.reason==='points-unparsed'?'':' and the card text did not settle into new text'):'Room points not read: '+roomPointsReasonDetail[roomPoints.reason]}:points.status==='captured'?{status:'available',detail:`Displayed Marriott Bonvoy points for ${points.properties.length} verified properties; unit as displayed; final stay total unverified`}:{status:'unverified',detail:'Points not captured: '+(points.reason?pointsReasonDetail[points.reason]:rates?'displayed card points are paused while hotel room rates are read':'the points step runs only on the direct results path')};
 const payments:PaymentCoverage={cash:wantsCash?{status:'available',detail:roomOffers?`Room stay totals with taxes and all fees included as displayed for one room type at ${first}; public nightly-from cash for other hotels`:'Public nightly-from cash; final stay total unverified'}:{status:'not-requested'},points:pointsCoverage,cash_points:{status:'not-requested'}};
 const scope=(unit:HotelOffer['scope']['unit'])=>({unit,occupancy:structuredClone(query.occupancy),checkIn:query.checkIn,checkOut:query.checkOut});
 const hotels=response.page!.properties.flatMap((property,index)=>{
  const code='marriott-'+createHash('sha256').update(property.name).digest('hex').slice(0,16),offers:HotelOffer[]=[],shown=pointsByName.get(property.name);
  // Actual room stay totals come first, ahead of the hotel's nightly-from headline card.
  const roomRead=index===0&&parsed?.status==='parsed'?parsed:null,roomAt=roomRead?new Date(rates!.room!.observedAt).toISOString():capturedAt;
  if(roomRead)roomRead.rates.forEach((rate,i)=>offers.push({id:`${code}:room:${roomRead.roomCode}:${i}`,payment:'cash',rateCode:`marriott-room-${i}-${rate.title.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,60)}`,rateName:rate.title,productLabel:`Room rate (${rate.audience})`,
   rooms:[{code:roomRead.roomCode,name:roomRead.room,quantity:1}],scope:scope('all_rooms_stay'),cancellation:{refundable:true,description:rate.cancellation,deadline:rate.deadline},sourceLink:property.reference,capturedAt:roomAt,
   cash:{currency:'USD',amount:rate.total,total:rate.total,taxesIncluded:'included',feesIncluded:'included',mandatoryCharges:'verified',charges:[],feeInformation:[]},
   marriottRoomPrice:{source:'marriott',surface:'room-rate-list',totalLabel:'Total Per Room',feeStatement:'Taxes and all fees included',audienceLabel:rate.audience},eligibility:'eligible'}));
  if(wantsCash)offers.push({id:code+':nightly-from',payment:'cash',rateCode:'public-nightly-from',rateName:'Displayed nightly-from',productLabel:'Public nightly-from cash',rooms:[],scope:scope('per_room_night'),cancellation:{},sourceLink:property.reference,capturedAt,cash:{currency:'USD',amount:property.amount,taxesIncluded:'unverified',feesIncluded:'unverified',mandatoryCharges:'unverified',charges:[],feeInformation:[]},eligibility:'eligible'});
  // Reward room points follow the unchanged cash offers: the displayed stay points only.
  const rewardRoom=index===0?rewardRead:null;
  if(rewardRoom)rewardRoom.rates.forEach((rate,i)=>offers.push({id:`${code}:room-points:${rewardRoom.roomCode}:${i}`,payment:'points',rateCode:`marriott-room-points-${i}-${rate.title.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,60)}`,rateName:rate.title,productLabel:'Reward room rate (Member Rate)',
   rooms:[{code:rewardRoom.roomCode,name:rewardRoom.room,quantity:1}],scope:scope('all_rooms_stay'),cancellation:{refundable:true,description:rate.cancellation,deadline:rate.deadline},sourceLink:property.reference,capturedAt:new Date(roomPoints!.room!.observedAt).toISOString(),
   points:{program:loyaltyPrograms.marriott,amount:rate.points},
   marriottRoomPoints:{source:'marriott',surface:'room-rate-list',unitLabel:'Points / Stay',audienceLabel:'Member Rate',roomMatch:rewardRoom.match},eligibility:'eligible'}));
  // Paired by the verified property name only; the unit stays as displayed.
  if(shown)offers.push({id:code+':displayed-points',payment:'points',rateCode:'public-displayed-points',rateName:'Displayed points ('+pointsUnitDetail[shown.unit]+')',productLabel:'Displayed points',rooms:[],scope:scope(shown.unit==='per-night'?'per_room_night':'unverified'),cancellation:{},sourceLink:property.reference,capturedAt,points:{program:loyaltyPrograms.marriott,amount:shown.points},eligibility:'eligible'});
  if(!offers.length)return [];
  for(const offer of offers){validateOffer(offer,query);offer.eligibility=offerEligibility(offer,criteria);}
  const hotelPayments:PaymentCoverage={...payments,cash:!wantsCash?{status:'not-requested'}:roomRead?{status:'available',detail:'Room stay totals with taxes and all fees included as displayed for one room type; the nightly-from headline is a separate per-night card figure'}:{status:'available',detail:'Public nightly-from cash; final stay total unverified'},points:!points?{status:'not-requested'}:rewardRoom?{status:'available',detail:rewardDetail!}:shown?{status:'available',detail:'Displayed Marriott Bonvoy points; '+pointsUnitDetail[shown.unit]+'; final stay total unverified'}:rewardRead?{status:'unverified',detail:`Reward room points were read only for ${first}`}:pointsCoverage.status==='available'?{status:'unverified',detail:'No displayed points label paired with this property'}:pointsCoverage};
  const roomsCoverage=roomRead?`Room ${roomRead.room}: ${roomRead.rates.length} flexible rate(s) with displayed stay totals; the provider states taxes and all fees are included (no breakdown shown); ${cancellationCoverage(roomRead.rates.map(rate=>rate.deadline))}. Other room types`+(roomRead.skipped?` and ${roomRead.skipped} other rate plan(s) (prepay, package or other terms)`:'')+' not normalized. The nightly-from headline is a separate per-night card figure, not a stay total. Reference links are not booking links or reproducible quote guarantees.':
   rewardRoom?'Reference links are not booking links or reproducible quote guarantees.':'Room type, cancellation, taxes and fees unverified. Reference links are not booking links or reproducible quote guarantees.';
  const rewardCoverage=rewardRoom?` Reward room ${rewardRoom.room} (${rewardRoom.match==='cash-room'?'same room as the cash rates':'a different room from the cash rates'}): ${rewardRoom.rates.length} flexible reward rate(s) with displayed points for the full stay; additional cash taxes/fees for the reward stay unverified (none are taken from the cash rates); ${cancellationCoverage(rewardRoom.rates.map(rate=>rate.deadline))}.`+(rewardRoom.skipped?` ${rewardRoom.skipped} other segment(s) on the reward card (cash, restricted or package) not normalized as reward rates.`:''):'';
  return [{code,name:property.name,address:'',brand:'',currency:'USD',availability:'public displayed rate',priceBasis:'unverified' as const,offers,paymentCoverage:hotelPayments,scanned:true,rooms:[],roomsCapturedAt:!roomRead&&rewardRoom?new Date(roomPoints!.room!.observedAt).toISOString():roomAt,roomsCached:false,roomsCoverage:roomsCoverage+rewardCoverage,roomLink:property.reference}];
 });
 const budgetUnverifiedOffers=hotels.reduce((n,h)=>n+h.offers.filter(offer=>offer.eligibility==='budget-unverified').length,0);
 const paymentText=(wantsCash?(roomOffers?'Room stay totals for '+first+' plus public nightly-from cash':'Public nightly-from cash'):'')+(wantsCash&&wantsPoints?'; ':'')+(wantsPoints?(rewardRead?'reward room points for the full stay at '+first+' (additional cash taxes/fees unverified)':points?.status==='captured'?'displayed points paired by verified property name (no stay total)':'points not captured'):'')+'; identity and rate audience unverified.';
 return {version:6,accountContext:'identity-unverified',rateAudience:'unverified',query:structuredClone(query),capturedAt,hotels,cached:false,paymentCoverage:payments,coverage:`Captured ${response.page!.propertyCount} distinct paired properties from ${response.page!.candidateCount} public rate anchors. `+'Requested location text matches the rendered destination field; precise geographic resolution unverified. Requested dates and occupancy verified in URL and rendered header. '+paymentText+(response.page!.documentRead==='replacement'?' Prices were read from one verified replacement results document.':'')+(response.page!.failures.length?' Partial card failures: '+response.page!.failures.map(f=>`${f.reason} ${f.count}`).join('; ')+'.':'')+roomRates,scan:{candidateHotels:response.page!.propertyCount,scannedHotels:response.page!.properties.length,pricedHotels:hotels.length,eligibleHotels:hotels.filter(h=>h.offers.some(offer=>offer.eligibility==='eligible')).length,scanLimit:criteria.scanLimit??40,truncated:response.page!.truncated,ranking:'native payment alternatives; no price ranking',budgetUnverifiedOffers}};
}
// Raw readers consume the connection already locked and verified by the account
// connector. They never acquire locks or substitute another browser profile.
async function readMarriottPrices(query:HotelQuery,criteria:SearchCriteria,dependencies:{connection:Parameters<typeof createHotelHost>[0];signal:AbortSignal;hostFactory?:typeof createHotelHost}):Promise<HotelResult>{
 const {connection,signal}=dependencies;
 if(signal.aborted)throw new HotelError('HOTEL_SEARCH_CANCELLED');
 try{
  // Either path reaches the first verified hotel's own rate page after proven cash.
  // Displayed card points are paused: the request never carries both steps. Room points
  // (the room page's own points mode) are requested only when points are wanted.
  let request:MarriottPublicPriceRequest={source:'marriott',profile:query.profile,action:'search-public-prices-direct-v1',query:{destination:query.destination,checkIn:query.checkIn,checkOut:query.checkOut,adults:query.occupancy[0]!.adults},scanLimit:criteria.scanLimit??40,rates:true,...(query.payments.includes('points')?{roomPoints:true as const}:{})};
  let host:HotelHost|undefined,response:MarriottPublicPriceResult,directStaticShell:MarriottPublicPriceResult|undefined;
  try{
   host=await (dependencies.hostFactory??createHotelHost)(connection);await host.wait(signal);response=await host.marriottPublicPrices(request,signal);
   if(!marriottPublicPricesMatch(response,request))throw new HotelError('UNEXPECTED_RESPONSE');
   if(response.status!=='ready'&&response.page!==null&&marriottPublicStaticShell(response.page)){
    directStaticShell=response;
    // The home-form fallback keeps `rates`/`roomPoints`: they run on its own verified cash
    // document. Card `points` stay direct-only (never sent with `rates` anyway).
    const {points:_points,...fallback}=request;request={...fallback,action:'search-public-prices-v1'};
    response=await host.marriottPublicPrices(request,signal);
   }
  }finally{await host?.close();}
  if(!marriottPublicPricesMatch(response!,request))throw new HotelError('UNEXPECTED_RESPONSE');
  if(response!.status!=='ready'){
   const fallback=directStaticShell?response!:undefined;
   const retainDirectShell=directStaticShell!==undefined&&['site-changed','selection-unverified','timeout','network-error'].includes(response!.status);
   const reported=retainDirectShell?directStaticShell!:response!;
   if(reported.status==='ready')throw new HotelError('UNEXPECTED_RESPONSE');
   const codes={'destination-ambiguous':'DESTINATION_AMBIGUOUS','selection-unverified':'SITE_CHANGED','query-unverified':'SITE_CHANGED','pricing-unavailable':'PRICING_UNAVAILABLE','access-denied':'ACCESS_DENIED','rate-limited':'ACCESS_DENIED',challenge:'VERIFICATION_REQUIRED','site-changed':'SITE_CHANGED','browser-required':'HOTEL_BROWSER_CONNECTION_REQUIRED','permission-required':'MARRIOTT_PUBLIC_PERMISSION_REQUIRED',cancelled:'HOTEL_SEARCH_CANCELLED',timeout:'HOTEL_SEARCH_TIMEOUT','network-error':'NETWORK_ERROR','cleanup-failed':'HOTEL_CLEANUP_FAILED'} as const;
	   const staticShell=reported.page!==null&&marriottPublicStaticShell(reported.page),code=staticShell?'SITE_CHANGED':codes[reported.status];
   const d=reported.diagnostic,fd=fallback?.diagnostic;
   const fallbackStep=retainDirectShell&&fallback?'|fallback:'+(fd?.stage??fallback.status)+(fd?.selection?`:${fd.selection.stage}:${fd.selection.reason}`:''):'';
   const directStep=directStaticShell&&!retainDirectShell?'|direct:static-shell':'';
   const step=staticShell?'marriott-public-static-shell'+fallbackStep:'marriott-public-'+reported.status+(d?`:stage=${d.stage}:elapsedMs=${d.elapsedMs}:stageElapsedMs=${d.stageElapsedMs}`:'')+directStep;
	   const error=new HotelError(code,step),page=reported.page;
   if(reported.choices.length)error.message+=' Offered choices: '+reported.choices.join(' | ')+'.';
	   if(staticShell)error.message+=' Marriott returned an HTTP-success document without the verified destination control or rate structures after bounded background observation. No prices or availability are claimed; repeat the search later using the connected Chrome profile.';
   if(page){
    const r=page.readiness;
    error.message+=` Proof: destination ${page.destinationProof}; readiness ${r.destination}; wait ${r.wait}; waitMs ${r.waitMs}; passes ${r.passes}; hintSamples ${r.hintSamples}; pauseOvershoot ${r.pauseOvershootClass}; window ${r.window??'not-set'}; destinationHint ${r.destinationHint}; rateHint ${r.rateHint}.`;
    if(page.failures.length)error.message+=' Card failures: '+page.failures.map(f=>`${f.reason} ${f.count}`).join('; ')+'.';
   }
   if(page?.documentRead==='replacement'||d?.priceRead?.documentRead==='replacement')error.message+=' Read attempt: replacement results document; previous document evidence discarded.';
   if(reported.failureContext)error.message+=' Failure context: '+reported.failureContext.status+'.';
   try{
    const directory=fs.mkdtempSync(path.join(os.tmpdir(),'marriott-public-prices-'));fs.chmodSync(directory,0o700);
    const file=path.join(directory,'observation.json');fs.writeFileSync(file,JSON.stringify(fallback?{direct:reported,fallback}:reported),{flag:'wx',mode:0o600});
    error.message+=' Public-price diagnostic: '+file;
   }catch{error.message+=' Public-price diagnostic could not be saved.';}
   throw error;
  }
  const result=normalizeMarriottPublicPrices(response!,query,criteria);
  // The reached rate page's sanitized capture and room text stay private on this device.
  if(response!.rates?.context||response!.rates?.room||response!.roomPoints?.room){
   try{
    const directory=fs.mkdtempSync(path.join(os.tmpdir(),'marriott-rate-landing-'));fs.chmodSync(directory,0o700);
    // One private file: the cash rates part alone, or both parts when room points ran.
    const file=path.join(directory,'landing.json');fs.writeFileSync(file,JSON.stringify(response!.roomPoints?{rates:response!.rates,roomPoints:response!.roomPoints}:response!.rates),{flag:'wx',mode:0o600});
    result.coverage+=' Rate page capture: '+file;
   }catch{result.coverage+=' Rate page capture could not be saved.';}
  }
  return result;
 }catch(error){if(error instanceof HotelHostError&&(error.reason==='timeout'||error.reason==='cancelled'))throw new HotelError(error.reason==='timeout'?'HOTEL_SEARCH_TIMEOUT':'HOTEL_SEARCH_CANCELLED','marriott-public-transport-'+error.reason);throw hotelBrowserError(error);}
}
export async function searchMarriottOrdinary(query:HotelQuery,criteria:SearchCriteria={},dependencies:NonNullable<Parameters<typeof withVerifiedMarriottAccount>[2]>={}):Promise<HotelResult>{
 assertMarriottPublicQuery(query);validateCriteria(criteria);query=structuredClone(query);criteria=structuredClone(criteria);
 try{
 const verified=await withVerifiedMarriottAccount(query.profile,(context,signal)=>readMarriottPrices(query,criteria,{connection:context.connection,signal,hostFactory:dependencies.hostFactory}),{...dependencies,onHumanLogin:dependencies.onHumanLogin??(message=>console.error(message))});
 return attestHotelResult(verified.value,verified.provenance);
 }catch(error){if(error instanceof HotelError&&error.code==='LOGIN_CANCELLED')throw new HotelError('HOTEL_SEARCH_CANCELLED');throw error;}
}
