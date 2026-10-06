import {hotelName,hotelDisplayOrder} from './hotel-display.js';
import {validHotelAccountAttestation} from './account-attestation.js';
import {searchMarriottOrdinary} from './marriott-public-search.js';
import {searchHyattOrdinary} from './hyatt-public-search.js';
import {searchHiltonOrdinary} from './hilton-native-search.js';
import {searchIhgOrdinary,validateIhgOrdinarySearch} from './ihg-ordinary-search.js';
import {resolveBackground} from './browser.js';
import {hotelBinding,hotelBrowser,verifyHotelAccount,bindingProvenance} from './account.js';
import {withHotelRecovery,withIhgRecovery} from './recovery.js';
import type {HotelQuery,HotelOffer,HotelOption,HotelResult,SearchCriteria} from './types.js';
export type {HotelQuery,HotelOption,HotelResult} from './types.js';
export {parseHotels,searchPage,searchParametersMatch,waitForSearchNavigation,resolveDestination,roomURL} from './providers/ihg.js';
import {hotelProvider} from './providers/registry.js';
import {hotelSourceCatalog} from './sources.js';
import {withObservedHotelPage} from './provider-session.js';
import {validateRooms,renderCashQuote} from './quotes.js';
import fs from 'node:fs';
import path from 'node:path';
import {createHash, randomUUID} from 'node:crypto';
import {HotelError, Sessions, launchBrowser, closeBrowser, requireCleanSession, withWorkingPage, waitForHotelSession} from './session.js';
import {validateQuery,validateCriteria,assertProviderQuerySupported,occupancyLabel} from './request.js';
export {validateQuery} from './request.js';
import {normalizeHotelOffers,paymentCoverage,aggregatePaymentCoverage,rankEligibleOffers,projectOffers,renderOffers,validateOffer,budgetUnverifiedLine} from './offers.js';

