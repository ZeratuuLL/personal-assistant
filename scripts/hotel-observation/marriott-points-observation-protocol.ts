import {exactKeys} from '../../packages/browser-extension/src/protocol.js';
import {validMarriottPublicQuery,type MarriottPublicQuery} from '../../packages/browser-extension/src/hotel/marriott-public-query.js';
import {validMarriottDestinationFailureContext,marriottDestinationDiagnosticReasons,type MarriottDestinationFailureContext} from '../../packages/browser-extension/src/hotel/marriott-destination-protocol.js';
export interface MarriottPointsObservationQuery extends MarriottPublicQuery {payment:'points'}
export interface MarriottPointsObservationRequest {source:'marriott';profile:string;query:MarriottPointsObservationQuery;nonce:string}
export const marriottPointsObservationOutcomes=['observed','observed-semantic','context-unavailable','insufficient-reserve','context-changed','invalid-response','permission-required','browser-required','cancelled','timeout','network-error','cleanup-failed','cash-query-unverified','controls-unverified','actuation-unverified','transition-unverified'] as const;
export type MarriottPointsObservationOutcome=typeof marriottPointsObservationOutcomes[number];
export const marriottPointsObservationStages=['initialize','navigation','cash-settle','cash-gate','selection','confirmation','submission','transition','readiness','evidence','capture','cleanup','complete'] as const;
export type MarriottPointsObservationStage=typeof marriottPointsObservationStages[number];
// Readiness reacquisition (developer only): at most 3 passive re-pins of a settling
// points document, how the last one was observed, and why readiness stopped early.
export const marriottReadinessRestarts=['href-changed','document-replaced','document-absent'] as const;
export const marriottReadinessStops=['acceptor-rejected','cash-reverted','script-failure','unconfirmed-change','restart-limit','flow-error'] as const;
export interface MarriottPointsReadiness {state:'waiting'|'ready'|'expired';destinationHint:boolean|null;rateHint:boolean|null;elapsedMs:number;samples:number;
 reacquired:number;lastRestart:typeof marriottReadinessRestarts[number]|null;stop:typeof marriottReadinessStops[number]|null}
export interface MarriottNativeActions {selection:'not-attempted'|'attempted'|'confirmed';submission:'not-attempted'|'attempted';transition:'not-attempted'|'verified'|'semantic'|'unverified'}
const cashStatuses=['ready','query-unverified','pricing-unavailable','access-denied','challenge','rate-limited','site-changed'] as const;
// R4 transition evidence (developer only): why the first failed points-transition
// read stopped. It changes no outcome. `cash-document-replaced` only records an
// observed replacement of the cash document; it does not prove that points state
// is kept outside the URL. A URL is classified only for `url-mismatch`, against
// the expected cash URL, as finite classes and a fixed managed-key list.
export const marriottTransitionReasons=['cash-document-replaced','url-mismatch','document-unidentified','flow-error'] as const;
export const marriottTransitionPaths=['cash','sign-in','other-search','other'] as const;
export const marriottTransitionRewards=['absent','true','false','other','repeated'] as const;
export const marriottTransitionBuckets=['0','1','2-4','5+'] as const;
export const marriottTransitionManagedKeys=['childrenCount','destinationAddress.destination','fromDate','fromDateDefaultFormat','fromToDate_submit','lengthOfStay','numAdultsPerRoom','roomCount','t-end','t-start','toDate','toDateDefaultFormat','useRewardsPoints'] as const;
export const marriottTransitionFlowReasons=[...marriottDestinationDiagnosticReasons,'unknown'] as const;
// Presentation keys the cash comparator normalizes only at their fixed defaults
// (`deviceType=desktop-web`, `view=list`): absent, exactly that default, or `other`.
export const marriottTransitionDeviceTypes=['absent','desktop-web','other'] as const;
export const marriottTransitionViews=['absent','list','other'] as const;
export type MarriottTransitionUrl={status:'unavailable'}|{status:'classified';origin:'same'|'other';path:typeof marriottTransitionPaths[number];rewardsParam:typeof marriottTransitionRewards[number];
 added:typeof marriottTransitionBuckets[number];removed:typeof marriottTransitionBuckets[number];changed:typeof marriottTransitionBuckets[number];knownChanged:(typeof marriottTransitionManagedKeys[number])[];
 presentation:{deviceType:typeof marriottTransitionDeviceTypes[number];view:typeof marriottTransitionViews[number]}};
