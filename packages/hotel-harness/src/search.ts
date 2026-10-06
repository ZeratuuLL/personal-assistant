import {hotelName,hotelDisplayOrder} from './hotel-display.js';
import {validHotelAccountAttestation} from './account-attestation.js';
import {searchMarriottOrdinary} from './providers/marriott/search.js';

import {searchHiltonOrdinary} from './hilton-native-search.js';
import {searchIhgOrdinary,validateIhgOrdinarySearch} from './ihg-ordinary-search.js';
import {withIhgRecovery} from './recovery.js';
import type {HotelQuery,HotelOffer,HotelOption,HotelResult,SearchCriteria} from './types.js';
export type {HotelQuery,HotelOption,HotelResult} from './types.js';
import {hotelSourceCatalog} from './sources.js';
import {renderCashQuote} from './quotes.js';
import {HotelError} from './errors.js';
import {validateQuery,validateCriteria,occupancyLabel} from './request.js';
export {validateQuery} from './request.js';
import {paymentCoverage,rankEligibleOffers,projectOffers,renderOffers,validateOffer,budgetUnverifiedLine} from './offers.js';

export function validateHotelResult(result:HotelResult,query:HotelQuery):void {
 if(query.source==='marriott'){
  if(!validHotelAccountAttestation(result,query))throw new HotelError('SITE_CHANGED','hotel-account-attestation');
  const {accountProvenance,...raw}=result;
  validateUnattestedHotelResult({...raw,version:6,accountContext:'identity-unverified'},query);
  return;
 }
 validateUnattestedHotelResult(result,query);
}
export function validateUnattestedHotelResult(result:HotelResult,query:HotelQuery):void {
  const publicSource=query.source==='marriott';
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
      {
       // One nightly cash headline is separate from room cash and reward stays.
       // Detailed room offers belong to one verified hotel per result.
       const room=offers.filter(offer=>offer.marriottRoomPrice!==undefined),reward=offers.filter(offer=>offer.marriottRoomPoints!==undefined),cards=offers.filter(offer=>offer.marriottRoomPrice===undefined&&offer.marriottRoomPoints===undefined);
       const group=(list:HotelOffer[],payment:'cash'|'points')=>list.length>12||new Set(list.map(offer=>JSON.stringify(offer.rooms))).size!==1||list.some(offer=>offer.payment!==payment||offer.scope?.unit!=='all_rooms_stay');
       if((room.length||reward.length)&&(query.source!=='marriott'||roomHotels++>0||room.length&&group(room,'cash')||reward.length&&group(reward,'points')||room.some(offer=>offer.marriottRoomPoints!==undefined)))throw new HotelError('SITE_CHANGED','hotel-result');
       const cash=cards.filter(offer=>offer.payment==='cash');
       if(cash.length>1||cash.length!==cards.length||new Set(offers.map(offer=>offer.id)).size!==offers.length||offers.some(offer=>offer.nativePrice)||
        cash.some(offer=>offer.scope?.unit!=='per_room_night'))throw new HotelError('SITE_CHANGED','hotel-result');
      }
      for(const offer of offers)validateOffer(offer,query);
    }
    seen.add(hotel.code);
  }
  const scan=result.scan;
  if(scan&&(scan.candidateHotels===null||scan.scannedHotels===null||scan.captures!==undefined)){
    throw new HotelError('SITE_CHANGED','hotel-capture-counts');
  }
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
      if(hotel.roomLink)lines.push((result.query.source==='marriott'?'Reference: ':'')+hotel.roomLink);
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
    if(hotel.roomLink)lines.push((result.query.source==='marriott'?'Reference: ':'')+hotel.roomLink);
  }
  return lines.join('\n');
}

export async function searchHotels(query:HotelQuery,options:SearchCriteria&{headed?:boolean;background?:boolean;refresh?:boolean;signal?:AbortSignal}={}):Promise<HotelResult>{
 validateQuery(query);
 if((query.source==='marriott')&&(options.headed!==undefined||options.background!==undefined))throw new HotelError('HOTEL_ORDINARY_BROWSER_REQUIRED');

 validateCriteria(options);
 if(query.source==='marriott'){const {signal,...criteria}=options;const result=await searchMarriottOrdinary(query,criteria,{signal});validateHotelResult(result,query);return result;}
 if(query.source==='hilton')return searchHiltonOrdinary(query,options);
 if(query.source==='ihg'){
  validateIhgOrdinarySearch(query,options);
  const originalQuery=structuredClone(query),{signal:callerSignal,...criteria}=options,originalCriteria=structuredClone(criteria);
  const result=await withIhgRecovery(originalQuery.profile,(expectedContext,signal)=>searchIhgOrdinary(originalQuery,{...originalCriteria,signal},{expectedContext}),{signal:callerSignal});
  validateHotelResult(result,originalQuery);return result;
 }
 throw new HotelError('INVALID_INPUT');
}

function queryIdentity(query:HotelQuery):string {return JSON.stringify([query.source,query.profile,query.destination,query.checkIn,query.checkOut,query.occupancy,query.currency,[...query.payments].sort()]);}