const parserVersion=8;
export const roomCacheVersion=7;
// Authentication adapters and observed navigation do not establish rate retrieval.
// Keep search capability explicit at this service boundary until a provider has a
// working dated-result/room parser; incomplete providers must not recover login.
const searchImplemented:Record<HotelQuery['source'],boolean>={ihg:true,hilton:false,marriott:false,hyatt:false};
export function roomCacheKey(query:HotelQuery,provenance:string,hotelCode:string):string {
  return cacheKey(query,provenance)+'-'+createHash('sha256').update(hotelCode).digest('hex');
}
function readCachedJSON(file:string):any {
  try{return JSON.parse(fs.readFileSync(file,'utf8'));}catch{return undefined;}
}
export function validateHotelResult(result:HotelResult,query:HotelQuery):void {
 if(query.source==='marriott'||query.source==='hyatt'){
  if(!validHotelAccountAttestation(result,query))throw new HotelError('SITE_CHANGED','hotel-account-attestation');
  const {accountProvenance,...raw}=result;
  validateUnattestedHotelResult({...raw,version:6,accountContext:'identity-unverified'},query);
  return;
 }
 validateUnattestedHotelResult(result,query);
}
export function validateUnattestedHotelResult(result:HotelResult,query:HotelQuery):void {
  const publicSource=query.source==='marriott'||query.source==='hyatt';
  if(!result||result.version!==(publicSource?6:5)||publicSource&&(result.accountContext!=='identity-unverified'||result.rateAudience!=='unverified'||result.cached!==false)||!result.query||!Array.isArray(result.query.payments)||
     queryIdentity(result.query)!==queryIdentity(query)||
     !Array.isArray(result.hotels)||!Number.isFinite(Date.parse(result.capturedAt))||typeof result.coverage!=='string')throw new HotelError('SITE_CHANGED','hotel-result');
  const seen=new Set<string>();let roomHotels=0;
  for(const hotel of result.hotels){
    if(!hotel||typeof hotel.code!=='string'||!hotel.code||seen.has(hotel.code)||typeof hotel.name!=='string'||typeof hotel.brand!=='string'||
       !/^(?:[A-Z]{3}|unknown)$/.test(hotel.currency)||hotel.priceBasis!=='unverified')throw new HotelError('SITE_CHANGED','hotel-result');
    if(publicSource){
      const offers=hotel.offers;
      if(hotel.brand!==''||hotel.currency!=='USD'||!Array.isArray(offers)||!offers.length||hotel.rooms?.length||offers.some(offer=>!offer||!query.payments.includes(offer.payment)))throw new HotelError('SITE_CHANGED','hotel-result');
      if(query.source==='hyatt'){
        const cards=offers.filter(offer=>!offer.nativePrice),native=offers.filter(offer=>offer.nativePrice);
        if(cards.length>2||native.length>6||new Set(cards.map(offer=>offer.payment)).size!==cards.length||cards.some(offer=>offer.scope?.unit!==(query.occupancy.length===2?'unverified':'per_room_night'))||new Set(offers.map(offer=>offer.id)).size!==offers.length||native.some(offer=>hotel.code!=='hyatt-'+offer.nativePrice!.propertyCode))throw new HotelError('SITE_CHANGED','hotel-result');
      }else{
       // At most one public cash offer per room night, plus (Marriott only) at most one
       // displayed points offer whose unit is per room night or unverified. Marriott room
       // stay totals (strict provenance) are separate and on one hotel per result: cash
       // room rates of one room type, and reward room points of one room type (the same
       // room or another one, each kept as its own room selection).
       const room=offers.filter(offer=>offer.marriottRoomPrice!==undefined),reward=offers.filter(offer=>offer.marriottRoomPoints!==undefined),cards=offers.filter(offer=>offer.marriottRoomPrice===undefined&&offer.marriottRoomPoints===undefined);
       const group=(list:HotelOffer[],payment:'cash'|'points')=>list.length>12||new Set(list.map(offer=>JSON.stringify(offer.rooms))).size!==1||list.some(offer=>offer.payment!==payment||offer.scope?.unit!=='all_rooms_stay');
       if((room.length||reward.length)&&(query.source!=='marriott'||roomHotels++>0||room.length&&group(room,'cash')||reward.length&&group(reward,'points')||room.some(offer=>offer.marriottRoomPoints!==undefined)))throw new HotelError('SITE_CHANGED','hotel-result');
       const cash=cards.filter(offer=>offer.payment==='cash'),points=cards.filter(offer=>offer.payment==='points');
       if(cash.length>1||points.length>1||cash.length+points.length!==cards.length||points.length&&query.source!=='marriott'||new Set(offers.map(offer=>offer.id)).size!==offers.length||offers.some(offer=>offer.nativePrice)||
        cash.some(offer=>offer.scope?.unit!=='per_room_night')||points.some(offer=>offer.productLabel!=='Displayed points'||!['per_room_night','unverified'].includes(String(offer.scope?.unit))))throw new HotelError('SITE_CHANGED','hotel-result');
      }
      for(const offer of offers)validateOffer(offer,query);
    }
    seen.add(hotel.code);
  }
  const scan=result.scan;
  if(scan&&(scan.candidateHotels===null||scan.scannedHotels===null||scan.captures!==undefined)){
    const count=(value:unknown):value is number=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=0;
    const captures=scan.captures;
    if(query.source!=='hyatt'||query.payments.length!==2||!query.payments.includes('cash')||!query.payments.includes('points')||scan.candidateHotels!==null||scan.scannedHotels!==null||!Array.isArray(captures)||captures.length!==2||captures.some(capture=>!capture||typeof capture!=='object'||!['cash','points'].includes(capture.payment)||!count(capture.candidateHotels)||!count(capture.scannedHotels)||capture.scannedHotels>capture.candidateHotels||capture.scannedHotels>scan.scanLimit||typeof capture.truncated!=='boolean'||!Number.isFinite(Date.parse(capture.capturedAt)))||new Set(captures.map(capture=>capture.payment)).size!==2||scan.pricedHotels!==result.hotels.length||scan.eligibleHotels!==result.hotels.filter(hotel=>hotel.offers?.some(offer=>offer.eligibility==='eligible')).length||scan.budgetUnverifiedOffers!==result.hotels.reduce((sum,hotel)=>sum+(hotel.offers??[]).filter(offer=>offer.eligibility==='budget-unverified').length,0))throw new HotelError('SITE_CHANGED','hotel-capture-counts');
  }
}
function queryIdentity(query:HotelQuery):string {return JSON.stringify([query.source,query.profile,query.destination,query.checkIn,query.checkOut,query.occupancy,query.currency,[...query.payments].sort()]);}
export function cacheKey(query: HotelQuery,provenance=""): string {
  return createHash('sha256').update(JSON.stringify([parserVersion,provenance,queryIdentity(query)])).digest('hex');
}
async function searchSummary(query: HotelQuery, options: {headed?: boolean; background?: boolean; refresh?: boolean;provenance:string}): Promise<HotelResult> {
  validateQuery(query);
  const provider=hotelProvider(query.source);
  const file = path.join(new Sessions().ensure(query.source,query.profile),'.hotel-cache','cache',cacheKey(query,options.provenance)+'.json');
  if (!options.refresh && fs.existsSync(file)) {
    const result = readCachedJSON(file) as HotelResult|undefined;
    if(result){
      const age = Date.now()-Date.parse(result.capturedAt);
      try {validateHotelResult(result,query);if(age>=0&&age<15*60000)return {...result,cached:true};}catch{/* Invalid cache requires a fresh provider read. */}
    }
  }
  const result = await new Sessions().locked(query.source,query.profile,async directory => {
    const browser=hotelBrowser(directory,query.profile,options.provenance,query.source);
    if(options.background)requireCleanSession(browser);
    const context = await launchBrowser(browser, !options.headed,!!options.background);
    context.setDefaultTimeout(15000);
    try {
      return await withWorkingPage(context,async page => withObservedHotelPage(provider,page,async()=>{
        const response = await page.goto(provider.homeURL,{waitUntil:'domcontentloaded',timeout:45000});
        if ([403,429].includes(response?.status() ?? 0)) throw new HotelError('ACCESS_DENIED');
        if (response?.status() !== 200) throw new HotelError('NETWORK_ERROR');
        await waitForHotelSession(provider,context,false,15000,500,page);
        await verifyHotelAccount(page,directory,query.profile,options.provenance,query.source);
        const result=await provider.search(page,query);
        validateHotelResult(result,query);
        await verifyHotelAccount(page,directory,query.profile,options.provenance,query.source);
        return result;
      }));
    } finally {await closeBrowser(context);}
  });
  fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});
  const temporary=file+'.'+randomUUID();
  try {fs.writeFileSync(temporary,JSON.stringify(result),{mode:0o600,flag:'wx'});fs.renameSync(temporary,file);}
  finally {if(fs.existsSync(temporary))fs.unlinkSync(temporary);}
  return result;
}
async function searchHotelsOnce(query:HotelQuery,options:SearchCriteria&{headed?:boolean;background?:boolean;refresh?:boolean}={}):Promise<HotelResult>{
  validateQuery(query);
  const provider=hotelProvider(query.source);
  const directory=new Sessions().ensure(query.source,query.profile);
  const provenance=bindingProvenance(hotelBinding(directory,query.profile,query.source));
  const scope={...options,provenance};
  const result=await searchSummary(query,scope);
  const candidates=filterHotels(result,{name:options.name,brand:options.brand,limit:Number.MAX_SAFE_INTEGER});
  const selected=candidates.slice(0,options.scanLimit??10);
  const pending:HotelOption[]=[];
  const roomFile=(code:string)=>path.join(directory,'.hotel-cache','room-cache',roomCacheKey(query,provenance,code)+'.json');
  for(const hotel of selected){
    const file=roomFile(hotel.code);
    if(!options.refresh && fs.existsSync(file)){
      const saved=readCachedJSON(file);
      const age=Date.now()-Date.parse(saved?.capturedAt);
      if(saved?.version===roomCacheVersion && typeof saved.pointsChecked==='boolean' && saved.code===hotel.code && saved.key===cacheKey(query,provenance) && age>=0 && age<15*60000 && Array.isArray(saved.rooms)){
        try{validateRooms(saved.rooms,query.currency,query);}catch{if(hotel.availability==='OPEN')pending.push(hotel);continue;}
        hotel.rooms=saved.rooms;hotel.pointsChecked=saved.pointsChecked;hotel.pointsError=saved.pointsError;hotel.roomsCoverage=saved.coverage;hotel.roomsCapturedAt=saved.capturedAt;hotel.roomsCached=true;continue;
      }
    }
    if(hotel.availability==='OPEN')pending.push(hotel);
  }
  if(pending.length)await new Sessions().locked(query.source,query.profile,async directory=>{
    const browser=hotelBrowser(directory,query.profile,provenance,query.source);
    if(options.background)requireCleanSession(browser,!result.cached);
    const context=await launchBrowser(browser,!options.headed,!!options.background);context.setDefaultTimeout(15000);
    try{await withWorkingPage(context,async page=>withObservedHotelPage(provider,page,async()=>{
      const response=await page.goto(provider.homeURL,{waitUntil:'domcontentloaded',timeout:45000});
      if([403,429].includes(response?.status()??0))throw new HotelError('ACCESS_DENIED');
      if(response?.status()!==200)throw new HotelError('NETWORK_ERROR');
      await waitForHotelSession(provider,context,false,15000,500,page);
      await verifyHotelAccount(page,directory,query.profile,provenance,query.source);
      for(const hotel of pending){
        try{
          await verifyHotelAccount(page,directory,query.profile,provenance,query.source);
          const loaded=await provider.loadRooms(page,query,hotel,result.resolvedDestination??query.destination);
          validateRooms(loaded.rooms,query.currency,query);
          if(typeof loaded.pointsChecked!=='boolean')throw new HotelError('SITE_CHANGED','points-coverage');
          await verifyHotelAccount(page,directory,query.profile,provenance,query.source);
          hotel.rooms=loaded.rooms;hotel.pointsChecked=loaded.pointsChecked;hotel.pointsError=loaded.pointsError;
          hotel.roomsCoverage=loaded.coverage;
          hotel.roomsCapturedAt=new Date().toISOString();hotel.roomsCached=false;
          const file=roomFile(hotel.code);fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});
          const temporary=file+'.'+randomUUID();
          try{fs.writeFileSync(temporary,JSON.stringify({version:roomCacheVersion,key:cacheKey(query,provenance),code:hotel.code,capturedAt:hotel.roomsCapturedAt,rooms:hotel.rooms,pointsChecked:hotel.pointsChecked,pointsError:hotel.pointsError,coverage:hotel.roomsCoverage}),{mode:0o600,flag:'wx'});fs.renameSync(temporary,file);}
          finally{if(fs.existsSync(temporary))fs.unlinkSync(temporary);}
        }catch(error){if(error instanceof HotelError && ['ACCESS_DENIED','SIGNED_OUT','SESSION_UNKNOWN','IDENTITY_MISMATCH','PROFILE_MISMATCH'].includes(error.code))throw error;hotel.roomsError=error instanceof HotelError?error.code:'ROOMS_UNVERIFIED';}
      }
    }));}finally{await closeBrowser(context);}
  });
  if(bindingProvenance(hotelBinding(directory,query.profile,query.source))!==provenance)throw new HotelError('PROFILE_MISMATCH');
  for(const hotel of selected){
    hotel.scanned=hotel.availability==='OPEN';
    hotel.offers=normalizeHotelOffers(query,hotel,options);
    hotel.paymentCoverage=paymentCoverage(query,hotel);
  }
  result.scan={candidateHotels:candidates.length,scannedHotels:selected.filter(hotel=>hotel.scanned).length,
    pricedHotels:selected.filter(hotel=>hotel.offers?.length).length,eligibleHotels:selected.filter(hotel=>hotel.offers?.some(offer=>offer.eligibility==='eligible')).length,
    scanLimit:options.scanLimit??10,truncated:candidates.length>selected.length,ranking:query.payments.includes('cash')?'cash total within priced set':query.payments.length===1&&query.payments[0]==='points'?'points within one loyalty program':'native payment alternatives; no price ranking',
    budgetUnverifiedOffers:selected.reduce((sum,hotel)=>sum+(hotel.offers??[]).filter(offer=>offer.eligibility==='budget-unverified').length,0)};
  result.paymentCoverage=aggregatePaymentCoverage(query,selected);
  result.coverage+=` Room-only quotes: ${result.scan.candidateHotels} candidates, ${result.scan.scannedHotels} scanned, ${result.scan.pricedHotels} priced. ${result.scan.truncated?'Scan limit reached; other hotels were not priced. ':''}Ranking covers only the priced set; no global cheapest claim. Prices can change before booking.`;
  return result;
}

