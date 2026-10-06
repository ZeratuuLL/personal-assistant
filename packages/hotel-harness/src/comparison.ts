import {HotelError} from './errors.js';
import {ihgErrorDisplay} from './ihg-error-display.js';
import {validateHyattPublicCriteria} from './hyatt-public-search.js';
import {searchHotels,hotelJSON,filterHotels} from './search.js';
import {comparisonTargets,expandStays,occupancyLabel,validateCriteria,validateQuery} from './request.js';
import {renderOffers,budgetUnverifiedLine} from './offers.js';
import {pricePhases} from '../../browser-extension/src/hotel/price-protocol.js';
import {hiltonCatalogFailureReasons,hiltonCatalogContinuityReasons,hiltonCatalogLandings} from '../../browser-extension/src/hotel/native-catalog.js';
import type {HotelQuery,HotelResult,PaymentKind,SearchCriteria,StaySelection} from './types.js';
export interface HotelComparisonRequest extends Pick<HotelQuery,'destination'|'occupancy'|'currency'|'payments'> {
 targets:Pick<HotelQuery,'source'|'profile'>[];stays:StaySelection;criteria?:SearchCriteria;
}
export interface ComparisonPaymentPlan {requested:PaymentKind[];attempted:PaymentKind[];unsupported:PaymentKind[]}
type Planned={query:HotelQuery;paymentPlan?:ComparisonPaymentPlan};
export type HotelComparisonOutcome=Planned&({status:'success';result:HotelResult}|{status:'unsupported';reason:{code:'PAYMENT_UNSUPPORTED';message:string}}|{status:'not-run';reason:{code:string;message:string};blockedBy:{checkIn:string;checkOut:string}}|{status:'error';error:{code:string;message:string;step?:string}});
export interface HotelComparisonResult {version:1;capturedAt:string;request:HotelComparisonRequest;plannedStays:{checkIn:string;checkOut:string}[];attemptedStays:{checkIn:string;checkOut:string}[];outcomes:HotelComparisonOutcome[];coverage:string}
export function comparisonPaymentPlan(source:HotelQuery['source'],requested:PaymentKind[]):ComparisonPaymentPlan{
 const attempted=source==='hilton'?[...requested]:source==='hyatt'?requested.filter(payment=>payment!=='cash_points'):source==='marriott'?requested.filter(payment=>payment!=='cash_points'):[...requested];
 return {requested:[...requested],attempted,unsupported:requested.filter(payment=>!attempted.includes(payment))};
}
export async function compareHotels(request:HotelComparisonRequest,options:{headed?:boolean;background?:boolean;refresh?:boolean}={},search:typeof searchHotels=searchHotels):Promise<HotelComparisonResult>{
 comparisonTargets(request.targets.map(target=>target.source),request.targets.map(target=>target.profile));
 (request.targets.every(target=>target.source==='hyatt')?validateHyattPublicCriteria:validateCriteria)(request.criteria??{});
 const plannedStays=expandStays(request.stays);
 const queries=plannedStays.flatMap(stay=>request.targets.map(target=>{const paymentPlan=comparisonPaymentPlan(target.source,request.payments);return {query:{...target,...stay,destination:request.destination,occupancy:structuredClone(request.occupancy),currency:request.currency,payments:paymentPlan.attempted.length?[...paymentPlan.attempted]:[...paymentPlan.requested]} as HotelQuery,paymentPlan};}));
 queries.forEach(entry=>validateQuery(entry.query));
 const outcomes:HotelComparisonOutcome[]=[];
 const stopped=new Map<string,{code:string;message:string;checkIn:string;checkOut:string}>();
 const attempted=new Map<string,{checkIn:string;checkOut:string}>();
 // Only dated parsing/network errors may leave a later independent date useful.
 // Access, account, setup, cancellation and unsupported capabilities are terminal
 // for this provider in this comparison: never repeat password/mode recovery.
 const mayContinue=new Set(['NETWORK_ERROR','SITE_CHANGED']);
 // Sequential operations preserve the selected profile's lock/session lifecycle.
 for(const entry of queries){
  const {query,paymentPlan}=entry;
  if(!paymentPlan.attempted.length){outcomes.push({query,status:'unsupported',paymentPlan,reason:{code:'PAYMENT_UNSUPPORTED',message:new HotelError('PAYMENT_UNSUPPORTED').message}});continue;}
  const key=query.source+'/'+query.profile,blocked=stopped.get(key);
  if(blocked){outcomes.push({query,status:'not-run',paymentPlan,reason:{code:blocked.code,message:blocked.message},blockedBy:{checkIn:blocked.checkIn,checkOut:blocked.checkOut}});continue;}
  attempted.set(query.checkIn+'/'+query.checkOut,{checkIn:query.checkIn,checkOut:query.checkOut});
  // A comparison scan limit is a maximum; IHG's current adapter prices one property.
  const criteria=query.source==='ihg'&&request.criteria?.scanLimit!==undefined?{...request.criteria,scanLimit:1}:request.criteria;
  try{outcomes.push({query,status:'success',paymentPlan,result:await search(query,{...criteria,...options})});}
  catch(error){const safe=error instanceof HotelError?error:new HotelError('BROWSER_ERROR');outcomes.push({query,status:'error',paymentPlan,error:{code:safe.code,message:safe.message,step:safe.step}});if(query.source==='hilton'||!mayContinue.has(safe.code))stopped.set(key,{code:safe.code,message:safe.message,checkIn:query.checkIn,checkOut:query.checkOut});}
 }
 const paymentSummary=request.targets.map(target=>{const plan=comparisonPaymentPlan(target.source,request.payments);return `${target.source} attempted ${plan.attempted.join(', ')||'none'}${plan.unsupported.length?`; unsupported ${plan.unsupported.join(', ')}`:''}`;}).join('; ');
 return {version:1,capturedAt:new Date().toISOString(),request,plannedStays,attemptedStays:[...attempted.values()],outcomes,coverage:`Planned ${plannedStays.length} exact stay(s) across ${request.targets.length} provider(s); attempted ${outcomes.filter(outcome=>outcome.status==='success'||outcome.status==='error').length} provider/stay operations. ${outcomes.filter(outcome=>outcome.status==='not-run').length} operations were not run after a terminal provider failure; no dates were sampled. Payment coverage: ${paymentSummary}. Prices cover only each provider's priced set; errors do not establish no availability. Points remain in their own loyalty program units.${request.targets.some(target=>target.source==='ihg')?' IHG pricing is capped at one selected property per stay, even when the comparison scan limit is higher.':''}`};
}
export function comparisonJSON(result:HotelComparisonResult){return {...result,outcomes:result.outcomes.map(outcome=>outcome.status==='success'?{...outcome,result:hotelJSON(outcome.result,result.request.criteria)}:outcome)};}
export function renderComparison(result:HotelComparisonResult):string {
 const lines=[`${result.request.destination} | ${occupancyLabel(result.request.occupancy)} | ${result.request.currency}`,result.coverage];
 for(const outcome of result.outcomes){
  lines.push(`\n${outcome.query.source}/${outcome.query.profile} | ${outcome.query.checkIn} → ${outcome.query.checkOut}`);
  const plan=outcome.paymentPlan??{requested:[...outcome.query.payments],attempted:[...outcome.query.payments],unsupported:[]};
  lines.push(`Payments requested: ${plan.requested.join(', ')}; attempted: ${plan.attempted.join(', ')||'none'}${plan.unsupported.length?`; unsupported: ${plan.unsupported.join(', ')}`:''}`);
  if(outcome.status==='unsupported'){lines.push(`${outcome.reason.code}: ${outcome.reason.message}`);continue;}
  if(outcome.status==='not-run'){lines.push(`Not run after ${outcome.reason.code} on ${outcome.blockedBy.checkIn}: ${outcome.reason.message}`);continue;}
  if(outcome.status==='error'){
   lines.push(`${outcome.error.code}: ${outcome.error.message}`);
   const step=outcome.error.step;
   if(outcome.query.source==='ihg')lines.push(...ihgErrorDisplay(step));
   if(outcome.query.source==='hilton'&&step){
    const phase=pricePhases.find(candidate=>step===`hilton-${candidate}`||step.startsWith(`hilton-${candidate}-`));
    if(phase){
     lines.push(`Stage: ${phase}`);
     if(phase==='catalog'){
      // An optional trailing landing class follows a failure reason.
      const landing=hiltonCatalogLandings.find(value=>step.endsWith(`-landing-${value}`)),core=landing?step.slice(0,-`-landing-${landing}`.length):step;
      for(const progress of ['fetch-sent','response-received'] as const)if(core===`hilton-catalog-${progress}`&&!landing||hiltonCatalogFailureReasons.some(reason=>core===`hilton-catalog-${progress}-${reason}`))lines.push(`Catalog progress: ${progress}`);
      const failure=hiltonCatalogFailureReasons.find(reason=>core===`hilton-catalog-${reason}`||['fetch-sent','response-received'].some(progress=>core===`hilton-catalog-${progress}-${reason}`));
      if(failure&&(!landing||(hiltonCatalogContinuityReasons as readonly string[]).includes(failure))){lines.push(`Catalog failure: ${failure}`);if(landing)lines.push(`Catalog landing: ${landing}`);}
     }
    }
   }
   continue;
  }
  const found=outcome.result,scan=found.scan;
  lines.push(`${found.cached?'Cached':'Live'} listing ${found.capturedAt}${scan?` | ${scan.candidateHotels??'unknown'} candidates / ${scan.scannedHotels??'unknown'} scanned / ${scan.pricedHotels} priced${scan.truncated?' / scan truncated':''}`:''}`);
  if(['marriott','hyatt'].includes(found.query.source))lines.push(found.coverage);
  if(found.resolvedDestination)lines.push(`Matched location: ${found.resolvedDestination}`);
  if(found.paymentCoverage)lines.push(Object.entries(found.paymentCoverage).map(([kind,coverage])=>`${kind}: ${coverage.status}${coverage.detail?' ('+coverage.detail+')':''}`).join('; '));
  const projected=hotelJSON(found,result.request.criteria);
  const hotels=filterHotels(found,result.request.criteria??{});
  for(const hotel of projected.hotels){
   lines.push(`  ${hotel.brand} ${hotel.name} | ${hotel.roomsCached?'Cached':'Live'} quotes ${hotel.roomsCapturedAt??'unverified'}`);
   lines.push(...renderOffers(hotel.offers??[],'    '));
   if(['marriott','hyatt'].includes(found.query.source)&&hotel.roomsCoverage)lines.push('    '+hotel.roomsCoverage);
   if(hotel.roomLink)lines.push('    '+(['marriott','hyatt'].includes(found.query.source)?'Reference: ':'')+hotel.roomLink);
  }
  if(!hotels.length)lines.push('No verified offers meet the criteria within the priced set.');
  if(scan?.budgetUnverifiedOffers)lines.push(budgetUnverifiedLine(scan.budgetUnverifiedOffers));
  for(const hotel of found.hotels.filter(hotel=>hotel.roomsError))lines.push(`Partial failure: ${hotel.name}: ${hotel.roomsError}`);
 }
 return lines.join('\n');
}
