import {validCaptureScope,type CaptureScope,type Tier} from '../../capture-scope.js';
import {exactKeys} from '../../../../browser-extension/src/protocol.js';
import {injectionPoints,injectionKinds,injectionNativeKinds,type InjectionFailure} from '../../../../flight-transport/src/injection-diagnostic.js';
import {validScope,validProof,validAccountCheck,type AccountProof,type AccountCheck} from '../../../../flight-transport/src/account-protocol.js';
export const deltaDomProducts={
 'Main Basic':'BMAIN','Main Classic':'CMAIN','Main Extra':'EMAIN',
 'Comfort Basic':'BDCP','Comfort Classic':'CDCP','Comfort Extra':'EDCP',
 'First Basic':'BFIRST','First Classic':'CFIRST','First Extra':'EFIRST',
 'Premium Select Classic':'CDPS','Premium Select Extra':'EDPS',
} as const;
export type DeltaDomProduct=keyof typeof deltaDomProducts;
export const deltaProductTier=(product:DeltaDomProduct):Tier=>product==='Main Basic'?'Saver':product.startsWith('First')?'First':'Main';
export const deltaCabinFamilies=['Main','Comfort','First','Premium Select','One'] as const;
export type DeltaCabinFamily=typeof deltaCabinFamilies[number];
export const deltaProductFamily=(product:DeltaDomProduct):DeltaCabinFamily=>product.slice(0,product.lastIndexOf(' ')) as DeltaCabinFamily;
export type DeltaDomCabin=typeof deltaDomProducts[DeltaDomProduct]|'CD1';
export type DeltaDomNativeCatalog=Record<DeltaDomCabin,{family:DeltaCabinFamily;product:DeltaDomProduct|null}>;
// Native inventory is broader than exact fare support. CD1 proves Delta One,
// but neither its prefix nor family label proves a Classic/Extra experience.
// Pass this data explicitly into the serialized page parser to avoid closures.
export const deltaDomNativeCatalog:DeltaDomNativeCatalog={
 ...Object.fromEntries(Object.entries(deltaDomProducts).map(([product,code])=>[code,{family:deltaProductFamily(product as DeltaDomProduct),product:product as DeltaDomProduct}])) as Omit<DeltaDomNativeCatalog,'CD1'>,
 CD1:{family:'One',product:null},
};
export const deltaDomCabins=Object.keys(deltaDomNativeCatalog) as DeltaDomCabin[];
export const deltaFamilyTier=(family:DeltaCabinFamily):Tier=>family==='First'||family==='One'?'First':'Main';
export function deltaFamilyTiers(family:DeltaCabinFamily,mixed?:DeltaCabinFamily[]):Tier[] {
 const tiers=new Set([deltaFamilyTier(family),...(mixed??[]).map(deltaFamilyTier)]);
 return (['Saver','Main','First'] as const).filter(t=>tiers.has(t));
}
// Mixed family labels do not identify per-leg fare experiences. Preserve the
// native product tier and add every explicitly advertised cabin family tier.
export function deltaProductTiers(product:DeltaDomProduct,mixed?:DeltaCabinFamily[]):Tier[] {
 const tiers=new Set<Tier>([deltaProductTier(product),...(mixed??[]).map(deltaFamilyTier)]);
 return (['Saver','Main','First'] as const).filter(t=>tiers.has(t));
}
// Outbound cells open a family; return cells quote one exact product.
export function deltaCabinProducts(cabin:DeltaDomCabin,phase:'outbound'|'return'):DeltaDomProduct[] {
 return (Object.keys(deltaDomProducts) as DeltaDomProduct[]).filter(product=>phase==='return'?deltaDomProducts[product]===cabin:deltaDomProducts[product].slice(1)===cabin.slice(1));
}
export interface DeltaDomSearchQuery {origin:string;destination:string;depart:string;returnDate:string|null;outboundFlight:string|null;outboundFare:DeltaDomProduct|null}
export interface DeltaDomSearchRequest {action:'delta-dom-search';source:'delta';profile:string;/** null: signed out, no account check (route-search.ts). */expected:AccountProof|null;query:DeltaDomSearchQuery;captureFilters?:CaptureScope}
export interface DeltaDomRow {key:string;origin:string;destination:string;departureTime:string;arrivalTime:string;arrivalDate:string;durationMinutes:number;stops:number;flightNumbers:string[];cabins:DeltaDomCabin[];mixedCabins?:Partial<Record<DeltaDomCabin,DeltaCabinFamily[]>>}
export interface DeltaDomSegment {origin:string;destination:string;departureTime:string;arrivalTime:string;departureDate:string;arrivalDate:string;durationMinutes:number;connectionMinutes:number|null;flightNumber:string;operatingAirline:string|null}
export interface DeltaDomFare {product:DeltaDomProduct;available:boolean;amount:number|null;from:boolean;mixedCabins?:DeltaCabinFamily[]}
export interface DeltaDomOption extends DeltaDomRow {/** Empty exactly when `detailsNotRead`. */segments:DeltaDomSegment[];fares:DeltaDomFare[];/** The flight's details dialog could not be read; its row and fares were. */detailsNotRead?:true;/** Its cells whose fares could not be read, or with `partial` not all of them. `fares` may be empty only with one. */faresNotRead?:DeltaCellNotRead[]}
/** `products`: the fares that may be among those not read, without any whose own card was read. */
export interface DeltaCellNotRead {cabin:DeltaDomCabin;products:DeltaDomProduct[];partial?:true}
export interface DeltaDomCapture {captureFilters?:CaptureScope;phase:'outbound'|'return';options:DeltaDomOption[];selectedOutbound:DeltaDomOption|null}
export interface DeltaInjectionDiagnostic extends Required<InjectionFailure> {
 phase:'outbound'|'return';action:DeltaDomPageAction|'results-gate'|'return-gate';
 substep:'ready'|'observer-read'|'page-action';
 actionEffect:'not-attempted'|'confirmed'|'unknown';
}
export function validDeltaInjectionDiagnostic(v:unknown):v is DeltaInjectionDiagnostic {
 if(!exactKeys(v,['phase','action','substep','point','kind','native','actionEffect'])||!Object.values(v).every(value=>typeof value==='string')||!['outbound','return'].includes(String(v.phase))||
  !['results-gate','return-gate','state','open-filter','close-filter','show-more-results','open-details','read-details','close-details','open-fares','read-fares','acknowledge-basic','select'].includes(String(v.action))||
  !injectionPoints.includes(v.point as typeof injectionPoints[number])||!injectionKinds.includes(v.kind as typeof injectionKinds[number])||!injectionNativeKinds.includes(v.native as typeof injectionNativeKinds[number]))return false;
 if(String(v.kind).startsWith('native-')?(v.native==='none'):(v.native!=='none'))return false;
 if(v.action==='results-gate'||v.action==='return-gate'){
  if(v.phase!==(v.action==='results-gate'?'outbound':'return')||v.substep!=='ready')return false;
 }
 // A lost injection cannot positively acknowledge its page action. Earlier
 // substeps describe only this invocation, not actions from preceding calls.
 if(v.substep==='ready')return ['readiness','initializer'].includes(String(v.point))&&v.actionEffect==='not-attempted';
 if(v.substep==='observer-read')return v.point==='run'&&v.actionEffect==='not-attempted';
 return v.substep==='page-action'&&v.point==='run'&&v.actionEffect==='unknown';
}
export const deltaExecutionStages=['account-before','open-search','form','results-gate','return-gate','open-filter','close-filter','show-more-results','state','open-details','read-details','close-details','open-fares','read-fares','acknowledge-basic','select','account-after'] as const;
export const deltaExecutionCauses=['page-unrecognized','ready-timeout','ready-timeout-pending-navigation','ready-timeout-document-loading','ready-timeout-probe-timeout','ready-timeout-initializer-pending','ready-timeout-unobserved','injection-failed','permission-required','contract-unobserved','identity-mismatch','flow-timeout','dom-limit'] as const;
export type DeltaExecutionFailure=`execution-${typeof deltaExecutionStages[number]}-${typeof deltaExecutionCauses[number]}`;
const deltaExecutionFailures=deltaExecutionStages.flatMap(stage=>deltaExecutionCauses.map(cause=>`execution-${stage}-${cause}` as DeltaExecutionFailure));
export type DeltaPickerFailure=`form-picker-${'origin'|'destination'}-origin-${'committed'|'unresolved'}-destination-${'committed'|'unresolved'}-choice-${'unpicked'|'picked'|'reopened'}`;
const deltaPickerFailures=(['origin','destination'] as const).flatMap(picker=>(['committed','unresolved'] as const).flatMap(origin=>(['committed','unresolved'] as const).flatMap(destination=>(['unpicked','picked','reopened'] as const).map(choice=>`form-picker-${picker}-origin-${origin}-destination-${destination}-choice-${choice}` as DeltaPickerFailure))));
const deltaAirportFailures=(['origin','destination'] as const).flatMap(field=>(['absent','hidden','multiple','mismatch'] as const).map(reason=>`form-${field}-${reason}` as const));
export const deltaDomSearchFailures=[...deltaAirportFailures,...deltaExecutionFailures,...deltaPickerFailures,'results-gate-unrecognized','results-not-loaded','details-response-invalid','details-response-query-currency','details-response-flight-set','details-response-trip-match','details-response-trip-time','details-response-segment-time','details-response-segment-duration','details-response-leg-count','details-response-leg-duration-missing','details-response-leg-duration-mismatch','details-response-leg-route-time','details-response-segment-invalid','details-response-normalization','details-response-conflict','details-response-partial','details-response-unavailable','details-segment-card-missing','details-segment-card-hidden','details-segment-card-partial','details-segment-card-extra','results-filter-missing','row-count-mismatch','details-dialog-missing','details-modal-unsupported','fare-panel-count','fare-panel-skeleton','fare-panel-list-absent','fare-panel-list-hidden','fare-panel-list-multiple','fare-panel-item-count','fare-panel-card-count','fare-panel-item-host','fare-panel-item-card','fare-panel-host-containment','fare-panel-family','form-airport-picker-label','form-airport-picker-unprimed','form-airport-picker-input','form-airport-picker-empty','form-airport-picker-ambiguous','form-airport-picker-pending','form-airport-picker-committed','results-count-label','results-active-filters','results-limit','row-index','row-flight-numbers','row-cabins','row-duplicates','details-segment-count','fare-cell-missing','results-changed','form-location','form-origin','form-destination','form-trip','form-passengers','form-dates','form-submit','form-checkboxes','form-airport-picker','form-unresolved-airport','form-discount','form-ready','browser-required','cancelled','network-error','query-mismatch','page-unrecognized','incomplete-results','unsupported-products','date-unrecognized','fare-price-disclaimer','fare-currency','fare-currency-widget-absent','fare-currency-widget-hidden','fare-currency-widget-multiple','fare-currency-tabs-absent','fare-currency-response-mismatch','fare-currency-selection-absent','fare-currency-selection-multiple','fare-currency-text-empty','fare-currency-usd-spacing','fare-currency-usd-decoration','fare-currency-miles','fare-brand-name','fare-amount-format','fare-drawer-card','fare-return-cell','selection-unavailable','timed-out','invalid-response','no-results','provider-error'] as const;
export type DeltaDomSearchFailure=typeof deltaDomSearchFailures[number];
export interface DeltaCurrencyNode {parent:number;tag:'button'|'span'|'div'|'label'|'input'|'other';role:'tab'|'tablist'|'radio'|'radiogroup'|'button'|'none'|'other';selected:'true'|'false'|'none'|'other';pressed:'true'|'false'|'none'|'other';checked:'true'|'false'|'none'|'other';inputChecked:boolean|null;disabled:boolean;visible:boolean;display:'none'|'contents'|'other';text:'usd'|'miles'|'usd-and-miles'|'usd-decorated'|'empty'|'other';selectedClass:boolean;ariaLabel:'usd'|'miles'|'usd-and-miles'|'usd-decorated'|'empty'|'other';ariaHidden:'true'|'false'|'none'|'other'}
export const deltaResponseCurrencies=['watching','provider-error','invalid-response','capture-too-large','query-mismatch','coverage-missed','coverage-unknown','observer-saturated','usd','non-usd','mixed','empty','unavailable'] as const;
export interface DeltaCurrencyMatch {phase:'outbound'|'return';action:DeltaDomPageAction;total:number;loaded:number;proofRows:number;matchedRows:number;uniqueProofRows:number;uniqueLoadedRows:number;unpairedRows:number;fields:{origin:number;destination:number;departureDate:number;departureTime:number;arrivalDate:number;arrivalTime:number;duration:number;stops:number}}
export function validDeltaCurrencyMatch(v:unknown):v is DeltaCurrencyMatch {
 if(!exactKeys(v,['phase','action','total','loaded','proofRows','matchedRows','uniqueProofRows','uniqueLoadedRows','unpairedRows','fields'])||!['outbound','return'].includes(String(v.phase))||!['state','open-filter','close-filter','show-more-results','open-details','read-details','close-details','open-fares','read-fares','acknowledge-basic','select'].includes(String(v.action))||!['total','loaded','proofRows'].every(k=>integer(v[k],1,50))||!integer(v.matchedRows,0,Number(v.loaded))||!integer(v.unpairedRows,0,Number(v.loaded))||!integer(v.uniqueProofRows,1,Number(v.proofRows))||!integer(v.uniqueLoadedRows,1,Number(v.loaded)))return false;
 return exactKeys(v.fields,['origin','destination','departureDate','departureTime','arrivalDate','arrivalTime','duration','stops'])&&Object.values(v.fields).every(n=>integer(n,0,Number(v.loaded)-Number(v.unpairedRows)));
}
export interface DeltaCurrencyDiagnostic {match?:DeltaCurrencyMatch;response?:typeof deltaResponseCurrencies[number];truncated:boolean;flightRows:number;visibility:'visible'|'hidden'|'other';readyState:'loading'|'interactive'|'complete';nodes:DeltaCurrencyNode[]}
export function validDeltaCurrencyDiagnostic(v:unknown):v is DeltaCurrencyDiagnostic {
 if(!exactKeys(v,['truncated','nodes','flightRows','visibility','readyState',...(v&&typeof v==='object'&&Object.hasOwn(v,'response')?['response']:[]),...(v&&typeof v==='object'&&Object.hasOwn(v,'match')?['match']:[])])||Object.hasOwn(v,'response')&&!deltaResponseCurrencies.includes(v.response as typeof deltaResponseCurrencies[number])||Object.hasOwn(v,'match')&&!validDeltaCurrencyMatch(v.match)||typeof v.truncated!=='boolean'||!Number.isInteger(v.flightRows)||Number(v.flightRows)<0||Number(v.flightRows)>51||!['visible','hidden','other'].includes(v.visibility as string)||!['loading','interactive','complete'].includes(v.readyState as string)||!Array.isArray(v.nodes)||v.nodes.length>32)return false;
 return v.nodes.every((n,i)=>exactKeys(n,['parent','tag','role','selected','pressed','checked','inputChecked','disabled','visible','display','text','selectedClass','ariaLabel','ariaHidden'])&&Number.isInteger(n.parent)&&Number(n.parent)>=-1&&Number(n.parent)<i&&[n.tag,n.role,n.selected,n.pressed,n.checked,n.display,n.text,n.ariaLabel,n.ariaHidden].every(x=>typeof x==='string')&&['button','span','div','label','input','other'].includes(String(n.tag))&&['tab','tablist','radio','radiogroup','button','none','other'].includes(String(n.role))&&[n.selected,n.pressed,n.checked,n.ariaHidden].every(x=>['true','false','none','other'].includes(String(x)))&&(n.inputChecked===null||typeof n.inputChecked==='boolean')&&typeof n.disabled==='boolean'&&typeof n.visible==='boolean'&&['none','contents','other'].includes(String(n.display))&&['usd','miles','usd-and-miles','usd-decorated','empty','other'].includes(String(n.text))&&['usd','miles','usd-and-miles','usd-decorated','empty','other'].includes(String(n.ariaLabel))&&typeof n.selectedClass==='boolean');
}
export interface DeltaFarePanelState {skeletons:number;cards:number;matchingCards:number;lists:number;visibleLists:number;listItems:number;truncated:boolean;visibility:'visible'|'hidden'|'other';readyState:'loading'|'interactive'|'complete'}
export interface DeltaFareOpen {disposition:'clicked'|'skipped-loading'|'skipped-ready';before:DeltaFarePanelState}
export interface DeltaFarePanelDiagnostic {phase:'outbound'|'return';rowIndex:number;rowCount:number;cabin:DeltaDomCabin;open:DeltaFareOpen|null;last:DeltaFarePanelState|null;pollAttempts:number;elapsedMs:number}
export function validDeltaFarePanelState(v:unknown):v is DeltaFarePanelState {
 return exactKeys(v,['skeletons','cards','matchingCards','lists','visibleLists','listItems','truncated','visibility','readyState'])&&
  ['skeletons','cards','matchingCards','lists','visibleLists','listItems'].every(k=>integer(v[k],0,32))&&Number(v.matchingCards)<=Number(v.cards)&&Number(v.visibleLists)<=Number(v.lists)&&typeof v.truncated==='boolean'&&['visible','hidden','other'].includes(String(v.visibility))&&['loading','interactive','complete'].includes(String(v.readyState));
}
export function validDeltaFareOpen(v:unknown):v is DeltaFareOpen {return exactKeys(v,['disposition','before'])&&['clicked','skipped-loading','skipped-ready'].includes(String(v.disposition))&&validDeltaFarePanelState(v.before);}
export function validDeltaFarePanelDiagnostic(v:unknown):v is DeltaFarePanelDiagnostic {
 return exactKeys(v,['phase','rowIndex','rowCount','cabin','open','last','pollAttempts','elapsedMs'])&&['outbound','return'].includes(String(v.phase))&&integer(v.rowCount,1,50)&&integer(v.rowIndex,0,49)&&Number(v.rowIndex)<Number(v.rowCount)&&deltaDomCabins.includes(v.cabin as DeltaDomCabin)&&(v.open===null||validDeltaFareOpen(v.open))&&(v.last===null||validDeltaFarePanelState(v.last))&&Number.isSafeInteger(v.pollAttempts)&&Number(v.pollAttempts)>=0&&Number.isSafeInteger(v.elapsedMs)&&Number(v.elapsedMs)>=0;
}
export const deltaQueryChecks=['path','search-route-control','trip-control','passenger-control','travel-dates','phase-label','phase-date','route-codes','selected-summary','selected-times','selected-product','row-route','details-flight'] as const;
export interface DeltaQueryDiagnostic {phase:'outbound'|'return';action:DeltaDomPageAction;check:typeof deltaQueryChecks[number]}
export function validDeltaQueryDiagnostic(v:unknown):v is DeltaQueryDiagnostic {return exactKeys(v,['phase','action','check'])&&['outbound','return'].includes(String(v.phase))&&['state','open-filter','close-filter','show-more-results','open-details','read-details','close-details','open-fares','read-fares','acknowledge-basic','select'].includes(String(v.action))&&deltaQueryChecks.includes(v.check as typeof deltaQueryChecks[number]);}
export interface DeltaListDiagnostic {total:number;visibleGrids:number;allGrids:number;indexedGrids:number;otherGrids:number;indices:number[];truncated:boolean;controls:{label:'see-more'|'show-more'|'load-more'|'view-more'|'show-all'|'view-all'|'more-flights'|'other';enabled:boolean}[]}
export function validDeltaListDiagnostic(v:unknown):v is DeltaListDiagnostic {
 return exactKeys(v,['total','visibleGrids','allGrids','indexedGrids','otherGrids','indices','truncated','controls'])&&integer(v.total,1,50)&&['visibleGrids','allGrids','indexedGrids','otherGrids'].every(k=>integer(v[k],0,10000))&&Array.isArray(v.indices)&&v.indices.length<=51&&v.indices.every(n=>integer(n,0,10000))&&typeof v.truncated==='boolean'&&Array.isArray(v.controls)&&v.controls.length<=8&&v.controls.every(c=>exactKeys(c,['label','enabled'])&&['see-more','show-more','load-more','view-more','show-all','view-all','more-flights','other'].includes(String(c.label))&&typeof c.enabled==='boolean');
}
export const deltaLayoutFamilies=['main','comfort','first','premium-select','delta-one','basic-business','empty','other'] as const;
export type DeltaLayoutFamily=typeof deltaLayoutFamilies[number];
type DeltaLayoutScope={phase:'outbound'|'return';action:DeltaDomPageAction;rowIndex:number;rowCount:number;truncated:boolean};
export type DeltaLayoutDiagnostic=DeltaLayoutScope & (
 {kind:'products';products:{code:string|null;header:DeltaLayoutFamily;brands:DeltaLayoutFamily[]}[]} |
 {kind:'details';dialogs:{kind:'flight-details'|'shopping-product'|'other';segmentHosts:number;visibleSegmentNumbers:number}[];responseRefusal?:DeltaDomSearchFailure});