export function filterHotels(result: HotelResult, filters: {name?:string;brand?:string;limit?:number}): HotelOption[] {
  return hotelDisplayOrder(result,filters);
}
// Apply display limits without mutating the complete result or its cache.
export function hotelJSON(result:HotelResult,filters:{name?:string;brand?:string;limit?:number;roomLimit?:number}={}) {
  const hotels=filterHotels(result,{...filters,limit:filters.limit??3}).map(hotel=>result.scan?projectHotel(hotel,result.query,filters.roomLimit??3):hotel.rooms ? {
    ...hotel,totalRoomTypesReturned:hotel.rooms.length,rooms:hotel.rooms.slice(0,filters.roomLimit??3),
  } : {...hotel});
  return {...result,totalHotelsReturned:result.hotels.length,hotels,partialFailures:result.hotels.filter(hotel=>hotel.roomsError).map(hotel=>({code:hotel.code,name:hotel.name,error:hotel.roomsError,paymentCoverage:hotel.paymentCoverage}))};
}

function projectHotel(hotel:HotelOption,query:HotelQuery,roomLimit:number):HotelOption&{totalRoomTypesReturned:number;totalOffersReturned:number;offers:NonNullable<HotelOption['offers']>}{
 const {rooms,...rest}=hotel;
 const eligible=rankEligibleOffers(hotel.offers??[],query);
 return {...rest,totalRoomTypesReturned:rooms?.length??0,totalOffersReturned:eligible.length,offers:projectOffers(eligible,query,roomLimit)};
}