export interface MarriottTransitionEvidence {reason:typeof marriottTransitionReasons[number];url:MarriottTransitionUrl|null;flowReason:typeof marriottTransitionFlowReasons[number]|null}
// Outcomes a transition failure of each kind can end in (cleanup outcomes clear it).
const transitionOutcomes=['context-changed'],flowOutcomes=['context-changed','network-error','permission-required','browser-required'];
// Cash-settle evidence (developer only): the same closed shape for the first failed
// cash-settle read, classified against the expected cash URL. A cash document can
// fail but cannot be "replaced" by a points transition, so that reason is refused.
export function validMarriottCashSettleEvidence(value:unknown):value is MarriottTransitionEvidence {
 return validMarriottTransitionEvidence(value)&&value.reason!=='cash-document-replaced';
}
export function validMarriottTransitionEvidence(value:unknown):value is MarriottTransitionEvidence {
 if(!exactKeys(value,['reason','url','flowReason'])||!marriottTransitionReasons.includes(value.reason as never))return false;
 if(value.reason==='flow-error'?!marriottTransitionFlowReasons.includes(value.flowReason as never):value.flowReason!==null)return false;
 if(value.reason!=='url-mismatch')return value.url===null;
 const url=value.url;
 if(exactKeys(url,['status']))return url.status==='unavailable';
 if(!exactKeys(url,['status','origin','path','rewardsParam','added','removed','changed','knownChanged','presentation'])||url.status!=='classified'||!['same','other'].includes(String(url.origin))||!marriottTransitionPaths.includes(url.path as never)||
  !marriottTransitionRewards.includes(url.rewardsParam as never)||![url.added,url.removed,url.changed].every(bucket=>marriottTransitionBuckets.includes(bucket as never))||!Array.isArray(url.knownChanged))return false;
 const presentation=url.presentation;
 if(!exactKeys(presentation,['deviceType','view'])||!marriottTransitionDeviceTypes.includes(presentation.deviceType as never)||!marriottTransitionViews.includes(presentation.view as never))return false;
 const keys=url.knownChanged as unknown[];
 return keys.every(key=>marriottTransitionManagedKeys.includes(key as never))&&new Set(keys).size===keys.length&&keys.every((key,index)=>index===0||String(keys[index-1])<String(key));
}
// Combined native points evidence (developer only; never an accepted quote).
// `pointsQuery`: classes of the accepted points URL's managed keys (a value only
// within a strict date/integer/boolean grammar; date-format matches against the
// requested dates for the four date keys) and its added keys (at most 12 safe
// names with a value class, never a value; every other name only counted).
export const marriottPointsValueClasses=['absent','repeated','empty','date-like','integer','boolean','other'] as const;
export const marriottPointsDateFormats=['MM/DD/YYYY','M/D/YYYY','YYYY-MM-DD','DD/MM/YYYY'] as const;
export const marriottPointsDateKeys=['fromDate','t-start','t-end','toDate'] as const;
export interface MarriottPointsManagedValue {key:typeof marriottTransitionManagedKeys[number];valueClass:typeof marriottPointsValueClasses[number];value:string|null;formats:(typeof marriottPointsDateFormats[number])[]|null}
export interface MarriottPointsQueryEvidence {managed:MarriottPointsManagedValue[];added:{named:{name:string;valueClass:typeof marriottPointsValueClasses[number]}[];unnamed:number}}
// `pointsRendered`: rendered destination/date/occupancy agreement on the points
// document, and up to 10 rate candidates (the cash reader's anchor and naming
// rules) whose labels are tokens: numbers, fixed words, `W` for any other word.
// The rendered-evidence types now live with the shared rendered reader.
import {marriottPointsRenderedChecks,marriottPointsLabelWords,type MarriottPointsRenderedEvidence} from '../../packages/browser-extension/src/hotel/marriott-points-rendered-page.js';
export {marriottPointsRenderedChecks,marriottPointsLabelWords,type MarriottPointsRenderedEvidence};
const valueGrammar=(valueClass:unknown,value:unknown)=>valueClass==='date-like'?typeof value==='string'&&/^(?=.*\d)[0-9/.-]{6,10}$/.test(value):valueClass==='integer'?typeof value==='string'&&/^(?:0|[1-9]\d?)$/.test(value):valueClass==='boolean'?value==='true'||value==='false':false;
export const marriottPointsAddedName=(name:unknown)=>typeof name==='string'&&/^[A-Za-z0-9._-]{1,40}$/.test(name)&&!/\d{8,}/.test(name)&&!/token|secret|password|email|account|auth|session|nonce|signature/i.test(name);
export function validMarriottPointsQueryEvidence(value:unknown):value is MarriottPointsQueryEvidence {
 if(!exactKeys(value,['managed','added'])||!Array.isArray(value.managed)||value.managed.length!==marriottTransitionManagedKeys.length)return false;
 if(!value.managed.every((entry,index)=>exactKeys(entry,['key','valueClass','value','formats'])&&entry.key===marriottTransitionManagedKeys[index]&&marriottPointsValueClasses.includes(entry.valueClass as never)&&
  (entry.value===null||valueGrammar(entry.valueClass,entry.value))&&(marriottPointsDateKeys.includes(entry.key as never)?Array.isArray(entry.formats)&&(entry.formats as unknown[]).every(format=>marriottPointsDateFormats.includes(format as never))&&
   new Set(entry.formats as unknown[]).size===(entry.formats as unknown[]).length&&(entry.formats as unknown[]).length<=marriottPointsDateFormats.length&&(entry.valueClass==='date-like'||(entry.formats as unknown[]).length===0):entry.formats===null)))return false;
 const added=value.added;
 if(!exactKeys(added,['named','unnamed'])||!Number.isSafeInteger(added.unnamed)||Number(added.unnamed)<0||Number(added.unnamed)>200||!Array.isArray(added.named)||added.named.length>12)return false;
 const names=added.named.map(entry=>exactKeys(entry,['name','valueClass'])&&marriottPointsAddedName(entry.name)&&marriottPointsValueClasses.includes(entry.valueClass as never)&&!['absent'].includes(String(entry.valueClass))?String(entry.name):null);
 return names.every(name=>name!==null&&!marriottTransitionManagedKeys.includes(name as never))&&names.every((name,index)=>index===0||String(names[index-1])<String(name));
}
export function validMarriottPointsRenderedEvidence(value:unknown):value is MarriottPointsRenderedEvidence {
 const token=(t:unknown)=>typeof t==='number'?Number.isFinite(t)&&t>=0&&t<=10_000_000:marriottPointsLabelWords.includes(t as never);
 const count=(n:unknown,max:number)=>Number.isSafeInteger(n)&&Number(n)>=0&&Number(n)<=max;
 if(!exactKeys(value,['destination','checkIn','checkOut','guests','candidateCount','noNumberCount','truncated','candidates','region','anchorFamilies','unanchored','messages'])||!['main','absent'].includes(String(value.region)))return false;
 const families=value.anchorFamilies,unanchored=value.unanchored,messages=value.messages;
 if(!exactKeys(families,['availabilityCalendar','property','search','other'])||!Object.values(families).every(n=>count(n,2048))||!exactKeys(messages,['noResults','unavailable'])||!Object.values(messages).every(n=>count(n,50)))return false;
 if(!exactKeys(unanchored,['count','truncated','labels'])||!count(unanchored.count,2048)||typeof unanchored.truncated!=='boolean'||!Array.isArray(unanchored.labels)||unanchored.labels.length>10||unanchored.labels.length>Number(unanchored.count)||
  !unanchored.labels.every(label=>Array.isArray(label)&&label.length<=24&&label.every(token)))return false;
 // An absent region claims nothing.
 if(value.region==='absent'&&(Object.values(families).some(n=>n!==0)||unanchored.count!==0||Object.values(messages).some(n=>n!==0)))return false;
 if(![value.destination,value.checkIn,value.checkOut,value.guests].every(check=>marriottPointsRenderedChecks.includes(check as never))||
  !Number.isSafeInteger(value.candidateCount)||Number(value.candidateCount)<0||Number(value.candidateCount)>2048||!Number.isSafeInteger(value.noNumberCount)||Number(value.noNumberCount)<0||Number(value.noNumberCount)>Number(value.candidateCount)||
  typeof value.truncated!=='boolean'||!Array.isArray(value.candidates)||value.candidates.length>10||value.candidates.length>Number(value.candidateCount))return false;
 return value.candidates.every(entry=>exactKeys(entry,['name','tokens'])&&(entry.name===null||typeof entry.name==='string'&&entry.name.trim().length>0&&entry.name.length<=160&&!/[\x00-\x1f\x7f<>@]|https?:\/\/|\d{7,}/i.test(entry.name))&&
  Array.isArray(entry.tokens)&&entry.tokens.length<=24&&entry.tokens.every(token=>typeof token==='number'?Number.isFinite(token)&&token>=0&&token<=10_000_000:marriottPointsLabelWords.includes(token as never)));
}
export interface MarriottPointsObservationResult {
 kind:'marriott-points-observation-v1';source:'marriott';profile:string;query:MarriottPointsObservationQuery;
 outcome:MarriottPointsObservationOutcome;stage:MarriottPointsObservationStage;elapsedMs:number;cleanupComplete:boolean;
 cashQueryVerified:boolean;cashStatus:typeof cashStatuses[number]|null;nativeActions:MarriottNativeActions;
 managedUrlVerified:boolean;readiness:MarriottPointsReadiness|null;failureContext:MarriottDestinationFailureContext|null;
 transitionEvidence:MarriottTransitionEvidence|null;pointsQuery:MarriottPointsQueryEvidence|null;pointsRendered:MarriottPointsRenderedEvidence|null;
 cashSettleEvidence:MarriottTransitionEvidence|null;expiredDiagnostic:MarriottExpiredDiagnostic|null;
}
// Expired-readiness diagnostic (developer only, never success): after a coherent
// readiness that expired with the destination shown and no rate anchor, the existing
// rendered read and public context, both on the exact last coherent pin. Any failed
// or mismatched step keeps neither; `omitted-size` drops only the context.
export const marriottExpiredDiagnosticStatuses=['captured','omitted-size','skipped-reserve','skipped-pin','pin-changed','read-failed','timeout'] as const;
export interface MarriottExpiredDiagnostic {status:typeof marriottExpiredDiagnosticStatuses[number];rendered:MarriottPointsRenderedEvidence|null;context:MarriottDestinationFailureContext|null}
export function validMarriottExpiredDiagnostic(value:unknown):value is MarriottExpiredDiagnostic {
 if(!exactKeys(value,['status','rendered','context'])||!marriottExpiredDiagnosticStatuses.includes(value.status as never))return false;
 if(value.status==='captured')return validMarriottPointsRenderedEvidence(value.rendered)&&validMarriottDestinationFailureContext(value.context)&&(value.context as MarriottDestinationFailureContext).status==='captured';
 if(value.status==='omitted-size')return validMarriottPointsRenderedEvidence(value.rendered)&&value.context===null;
 return value.rendered===null&&value.context===null;
}
export function validMarriottPointsReadiness(value:unknown):value is MarriottPointsReadiness {
 if(!exactKeys(value,['state','destinationHint','rateHint','elapsedMs','samples','reacquired','lastRestart','stop'])||!['waiting','ready','expired'].includes(String(value.state))||!Number.isInteger(value.elapsedMs)||Number(value.elapsedMs)<0||Number(value.elapsedMs)>30000||!Number.isInteger(value.samples)||Number(value.samples)<0||Number(value.samples)>30)return false;
 if(value.samples===0?value.destinationHint!==null||value.rateHint!==null:typeof value.destinationHint!=='boolean'||typeof value.rateHint!=='boolean')return false;
 if(!Number.isInteger(value.reacquired)||Number(value.reacquired)<0||Number(value.reacquired)>3||(value.reacquired===0?value.lastRestart!==null:!marriottReadinessRestarts.includes(value.lastRestart as never)))return false;
 if(value.stop!==null&&(!marriottReadinessStops.includes(value.stop as never)||value.state!=='waiting'))return false;
 const ready=value.destinationHint===true&&value.rateHint===true;
 return value.state==='ready'?Number(value.samples)>0&&ready:value.state!=='expired'||!ready;
}
export function validMarriottPointsObservationQuery(value:unknown):value is MarriottPointsObservationQuery {
 return exactKeys(value,['destination','checkIn','checkOut','adults','payment'])&&value.payment==='points'&&typeof value.checkIn==='string'&&typeof value.checkOut==='string'&&validMarriottPublicQuery(value as unknown as MarriottPublicQuery);
}
export function validMarriottPointsObservationRequest(value:unknown):value is MarriottPointsObservationRequest {
 return exactKeys(value,['source','profile','query','nonce'])&&value.source==='marriott'&&typeof value.profile==='string'&&/^[a-z0-9_-]{1,32}$/.test(value.profile)&&validMarriottPointsObservationQuery(value.query)&&typeof value.nonce==='string'&&/^[a-f0-9]{32}$/.test(value.nonce);
}
export function validMarriottPointsObservationResult(value:unknown,request:Pick<MarriottPointsObservationRequest,'source'|'profile'|'query'>):value is MarriottPointsObservationResult {
 if(!validMarriottPointsObservationRequest({source:request?.source,profile:request?.profile,query:request?.query,nonce:'0'.repeat(32)})||!exactKeys(value,['kind','source','profile','query','outcome','stage','elapsedMs','cleanupComplete','cashQueryVerified','cashStatus','nativeActions','managedUrlVerified','readiness','failureContext','transitionEvidence','pointsQuery','pointsRendered','cashSettleEvidence','expiredDiagnostic'])||value.kind!=='marriott-points-observation-v1'||value.source!==request.source||value.profile!==request.profile||!validMarriottPointsObservationQuery(value.query)||!marriottPointsObservationOutcomes.includes(value.outcome as MarriottPointsObservationOutcome)||!marriottPointsObservationStages.includes(value.stage as MarriottPointsObservationStage)||!Number.isInteger(value.elapsedMs)||Number(value.elapsedMs)<0||Number(value.elapsedMs)>160000||typeof value.cleanupComplete!=='boolean'||typeof value.managedUrlVerified!=='boolean'||typeof value.cashQueryVerified!=='boolean')return false;
 const query=value.query;
 if((['destination','checkIn','checkOut','adults','payment'] as const).some(key=>query[key]!==request.query[key]))return false;
 const a=value.nativeActions,context=value.failureContext,r=value.readiness,c=value.cashStatus;
 if(!exactKeys(a,['selection','submission','transition'])||!['not-attempted','attempted','confirmed'].includes(String(a.selection))||!['not-attempted','attempted'].includes(String(a.submission))||!['not-attempted','verified','semantic','unverified'].includes(String(a.transition)))return false;
 // `semantic` is a website transition accepted by query fields only; it never sets
 // managedUrlVerified and never yields `observed` (only `observed-semantic`).
 const accepted=a.transition==='verified'||a.transition==='semantic',pq=value.pointsQuery,pr=value.pointsRendered;
 if(accepted!==(pq!==null)||pq!==null&&!validMarriottPointsQueryEvidence(pq))return false;
 if(pr!==null&&(!accepted||!validMarriottPointsRenderedEvidence(pr)||!['evidence','capture','complete','cleanup'].includes(String(value.stage))))return false;
 if(r!==null&&(!validMarriottPointsReadiness(r)||r.elapsedMs>Number(value.elapsedMs)))return false;
 if(c!==null&&!cashStatuses.includes(c as any))return false;
 if(['initialize','navigation','cash-settle'].includes(String(value.stage))&&(c!==null||value.cashQueryVerified))return false;
 // `cashQueryVerified` is the query proof, which the reader gives only with these
 // two statuses; it never claims cash rates were available.
 if(value.cashQueryVerified!==(c==='ready'||c==='pricing-unavailable'))return false;
 if(!value.cashQueryVerified&&(a.selection!=='not-attempted'||a.submission!=='not-attempted'||a.transition!=='not-attempted'))return false;
 if(a.submission==='attempted'&&a.selection!=='confirmed')return false;
 if(accepted&&(!value.cashQueryVerified||a.selection==='not-attempted'))return false;
 if(!accepted&&(r!==null||context!==null))return false;
 if(['initialize','navigation','cash-settle','cash-gate','selection','confirmation','submission'].includes(String(value.stage))&&(r!==null||context!==null||pq!==null))return false;
 // Evidence and capture follow only one coherent ready observation; an expired or
 // stopped readiness ends the run at readiness (timeout for expiry).
 if(['evidence','capture','complete'].includes(String(value.stage))&&r?.state!=='ready')return false;
 const cleanup=value.outcome==='cancelled'||value.outcome==='cleanup-failed';
 if(r!==null&&!cleanup&&(r.state==='expired'&&(value.stage!=='readiness'||value.outcome!=='timeout')||r.stop!==null&&value.stage!=='readiness'))return false;
 // Only for a coherent expiry with the destination shown and no rate anchor, beside
 // the timeout it explains; never with success fields, cleanup or cancellation.
 const expired=value.expiredDiagnostic;
 if(expired!==null&&(cleanup||!validMarriottExpiredDiagnostic(expired)||value.outcome!=='timeout'||value.stage!=='readiness'||!accepted||r?.state!=='expired'||r.stop!==null||r.samples<1||r.destinationHint!==true||r.rateHint!==false||
  pr!==null||context!==null))return false;
 // Transition evidence exists only for a failed, unverified points transition.
 const evidence=value.transitionEvidence;
 if(evidence!==null&&(cleanup||!validMarriottTransitionEvidence(evidence)||a.transition!=='unverified'||value.stage!=='transition'||r!==null||context!==null||
  !(evidence.reason==='flow-error'?flowOutcomes:transitionOutcomes).includes(String(value.outcome))))return false;
 // Cash-settle evidence exists only for a failed cash settle: nothing after it ran,
 // and never beside transition evidence or after cleanup failure/cancellation.
 const cashEvidence=value.cashSettleEvidence;
 if(cashEvidence!==null&&(cleanup||!validMarriottCashSettleEvidence(cashEvidence)||value.stage!=='cash-settle'||c!==null||value.cashQueryVerified||evidence!==null||
  a.selection!=='not-attempted'||a.submission!=='not-attempted'||a.transition!=='not-attempted'||r!==null||context!==null||pq!==null||pr!==null||
  !(cashEvidence.reason==='flow-error'?flowOutcomes:transitionOutcomes).includes(String(value.outcome))))return false;
 if(cleanup){
  if(value.stage!=='cleanup'||value.managedUrlVerified||context!==null||(value.outcome==='cleanup-failed'?value.cleanupComplete:!value.cleanupComplete))return false;
 }else{
  if(value.stage==='cleanup'||!value.cleanupComplete||value.managedUrlVerified!==(a.transition==='verified'))return false;
  if(context!==null&&(!accepted||!validMarriottDestinationFailureContext(context)))return false;
  if(value.outcome==='observed'||value.outcome==='observed-semantic'){
   if(value.stage!=='complete'||context?.status!=='captured'||(value.outcome==='observed'?a.transition!=='verified'||!value.managedUrlVerified:a.transition!=='semantic'||value.managedUrlVerified))return false;
  }else{
   if(value.stage==='complete'||context?.status==='captured')return false;
   if(context!==null&&(value.stage!=='capture'||(context.status==='pin-changed'?value.outcome!=='context-changed':context.status==='timeout'?value.outcome!=='timeout':value.outcome!=='context-unavailable')))return false;
   if(value.outcome==='context-unavailable'&&(value.stage!=='capture'||context===null))return false;
  }
 }
 try{return new TextEncoder().encode(JSON.stringify(value)).byteLength<=26*1024;}catch{return false;}
}