export function validDeltaLayoutDiagnostic(v:unknown):v is DeltaLayoutDiagnostic {
 if(!v||typeof v!=='object')return false;const r=v as Record<string,unknown>;
 const common=['kind','phase','action','rowIndex','rowCount','truncated'];
 if(!['outbound','return'].includes(String(r.phase))||!['state','open-filter','close-filter','show-more-results','open-details','read-details','close-details','open-fares','read-fares','acknowledge-basic','select'].includes(String(r.action))||!integer(r.rowCount,1,50)||!integer(r.rowIndex,0,Number(r.rowCount)-1)||typeof r.truncated!=='boolean')return false;
 if(r.kind==='products')return exactKeys(r,[...common,'products'])&&arr(r.products,8,p=>exactKeys(p,['code','header','brands'])&&(p.code===null||typeof p.code==='string'&&/^[A-Z][A-Z0-9]{0,15}$/.test(p.code))&&deltaLayoutFamilies.includes(p.header as DeltaLayoutFamily)&&arr(p.brands,4,b=>deltaLayoutFamilies.includes(b as DeltaLayoutFamily)),1);
 if(r.kind!=='details'||r.action!=='read-details'||!exactKeys(r,[...common,'dialogs',...(Object.hasOwn(r,'responseRefusal')?['responseRefusal']:[])]))return false;
 return (!Object.hasOwn(r,'responseRefusal')||typeof r.responseRefusal==='string'&&r.responseRefusal.startsWith('details-response-')&&deltaDomSearchFailures.includes(r.responseRefusal as DeltaDomSearchFailure))&&arr(r.dialogs,4,d=>exactKeys(d,['kind','segmentHosts','visibleSegmentNumbers'])&&['flight-details','shopping-product','other'].includes(String(d.kind))&&integer(d.segmentHosts,0,16)&&integer(d.visibleSegmentNumbers,0,16),1);
}
const validCurrencyError=(v:unknown,kind:'state'|'status')=>{
 const record=v as Record<string,unknown>|null;
 if(!record||!exactKeys(record,[kind,'reason',...(Object.hasOwn(record,'layout')?['layout']:[]),...(Object.hasOwn(record,'query')?['query']:[]),...(Object.hasOwn(record,'currency')?['currency']:[]),...(kind==='status'&&Object.hasOwn(record,'farePanel')?['farePanel']:[]),...(kind==='status'&&Object.hasOwn(record,'list')?['list']:[])]))return false;
 return deltaDomSearchFailures.includes(record.reason as DeltaDomSearchFailure)&&(!Object.hasOwn(record,'layout')||validDeltaLayoutDiagnostic(record.layout)&&(record.layout.kind==='products'?record.reason==='unsupported-products':record.reason==='details-modal-unsupported'))&&(!Object.hasOwn(record,'query')||record.reason==='query-mismatch'&&validDeltaQueryDiagnostic(record.query))&&(!Object.hasOwn(record,'currency')||String(record.reason).startsWith('fare-currency')&&validDeltaCurrencyDiagnostic(record.currency)&&(!record.currency.match||record.reason==='fare-currency-response-mismatch'))&&(!Object.hasOwn(record,'farePanel')||kind==='status'&&String(record.reason).startsWith('fare-panel-')&&validDeltaFarePanelDiagnostic(record.farePanel))&&(!Object.hasOwn(record,'list')||kind==='status'&&record.reason==='row-count-mismatch'&&validDeltaListDiagnostic(record.list));
};
export const deltaTimingStages=['account-before','search-navigation','form-ready','outbound-capture','return-capture','account-after'] as const;
export interface DeltaDomTiming {stage:typeof deltaTimingStages[number];elapsedMs:number}
export function validDeltaDomTimings(value:unknown,complete=false,phase?:DeltaDomCapture['phase']):value is DeltaDomTiming[] {
 if(!Array.isArray(value)||value.length>6)return false;
 const sequences=phase?[phase==='return'?deltaTimingStages:deltaTimingStages.filter(s=>s!=='return-capture')]:[deltaTimingStages,deltaTimingStages.filter(s=>s!=='return-capture')];
 return sequences.some(expected=>(complete?value.length===expected.length:value.length<=expected.length)&&value.every((v,i)=>exactKeys(v,['stage','elapsedMs'])&&v.stage===expected[i]&&Number.isSafeInteger(v.elapsedMs)&&Number(v.elapsedMs)>=0&&(i===0||Number(v.elapsedMs)>=value[i-1].elapsedMs)));
}
/** `siteShowsSignedIn`: a signed-out search's one sample saw an account signed in (visitor-sample.ts). */
export type DeltaDomSearchResult=({status:'captured';data:DeltaDomCapture;siteShowsSignedIn?:true}|{status:'account-required';account:Exclude<AccountCheck,{status:'authenticated'}>}|{status:'search-error';reason:DeltaDomSearchFailure;layout?:DeltaLayoutDiagnostic;currency?:DeltaCurrencyDiagnostic;farePanel?:DeltaFarePanelDiagnostic;list?:DeltaListDiagnostic;query?:DeltaQueryDiagnostic;injection?:DeltaInjectionDiagnostic})&{timings?:DeltaDomTiming[]};
/** What the fare cells that show none of their known fields look like, for the trace only: the first
 * one's row, column and content as words, and how many there are. `asked`: those in a cabin the search
 * asked for; `hiddenFields`: known fields the first one holds but does not show. */