export function renderHotels(result: HotelResult, filters: {name?:string;brand?:string;limit?:number;roomLimit?:number}): string {
  const rows=filterHotels(result,{...filters,limit:filters.limit??3});
  const lines=[
    `${hotelSourceCatalog[result.query.source].label} | ${result.resolvedDestination??result.query.destination} | ${result.query.checkIn} → ${result.query.checkOut} | ${occupancyLabel(result.query.occupancy)}`,
    `${result.cached?'Cached':'Live'} hotel list ${result.capturedAt} | ${rows.length} shown of ${result.hotels.length} returned`,result.coverage];
  if(result.accountProvenance)lines.push(`Account: ${result.accountProvenance.profile}, verified before and after retrieval; member-rate eligibility unverified.`);
  if(result.paymentCoverage)lines.push('Payments: '+Object.entries(result.paymentCoverage).map(([kind,coverage])=>`${kind} ${coverage.status}${coverage.detail?' ('+coverage.detail+')':''}`).join('; '));
  if(result.scan){
    for(const hotel of rows){
      lines.push(`\n${hotelName(hotel)} (${hotel.code}) | ${hotel.roomsCached?'Cached':'Live'} quotes ${hotel.roomsCapturedAt}`);
      lines.push(...renderOffers(projectHotel(hotel,result.query,filters.roomLimit??3).offers,'  '));
      // Per-hotel coverage, including strategy gaps behind an overall available payment.
      const own=Object.entries(hotel.paymentCoverage??{}).filter(([,coverage])=>coverage.status!=='not-requested'&&(coverage.status!=='available'||coverage.detail));
      if(own.length)lines.push('  Payments for this hotel: '+own.map(([kind,coverage])=>`${kind} ${coverage.status}${coverage.detail?' ('+coverage.detail+')':''}`).join('; '));
      if(hotel.roomsCoverage)lines.push(hotel.roomsCoverage);
      if(hotel.roomLink)lines.push((['marriott','hyatt'].includes(result.query.source)?'Reference: ':'')+hotel.roomLink);
    }
    const failed=result.hotels.filter(hotel=>hotel.roomsError);
    if(failed.length)lines.push('Partial failures: '+failed.map(hotel=>`${hotelName(hotel)}: ${hotel.roomsError}`).join('; '));
    if(result.scan.budgetUnverifiedOffers)lines.push(budgetUnverifiedLine(result.scan.budgetUnverifiedOffers));
    if(!rows.length)lines.push('No verified offers meet the requested criteria within this scan; this is not proof of no hotel availability.');
    return lines.join('\n');
  }
  for(const hotel of rows){
    const name=hotelName(hotel);
    lines.push(`\n${name} (${hotel.code})`,hotel.address||'Address unavailable');
    if(hotel.distanceKm!==undefined)lines.push(`Distance from searched destination: ${hotel.distanceKm.toFixed(1)} km (${hotelSourceCatalog[result.query.source].label}).`);
    if(hotel.rooms){
      lines.push(`${hotel.roomsCached?'Cached':'Live'} room quotes ${hotel.roomsCapturedAt}`);
      if(hotel.roomsCoverage)lines.push(hotel.roomsCoverage);
      if(hotel.rooms.length>(filters.roomLimit??3))lines.push(`${Math.min(hotel.rooms.length,filters.roomLimit??3)} of ${hotel.rooms.length} returned room types shown.`);
      for(const room of hotel.rooms.slice(0,filters.roomLimit??3)){
        lines.push(`  ${room.name}`);
        if(room.coverage)lines.push(`    ${room.coverage}`);
        for(const [label,quote] of [['Refundable',room.cashRefundable],['Non-refundable',room.cashNonRefundable]] as const){
          if(quote){
            lines.push(`    ${label}: ${renderCashQuote(quote)}`);
            for(const charge of quote.charges.filter(c=>c.kind==='FEE'||c.rules.some(r=>/on fee/i.test(r.description??'')))){
              const amount=charge.stayAmount===undefined?'amount unverified':`${quote.currency} ${charge.stayAmount.toFixed(2)} per stay`;
              const inclusion=charge.includedInStayTotal===true?'already included in total':charge.includedInStayTotal===false?'not included in total':'total inclusion unverified';
              lines.push(`      ${charge.name}: ${amount}, ${inclusion}.${charge.rules.map(r=>r.description?` ${r.description}.`:'').join('')}`);
            }
            for(const fee of quote.feeInformation.filter(f=>!quote.charges.some(c=>c.rules.some(r=>r.name===f.name&&r.description===f.description))))lines.push(`      Hotel fee information: ${fee.description??fee.name}.`);
          }
          else lines.push(`    ${label}: no room-only cash offer returned.`);
        }
        if(room.points){lines.push(`    Points: ${room.points.totalPoints.toLocaleString('en-US')} per stay (${room.points.averageNightlyPoints.toLocaleString('en-US')}/night average). ${room.points.refundable===true?'Refundable subject to deadline.':room.points.refundable===false?'Non-refundable.':'Cancellation unverified.'} Additional cash charges unverified.`);
          for(const fee of room.points.feeInformation)lines.push(`      Hotel fee information (reward applicability unverified): ${fee.description??fee.name}.`);
        }
        else lines.push(hotel.pointsChecked?'    Points: no reward-night offer returned for this room.':`    Points: availability unverified (${hotel.pointsError??'POINTS_DATA_UNVERIFIED'}).`);
      }
      if(!hotel.rooms.length)lines.push('No eligible room-only cash or reward-night offers returned.');
    }else lines.push(hotel.roomsError?`Room quotes unavailable: ${hotel.roomsError}`:`Availability: ${hotel.availability}; room quotes not checked.`);
    if(hotel.roomLink)lines.push((['marriott','hyatt'].includes(result.query.source)?'Reference: ':'')+hotel.roomLink);
  }
  return lines.join('\n');
}

