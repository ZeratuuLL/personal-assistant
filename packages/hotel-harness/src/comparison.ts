import { hiltonCatalogContinuityReasons,hiltonCatalogFailureReasons,hiltonCatalogLandings } from '../../browser-extension/src/hotel/providers/hilton/search-page.js';
import { pricePhases } from '../../browser-extension/src/hotel/providers/hilton/protocol.js';
import { HotelError } from './errors.js';
import { connectorStepLines,validConnectorStep,withConnectorStep } from './connector/diagnostics.js';
import { budgetUnverifiedLine,renderOffers,renderOffersByRoom } from './offers.js';
import { hiltonAccountErrorDisplay } from './providers/hilton/account-errors.js';
import { ihgErrorDisplay } from './providers/ihg/errors.js';
import { marriottErrorDisplay } from './providers/marriott/errors.js';
import { hotelProvider } from './providers/index.js';
import { hiltonPricingStep } from './providers/hilton/connector-search.js';
import { comparisonTargets,expandStays,occupancyLabel,validateCriteria,validateQuery } from './request.js';
import { hotelJSON,hotelQuoteCapture,renderScanCoverage,searchHotels } from './search.js';
import {projectedHotels,summaryHotels} from './hotel-display.js';
import type { HotelQuery,HotelResult,PaymentKind,SearchCriteria,StaySelection } from './types.js';
import { offerEvidenceHooks } from './provider-definitions.js';
import { distanceScanPolicies } from './sources.js';
import { scanBudgetUnverified } from './distance-scan.js';
import {InvocationAuth} from './connector/recovery.js';
import {pageStepLines,validPageStep} from './connector/page-budget.js';
export interface HotelComparisonRequest extends Pick<HotelQuery,'destination'|'occupancy'|'currency'|'payments'> {
 targets:Pick<HotelQuery,'source'|'profile'>[];stays:StaySelection;criteria?:SearchCriteria;
}
/** Hilton and Marriott account steps and connector boundary steps leave the process (stderr, comparison
 * output, diagnostic JSON) only as complete steps of their closed grammars; any other step with one of
 * those prefixes is dropped. Other steps are unchanged. */