export interface DeltaEmptyCells {row:number;rows:number;code:DeltaDomCabin;asked:number;empty:number;cells:number;headers:number;hiddenFields:number;text:string;children:string[]}
export type DeltaDomPageAction='show-more-results'|'state'|'open-filter'|'close-filter'|'open-details'|'read-details'|'close-details'|'open-fares'|'read-fares'|'acknowledge-basic'|'select';
export interface DeltaDomPageInput {query:DeltaDomSearchQuery;phase:'outbound'|'return';summaryOnly?:true;expectedSummaryKeys?:string[];cabinSummaryKeys?:string[];expectedRows?:number;key?:string;rowIndex?:number;cabin?:DeltaDomCabin;product?:DeltaDomProduct;selected?:DeltaDomRow;currencyRows?:string[];currencyKeys?:string[];retainedKeys?:string[];/** This phase's captured offers response quotes another currency. */responseNotUsd?:true;/** The panel did not become readable (fare-panels.ts): take the cards that name this cabin's family, if its own fare is one of them. */partial?:true;/** One-way: columns of cabins the search did not ask for, never read. */outsideCabins?:DeltaDomCabin[];/** The tab is in front: scroll the first empty fare cell into view. */reveal?:true}
export type DeltaDomPageResult={state:'acted';fareOpen?:DeltaFareOpen}|{state:'waiting';reason?:DeltaDomSearchFailure;farePanel?:DeltaFarePanelState;list?:DeltaListDiagnostic;emptyCells?:DeltaEmptyCells}|{state:'error';reason:DeltaDomSearchFailure;layout?:DeltaLayoutDiagnostic;currency?:DeltaCurrencyDiagnostic;query?:DeltaQueryDiagnostic}|{state:'rows';rows:DeltaDomRow[];emptyCells?:DeltaEmptyCells}|{state:'details';segments:DeltaDomSegment[]}|{state:'fares';fares:DeltaDomFare[];/** The cell holds another fare that could not be read: which it may be. */unread?:DeltaDomProduct[]};
const arr=(v:unknown,max:number,check:(v:unknown)=>boolean,min=0)=>Array.isArray(v)&&v.length>=min&&v.length<=max&&v.every(value=>check(value));
const text=(v:unknown,max=160)=>typeof v==='string'&&v.length>0&&v.length<=max&&!/[\x00-\x1f\x7f-\x9f]/.test(v);
const code=(v:unknown)=>typeof v==='string'&&/^[A-Z]{3}$/.test(v);
const date=(v:unknown)=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v;
const integer=(v:unknown,min:number,max:number)=>typeof v==='number'&&Number.isInteger(v)&&v>=min&&v<=max;
const time=(v:unknown)=>typeof v==='string'&&/^([01]\d|2[0-3]):[0-5]\d$/.test(v);
export const validDeltaDomProduct=(v:unknown):v is DeltaDomProduct=>typeof v==='string'&&Object.hasOwn(deltaDomProducts,v);
export function validDeltaDomQuery(v:unknown):v is DeltaDomSearchQuery {
 return exactKeys(v,['origin','destination','depart','returnDate','outboundFlight','outboundFare'])&&code(v.origin)&&code(v.destination)&&v.origin!==v.destination&&date(v.depart)&&(v.returnDate===null||date(v.returnDate)&&String(v.returnDate)>=String(v.depart))&&
  (v.outboundFlight===null&&v.outboundFare===null||v.returnDate!==null&&typeof v.outboundFlight==='string'&&/^[A-Z0-9]{2}\d{1,4}(?:,[A-Z0-9]{2}\d{1,4}){0,3}$/.test(v.outboundFlight)&&validDeltaDomProduct(v.outboundFare));
}
function scopedKeys(v:unknown,required:string[]):v is Record<string,unknown> {
 const scoped=!!v&&typeof v==='object'&&Object.hasOwn(v,'captureFilters');
 return exactKeys(v,[...required,...(scoped?['captureFilters']:[])])&&(!scoped||validCaptureScope(v.captureFilters));
}
export function validDeltaDomSearchRequest(v:unknown):v is DeltaDomSearchRequest {
 return scopedKeys(v,['action','source','profile','expected','query'])&&v.action==='delta-dom-search'&&v.source==='delta'&&validScope(v)&&(v.expected===null||validProof(v.expected))&&validDeltaDomQuery(v.query);
}
const rowKeys=['key','origin','destination','departureTime','arrivalTime','arrivalDate','durationMinutes','stops','flightNumbers','cabins'];
function validMix(v:unknown,family:DeltaCabinFamily,max=4):v is DeltaCabinFamily[] {
 return arr(v,max,f=>deltaCabinFamilies.includes(f as DeltaCabinFamily),2)&&new Set(v as unknown[]).size===(v as unknown[]).length&&(v as string[]).includes(family);
}
export function validDeltaDomRow(v:unknown,option=false):v is DeltaDomRow {
 const mixed=!!v&&typeof v==='object'&&Object.hasOwn(v,'mixedCabins');
 if(!exactKeys(v,[...(option?[...rowKeys,'segments','fares',...(!!v&&typeof v==='object'&&Object.hasOwn(v,'detailsNotRead')?['detailsNotRead']:[]),...(!!v&&typeof v==='object'&&Object.hasOwn(v,'faresNotRead')?['faresNotRead']:[])]:rowKeys),...(mixed?['mixedCabins']:[])])||!text(v.key,1600)||!code(v.origin)||!code(v.destination)||v.origin===v.destination||!time(v.departureTime)||!time(v.arrivalTime)||!date(v.arrivalDate)||!integer(v.durationMinutes,1,10080)||!integer(v.stops,0,3)||!arr(v.flightNumbers,4,f=>typeof f==='string'&&/^[A-Z0-9]{2}\d{1,4}$/.test(f),1)||!arr(v.cabins,deltaDomCabins.length,c=>deltaDomCabins.includes(c as DeltaDomCabin),option?1:0)||new Set(v.cabins as unknown[]).size!==(v.cabins as unknown[]).length)return false;
 if(!mixed)return true;
 const mixes=v.mixedCabins;if(!mixes||typeof mixes!=='object'||Array.isArray(mixes)||!Object.keys(mixes).length)return false;
 return Object.entries(mixes).every(([c,labels])=>(v.cabins as string[]).includes(c)&&validMix(labels,deltaDomNativeCatalog[c as DeltaDomCabin].family,Math.min(4,(v.flightNumbers as string[]).length)));
}
export function validDeltaDomSegment(v:unknown):v is DeltaDomSegment {
 return exactKeys(v,['origin','destination','departureTime','arrivalTime','departureDate','arrivalDate','durationMinutes','connectionMinutes','flightNumber','operatingAirline'])&&code(v.origin)&&code(v.destination)&&v.origin!==v.destination&&time(v.departureTime)&&time(v.arrivalTime)&&date(v.departureDate)&&date(v.arrivalDate)&&integer(v.durationMinutes,1,10080)&&(v.connectionMinutes===null||integer(v.connectionMinutes,0,10080))&&typeof v.flightNumber==='string'&&/^[A-Z0-9]{2}\d{1,4}$/.test(v.flightNumber)&&(v.operatingAirline===null||text(v.operatingAirline));
}
export function validDeltaDomFare(v:unknown):v is DeltaDomFare {return exactKeys(v,['product','available','amount','from',...(!!v&&typeof v==='object'&&Object.hasOwn(v,'mixedCabins')?['mixedCabins']:[])])&&validDeltaDomProduct(v.product)&&(!Object.hasOwn(v,'mixedCabins')||validMix(v.mixedCabins,deltaProductFamily(v.product)))&&typeof v.available==='boolean'&&(v.available?typeof v.amount==='number'&&Number.isFinite(v.amount)&&v.amount>=0&&v.amount<=1000000:v.amount===null)&&typeof v.from==='boolean';}
const validCellNotRead=(v:unknown)=>exactKeys(v,['cabin','products',...(!!v&&typeof v==='object'&&Object.hasOwn(v,'partial')?['partial']:[])])&&deltaDomCabins.includes(v.cabin as DeltaDomCabin)&&(!Object.hasOwn(v,'partial')||v.partial===true)&&
 arr(v.products,3,p=>validDeltaDomProduct(p)&&deltaDomProducts[p].slice(1)===String(v.cabin).slice(1),1)&&new Set(v.products as unknown[]).size===(v.products as unknown[]).length;
