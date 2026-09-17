import {HotelError} from './errors.js';
import {searchHotels,hotelJSON,filterHotels} from './search.js';
import {comparisonTargets,expandStays,occupancyLabel,validateCriteria,validateQuery} from './request.js';
import {renderOffers} from './offers.js';
import type {HotelQuery,HotelResult,SearchCriteria,StaySelection} from './types.js';
export interface HotelComparisonRequest extends Pick<HotelQuery,'destination'|'occupancy'|'currency'|'payments'> {
 targets:Pick<HotelQuery,'source'|'profile'>[];stays:StaySelection;criteria?:SearchCriteria;
}
export type HotelComparisonOutcome={query:HotelQuery;status:'success';result:HotelResult}|{query:HotelQuery;status:'not-run';reason:{code:string;message:string};blockedBy:{checkIn:string;checkOut:string}}|{query:HotelQuery;status:'error';error:{code:string;message:string;step?:string}};
export interface HotelComparisonResult {version:1;capturedAt:string;request:HotelComparisonRequest;plannedStays:{checkIn:string;checkOut:string}[];attemptedStays:{checkIn:string;checkOut:string}[];outcomes:HotelComparisonOutcome[];coverage:string}
export async function compareHotels(request:HotelComparisonRequest,options:{headed?:boolean;background?:boolean;refresh?:boolean}={},search:typeof searchHotels=searchHotels):Promise<HotelComparisonResult>{
 comparisonTargets(request.targets.map(target=>target.source),request.targets.map(target=>target.profile));validateCriteria(request.criteria??{});
 const plannedStays=expandStays(request.stays);
 const queries=plannedStays.flatMap(stay=>request.targets.map(target=>({...target,...stay,destination:request.destination,occupancy:structuredClone(request.occupancy),currency:request.currency,payments:[...request.payments]})));
 queries.forEach(validateQuery);
 const outcomes:HotelComparisonOutcome[]=[];
 const stopped=new Map<string,{code:string;message:string;checkIn:string;checkOut:string}>();
 const attempted=new Map<string,{checkIn:string;checkOut:string}>();
 // Only dated parsing/network errors may leave a later independent date useful.
 // Access, account, setup, cancellation and unsupported capabilities are terminal
 // for this provider in this comparison: never repeat password/mode recovery.
 const mayContinue=new Set(['NETWORK_ERROR','SITE_CHANGED']);
 // Sequential operations preserve the selected profile's lock/session lifecycle.
 for(const query of queries){
  const key=query.source+'/'+query.profile,blocked=stopped.get(key);
  if(blocked){outcomes.push({query,status:'not-run',reason:{code:blocked.code,message:blocked.message},blockedBy:{checkIn:blocked.checkIn,checkOut:blocked.checkOut}});continue;}
  attempted.set(query.checkIn+'/'+query.checkOut,{checkIn:query.checkIn,checkOut:query.checkOut});
  try{outcomes.push({query,status:'success',result:await search(query,{...request.criteria,...options})});}
  catch(error){const safe=error instanceof HotelError?error:new HotelError('BROWSER_ERROR');outcomes.push({query,status:'error',error:{code:safe.code,message:safe.message,step:safe.step}});if(query.source==='hilton'||!mayContinue.has(safe.code))stopped.set(key,{code:safe.code,message:safe.message,checkIn:query.checkIn,checkOut:query.checkOut});}
 }
 return {version:1,capturedAt:new Date().toISOString(),request,plannedStays,attemptedStays:[...attempted.values()],outcomes,coverage:`Planned ${plannedStays.length} exact stay(s) across ${request.targets.length} provider(s); attempted ${outcomes.filter(outcome=>outcome.status!=='not-run').length} provider/stay operations. ${outcomes.filter(outcome=>outcome.status==='not-run').length} operations were not run after a terminal provider failure; no dates were sampled. Prices cover only each provider's priced set; errors do not establish no availability. Points remain in their own loyalty program units.`};
}
export function comparisonJSON(result:HotelComparisonResult){return {...result,outcomes:result.outcomes.map(outcome=>outcome.status==='success'?{...outcome,result:hotelJSON(outcome.result,result.request.criteria)}:outcome)};}
export function renderComparison(result:HotelComparisonResult):string {
 const lines=[`${result.request.destination} | ${occupancyLabel(result.request.occupancy)} | ${result.request.currency}`,result.coverage];
 for(const outcome of result.outcomes){
  lines.push(`\n${outcome.query.source}/${outcome.query.profile} | ${outcome.query.checkIn} → ${outcome.query.checkOut}`);
  if(outcome.status==='not-run'){lines.push(`Not run after ${outcome.reason.code} on ${outcome.blockedBy.checkIn}: ${outcome.reason.message}`);continue;}
  if(outcome.status==='error'){lines.push(`${outcome.error.code}: ${outcome.error.message}`);continue;}
  const found=outcome.result,scan=found.scan;
  lines.push(`${found.cached?'Cached':'Live'} listing ${found.capturedAt}${scan?` | ${scan.candidateHotels} candidates / ${scan.scannedHotels} scanned / ${scan.pricedHotels} priced${scan.truncated?' / scan truncated':''}`:''}`);
  if(found.query.source==='marriott')lines.push(found.coverage);
  if(found.resolvedDestination)lines.push(`Matched location: ${found.resolvedDestination}`);
  if(found.paymentCoverage)lines.push(Object.entries(found.paymentCoverage).map(([kind,coverage])=>`${kind}: ${coverage.status}${coverage.detail?' ('+coverage.detail+')':''}`).join('; '));
  const projected=hotelJSON(found,result.request.criteria);
  const hotels=filterHotels(found,result.request.criteria??{});
  for(const hotel of projected.hotels){
   lines.push(`  ${hotel.brand} ${hotel.name} | ${hotel.roomsCached?'Cached':'Live'} quotes ${hotel.roomsCapturedAt??'unverified'}`);
   lines.push(...renderOffers(hotel.offers??[],'    '));
   if(found.query.source==='marriott'&&hotel.roomsCoverage)lines.push('    '+hotel.roomsCoverage);
   if(hotel.roomLink)lines.push('    '+(found.query.source==='marriott'?'Reference: ':'')+hotel.roomLink);
  }
  if(!hotels.length)lines.push('No verified offers meet the criteria within the priced set.');
  if(scan?.budgetUnverifiedOffers)lines.push(`${scan.budgetUnverifiedOffers} offer(s) excluded because the budget could not be verified.`);
  for(const hotel of found.hotels.filter(hotel=>hotel.roomsError))lines.push(`Partial failure: ${hotel.name}: ${hotel.roomsError}`);
 }
 return lines.join('\n');
}
