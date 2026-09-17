import {searchMarriottOrdinary} from './marriott-public-search.js';
import {searchHiltonOrdinary} from './hilton-native-search.js';
import {resolveBackground} from './browser.js';
import {hotelBinding,hotelBrowser,verifyHotelAccount,bindingProvenance} from './account.js';
import {withHotelRecovery} from './recovery.js';
import type {HotelQuery,HotelOption,HotelResult,SearchCriteria} from './types.js';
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
import {hasHotelConnection} from './browser-connection.js';
import {normalizeHotelOffers,paymentCoverage,aggregatePaymentCoverage,rankHotels,rankEligibleOffers,projectOffers,renderOffers,validateOffer} from './offers.js';

const parserVersion=8;
export const roomCacheVersion=7;
// Authentication adapters and observed navigation do not establish rate retrieval.
// Keep search capability explicit at this service boundary until a provider has a
// working dated-result/room parser; incomplete providers must not recover login.
const searchImplemented:Record<HotelQuery['source'],boolean>={ihg:true,hilton:false,marriott:false};
export function roomCacheKey(query:HotelQuery,provenance:string,hotelCode:string):string {
  return cacheKey(query,provenance)+'-'+createHash('sha256').update(hotelCode).digest('hex');
}
function readCachedJSON(file:string):any {
  try{return JSON.parse(fs.readFileSync(file,'utf8'));}catch{return undefined;}
}
export function validateHotelResult(result:HotelResult,query:HotelQuery):void {
  if(!result||result.version!==(query.source==='marriott'?6:5)||query.source==='marriott'&&(result.accountContext!=='identity-unverified'||result.rateAudience!=='unverified'||result.cached!==false)||!result.query||!Array.isArray(result.query.payments)||
     queryIdentity(result.query)!==queryIdentity(query)||
     !Array.isArray(result.hotels)||!Number.isFinite(Date.parse(result.capturedAt))||typeof result.coverage!=='string')throw new HotelError('SITE_CHANGED','hotel-result');
  const seen=new Set<string>();
  for(const hotel of result.hotels){
    if(!hotel||typeof hotel.code!=='string'||!hotel.code||seen.has(hotel.code)||typeof hotel.name!=='string'||typeof hotel.brand!=='string'||
       !/^(?:[A-Z]{3}|unknown)$/.test(hotel.currency)||hotel.priceBasis!=='unverified')throw new HotelError('SITE_CHANGED','hotel-result');
    if(query.source==='marriott'){if(hotel.brand!==''||hotel.currency!=='USD'||!Array.isArray(hotel.offers)||hotel.offers.length!==1||hotel.rooms?.length||hotel.offers[0]?.scope.unit!=='per_room_night')throw new HotelError('SITE_CHANGED','hotel-result');validateOffer(hotel.offers[0]!,query);}
    seen.add(hotel.code);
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
  result.coverage+=` Room-only quotes: ${result.scan.candidateHotels} candidates, ${result.scan.scannedHotels} scanned, ${result.scan.pricedHotels} priced. ${result.scan.truncated?'Scan limit reached; other hotels were not priced. ':''}Ranking covers only the priced set; no global cheapest claim. ${result.scan.budgetUnverifiedOffers} offers could not verify the supplied budgets. Prices can change before booking.`;
  return result;
}

function hotelName(hotel:HotelOption):string{
  return hotel.name.toLowerCase().startsWith(hotel.brand.toLowerCase())?hotel.name:`${hotel.brand} ${hotel.name}`;
}
export function filterHotels(result: HotelResult, filters: {name?:string;brand?:string;limit?:number}): HotelOption[] {
  const matching=result.hotels.filter(h => (!filters.name || hotelName(h).toLowerCase().includes(filters.name.toLowerCase())) &&
    (!filters.brand || h.brand.toLowerCase().includes(filters.brand.toLowerCase())))
    .sort((a,b)=>(a.distanceKm??Infinity)-(b.distanceKm??Infinity)||hotelName(a).localeCompare(hotelName(b)));
  return (result.scan?rankHotels(matching.filter(hotel=>hotel.offers?.some(offer=>offer.eligibility==='eligible')),result.query):matching).slice(0,filters.limit??10);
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
  if(result.paymentCoverage)lines.push('Payments: '+Object.entries(result.paymentCoverage).map(([kind,coverage])=>`${kind} ${coverage.status}${coverage.detail?' ('+coverage.detail+')':''}`).join('; '));
  if(result.scan){
    for(const hotel of rows){
      lines.push(`\n${hotelName(hotel)} (${hotel.code}) | ${hotel.roomsCached?'Cached':'Live'} quotes ${hotel.roomsCapturedAt}`);
      lines.push(...renderOffers(projectHotel(hotel,result.query,filters.roomLimit??3).offers,'  '));
      if(hotel.roomsCoverage)lines.push(hotel.roomsCoverage);
      if(hotel.roomLink)lines.push((result.query.source==='marriott'?'Reference: ':'')+hotel.roomLink);
    }
    const failed=result.hotels.filter(hotel=>hotel.roomsError);
    if(failed.length)lines.push('Partial failures: '+failed.map(hotel=>`${hotelName(hotel)}: ${hotel.roomsError}`).join('; '));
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
    if(hotel.roomLink)lines.push((result.query.source==='marriott'?'Reference: ':'')+hotel.roomLink);
  }
  return lines.join('\n');
}

export async function searchHotels(query:HotelQuery,options:Parameters<typeof searchHotelsOnce>[1]={}):Promise<HotelResult>{
 validateQuery(query);validateCriteria(options);
 if(query.source==='marriott')return searchMarriottOrdinary(query,options);
 if(query.source==='hilton')return searchHiltonOrdinary(query,options);
 if(!searchImplemented[query.source])throw new HotelError('PRICING_UNAVAILABLE',query.source+'-search-unimplemented');
 assertProviderQuerySupported(query);
 // Explicit service dispatch: configured ordinary-browser searches must never
 // enter a managed Page adapter or trigger its Keychain recovery.
 if(hasHotelConnection(query.source,query.profile))throw new HotelError('PRICING_UNAVAILABLE','ordinary-browser-search-unimplemented');
 return withHotelRecovery(query.source,query.profile,()=>searchHotelsOnce(query,{...options,background:resolveBackground(options.headed,options.background)}));
}