export function validatedAccountStep(step:string|undefined):string|undefined{
 if(step===undefined)return undefined;
 if(step.startsWith('connector'))return validConnectorStep(step)?step:undefined;
 // Contract 4b: a page timeout step leaves the process only as a complete step of its closed grammar.
 if(step.startsWith('page-'))return validPageStep(step)?step:undefined;
 // Any step in an account namespace, whatever follows the prefix, must be a complete grammar step.
 if(step.startsWith('marriott-account'))return marriottErrorDisplay(step).length?step:undefined;
 if(step.startsWith('hilton-account'))return hiltonAccountErrorDisplay(step).length?step:undefined;
 return step;
}
/** The display lines of a validated account step (none for any other step). */
export const accountStepLines=(step:string|undefined):string[]=>step?.startsWith('marriott-account')?marriottErrorDisplay(step):hiltonAccountErrorDisplay(step);
export interface ComparisonPaymentPlan {requested:PaymentKind[];attempted:PaymentKind[];unsupported:PaymentKind[]}
type Planned={query:HotelQuery;paymentPlan?:ComparisonPaymentPlan};
export type HotelComparisonOutcome=Planned&({status:'success';result:HotelResult}|{status:'unsupported';reason:{code:'PAYMENT_UNSUPPORTED';message:string}}|{status:'not-run';reason:{code:string;message:string};blockedBy:{checkIn:string;checkOut:string}}|{status:'error';error:{code:string;message:string;step?:string}});
export interface HotelComparisonResult {version:1;capturedAt:string;request:HotelComparisonRequest;plannedStays:{checkIn:string;checkOut:string}[];attemptedStays:{checkIn:string;checkOut:string}[];outcomes:HotelComparisonOutcome[];coverage:string}
export function comparisonPaymentPlan(source:HotelQuery['source'],requested:PaymentKind[]):ComparisonPaymentPlan{
 const attempted=requested.filter(payment=>hotelProvider(source).capabilities.payments.includes(payment));
 return {requested:[...requested],attempted,unsupported:requested.filter(payment=>!attempted.includes(payment))};
}
export async function compareHotels(request:HotelComparisonRequest,options:{headed?:boolean;background?:boolean;refresh?:boolean}={},search:typeof searchHotels=searchHotels):Promise<HotelComparisonResult>{
 comparisonTargets(request.targets.map(target=>target.source),request.targets.map(target=>target.profile));
 validateCriteria(request.criteria??{});
 const plannedStays=expandStays(request.stays);
 const queries=plannedStays.flatMap(stay=>request.targets.map(target=>{const paymentPlan=comparisonPaymentPlan(target.source,request.payments);return {query:{...target,...stay,destination:request.destination,occupancy:structuredClone(request.occupancy),currency:request.currency,payments:paymentPlan.attempted.length?[...paymentPlan.attempted]:[...paymentPlan.requested]} as HotelQuery,paymentPlan};}));
 queries.forEach(entry=>validateQuery(entry.query));
 const slots=new Array<HotelComparisonOutcome|undefined>(queries.length);
 const ran=new Set<number>();
 // Only dated parsing/network errors may leave a later independent date useful.
 // Access, account, setup, cancellation and unsupported capabilities are terminal
 // for this provider in this comparison: never repeat password/mode recovery.
 const mayContinue=new Set(['NETWORK_ERROR','SITE_CHANGED']);
 // One queue per source/profile, in original stay-major order. Distinct sources run concurrently;
 // stays within a source stay sequential to preserve that profile's lock/session lifecycle.
 const queues=new Map<string,number[]>();
 queries.forEach((entry,index)=>{const key=entry.query.source+'/'+entry.query.profile;const queue=queues.get(key);if(queue)queue.push(index);else queues.set(key,[index]);});
 const runQueue=async(key:string,indices:number[])=>{
  let blocked:{code:string;message:string;checkIn:string;checkOut:string}|undefined;
  const invocation=new InvocationAuth();
  for(const index of indices){
   const {query,paymentPlan}=queries[index]!;
   if(!paymentPlan.attempted.length){slots[index]={query,status:'unsupported',paymentPlan,reason:{code:'PAYMENT_UNSUPPORTED',message:new HotelError('PAYMENT_UNSUPPORTED').message}};continue;}
   if(blocked){slots[index]={query,status:'not-run',paymentPlan,reason:{code:blocked.code,message:blocked.message},blockedBy:{checkIn:blocked.checkIn,checkOut:blocked.checkOut}};continue;}
   ran.add(index);
   // Each provider validates its own native distance evidence independently.
   const criteria=request.criteria;
   try{slots[index]={query,status:'success',paymentPlan,result:await search(query,{...criteria,...options,invocation})};}
   catch(error){const safe=withConnectorStep(error instanceof HotelError?error:new HotelError('BROWSER_ERROR'));slots[index]={query,status:'error',paymentPlan,error:{code:safe.code,message:safe.message,step:validatedAccountStep(safe.step)}};if(query.source==='hilton'||!mayContinue.has(safe.code))blocked={code:safe.code,message:safe.message,checkIn:query.checkIn,checkOut:query.checkOut};}
  }
 };
 await Promise.all([...queues].map(([key,indices])=>runQueue(key,indices)));
 const outcomes=slots as HotelComparisonOutcome[];
 const attempted=new Map<string,{checkIn:string;checkOut:string}>();
 queries.forEach((entry,index)=>{if(ran.has(index))attempted.set(entry.query.checkIn+'/'+entry.query.checkOut,{checkIn:entry.query.checkIn,checkOut:entry.query.checkOut});});
 const paymentSummary=request.targets.map(target=>{const plan=comparisonPaymentPlan(target.source,request.payments);return `${target.source} attempted ${plan.attempted.join(', ')||'none'}${plan.unsupported.length?`; unsupported ${plan.unsupported.join(', ')}`:''}`;}).join('; ');
 const distanceProviders=request.targets.map(target=>target.source);
 const defaults=[...new Set(request.targets.map(target=>distanceScanPolicies[target.source].defaultMaxDistanceKm))];
 const distanceScope=request.criteria?.maxDistanceKm!==undefined?` Distance boundary: ${request.criteria.maxDistanceKm} km applies independently to ${distanceProviders.join(', ')} provider-reported straight-line distance from each resolved destination.`:defaults.length===1?` ${distanceProviders.join(', ')} use a default ${defaults[0]} km (30 mi) boundary against each provider's own reported straight-line distance.`:` Default distance boundaries apply independently: ${request.targets.map(target=>`${target.source} ${distanceScanPolicies[target.source].defaultMaxDistanceKm} km`).join(', ')}.`;
 return {version:1,capturedAt:new Date().toISOString(),request,plannedStays,attemptedStays:[...attempted.values()],outcomes,coverage:`Planned ${plannedStays.length} exact stay(s) across ${request.targets.length} provider(s); attempted ${outcomes.filter(outcome=>outcome.status==='success'||outcome.status==='error').length} provider/stay operations. ${outcomes.filter(outcome=>outcome.status==='not-run').length} operations were not run after a terminal provider failure; no dates were sampled. Payment coverage: ${paymentSummary}. Prices cover only each provider's priced set; errors do not establish no availability. Points remain in their own loyalty program units.${distanceScope}`};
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
   if(outcome.query.source==='hilton'||outcome.query.source==='marriott')lines.push(...accountStepLines(step));
   lines.push(...connectorStepLines(step));
   lines.push(...pageStepLines(step));
   if(outcome.query.source==='hilton'&&step){
    const phase=pricePhases.find(candidate=>step===`hilton-${candidate}`||step.startsWith(`hilton-${candidate}-`));
    if(phase){
     lines.push(`Stage: ${phase}`);
     if(hiltonPricingStep.test(step))lines.push(`Step: ${step}`);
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
  lines.push(`${found.cached?'Cached':'Live'} listing ${found.capturedAt} | ${renderScanCoverage(scan,found.query.source)}`);
  lines.push(...found.notes.map(note=>`${note.code}: ${note.detail}`));
  if(found.resolvedDestination)lines.push(`Matched location: ${found.resolvedDestination}`);
  lines.push(Object.entries(found.paymentCoverage).map(([kind,coverage])=>`${kind}: ${coverage.status}${coverage.detail?' ('+coverage.detail+')':''}`).join('; '));
  const detailedIhg=found.query.source==='ihg'&&result.request.criteria?.roomLimit!==undefined;
  const projected=found.query.source==='ihg'?(detailedIhg?projectedHotels(found,result.request.criteria):summaryHotels(found,result.request.criteria)):hotelJSON(found,result.request.criteria).hotels;
  for(const hotel of projected){
   lines.push(`  ${hotel.brand} ${hotel.name} | ${hotelQuoteCapture(hotel,found.cached)}`);
   if(found.query.source==='ihg'&&!detailedIhg&&hotel.totalOffersReturned>hotel.totalOffersShown)
    lines.push(`    Showing the cheapest eligible quote per requested payment (${hotel.totalOffersShown} of ${hotel.totalOffersReturned} eligible quotes). Use --json for all eligible IHG quotes in displayed hotels.`);
   lines.push(...(detailedIhg?renderOffersByRoom(hotel.offers,'    ',offerEvidenceHooks[found.query.source].present):renderOffers(hotel.offers,'    ',offerEvidenceHooks[found.query.source].present)));
   if(['marriott'].includes(found.query.source)&&hotel.roomsCoverage)lines.push('    '+hotel.roomsCoverage);
   if(hotel.roomLink)lines.push('    '+(['marriott'].includes(found.query.source)?'Reference: ':'')+hotel.roomLink);
  }
  if(!projected.length)lines.push('No verified offers meet the criteria within the priced set.');
  const budgetUnverified=scanBudgetUnverified(scan,found.hotels,found.criteria);if(budgetUnverified)lines.push(budgetUnverifiedLine(budgetUnverified));
  for(const hotel of found.hotels.filter(hotel=>hotel.roomsError))lines.push(`Partial failure: ${hotel.name}: ${hotel.roomsError}`);
 }
 return lines.join('\n');
}
