import {exactKeys,validProfile} from '../../../../browser-extension/src/protocol.js';
import {validProof,validAccountCheck,type AccountProof,type AccountCheck} from '../../../../flight-transport/src/account-protocol.js';

// The Alaska search vocabulary, owned locally (requirement 0). Legacy installations
// still run the shipped `alaska-search` operation, whose wire is byte-identical to
// browser-extension/src/alaska-search-protocol.ts until X1 retires that module: the
// same request, result, failure list and limits. On the browser-primitives build the
// same request and result types describe the local flow (providers/alaska/search.ts).
//
// The page-step types of the legacy page function (alaska-search-page.ts) are kept
// at the end, for the legacy flow and its transport validation.
export interface AlaskaSearchQuery {
 origin:string;destination:string;depart:string;returnDate:string|null;
 adults:number;children:number;points:boolean;
 outboundFlight:string|null;outboundFare:string|null;
}
export interface AlaskaSearchRequest {
 action:'alaska-search';source:'alaska';profile:string;
 /** null: signed out, no account check (route-search.ts). */
 expected:AccountProof|null;secondaryExpected?:AccountProof;query:AlaskaSearchQuery;
}
export const alaskaDateDiagnostics=['host','label','dropdown','trigger','input-host','native-input','disabled','target-replaced','reveal','settle','entry','value','entry-unsettled'] as const;
export type AlaskaDateDiagnostic=typeof alaskaDateDiagnostics[number];
export const alaskaDateBranches=['auro','legacy-one','legacy-many'] as const;
export const alaskaDateClasses=['empty','same-full-slash','same-full-iso','different-valid-full','incomplete-numeric','unsupported-invalid'] as const;
export type AlaskaDateCategory=`${typeof alaskaDateBranches[number]}-${typeof alaskaDateClasses[number]}`;
export function validAlaskaDateCategory(value:unknown):value is AlaskaDateCategory {
 return typeof value==='string'&&alaskaDateBranches.some(branch=>alaskaDateClasses.some(kind=>value===`${branch}-${kind}`));
}
export type AlaskaDateObservation={state:'pending'|'unrecognized';diagnostic:AlaskaDateDiagnostic;category?:AlaskaDateCategory};
export function validAlaskaDateObservation(value:unknown):value is AlaskaDateObservation {
 const category=!!value&&typeof value==='object'&&Object.hasOwn(value,'category');
 return exactKeys(value,['state','diagnostic',...(category?['category']:[])])&&(value.state==='unrecognized'||value.state==='pending'&&(value.diagnostic==='reveal'||value.diagnostic==='settle'))&&
  typeof value.diagnostic==='string'&&(alaskaDateDiagnostics as readonly string[]).includes(value.diagnostic)&&(!category||value.state==='unrecognized'&&value.diagnostic==='value'&&validAlaskaDateCategory(value.category));
}
// Airport evidence is value-free and available only on a refused/pending pick.
export const alaskaAirportFactValues={
 focus:['yes','no','unknown'],association:['known','missing','ambiguous','replaced','unknown'],
 value:['match','mismatch','unknown'],list:['absent','hidden','visible','unknown'],
 globalVisibleNames:['0','1','many','unknown'],associatedOptions:['0','1','many','unknown'],
 associatedValues:['0','1','many','unknown'],associatedVisibleValues:['0','1','many','unknown'],
} as const;
export const alaskaAirportDetailValues={
 nativeFocus:['yes','no','unknown'],inputExpanded:['true','false','absent','unknown'],hostExpanded:['true','false','absent','unknown'],menuExpanded:['true','false','absent','unknown'],
 revealEligibility:['eligible','association-refused','value-refused','list-refused','already-claimed','not-evaluated','unknown'],revealClaim:['claimed','unclaimed','unknown'],revealClick:['not-entered','entered','returned','threw','unknown'],
 hostValue:['match','mismatch','unknown'],typedValue:['match','mismatch','unknown'],hostSelected:['match','mismatch','unknown'],hostActive:['match','mismatch','unknown'],menuSelected:['match','mismatch','unknown'],menuActive:['match','mismatch','unknown'],optionSelected:['true','false','unknown'],optionActive:['true','false','unknown'],popover:['true','false','unknown'],dropdownOpen:['present','absent','unknown'],disableEventShow:['present','absent','unknown'],disableKeyboardHandling:['present','absent','unknown'],
 inputDisplay:['none','contents','other','unknown'],inputVisibility:['visible','hidden','collapse','unknown'],inputBox:['none','zero','positive','unknown'],inputViewport:['inside','partial','outside','unknown'],inputAncestors:['clear','hidden','unassigned','clipped','unknown'],
 menuDisplay:['none','contents','other','unknown'],menuVisibility:['visible','hidden','collapse','unknown'],menuBox:['none','zero','positive','unknown'],menuViewport:['inside','partial','outside','unknown'],menuAncestors:['clear','hidden','unassigned','clipped','unknown'],
 optionDisplay:['none','contents','other','unknown'],optionVisibility:['visible','hidden','collapse','unknown'],optionBox:['none','zero','positive','unknown'],optionViewport:['inside','partial','outside','unknown'],optionAncestors:['clear','hidden','unassigned','clipped','unknown'],
} as const;
export type AlaskaAirportLegacyFacts={-readonly [K in keyof typeof alaskaAirportFactValues]:typeof alaskaAirportFactValues[K][number]};
export type AlaskaAirportDetails={-readonly [K in keyof typeof alaskaAirportDetailValues]:typeof alaskaAirportDetailValues[K][number]};
export type AlaskaAirportFacts=AlaskaAirportLegacyFacts&Partial<AlaskaAirportDetails>;
export type AlaskaAirportFactLabel={[K in keyof AlaskaAirportFacts]-?:`${K}-${Exclude<AlaskaAirportFacts[K],undefined>}`}[keyof AlaskaAirportFacts];
// A first terminal refusal, never a pending observation or timeout inference.
const airportInventoryGuards=['claim-host','retained-input','retained-host','typed-value','menu-count','inventory-limit','option-family','option-role','option-aria','option-parent','option-ancestry','ancestry-limit','exact-value-count','exact-name-count','name-value-disagreement','expansion-conflict','identifier-limit','competing-active','active-reference'] as const;
const airportCommitmentGuards=['positive-marker-count','positive-marker-target','missing-selected-marker','selected-aria-conflict'] as const;
const airportClaimGuards=['claimed-list-replaced','claimed-option-replaced','claimed-disconnected','claimed-slot-root','claimed-slot-count','claimed-slot-replaced'] as const;
export const alaskaAirportGuards={
 before:[...airportInventoryGuards,'claim-missing','global-name-count','global-target-disagreement','selected-marker','competing-aria-marker','input-not-expanded','native-focus','not-visible','rendered-hidden','not-enabled','disabled-attribute','slot-limit','slot-missing','slot-not-usable','visible-slot-many','exception'],
 passive:[...airportInventoryGuards,...airportCommitmentGuards],
 dispatch:['dispatch-threw'],
 after:[...airportInventoryGuards,...airportCommitmentGuards,...airportClaimGuards,'exception'],
 later:[...airportInventoryGuards,...airportCommitmentGuards,...airportClaimGuards,'claimed-failed','claimed-code','exception'],
 reveal:['dispatch-threw'],
} as const;
export type AlaskaAirportGuardPhase=keyof typeof alaskaAirportGuards;
export type AlaskaAirportGuardReason=typeof alaskaAirportGuards[AlaskaAirportGuardPhase][number];
export type AlaskaAirportGuard=`${AlaskaAirportGuardPhase}-${AlaskaAirportGuardReason}`;
export function validAlaskaAirportGuard(value:unknown):value is AlaskaAirportGuard {
 return typeof value==='string'&&Object.entries(alaskaAirportGuards).some(([phase,reasons])=>reasons.some(reason=>value===`${phase}-${reason}`));
}
export type AlaskaAirportObservation={state:'pending'|'unrecognized';diagnostic:AlaskaAirportFacts;guard?:AlaskaAirportGuard};
export function validAlaskaAirportFacts(value:unknown):value is AlaskaAirportFacts {
 const legacy=exactKeys(value,Object.keys(alaskaAirportFactValues)),complete=exactKeys(value,[...Object.keys(alaskaAirportFactValues),...Object.keys(alaskaAirportDetailValues)]);
 if(!legacy&&!complete)return false;
 const record=value as Record<string,unknown>;
 const valid=(fields:Record<string,readonly string[]>)=>Object.entries(fields).every(([key,values])=>typeof record[key]==='string'&&values.includes(record[key] as string));
 if(!valid(alaskaAirportFactValues)||complete&&!valid(alaskaAirportDetailValues))return false;
 // Incomplete authority never claims absence, model state or geometry.
 return record.association==='known'||[...['value','list','associatedOptions','associatedValues','associatedVisibleValues'],...(complete?Object.keys(alaskaAirportDetailValues):[])].every(key=>record[key]==='unknown');
}
export function validAlaskaAirportObservation(value:unknown):value is AlaskaAirportObservation {
 const guard=!!value&&typeof value==='object'&&Object.hasOwn(value,'guard');
 return exactKeys(value,['state','diagnostic',...(guard?['guard']:[])])&&(value.state==='pending'||value.state==='unrecognized')&&validAlaskaAirportFacts(value.diagnostic)&&(!guard||value.state==='unrecognized'&&validAlaskaAirportGuard(value.guard));
}
export type AlaskaResultsWaiting={state:'waiting';route:'search-form'|'other'};
export type AlaskaResultsData={status:number;text:string}|AlaskaResultsWaiting|null;
export function validAlaskaResultsWaiting(value:unknown):value is AlaskaResultsWaiting {
 return exactKeys(value,['state','route'])&&value.state==='waiting'&&(value.route==='search-form'||value.route==='other');
}
export function validAlaskaResultsData(value:unknown):value is AlaskaResultsData {
 return value===null||validAlaskaResultsWaiting(value)||exactKeys(value,['status','text'])&&Number.isInteger(value.status)&&Number(value.status)>=0&&Number(value.status)<=599&&typeof value.text==='string'&&value.text.length<=alaskaCaptureLimit;
}
export const alaskaSearchFailures=['timed-out','browser-required','cancelled','network-error','rate-limited','forbidden','page-unrecognized','selection-unavailable','prices-signed-out'] as const;
export type AlaskaSearchFailure=typeof alaskaSearchFailures[number];
export type AlaskaSearchResult=
 /** `siteShowsSignedIn`: a signed-out search's one sample saw an account signed in (visitor-sample.ts). */
 {status:'captured';data:{results:string;returns:string|null};siteShowsSignedIn?:true}|
 {status:'account-required';account:Exclude<AccountCheck,{status:'authenticated'}>}|
 {status:'search-error';reason:AlaskaSearchFailure};
