import {exactKeys} from '../protocol.js';
import {validMarriottPriceUrlChange,type MarriottPriceUrlChange} from './marriott-price-url-change.js';
import {safeMarriottText,validMarriottDestinationDiagnostic,validMarriottDestinationFailureContext,type MarriottDestinationDiagnostic,type MarriottDestinationFailureContext} from './marriott-destination-protocol.js';
import {validMarriottNativeSearchPageResult,type MarriottNativeSearchPageResult} from './marriott-native-search-protocol.js';
import {validMarriottPublicQuery,type MarriottPublicQuery} from './marriott-public-query.js';
import {validMarriottRoomName,validMarriottRoomRows} from './marriott-room-rates-page.js';
// v20: an optional `points:true` (direct path only) adds one native points step after
// proven cash; the result then always carries a closed `points` part.
// v21: points failures name their location with five finite reasons; the generic
// `context-changed` stays readable but is no longer written.
// v22: an optional `rates:true` (direct path only, never with points) follows the first
// verified hotel's own site-displayed rate link once in the owned tab and returns a
// closed `rates` part: a finite landing class and the existing sanitized capture.
// v23: on a reached room page the verified hotel, dates and occupancy are checked, taxes
// and fees are shown, the first public room's rates are expanded once and its bounded
// public text rows return as `room` evidence (`rates-unparsed`); still never an offer.
// v24: one `expand` injection observes the room card selected before its single click;
// `room` evidence is that card's text with a `change` class (no `selection`), also kept
// on `expand-unverified`; `room-missing`/`room-replaced` replace `room-ambiguous`.
// v25: `room` evidence carries `observedAt`, the time the expand injection returned; it
// is never in the future and falls after the cash page read within one request.
// v26: an optional `roomPoints:true` (direct, with `rates`, never with old card `points`)
// switches the reached room page to the site's own points mode after the cash room step
// and returns a closed `roomPoints` part: finite reason, at most one named reward room's
// unparsed text. Cash page, rates and their stamps are never altered by it.
// v27 accepts up to 120 bounded public room rows and uses the native points search submit.
// v29: `rates` (and `roomPoints` with it) are also accepted on the home-form action, run
// on that branch's own verified cash document; card `points` stay direct-only.
// v30: the temporary v28 controls `probe` is removed (a room-points part never carries
// it); the room page's own structurally bound search-form "Update" is accepted as the
// points search submit alongside the results-page "Update Search".
// v31: that "Update" is bound through the lowest common ancestor of it, the points box and
// a verified guests header button (same exclusions), matched on its visible text, and may
// identify the form while disabled; it is clicked only when enabled.
// v33: a room points part never carries a trace. The room page "Update" is identified
// without consulting an enclosing form's action: as a type=button control its own click
// handler defines what it does, and its effect is accepted only as a new points-mode room
// page document.
export const marriottPublicPriceVersion=33,marriottPublicPriceLimit=128*1024;
export interface MarriottPublicPriceRequest {source:'marriott';profile:string;action:'search-public-prices-v1'|'search-public-prices-direct-v1';query:MarriottPublicQuery;scanLimit:number;points?:true;rates?:true;roomPoints?:true}
// Room rates are not parsed yet: every outcome is unverified. `reader-pending` means one
// public landing was reached and captured but the room step did not run; the room-step
// reasons name where it stopped. `rates-unparsed` carries the selected card's changed,
// stable text; `expand-unverified` may carry its unchanged or unstable text.
export const marriottRoomStepReasons=['header-mismatch','controls-unverified','points-mode-active','tax-toggle-unverified','room-missing','room-replaced','expand-unverified','rates-unparsed'] as const;
export const marriottRateReasons=['cash-not-ready','link-not-found','link-ambiguous','context-changed','navigation-unverified','no-navigation','foreign-landing','sign-in-landing','landing-unverified','reader-pending',...marriottRoomStepReasons] as const;
export const marriottRateLandingPaths=['availability-calendar','reservation','property','search-results','search','sign-in','other'] as const;
// Raw public text of the one room card selected before the click; `name` only when that
// card held a single room heading unique on the page, otherwise null and no name is
// claimed. `change` compares the card's own text after the click with before it and is
// capture evidence only, never proof of opened rates or of a quote. Taxes and fees were
// shown; the year is not on the page and comes only from the verified cash search.
export interface MarriottRoomEvidence {name:string|null;taxes:'shown';year:'cash-search';change:'changed'|'unchanged'|'unstable';rows:string[];omitted:number;observedAt:number}
// The room read follows the cash page read inside one request (watchdog under 2 minutes).
export const marriottRoomObservedWindowMs=120000;
export interface MarriottRatesPart {status:'unverified';reason:typeof marriottRateReasons[number];landing:{pathClass:typeof marriottRateLandingPaths[number]}|null;context:MarriottDestinationFailureContext|null;room?:MarriottRoomEvidence}
export const unverifiedMarriottRates=(reason:typeof marriottRateReasons[number]):MarriottRatesPart=>({status:'unverified',reason,landing:null,context:null});
// Room points (site points mode on the reached room page). `room` is one reward room card
// with its own unique heading: the proven cash room when present (`cash-room`), otherwise
// the first named reward room (`other-room`, never the cash room's name). A checked
// points box proves the control mode only; rows stay unparsed evidence, never a price.
export const marriottRoomPointsReasons=['cash-not-ready','rates-not-reached','header-mismatch','points-control-unverified','points-actuation-unverified','points-mode-unverified','landing-unverified','foreign-landing','room-missing','room-replaced','expand-unverified','context-changed','timeout','points-unparsed'] as const;
// Cash room-step outcomes that verified the room page header and taxes first.
export const marriottRoomPageReasons=['rates-unparsed','expand-unverified','room-missing','room-replaced'] as const;
export interface MarriottRoomPointsEvidence {name:string;match:'cash-room'|'other-room';mode:'points-checked';open:'expanded'|'already-open';change:'changed'|'unchanged'|'unstable';rows:string[];omitted:number;observedAt:number}
export interface MarriottRoomPointsPart {status:'unverified';reason:typeof marriottRoomPointsReasons[number];room?:MarriottRoomPointsEvidence}
export const unverifiedMarriottRoomPoints=(reason:typeof marriottRoomPointsReasons[number]):MarriottRoomPointsPart=>({status:'unverified',reason});
const roomNameKey=(name:string)=>name.normalize('NFKC').replace(/\s+/g,' ').trim().toLowerCase();
export function validMarriottRoomPointsPart(v:unknown):v is MarriottRoomPointsPart {
 const withRoom=typeof v==='object'&&v!==null&&Object.hasOwn(v,'room');
 if(!exactKeys(v,['status','reason',...(withRoom?['room']:[])])||v.status!=='unverified'||!marriottRoomPointsReasons.includes(v.reason as never))return false;
 if(v.reason==='points-unparsed'&&!withRoom||withRoom&&!['points-unparsed','expand-unverified'].includes(String(v.reason)))return false;
 if(!withRoom)return true;
 const room=v.room;
 if(!exactKeys(room,['name','match','mode','open','change','rows','omitted','observedAt'])||typeof room.name!=='string'||!room.name||room.name.length>160||/[\x00-\x1f\x7f]/.test(room.name)||!['cash-room','other-room'].includes(String(room.match))||room.mode!=='points-checked'||!['expanded','already-open'].includes(String(room.open))||
  !validMarriottRoomRows(room.rows)||!Number.isSafeInteger(room.omitted)||Number(room.omitted)<0||Number(room.omitted)>10000||!Number.isSafeInteger(room.observedAt)||Number(room.observedAt)<=0||Number(room.observedAt)>Date.now())return false;
 return v.reason==='points-unparsed'?room.change==='changed':['unchanged','unstable'].includes(String(room.change));
}
// A finite class of an already-read Marriott landing pathname; nothing else leaves.
export function marriottRateLandingPath(href:string):typeof marriottRateLandingPaths[number] {
 let path:string;try{path=new URL(href).pathname;}catch{return 'other';}
 if(path==='/search/availabilityCalendar.mi')return 'availability-calendar';
 if(path==='/search/findHotels.mi')return 'search-results';
 if(/sign-?in|log-?in/i.test(path))return 'sign-in';
 if(/^\/reservation\//i.test(path))return 'reservation';
 if(/^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?hotels\//i.test(path))return 'property';
 return path.startsWith('/search/')?'search':'other';
}
export function validMarriottRatesPart(v:unknown):v is MarriottRatesPart {
 const withRoom=typeof v==='object'&&v!==null&&Object.hasOwn(v,'room');
 if(!exactKeys(v,['status','reason','landing','context',...(withRoom?['room']:[])])||v.status!=='unverified'||!marriottRateReasons.includes(v.reason as never))return false;
 const landing=v.landing;
 if(landing!==null&&(!exactKeys(landing,['pathClass'])||!marriottRateLandingPaths.includes(landing.pathClass as never)))return false;
 // Room evidence always rides on `rates-unparsed` (changed) and may ride on
 // `expand-unverified` (unchanged or unstable); never on any other reason.
 if(v.reason==='rates-unparsed'&&!withRoom||withRoom&&!['rates-unparsed','expand-unverified'].includes(String(v.reason)))return false;
 if(withRoom){
  const room=v.room;
  if(!exactKeys(room,['name','taxes','year','change','rows','omitted','observedAt'])||!validMarriottRoomName(room.name)||room.taxes!=='shown'||room.year!=='cash-search'||!validMarriottRoomRows(room.rows)||!Number.isSafeInteger(room.omitted)||Number(room.omitted)<0||Number(room.omitted)>10000||!Number.isSafeInteger(room.observedAt)||Number(room.observedAt)<=0||Number(room.observedAt)>Date.now())return false;
  if(v.reason==='rates-unparsed'?room.change!=='changed':!['unchanged','unstable'].includes(String(room.change)))return false;
 }
 // Only a reached landing has a class; only a reached non-sign-in landing has a capture.
 if(v.reason==='reader-pending'||marriottRoomStepReasons.includes(v.reason as never))return landing!==null&&(landing as {pathClass:string}).pathClass!=='sign-in'&&(v.context===null||validMarriottDestinationFailureContext(v.context));
 if(v.reason==='sign-in-landing')return landing!==null&&(landing as {pathClass:string}).pathClass==='sign-in'&&v.context===null;
 return landing===null&&v.context===null;
}
// Displayed points paired to a verified cash property by its exact verified name. A
// unit is `per-night` only when the label says so; otherwise it stays unverified.
// Never a stay total. Any failed step keeps cash and gives one finite reason.
export const marriottPointsReasons=['cash-not-ready','controls-unverified','actuation-unverified','transition-unverified','context-changed','readiness-expired','no-paired-points','site-changed',
 'cash-pin-changed','points-read-failed','points-page-changed','header-mismatch','final-pin-changed'] as const;
export interface MarriottPointsProperty {name:string;points:number;unit:'per-night'|'unverified'}
export interface MarriottPointsPart {status:'captured'|'unverified';reason:typeof marriottPointsReasons[number]|null;properties:MarriottPointsProperty[]}
export const unverifiedMarriottPoints=(reason:typeof marriottPointsReasons[number]):MarriottPointsPart=>({status:'unverified',reason,properties:[]});
export function validMarriottPointsPart(v:unknown,cashNames:readonly string[]):v is MarriottPointsPart {
 if(!exactKeys(v,['status','reason','properties']))return false;const properties:unknown=v.properties;
 if(!Array.isArray(properties)||properties.length>40)return false;
 if(v.status==='unverified')return marriottPointsReasons.includes(v.reason as never)&&properties.length===0;
 if(v.status!=='captured'||v.reason!==null||properties.length===0)return false;
 const names=new Set<string>();
 for(const p of properties){if(!exactKeys(p,['name','points','unit'])||typeof p.name!=='string'||!cashNames.includes(p.name)||names.has(p.name)||!Number.isSafeInteger(p.points)||Number(p.points)<1||Number(p.points)>10_000_000||!['per-night','unverified'].includes(String(p.unit)))return false;names.add(p.name);}
 return true;
}
export type MarriottPublicSelection=MarriottNativeSearchPageResult&{optionLabel:string|null;choices:string[]};
export const marriottCardFailures=['name-missing','name-ambiguous','rate-ambiguous','private-context','ancestor-limit','invalid-rate'] as const;
export interface MarriottPublicProperty {name:string;amount:number;reference:string}
export type MarriottDestinationProof='verified'|'missing'|'ambiguous'|'mismatch'|'unsafe';
export const marriottDestinationReadiness=['not-evaluated','absent','shape-mismatch','hidden','context-rejected','visible-empty','visible','ambiguous'] as const;
export const marriottPauseOvershootClasses=['none','lt1s','lt5s','lt15s','ge15s'] as const;
export interface MarriottPriceReadiness {destination:typeof marriottDestinationReadiness[number];destinationHint:boolean|null;rateHint:boolean|null;wait:'not-needed'|'hints-ready'|'expired'|'context-changed'|'budget-exhausted';waitMs:number;passes:1|2;hintSamples:number;pauseOvershootClass:typeof marriottPauseOvershootClasses[number];window?:'short'|'ordinary'}
export interface MarriottPublicPricePage {documentRead?:'replacement';initialResponseStatus?:number|null;ratesParsed:boolean;readiness:MarriottPriceReadiness;status:'ready'|'query-unverified'|'pricing-unavailable'|'access-denied'|'challenge'|'rate-limited'|'site-changed';destinationProof:MarriottDestinationProof|null;properties:MarriottPublicProperty[];failures:{reason:typeof marriottCardFailures[number];count:number}[];candidateCount:number;propertyCount:number;truncated:boolean;observedAt:number}
export function marriottPublicStaticShellCandidate(page:MarriottPublicPricePage):boolean {
 const r=page.readiness;
 return page.status==='query-unverified'&&page.destinationProof==='missing'&&!page.ratesParsed&&page.candidateCount===0&&page.propertyCount===0&&page.properties.length===0&&page.failures.length===0&&page.initialResponseStatus!==null&&typeof page.initialResponseStatus==='number'&&page.initialResponseStatus>=200&&page.initialResponseStatus<300&&r.destination==='absent'&&r.destinationHint===null&&r.rateHint===null&&r.wait==='not-needed'&&r.waitMs===0&&r.passes===1;
}
export function marriottPublicStaticShell(page:MarriottPublicPricePage):boolean {
 const r=page.readiness;
 const noHints=r.destinationHint===false&&r.rateHint===false||r.destinationHint===null&&r.rateHint===null;
 return page.status==='query-unverified'&&page.destinationProof==='missing'&&!page.ratesParsed&&page.candidateCount===0&&page.propertyCount===0&&page.properties.length===0&&page.failures.length===0&&page.initialResponseStatus!==null&&typeof page.initialResponseStatus==='number'&&page.initialResponseStatus>=200&&page.initialResponseStatus<300&&r.destination==='absent'&&noHints&&r.wait==='expired'&&r.waitMs>=7000&&r.passes===2&&r.window==='short';
}
export const marriottPublicPriceStages=['initialize','open-home','initial-document','select-execution','pre-submit-pin','submit-execution','default-settle','requested-navigation','requested-settle','direct-navigation','direct-settle','price-read','result-validation','cleanup'] as const;
export const marriottDirectSettlingStates=['pending-navigation','document-loading','awaiting-stability','read-timeout','tab-unavailable'] as const;
export interface MarriottDirectSettlingDiagnostic {lastState:typeof marriottDirectSettlingStates[number]|null;iterations:number;maxReadMs:number;maxPauseMs:number}
export const marriottPriceReadPhases=['pre-pin','execution','page-invalid','post-pin'] as const;
export const marriottPricePinReasons=['document-unavailable','document-not-ready','origin-mismatch','url-changed','script-failed','document-changed'] as const;
export type MarriottPricePageRead=Pick<MarriottPublicPricePage,'status'|'ratesParsed'|'candidateCount'|'propertyCount'|'readiness'|'initialResponseStatus'|'documentRead'>;
export interface MarriottPriceHints {state:'sampled'|'context-changed';destinationHint:boolean;rateHint:boolean}
export function validMarriottPriceHints(v:unknown):v is MarriottPriceHints {
 return exactKeys(v,['state','destinationHint','rateHint'])&&['sampled','context-changed'].includes(String(v.state))&&typeof v.destinationHint==='boolean'&&typeof v.rateHint==='boolean'&&(v.state!=='context-changed'||v.destinationHint===false&&v.rateHint===false);
}
export type MarriottPriceInitialRead=MarriottPricePageRead&{destinationProof:MarriottDestinationProof|null};
export type MarriottPriceExecutionPart='initial-snapshot'|'hints'|'final-snapshot';
export const marriottInjectionObservations=['same','replaced','unavailable','budget-unavailable','tab-unavailable','navigation-pending','untrusted-or-query-changed','context-changed','probe-failed','timeout'] as const;
export type MarriottInjectionObservation=typeof marriottInjectionObservations[number];
const responseStatus=(v:unknown)=>v===null||Number.isInteger(v)&&Number(v)>=100&&Number(v)<=599;
const metadataKeys=(v:unknown,keys:string[])=>typeof v==='object'&&v!==null?[...keys,...['initialResponseStatus','documentRead'].filter(key=>Object.hasOwn(v,key))]:keys;
const readinessKeys=(v:unknown)=>typeof v==='object'&&v!==null?[...['destination','destinationHint','rateHint','wait','waitMs','passes','hintSamples','pauseOvershootClass'],...['window'].filter(key=>Object.hasOwn(v,key))]:['destination','destinationHint','rateHint','wait','waitMs','passes','hintSamples','pauseOvershootClass'];
const validReadinessTiming=(r:Record<string,unknown>)=>Number.isSafeInteger(r.hintSamples)&&Number(r.hintSamples)>=0&&Number(r.hintSamples)<=30&&marriottPauseOvershootClasses.includes(r.pauseOvershootClass as any)&&(r.passes===1?r.hintSamples===0&&r.pauseOvershootClass==='none':true);
const validDocumentRead=(v:Record<string,unknown>)=>!Object.hasOwn(v,'documentRead')||v.documentRead==='replacement';
export interface MarriottPriceReadDiagnostic {documentRead?:'replacement';injectionObservation?:MarriottInjectionObservation;initialRead:MarriottPriceInitialRead|null;executionPart:MarriottPriceExecutionPart|null;phase:typeof marriottPriceReadPhases[number];reason:typeof marriottPricePinReasons[number]|'injection-failed'|null;pageRead:MarriottPricePageRead|null;urlChange:MarriottPriceUrlChange|null}
export function validMarriottPricePageRead(v:unknown):v is MarriottPricePageRead {
 if(!exactKeys(v,metadataKeys(v,['status','ratesParsed','candidateCount','propertyCount','readiness']))||!validDocumentRead(v)||Object.hasOwn(v,'initialResponseStatus')&&!responseStatus(v.initialResponseStatus)||!['ready','query-unverified','pricing-unavailable','access-denied','challenge','rate-limited','site-changed'].includes(String(v.status))||typeof v.ratesParsed!=='boolean'||!Number.isSafeInteger(v.candidateCount)||Number(v.candidateCount)<0||Number(v.candidateCount)>2048||!Number.isSafeInteger(v.propertyCount)||Number(v.propertyCount)<0||Number(v.propertyCount)>Number(v.candidateCount))return false;
 const r=v.readiness;
 if(v.documentRead==='replacement'&&(!Object.hasOwn(v,'initialResponseStatus')||typeof r!=='object'||r===null||(r as Record<string,unknown>).wait!=='not-needed'||(r as Record<string,unknown>).passes!==1))return false;
	 if(!exactKeys(r,readinessKeys(r))||!marriottDestinationReadiness.includes(r.destination as any)||![null,true,false].includes(r.destinationHint as any)||![null,true,false].includes(r.rateHint as any)||(r.destinationHint===null)!==(r.rateHint===null)||!['not-needed','hints-ready','expired','context-changed','budget-exhausted'].includes(String(r.wait))||!Number.isSafeInteger(r.waitMs)||Number(r.waitMs)<0||Number(r.waitMs)>120000||![1,2].includes(Number(r.passes))||typeof r.passes!=='number'||!validReadinessTiming(r)||r.passes===1&&Object.hasOwn(r,'window')||r.passes===2&&!['short','ordinary'].includes(String(r.window)))return false;
 if(r.wait==='not-needed'&&(r.passes!==1||r.waitMs!==0||r.destinationHint!==null||r.rateHint!==null)||r.wait==='hints-ready'&&(r.passes!==2||r.destinationHint!==true||r.rateHint!==true)||['context-changed','budget-exhausted'].includes(String(r.wait))&&r.passes!==1||r.wait==='context-changed'&&v.status!=='site-changed'||r.window==='short'&&(r.wait!=='expired'||r.destinationHint===true||r.rateHint===true))return false;
 if(!v.ratesParsed&&(v.candidateCount!==0||v.propertyCount!==0)||['ready','pricing-unavailable'].includes(String(v.status))!==v.ratesParsed||v.ratesParsed&&r.destination!=='visible'||v.status==='ready'&&Number(v.propertyCount)<1)return false;
 return true;
}
export function validMarriottPriceInitialRead(v:unknown):v is MarriottPriceInitialRead {
 if(!exactKeys(v,metadataKeys(v,['status','ratesParsed','candidateCount','propertyCount','readiness','destinationProof'])))return false;
 const {destinationProof,...pageRead}=v;
 if(!validMarriottPricePageRead(pageRead)||Object.hasOwn(v,'documentRead')||pageRead.readiness.wait!=='not-needed')return false;
 return v.status==='query-unverified'&&destinationProof==='missing'&&['absent','visible-empty'].includes(pageRead.readiness.destination)||v.status==='pricing-unavailable'&&destinationProof==='verified'&&v.ratesParsed===true&&v.candidateCount===0;
}
export function validMarriottPriceReadDiagnostic(v:unknown):v is MarriottPriceReadDiagnostic {
 if(!exactKeys(v,[...['phase','reason','pageRead','urlChange','initialRead','executionPart'],...['injectionObservation','documentRead'].filter(key=>typeof v==='object'&&v!==null&&Object.hasOwn(v,key))])||!validDocumentRead(v)||!marriottPriceReadPhases.includes(v.phase as any)||v.reason!==null&&(v.reason==='injection-failed'?v.phase!=='execution'||!marriottInjectionObservations.includes(v.injectionObservation as any):!['pre-pin','post-pin'].includes(String(v.phase))||!marriottPricePinReasons.includes(v.reason as any))||Object.hasOwn(v,'injectionObservation')&&v.reason!=='injection-failed'||v.initialRead!==null&&!validMarriottPriceInitialRead(v.initialRead))return false;
 if(v.documentRead==='replacement'&&(v.initialRead!==null||v.executionPart!==null&&v.executionPart!=='final-snapshot'))return false;
 if(v.phase==='post-pin'){if(v.executionPart!==null||!validMarriottPricePageRead(v.pageRead)||v.pageRead.documentRead!==v.documentRead)return false;}
 else{
  if(v.pageRead!==null)return false;
  if(v.phase==='pre-pin'){if(v.initialRead!==null||v.executionPart!==null)return false;}
  else if(!['initial-snapshot','hints','final-snapshot'].includes(String(v.executionPart))||v.documentRead!=='replacement'&&(v.executionPart==='initial-snapshot')!==(v.initialRead===null))return false;
 }
 return v.reason==='url-changed'?validMarriottPriceUrlChange(v.urlChange):v.urlChange===null;
}
export interface MarriottPublicPriceDiagnostic {stage:typeof marriottPublicPriceStages[number];elapsedMs:number;stageElapsedMs:number;directSettling:MarriottDirectSettlingDiagnostic|null;priceRead:MarriottPriceReadDiagnostic|null;selection:MarriottDestinationDiagnostic|null}
export function validMarriottPublicPriceDiagnostic(v:unknown):v is MarriottPublicPriceDiagnostic {
 if(!exactKeys(v,['stage','elapsedMs','stageElapsedMs','directSettling','priceRead','selection'])||!marriottPublicPriceStages.includes(v.stage as any)||!Number.isSafeInteger(v.elapsedMs)||Number(v.elapsedMs)<0||Number(v.elapsedMs)>120000||!Number.isSafeInteger(v.stageElapsedMs)||Number(v.stageElapsedMs)<0||Number(v.stageElapsedMs)>Number(v.elapsedMs)||v.selection!==null&&(v.stage!=='select-execution'||!validMarriottDestinationDiagnostic(v.selection)))return false;
 if(v.priceRead!==null&&(v.stage!=='price-read'||!validMarriottPriceReadDiagnostic(v.priceRead)))return false;
 if(v.stage!=='direct-settle')return v.directSettling===null;
 const d=v.directSettling;
 return exactKeys(d,['lastState','iterations','maxReadMs','maxPauseMs'])&&(d.lastState===null||marriottDirectSettlingStates.includes(d.lastState as any))&&Number.isSafeInteger(d.iterations)&&Number(d.iterations)>=0&&Number(d.iterations)<=64&&Number.isSafeInteger(d.maxReadMs)&&Number(d.maxReadMs)>=0&&Number(d.maxReadMs)<=Number(v.stageElapsedMs)&&Number.isSafeInteger(d.maxPauseMs)&&Number(d.maxPauseMs)>=0&&Number(d.maxPauseMs)<=Number(v.stageElapsedMs)&&(d.iterations!==0||d.lastState===null&&d.maxReadMs===0&&d.maxPauseMs===0);
}
export interface MarriottPublicPriceResult {kind:'marriott-public-prices-v1'|'marriott-public-prices-direct-v1';source:'marriott';profile:string;query:MarriottPublicQuery;status:MarriottPublicPricePage['status']|'destination-ambiguous'|'selection-unverified'|'browser-required'|'permission-required'|'cancelled'|'timeout'|'network-error'|'cleanup-failed';resolvedDestination:string|null;choices:string[];page:MarriottPublicPricePage|null;diagnostic:MarriottPublicPriceDiagnostic|null;failureContext:MarriottDestinationFailureContext|null;points?:MarriottPointsPart;rates?:MarriottRatesPart;roomPoints?:MarriottRoomPointsPart}
export function validMarriottPublicSelection(v:unknown):v is MarriottPublicSelection {
 if(!exactKeys(v,['outcome','diagnostic','selectionReason','selectionEvidence','optionLabel','choices']))return false;
 const {optionLabel,choices,...native}=v;
 return validMarriottNativeSearchPageResult(native,'select')&&(optionLabel===null||safeMarriottText(optionLabel,160))&&Array.isArray(choices)&&choices.length<=12&&choices.every(x=>safeMarriottText(x,160))&&new Set(choices).size===choices.length&&(v.outcome!=='selection-verified'||optionLabel!==null&&choices.length===1&&choices[0]===optionLabel);
}
export function validMarriottPublicPriceRequest(v:unknown):v is MarriottPublicPriceRequest {
 const points=typeof v==='object'&&v!==null&&Object.hasOwn(v,'points'),rates=typeof v==='object'&&v!==null&&Object.hasOwn(v,'rates'),roomPoints=typeof v==='object'&&v!==null&&Object.hasOwn(v,'roomPoints');
 return exactKeys(v,['source','profile','action','query','scanLimit',...(points?['points']:[]),...(rates?['rates']:[]),...(roomPoints?['roomPoints']:[])])&&(!points||v.points===true&&v.action==='search-public-prices-direct-v1')&&(!rates||v.rates===true)&&!(points&&rates)&&(!roomPoints||v.roomPoints===true&&rates&&!points)&&v.source==='marriott'&&['search-public-prices-v1','search-public-prices-direct-v1'].includes(String(v.action))&&typeof v.profile==='string'&&/^[a-z0-9_-]{1,32}$/.test(v.profile)&&exactKeys(v.query,['destination','checkIn','checkOut','adults'])&&safeMarriottText(v.query.destination,120)&&validMarriottPublicQuery(v.query as unknown as MarriottPublicQuery)&&Number.isInteger(v.scanLimit)&&Number(v.scanLimit)>=1&&Number(v.scanLimit)<=40;
}
export function validMarriottPublicPricePage(v:unknown):v is MarriottPublicPricePage {
 if(!exactKeys(v,metadataKeys(v,['status','destinationProof','ratesParsed','readiness','properties','failures','candidateCount','propertyCount','truncated','observedAt']))||!validDocumentRead(v)||Object.hasOwn(v,'initialResponseStatus')&&!responseStatus(v.initialResponseStatus)||!['ready','query-unverified','pricing-unavailable','access-denied','challenge','rate-limited','site-changed'].includes(String(v.status))||!Array.isArray(v.properties)||v.properties.length>40||!Array.isArray(v.failures)||v.failures.length>marriottCardFailures.length||!Number.isSafeInteger(v.candidateCount)||Number(v.candidateCount)<0||Number(v.candidateCount)>2048||!Number.isSafeInteger(v.propertyCount)||Number(v.propertyCount)<0||Number(v.propertyCount)>Number(v.candidateCount)||typeof v.truncated!=='boolean'||!Number.isSafeInteger(v.observedAt)||Number(v.observedAt)<=0)return false;
 if(v.destinationProof!==null&&!['verified','missing','ambiguous','mismatch','unsafe'].includes(String(v.destinationProof))||['ready','pricing-unavailable'].includes(String(v.status))&&v.destinationProof!=='verified'||v.destinationProof!==null&&v.destinationProof!=='verified'&&v.status!=='query-unverified')return false;
 const r=v.readiness;
 if(v.documentRead==='replacement'&&(!Object.hasOwn(v,'initialResponseStatus')||typeof r!=='object'||r===null||(r as Record<string,unknown>).wait!=='not-needed'||(r as Record<string,unknown>).passes!==1))return false;
	 if(typeof v.ratesParsed!=='boolean'||!exactKeys(r,readinessKeys(r))||!marriottDestinationReadiness.includes(r.destination as any)||![null,true,false].includes(r.destinationHint as any)||![null,true,false].includes(r.rateHint as any)||!['not-needed','hints-ready','expired','context-changed','budget-exhausted'].includes(String(r.wait))||!Number.isSafeInteger(r.waitMs)||Number(r.waitMs)<0||Number(r.waitMs)>120000||![1,2].includes(Number(r.passes))||typeof r.passes!=='number'||!validReadinessTiming(r)||r.passes===1&&Object.hasOwn(r,'window')||r.passes===2&&!['short','ordinary'].includes(String(r.window)))return false;
 if(r.wait==='not-needed'&&(r.passes!==1||r.waitMs!==0||r.destinationHint!==null||r.rateHint!==null)||r.wait==='hints-ready'&&(r.passes!==2||r.destinationHint!==true||r.rateHint!==true)||r.window==='short'&&(r.wait!=='expired'||r.destinationHint===true||r.rateHint===true))return false;
 if(!v.ratesParsed&&(v.candidateCount!==0||v.propertyCount!==0||v.properties.length!==0||v.failures.length!==0||v.truncated!==false)||['ready','pricing-unavailable'].includes(String(v.status))&&!v.ratesParsed||v.ratesParsed&&(v.destinationProof!=='verified'||r.destination!=='visible'))return false;
 if(v.destinationProof==='verified'&&r.destination!=='visible'||v.destinationProof==='ambiguous'&&r.destination!=='ambiguous'||v.destinationProof==='missing'&&!['absent','shape-mismatch','hidden','context-rejected','visible-empty'].includes(String(r.destination)))return false;
 if(v.ratesParsed&&!['ready','pricing-unavailable'].includes(String(v.status))||(r.destinationHint===null)!==(r.rateHint===null)||r.wait==='context-changed'&&v.status!=='site-changed'||['context-changed','budget-exhausted'].includes(String(r.wait))&&r.passes!==1)return false;
 const names=new Set<string>(),reasons=new Set<string>();
 for(const h of v.properties){if(!exactKeys(h,['name','amount','reference'])||!safeMarriottText(h.name,256)||names.has(h.name)||typeof h.amount!=='number'||!Number.isFinite(h.amount)||h.amount<=0||h.amount>100000||h.reference!=='https://www.marriott.com/search/availabilityCalendar.mi')return false;names.add(h.name);}
 for(const f of v.failures){if(!exactKeys(f,['reason','count'])||!marriottCardFailures.includes(f.reason as any)||reasons.has(String(f.reason))||!Number.isSafeInteger(f.count)||Number(f.count)<=0||Number(f.count)>2048)return false;reasons.add(String(f.reason));}
 return (v.status==='ready'?v.properties.length>0:v.properties.length===0)&&v.properties.length<=Number(v.propertyCount)&&new TextEncoder().encode(JSON.stringify(v)).length<=marriottPublicPriceLimit;
}
export function emptyMarriottPublicPrices(req:MarriottPublicPriceRequest,status:MarriottPublicPriceResult['status']):MarriottPublicPriceResult {return {kind:req.action==='search-public-prices-direct-v1'?'marriott-public-prices-direct-v1':'marriott-public-prices-v1',source:'marriott',profile:req.profile,query:req.query,status,resolvedDestination:null,choices:[],page:null,diagnostic:null,failureContext:null,...(req.points?{points:unverifiedMarriottPoints('cash-not-ready')}:{}),...(req.rates?{rates:unverifiedMarriottRates('cash-not-ready')}:{}),...(req.roomPoints?{roomPoints:unverifiedMarriottRoomPoints('cash-not-ready')}:{})};}
export function marriottPublicPricesMatch(v:unknown,req:MarriottPublicPriceRequest):v is MarriottPublicPriceResult {
 if(!validMarriottPublicPriceRequest(req)||!exactKeys(v,['kind','source','profile','query','status','resolvedDestination','choices','page','diagnostic','failureContext',...(req.points?['points']:[]),...(req.rates?['rates']:[]),...(req.roomPoints?['roomPoints']:[])])||v.kind!==(req.action==='search-public-prices-direct-v1'?'marriott-public-prices-direct-v1':'marriott-public-prices-v1')||v.source!==req.source||v.profile!==req.profile||JSON.stringify(v.query)!==JSON.stringify(req.query)||!['ready','query-unverified','pricing-unavailable','access-denied','challenge','rate-limited','site-changed','destination-ambiguous','selection-unverified','browser-required','permission-required','cancelled','timeout','network-error','cleanup-failed'].includes(String(v.status))||v.resolvedDestination!==null&&!safeMarriottText(v.resolvedDestination,160)||!Array.isArray(v.choices)||v.choices.length>12||v.choices.some(x=>!safeMarriottText(x,160))||new Set(v.choices).size!==v.choices.length||v.page!==null&&!validMarriottPublicPricePage(v.page))return false;
 if(v.diagnostic!==null&&!validMarriottPublicPriceDiagnostic(v.diagnostic)||v.status==='ready'&&v.diagnostic!==null)return false;
 if(v.page!==null&&v.diagnostic!==null&&v.diagnostic.priceRead!==null)return false;
 if(v.failureContext!==null&&(req.action!=='search-public-prices-direct-v1'||!['query-unverified','pricing-unavailable'].includes(String(v.status))||v.page===null||v.diagnostic?.stage!=='price-read'||!validMarriottDestinationFailureContext(v.failureContext)))return false;
 if(req.action==='search-public-prices-v1'&&v.diagnostic!==null&&['direct-navigation','direct-settle'].includes((v.diagnostic as MarriottPublicPriceDiagnostic).stage))return false;
 if(req.action!=='search-public-prices-direct-v1'&&(v.page?.documentRead!==undefined||v.diagnostic?.priceRead?.documentRead!==undefined))return false;
 if(v.status==='destination-ambiguous'&&v.choices.length===0)return false;
 if(req.action==='search-public-prices-direct-v1'&&(v.resolvedDestination!==null||v.choices.length!==0||['destination-ambiguous','selection-unverified'].includes(String(v.status))))return false;
 if(v.status==='ready'&&((req.action==='search-public-prices-v1'&&v.resolvedDestination===null)||v.page===null||v.page.status!=='ready'||v.page.properties.length>req.scanLimit))return false;
 if(v.page!==null&&v.page.status!==v.status||v.status!=='destination-ambiguous'&&v.choices.length!==0)return false;
 // Points pair only with verified cash properties of a ready cash page.
 if(req.points&&!validMarriottPointsPart(v.points,v.status==='ready'&&v.page?(v.page as MarriottPublicPricePage).properties.map(p=>p.name):[]))return false;
 if(req.points&&v.status!=='ready'&&(v.points as MarriottPointsPart).reason!=='cash-not-ready')return false;
 // Rates run only after ready cash; without it the only reason is cash-not-ready.
 if(req.rates&&(!validMarriottRatesPart(v.rates)||(v.status==='ready')===((v.rates as MarriottRatesPart).reason==='cash-not-ready')))return false;
 // A room read is stamped after the cash page it came from, within the same request.
 const roomRead=req.rates?(v.rates as MarriottRatesPart).room:undefined;
 if(roomRead&&(!v.page||roomRead.observedAt<(v.page as MarriottPublicPricePage).observedAt||roomRead.observedAt>(v.page as MarriottPublicPricePage).observedAt+marriottRoomObservedWindowMs))return false;
 if(req.roomPoints){
  // Room points run only after ready cash and only on a room page the cash step reached.
  const part=v.roomPoints,ratesPart=v.rates as MarriottRatesPart;
  if(!validMarriottRoomPointsPart(part)||(v.status==='ready')===(part.reason==='cash-not-ready'))return false;
  const reached=marriottRoomPageReasons.includes(ratesPart.reason as never);
  if(v.status==='ready'&&reached===(part.reason==='rates-not-reached'))return false;
  if(part.room){
   const page=v.page as MarriottPublicPricePage|null,after=ratesPart.room?.observedAt??page?.observedAt,cashName=ratesPart.room?.name??null;
   if(!page||after===undefined||part.room.observedAt<after||part.room.observedAt>page.observedAt+marriottRoomObservedWindowMs)return false;
   // `cash-room` is exactly the proven cash room; `other-room` is never named like it.
   if(part.room.match==='cash-room'?cashName===null||roomNameKey(cashName)!==roomNameKey(part.room.name):cashName!==null&&roomNameKey(cashName)===roomNameKey(part.room.name))return false;
  }
 }
 return new TextEncoder().encode(JSON.stringify(v)).length<=marriottPublicPriceLimit;
}
