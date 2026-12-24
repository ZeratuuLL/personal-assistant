// Local Alaska search-form and fare policy. The page reports bounded facts
// (passenger counts, option checkbox states, whether the requested flight is
// listed) and performs one guarded action per call; every target, the order of
// adjustments, the expansion cap, the continue control and the step budgets live
// here. Pure: no DOM, timers or I/O.
import {alaskaOptions,alaskaPassengers,type AlaskaContinueControl,type AlaskaFare,type AlaskaOption,type AlaskaOptionState,type AlaskaPassenger,type AlaskaPassengerCounts,type AlaskaSearchQuery} from '../providers/alaska/protocol.js';

/** Budget for the whole passenger adjustment. */
export const alaskaPassengerBudgetMs=15000;
/** Budget for one fare-selection observation to stop being pending. */
export const alaskaFareSelectBudgetMs=30000;
/** "Show more results" is clicked at most this many times per search. */
export const alaskaExpansionLimit=100;

/** Requested passengers. Lap infants are never requested. */
export const alaskaPassengerTargets=(query:Pick<AlaskaSearchQuery,'adults'|'children'>):AlaskaPassengerCounts=>
 ({adults:query.adults,children:query.children,lapInfants:0});

/** The next single passenger click, in the form's order (adults, children, lap
 * infants), or null when every count matches. `from` is the count observed now;
 * the page refuses the click if it has changed. */
export function alaskaNextPassengerAdjustment(counts:AlaskaPassengerCounts,targets:AlaskaPassengerCounts):{passenger:AlaskaPassenger;direction:'increase'|'decrease';from:number}|null {
 for(const passenger of alaskaPassengers){
  const from=counts[passenger],target=targets[passenger];
  if(from!==target)return {passenger,direction:from<target?'increase':'decrease',from};
 }
 return null;
}

/** Requested search options. Flexible dates are always off. */
export const alaskaOptionTargets=(query:Pick<AlaskaSearchQuery,'points'>):AlaskaOptionState=>
 ({points:query.points,flexibleDates:false});

/** The next single option change, points first, or null when both options match. */
export function alaskaNextOptionChange(state:AlaskaOptionState,targets:AlaskaOptionState):{option:AlaskaOption;checked:boolean}|null {
 for(const option of alaskaOptions)if(state[option]!==targets[option])return {option,checked:targets[option]};
 return null;
}

/** After `select-fare` reports the requested flight absent: expand the list
 * while under the cap, otherwise the selection is unavailable. */
export const alaskaAbsentFlightStep=(expansions:number):{action:'show-more'}|{action:'fail';reason:'selection-unavailable'}=>
 expansions<alaskaExpansionLimit?{action:'show-more'}:{action:'fail',reason:'selection-unavailable'};

/** Saver has its own acknowledgement; Main, Premium and First continue with flights. */
export const alaskaContinueControl=(fare:AlaskaFare):AlaskaContinueControl=>
 fare==='Saver'?'saver':'flights';