export function validDeltaDomOption(v:unknown):v is DeltaDomOption {
 if(!validDeltaDomRow(v,true))return false;const row=v as DeltaDomOption;
 if(Object.hasOwn(row,'detailsNotRead')&&row.detailsNotRead!==true||!arr(row.segments,row.detailsNotRead?0:4,validDeltaDomSegment,row.detailsNotRead?0:1)||!arr(row.fares,11,validDeltaDomFare,row.faresNotRead?0:1)||new Set(row.fares.map(f=>f.product)).size!==row.fares.length)return false;
 if(Object.hasOwn(row,'faresNotRead')&&(!arr(row.faresNotRead,deltaDomCabins.length,validCellNotRead,1)||new Set(row.faresNotRead!.map(c=>c.cabin)).size!==row.faresNotRead!.length||!row.faresNotRead!.every(c=>row.cabins.includes(c.cabin))))return false;
 return row.fares.every(f=>{
  const matching=row.cabins.filter(c=>c.slice(1)===deltaDomProducts[f.product].slice(1));
  const expected=matching.map(c=>row.mixedCabins?.[c]).filter(Boolean);
  return expected.length?expected.every(m=>JSON.stringify(m)===JSON.stringify(f.mixedCabins)):f.mixedCabins===undefined;
 });
}
export function validDeltaDomCapture(v:unknown):v is DeltaDomCapture {
 return scopedKeys(v,['phase','options','selectedOutbound'])&&['outbound','return'].includes(String(v.phase))&&arr(v.options,50,validDeltaDomOption,'captureFilters' in v?0:1)&&new Set((v.options as DeltaDomOption[]).map(o=>o.key)).size===(v.options as DeltaDomOption[]).length&&(v.phase==='outbound'?v.selectedOutbound===null:validDeltaDomOption(v.selectedOutbound));
}
export function validDeltaDomSearchResult(v:unknown):v is DeltaDomSearchResult {
 if(v&&typeof v==='object'&&!Array.isArray(v)&&Object.hasOwn(v,'injection')){
  const {injection,...rest}=v as Record<string,unknown>;
  return validDeltaInjectionDiagnostic(injection)&&rest.status==='search-error'&&rest.reason===`execution-${injection.action}-injection-failed`&&validDeltaDomSearchResult(rest);
 }
 if(v&&typeof v==='object'&&!Array.isArray(v)&&Object.hasOwn(v,'timings')){
  const {timings,...rest}=v as Record<string,unknown>;
  return validDeltaDomSearchResult(rest)&&validDeltaDomTimings(timings,rest.status==='captured',rest.status==='captured'?rest.data.phase:undefined);
 }
 if((exactKeys(v,['status','data'])||exactKeys(v,['status','data','siteShowsSignedIn'])&&v.siteShowsSignedIn===true)&&v.status==='captured')return validDeltaDomCapture(v.data);
 if(exactKeys(v,['status','account'])&&v.status==='account-required')return validAccountCheck(v.account)&&v.account.status!=='authenticated';
 return validCurrencyError(v,'status')&&(v as {status?:unknown}).status==='search-error';
}
export function validDeltaDomPageResult(v:unknown):v is DeltaDomPageResult {
 if(exactKeys(v,['state'])&&['waiting','acted'].includes(String(v.state)))return true;
 if(exactKeys(v,['state','fareOpen'])&&v.state==='acted')return validDeltaFareOpen(v.fareOpen);
 if(exactKeys(v,['state','reason','farePanel'])&&v.state==='waiting')return deltaDomSearchFailures.includes(v.reason as DeltaDomSearchFailure)&&String(v.reason).startsWith('fare-panel-')&&validDeltaFarePanelState(v.farePanel);
 if(exactKeys(v,['state','reason','list'])&&v.state==='waiting'&&v.reason==='row-count-mismatch')return validDeltaListDiagnostic(v.list);
 if(exactKeys(v,['state','reason'])&&v.state==='waiting'&&deltaDomSearchFailures.includes(v.reason as DeltaDomSearchFailure))return true;
 if(validCurrencyError(v,'state')&&(v as {state?:unknown}).state==='error')return true;
 if(exactKeys(v,['state','rows'])&&v.state==='rows')return arr(v.rows,50,validDeltaDomRow,1);
 if(exactKeys(v,['state','segments'])&&v.state==='details')return arr(v.segments,4,validDeltaDomSegment,1);
 if(exactKeys(v,['state','fares'])&&v.state==='fares')return arr(v.fares,11,validDeltaDomFare);
 return false;
}