// On a legacy installation both response texts travel in one host frame under its 1 MB limit.
// The browser-primitives flow returns them in-process: each response is bounded by its own
// policy rule (maxBodyBytes) and a truncated capture is refused, so no combined limit applies.
export const alaskaCaptureLimit=900_000;
export const alaskaFares=['Saver','Main','Premium','First'] as const;
export type AlaskaFare=typeof alaskaFares[number];
// Form vocabulary shared by the page steps, their guards and the local policy.
// Passengers and options are listed in the order the form presents them.
export const alaskaPassengers=['adults','children','lapInfants'] as const;
export type AlaskaPassenger=typeof alaskaPassengers[number];
export type AlaskaPassengerCounts=Record<AlaskaPassenger,number>;
export const alaskaOptions=['points','flexibleDates'] as const;
export type AlaskaOption=typeof alaskaOptions[number];
export type AlaskaOptionState=Record<AlaskaOption,boolean>;
// The page owns the accessible names; the local policy chooses which one.
export const alaskaContinueControls=['saver','flights'] as const;
export type AlaskaContinueControl=typeof alaskaContinueControls[number];
// Highest passenger count a page observation or adjustment may carry.
export const alaskaMaxPassengerCount=9;

const airport=(v:unknown)=>typeof v==='string'&&/^[A-Z]{3}$/.test(v);
const date=(v:unknown)=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v);
const bytes=(text:string)=>new TextEncoder().encode(text).byteLength;
export function validAlaskaSearchQuery(v:unknown):v is AlaskaSearchQuery {
 return exactKeys(v,['origin','destination','depart','returnDate','adults','children','points','outboundFlight','outboundFare'])&&
  airport(v.origin)&&airport(v.destination)&&v.origin!==v.destination&&date(v.depart)&&(v.returnDate===null||date(v.returnDate))&&
  Number.isInteger(v.adults)&&Number(v.adults)>=1&&Number(v.adults)<=7&&Number.isInteger(v.children)&&Number(v.children)>=0&&Number(v.children)<=6&&
  typeof v.points==='boolean'&&
  (v.outboundFlight===null&&v.outboundFare===null||
   typeof v.outboundFlight==='string'&&/^[A-Z0-9]{2}\d{1,4}(?:,[A-Z0-9]{2}\d{1,4}){0,3}$/.test(v.outboundFlight)&&
   typeof v.outboundFare==='string'&&(alaskaFares as readonly string[]).includes(v.outboundFare)&&v.returnDate!==null);
}
export function validAlaskaSearchRequest(v:unknown):v is AlaskaSearchRequest {
 const secondary=!!v&&typeof v==='object'&&Object.hasOwn(v,'secondaryExpected');
 return exactKeys(v,['action','source','profile','expected','query',...(secondary?['secondaryExpected']:[])])&&
  v.action==='alaska-search'&&v.source==='alaska'&&validProfile(v.profile)&&
  (v.expected===null&&!secondary||validProof(v.expected)&&(!secondary||validProof(v.secondaryExpected)))&&validAlaskaSearchQuery(v.query);
}
export function alaskaCaptureFits(results:string,returns:string|null):boolean {
 return bytes(results)+(returns===null?0:bytes(returns))<=alaskaCaptureLimit;
}
/** `frame`: the result crossed the legacy host frame, so both texts together must fit alaskaCaptureLimit. */
export function validAlaskaSearchResult(v:unknown,frame=true):v is AlaskaSearchResult {
 if((exactKeys(v,['status','data'])||exactKeys(v,['status','data','siteShowsSignedIn'])&&v.siteShowsSignedIn===true)&&v.status==='captured'){
  const data=v.data;
  return exactKeys(data,['results','returns'])&&typeof data.results==='string'&&data.results.length>0&&
   (data.returns===null||typeof data.returns==='string'&&data.returns.length>0)&&(!frame||alaskaCaptureFits(data.results,data.returns as string|null));
 }
 if(exactKeys(v,['status','account'])&&v.status==='account-required')return validAccountCheck(v.account)&&v.account.status!=='authenticated';
 return exactKeys(v,['status','reason'])&&v.status==='search-error'&&typeof v.reason==='string'&&(alaskaSearchFailures as readonly string[]).includes(v.reason);
}