export async function searchHotels(query:HotelQuery,options:Parameters<typeof searchHotelsOnce>[1]&{signal?:AbortSignal}={}):Promise<HotelResult>{
 validateQuery(query);
 if((query.source==='hyatt'||query.source==='marriott')&&(options.headed!==undefined||options.background!==undefined))throw new HotelError('HOTEL_ORDINARY_BROWSER_REQUIRED');
 if(query.source==='hyatt'){const {signal,...criteria}=options;const result=await searchHyattOrdinary(query,criteria,{signal});validateHotelResult(result,query);return result;}
 validateCriteria(options);
 if(query.source==='marriott'){const {signal,...criteria}=options;const result=await searchMarriottOrdinary(query,criteria,{signal});validateHotelResult(result,query);return result;}
 if(query.source==='hilton')return searchHiltonOrdinary(query,options);
 if(query.source==='ihg'){
  validateIhgOrdinarySearch(query,options);
  const originalQuery=structuredClone(query),{signal:callerSignal,...criteria}=options,originalCriteria=structuredClone(criteria);
  const result=await withIhgRecovery(originalQuery.profile,(expectedContext,signal)=>searchIhgOrdinary(originalQuery,{...originalCriteria,signal},{expectedContext}),{signal:callerSignal});
  validateHotelResult(result,originalQuery);return result;
 }
 if(!searchImplemented[query.source])throw new HotelError('PRICING_UNAVAILABLE',query.source+'-search-unimplemented');
 assertProviderQuerySupported(query);
 return withHotelRecovery(query.source,query.profile,()=>searchHotelsOnce(query,{...options,background:resolveBackground(options.headed,options.background)}));
}
