import {exactKeys} from '../protocol.js';
import {hotelFailures,type HotelBrowserFailure} from './protocol.js';
import {validHotelEntryPageResult} from './discovery-protocol.js';
import type {HotelEntryPageResult} from './discovery-page.js';

export const marriottDestinationAction='dev-observe-marriott-destination-v1';
export const marriottDestinationKind='hotel-marriott-destination-v1';
export const marriottDestinationVersion=10;
export const marriottDestinationLimit=24*1024;
export const marriottDestinationPhases=['initialization','entry-navigation','document-pinning','destination','cleanup','completed'] as const;
export type MarriottDestinationPhase=typeof marriottDestinationPhases[number];
export type MarriottDestinationOutcome=HotelBrowserFailure|'catalog'|'structure'|'challenge'|'rate-limited';
export interface MarriottDestinationRequest {source:'marriott';profile:string;action:typeof marriottDestinationAction;destination:string}
export interface MarriottDestinationEvidence {
 relationships:{owner:'input'|'combobox';attribute:'aria-controls'|'aria-owns'|'aria-activedescendant'|'list';status:'malformed'|'unresolved'|'excluded'|'mismatched'|'resolved';ids:string[]}[];
 options:{id:string;label:string}[];
 scopeStatus:'captured'|'unresolved'|'too-large'|'excluded'|'ambiguous';
 catalogCount:number;
 formControls:{kind:'destination'|'date-opener'|'submit';tag:'input'|'button';role:'textbox'|'searchbox'|'combobox'|'button'|null;id:string|null;label:string|null}[];
 candidates:{tag:'input'|'button'|'a'|'li'|'div'|'span'|'option';role:'option'|'button'|'link'|'menuitem'|null;id:string|null;label:string;affordance:'option'|'button'|'link';relation:'document-appeared'|'aria-target'|'scope-descendant';appeared:boolean}[];
}
export const marriottDestinationDiagnosticStages=['initial-pin','pre-fill-pin','page-execution','input-readiness','opener-click','focus','pre-fill-reacquisition','refocus','fill','input-event','input-reacquisition','catalog-read','final-pin','result-validation'] as const;
export const marriottDestinationDiagnosticReasons=['origin-mismatch','url-changed','document-changed','document-not-ready','document-unavailable','invalid-input','input-missing','input-ambiguous','input-hidden','input-disabled','input-readonly','input-aria-disabled','context-account','context-history','context-footer','context-auth-form','context-sensitive-control','context-oversized','ancestor-limit','input-detached','input-changed','dom-limit','refusal-marker-limit','catalog-limit','baseline-limit','evidence-limit','setter-unavailable','script-failed','page-result-invalid','unexpected-exception'] as const;
export type MarriottDestinationDiagnosticStage=typeof marriottDestinationDiagnosticStages[number];
export type MarriottDestinationDiagnosticReason=typeof marriottDestinationDiagnosticReasons[number];
export interface MarriottDestinationDiagnostic {stage:MarriottDestinationDiagnosticStage;reason:MarriottDestinationDiagnosticReason}
export const marriottFailureContextReasons=['input-missing','input-hidden','input-disabled','input-readonly','input-aria-disabled','input-changed','input-ambiguous','context-account','context-history','context-footer','context-auth-form','context-sensitive-control','context-oversized'] as const;
export type MarriottDestinationFailureContext={status:'captured';page:HotelEntryPageResult}|{status:'pin-changed'|'timeout'|'read-failed'|'omitted-size';page:null};
export interface MarriottDestinationResult {kind:typeof marriottDestinationKind;source:'marriott';profile:string;context:'unverified-browser';observedAt:number;outcome:MarriottDestinationOutcome;phase:MarriottDestinationPhase;evidence:MarriottDestinationEvidence|null;diagnostic:MarriottDestinationDiagnostic|null;failureContext:MarriottDestinationFailureContext|null}
export interface MarriottDestinationPageResult {outcome:MarriottDestinationOutcome;evidence:MarriottDestinationEvidence|null;diagnostic:MarriottDestinationDiagnostic|null}
export function validMarriottDestinationDiagnostic(value:unknown):value is MarriottDestinationDiagnostic {
 return exactKeys(value,['stage','reason'])&&typeof value.stage==='string'&&marriottDestinationDiagnosticStages.includes(value.stage as MarriottDestinationDiagnosticStage)&&typeof value.reason==='string'&&marriottDestinationDiagnosticReasons.includes(value.reason as MarriottDestinationDiagnosticReason);
}
// Output redaction is deliberately stricter than page context classification.
const privateText=/[\x00-\x1f\x7f]|[\w.+-]+@[\w.-]+\.[a-z]{2,}|bearer\s|(?:api[_-]?key|token|secret|authorization)\s*[:=]|(?:access|refresh|session)[_-]?token|eyJ[A-Za-z0-9_-]{16}|\d{7,}|account|profile|password|passcode|credential|username|email|authenticat|sign[\s_-]?in|log[\s_-]?in|member|loyalty|bonvoy|worldofhyatt|confirmation|payment|receipt|recent|history|saved/i;
export const safeMarriottText=(value:unknown,max:number):value is string=>typeof value==='string'&&value.trim().length>0&&value.length<=max&&!privateText.test(value)&&!/[<>]|https?:\/\//i.test(value);
const safeId=(value:unknown):value is string=>safeMarriottText(value,128)&&/^[A-Za-z0-9_:.-]+$/.test(value);
const bytes=(value:unknown)=>{try{return new TextEncoder().encode(JSON.stringify(value)).byteLength;}catch{return Infinity;}};
export function marriottDestinationFailureContextEligible(value:Pick<MarriottDestinationResult,'outcome'|'phase'|'evidence'|'diagnostic'>):boolean {
 return value.outcome==='site-changed'&&value.phase==='destination'&&value.evidence===null&&['input-readiness','opener-click'].includes(value.diagnostic?.stage??'')&&marriottFailureContextReasons.some(reason=>reason===value.diagnostic?.reason);
}
export function validMarriottDestinationFailureContext(value:unknown):value is MarriottDestinationFailureContext {
 if(!exactKeys(value,['status','page'])||typeof value.status!=='string'||!['captured','pin-changed','timeout','read-failed','omitted-size'].includes(value.status)||bytes(value)>23*1024)return false;
 return value.status==='captured'?validHotelEntryPageResult(value.page,'marriott')&&value.page.state!=='site-changed':value.page===null;
}
export function validMarriottDestinationRequest(value:unknown):value is MarriottDestinationRequest {
 return exactKeys(value,['source','profile','action','destination'])&&value.source==='marriott'&&typeof value.profile==='string'&&/^[a-z0-9_-]{1,32}$/.test(value.profile)&&value.action===marriottDestinationAction&&safeMarriottText(value.destination,120)&&bytes(value)<=marriottDestinationLimit;
}
export function validMarriottDestinationEvidence(value:unknown):value is MarriottDestinationEvidence {
 if(!exactKeys(value,['relationships','options','scopeStatus','catalogCount','formControls','candidates'])||!Array.isArray(value.relationships)||value.relationships.length>8||!Array.isArray(value.options)||value.options.length>12||!['captured','unresolved','too-large','excluded','ambiguous'].includes(String(value.scopeStatus))||typeof value.scopeStatus!=='string'||!Number.isSafeInteger(value.catalogCount)||Number(value.catalogCount)<0||Number(value.catalogCount)>35||!Array.isArray(value.formControls)||value.formControls.length>3||!Array.isArray(value.candidates)||value.candidates.length>12||bytes(value)>23*1024)return false;
 const candidateKeys=new Set<string>();
 const keys=new Set<string>(),optionIds=new Set<string>(),kinds=new Set<string>();let resolvedRefs=0;
 for(const relationship of value.relationships){
  if(!exactKeys(relationship,['owner','attribute','status','ids'])||!['input','combobox'].includes(String(relationship.owner))||typeof relationship.owner!=='string'||typeof relationship.attribute!=='string'||!['aria-controls','aria-owns','aria-activedescendant','list'].includes(relationship.attribute)||typeof relationship.status!=='string'||!['malformed','unresolved','excluded','mismatched','resolved'].includes(relationship.status)||!Array.isArray(relationship.ids)||relationship.ids.length>8||!relationship.ids.every(safeId)||new Set(relationship.ids).size!==relationship.ids.length||relationship.owner==='combobox'&&relationship.attribute==='list')return false;
  if(['malformed','excluded'].includes(relationship.status)?relationship.ids.length!==0:relationship.ids.length===0)return false;
  if(relationship.status==='resolved'){
   if(['list','aria-activedescendant'].includes(relationship.attribute)&&relationship.ids.length!==1)return false;
   resolvedRefs+=relationship.ids.length;
  }
  const key=relationship.owner+':'+relationship.attribute;if(keys.has(key))return false;keys.add(key);
 }
 if((value.catalogCount===0)!==(resolvedRefs===0)||Number(value.catalogCount)>resolvedRefs)return false;
 for(const option of value.options){if(!exactKeys(option,['id','label'])||!safeId(option.id)||!safeMarriottText(option.label,160)||optionIds.has(option.id))return false;optionIds.add(option.id);}
 const nullableId=(id:unknown)=>id===null||safeId(id),nullableLabel=(label:unknown)=>label===null||safeMarriottText(label,160);
 for(const control of value.formControls){
  if(!exactKeys(control,['kind','tag','role','id','label'])||typeof control.kind!=='string'||!['destination','date-opener','submit'].includes(control.kind)||kinds.has(control.kind)||!nullableId(control.id)||!nullableLabel(control.label))return false;
  if(control.kind==='submit'?control.tag!=='button'||control.role!==null&&control.role!=='button':control.tag!=='input'||control.role!==null&&!['textbox','searchbox','combobox'].includes(String(control.role)))return false;
  if(control.role!==null&&typeof control.role!=='string')return false;kinds.add(control.kind);
 }
 for(const candidate of value.candidates){
  if(!exactKeys(candidate,['tag','role','id','label','affordance','relation','appeared'])||typeof candidate.tag!=='string'||!['input','button','a','li','div','span','option'].includes(candidate.tag)||candidate.role!==null&&(typeof candidate.role!=='string'||!['option','button','link','menuitem'].includes(candidate.role))||!nullableId(candidate.id)||!safeMarriottText(candidate.label,160)||typeof candidate.affordance!=='string'||!['option','button','link'].includes(candidate.affordance)||typeof candidate.relation!=='string'||!['document-appeared','aria-target','scope-descendant'].includes(candidate.relation)||typeof candidate.appeared!=='boolean')return false;
  if(candidate.affordance==='option'?candidate.tag!=='option'&&candidate.role!=='option':candidate.affordance==='button'?!['button','input'].includes(candidate.tag)&&candidate.role!=='button':candidate.tag!=='a'&&candidate.role!=='link')return false;
  if(candidate.relation==='document-appeared'&&!candidate.appeared||candidate.relation==='aria-target'&&value.catalogCount===0)return false;
  const key=JSON.stringify([candidate.tag,candidate.role,candidate.id,candidate.label,candidate.affordance]);
  if(candidateKeys.has(key))return false;candidateKeys.add(key);
 }
 return (value.options.length===0||value.catalogCount===1)&&(value.scopeStatus==='captured'||value.formControls.length===0&&value.candidates.every(candidate=>candidate.relation!=='scope-descendant'));
}
function validMarriottDestinationResultShape(value:unknown,preCapture:boolean):value is MarriottDestinationResult {
 if(!exactKeys(value,['kind','source','profile','context','observedAt','outcome','phase','evidence','diagnostic','failureContext'])||value.kind!==marriottDestinationKind||value.source!=='marriott'||typeof value.profile!=='string'||!/^[a-z0-9_-]{1,32}$/.test(value.profile)||value.context!=='unverified-browser'||!Number.isSafeInteger(value.observedAt)||Number(value.observedAt)<=0||typeof value.phase!=='string'||!marriottDestinationPhases.includes(value.phase as MarriottDestinationPhase)||typeof value.outcome!=='string'||![...hotelFailures,'catalog','structure','challenge','rate-limited'].includes(value.outcome)||bytes(value)>marriottDestinationLimit)return false;
 if(value.outcome==='site-changed'?!validMarriottDestinationDiagnostic(value.diagnostic):value.diagnostic!==null)return false;
 if(!preCapture&&marriottDestinationFailureContextEligible(value as unknown as MarriottDestinationResult)){
  if(!validMarriottDestinationFailureContext(value.failureContext))return false;
 }else if(value.failureContext!==null)return false;
 if(['catalog','structure'].includes(value.outcome)){
  if(!validMarriottDestinationEvidence(value.evidence))return false;
  return value.phase==='completed'&&(value.outcome==='structure'||value.evidence.catalogCount===1&&value.evidence.options.length>0);
 }
 return value.evidence===null&&value.phase!=='completed'&&((value.outcome==='cleanup-failed')===(value.phase==='cleanup'));
}
export function validMarriottDestinationResult(value:unknown):value is MarriottDestinationResult {
 return validMarriottDestinationResultShape(value,false);
}
export function marriottDestinationMatchesRequest(value:unknown,request:MarriottDestinationRequest):value is MarriottDestinationResult {
 return validMarriottDestinationRequest(request)&&validMarriottDestinationResult(value)&&value.profile===request.profile;
}
export function validMarriottDestinationPageResult(value:unknown):value is MarriottDestinationPageResult {
 // The serialized page precedes the host-owned supplemental read. Its exact
 // three-field shape cannot smuggle or be required to manufacture a context.
 return exactKeys(value,['outcome','evidence','diagnostic'])&&validMarriottDestinationResultShape({...value,kind:marriottDestinationKind,source:'marriott',profile:'page',context:'unverified-browser',observedAt:1,phase:['catalog','structure'].includes(String(value.outcome))?'completed':'destination',failureContext:null},true);
}
export function emptyMarriottDestination(request:MarriottDestinationRequest,outcome:MarriottDestinationOutcome,phase:MarriottDestinationPhase='initialization',diagnostic:MarriottDestinationDiagnostic|null=null):MarriottDestinationResult {
 return {kind:marriottDestinationKind,source:'marriott',profile:request.profile,context:'unverified-browser',observedAt:Date.now(),outcome,phase,evidence:null,diagnostic:outcome==='site-changed'?diagnostic??{stage:'result-validation',reason:'page-result-invalid'}:null,failureContext:null};
}