// ---------- legacy page-step types (alaska-search-page.ts) ----------
// The exact input of each step. Observations take none; each action carries only
// its single target and the state it expects to change.
export interface AlaskaPageInputs {
 trip:{roundTrip:boolean};airport:{field:'From'|'To';code:string};'pick-airport':{code:string};dates:{dates:string[]};
 'open-passengers':Record<never,never>;'passenger-counts':Record<never,never>;
 'adjust-passenger':{passenger:AlaskaPassenger;direction:'increase'|'decrease';from:number};
 'close-passengers':Record<never,never>;'option-state':Record<never,never>;'set-option':{option:AlaskaOption;checked:boolean};
 submit:Record<never,never>;'select-fare':{flight:string;fare:AlaskaFare};
 'show-more-results':Record<never,never>;'continue-fare':{control:AlaskaContinueControl};
}
export type AlaskaPageStep=keyof AlaskaPageInputs;
export type AlaskaPageInput=Partial<{roundTrip:boolean;field:'From'|'To';code:string;dates:string[];passenger:AlaskaPassenger;direction:'increase'|'decrease';from:number;
 option:AlaskaOption;checked:boolean;flight:string;fare:AlaskaFare;control:AlaskaContinueControl}>;
// 'pending': try again shortly. 'absent': the requested flight is not listed.
// 'stale': the control no longer shows the expected state; nothing was clicked.
export type AlaskaStepOutcome='done'|'pending'|'unrecognized'|'unavailable'|'absent'|'stale';
// No step returns page text, the address or any other free-form value.
export type AlaskaPageResult=AlaskaStepOutcome|AlaskaPassengerCounts|AlaskaOptionState|AlaskaDateObservation|AlaskaAirportObservation;
export type AlaskaCaptureKind='results'|'returns';
export interface AlaskaCapture {kind:AlaskaCaptureKind;status:number;text:string}
