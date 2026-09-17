import {exactKeys} from '../protocol.js';
import {hotelFailures,type HotelBrowserFailure} from './protocol.js';
import {safeMarriottText,validMarriottDestinationDiagnostic,validMarriottDestinationFailureContext,marriottFailureContextReasons,type MarriottDestinationFailureContext,type MarriottDestinationDiagnostic} from './marriott-destination-protocol.js';
import {discoveryBytes,validDiscoveryEvidence} from './discovery-protocol.js';
import type {HotelEntryControl} from './discovery-page.js';
import {validMarriottUrlContract,type MarriottUrlContract} from './marriott-native-search-url.js';
export const marriottNativeSearchAction='dev-marriott-native-search-v1';
export const marriottNativeSearchKind='hotel-marriott-native-search-v1';
export const marriottNativeSearchVersion=4;
export const marriottNativeSearchLimit=24*1024;
export interface MarriottNativeSearchRequest {source:'marriott';profile:string;action:typeof marriottNativeSearchAction;destination:string;optionLabel:string;tabId?:number}
export type MarriottNativeSearchOutcome=HotelBrowserFailure|'challenge'|'rate-limited'|'selection-unverified'|'retained-form'|'url-contract'|'contract-unavailable';
export type MarriottNativeSearchPhase='initialization'|'entry-navigation'|'document-pinning'|'selection'|'submission'|'result-observation'|'cleanup'|'completed';
export type MarriottNativeSelectionReason='no-option'|'ambiguous'|'option-unusable'|'post-click';
const selectionReasons=['no-option','ambiguous','option-unusable','post-click'];
export interface MarriottNativeSearchPageResult {outcome:HotelBrowserFailure|'challenge'|'rate-limited'|'selection-verified'|'selection-unverified'|'submission-acknowledged';diagnostic:MarriottDestinationDiagnostic|null;selectionReason:MarriottNativeSelectionReason|null}
export interface MarriottNativeSearchResult {kind:typeof marriottNativeSearchKind;source:'marriott';profile:string;context:'unverified-browser';observedAt:number;outcome:MarriottNativeSearchOutcome;phase:MarriottNativeSearchPhase;optionLabel:string;selectionVerified:boolean;submission:'not-attempted'|'acknowledged'|'unconfirmed';navigation:'not-observed'|'observed'|'retained-form';contract:MarriottUrlContract|null;controls:HotelEntryControl[]|null;diagnostic:MarriottDestinationDiagnostic|null;failureContext:MarriottDestinationFailureContext|null;selectionReason:MarriottNativeSelectionReason|null;inspection?:'existing-tab'}
export function validMarriottNativeSearchRequest(value:unknown):value is MarriottNativeSearchRequest {const existing=!!value&&typeof value==='object'&&Object.hasOwn(value,'tabId');return exactKeys(value,['source','profile','action','destination','optionLabel',...(existing?['tabId']:[])])&&value.source==='marriott'&&typeof value.profile==='string'&&/^[a-z0-9_-]{1,32}$/.test(value.profile)&&value.action===marriottNativeSearchAction&&safeMarriottText(value.destination,120)&&safeMarriottText(value.optionLabel,160)&&(!existing||Number.isSafeInteger(value.tabId)&&Number(value.tabId)>=1&&Number(value.tabId)<=2147483647);}
export function validMarriottNativeSearchPageResult(value:unknown,mode:'select'|'submit'):value is MarriottNativeSearchPageResult {
 if(!exactKeys(value,['outcome','diagnostic','selectionReason'])||typeof value.outcome!=='string'||![...hotelFailures,'challenge','rate-limited',...(mode==='select'?['selection-verified','selection-unverified']:['submission-acknowledged'])].includes(value.outcome))return false;
 if(value.outcome==='selection-unverified'?typeof value.selectionReason!=='string'||!selectionReasons.includes(value.selectionReason):value.selectionReason!==null)return false;
 return value.outcome==='site-changed'?validMarriottDestinationDiagnostic(value.diagnostic):value.diagnostic===null;
}
export function emptyMarriottNativeSearch(request:MarriottNativeSearchRequest,outcome:MarriottNativeSearchOutcome,phase:MarriottNativeSearchPhase='initialization',diagnostic:MarriottDestinationDiagnostic|null=null):MarriottNativeSearchResult {return {...(request.tabId!==undefined?{inspection:'existing-tab' as const}:{}),kind:marriottNativeSearchKind,source:'marriott',profile:request.profile,context:'unverified-browser',observedAt:Date.now(),outcome,phase,optionLabel:request.optionLabel,selectionVerified:false,submission:'not-attempted',navigation:'not-observed',contract:null,controls:null,failureContext:null,selectionReason:null,diagnostic:outcome==='site-changed'?diagnostic??{stage:'result-validation',reason:'page-result-invalid'}:null};}
export function marriottNativeFailureContextEligible(value:Pick<MarriottNativeSearchResult,'outcome'|'phase'|'diagnostic'|'selectionVerified'|'submission'|'navigation'>):boolean {
 return value.outcome==='site-changed'&&value.phase==='selection'&&value.diagnostic?.stage==='input-readiness'&&marriottFailureContextReasons.some(reason=>reason===value.diagnostic?.reason)&&value.selectionVerified===false&&value.submission==='not-attempted'&&value.navigation==='not-observed';
}
export function validMarriottNativeSearchResult(value:unknown):value is MarriottNativeSearchResult {
 const existing=!!value&&typeof value==='object'&&Object.hasOwn(value,'inspection');
 if(!exactKeys(value,['kind','source','profile','context','observedAt','outcome','phase','optionLabel','selectionVerified','submission','navigation','contract','controls','diagnostic','failureContext','selectionReason',...(existing?['inspection']:[])])||value.kind!==marriottNativeSearchKind||value.source!=='marriott'||typeof value.profile!=='string'||!/^[a-z0-9_-]{1,32}$/.test(value.profile)||value.context!=='unverified-browser'||!Number.isSafeInteger(value.observedAt)||Number(value.observedAt)<=0||!safeMarriottText(value.optionLabel,160)||typeof value.selectionVerified!=='boolean'||typeof value.outcome!=='string'||![...hotelFailures,'challenge','rate-limited','selection-unverified','retained-form','url-contract','contract-unavailable'].includes(value.outcome)||typeof value.phase!=='string'||!['initialization','entry-navigation','document-pinning','selection','submission','result-observation','cleanup','completed'].includes(value.phase)||!['not-attempted','acknowledged','unconfirmed'].includes(String(value.submission))||!['not-observed','observed','retained-form'].includes(String(value.navigation))||discoveryBytes(value)>marriottNativeSearchLimit)return false;
 if(existing&&value.inspection!=='existing-tab')return false;
 if(value.outcome==='selection-unverified'?typeof value.selectionReason!=='string'||!selectionReasons.includes(value.selectionReason):value.selectionReason!==null)return false;
 if(value.outcome==='site-changed'?!validMarriottDestinationDiagnostic(value.diagnostic):value.diagnostic!==null)return false;
 if(marriottNativeFailureContextEligible(value as unknown as MarriottNativeSearchResult)){if(value.controls!==null||!validMarriottDestinationFailureContext(value.failureContext))return false;}else if(value.failureContext!==null)return false;
 if(!value.selectionVerified&&(value.submission!=='not-attempted'||value.navigation!=='not-observed'))return false;
 if(value.navigation!=='not-observed'&&value.submission==='not-attempted')return false;
 if(['selection-unverified','retained-form','url-contract','contract-unavailable'].includes(value.outcome)!==(value.phase==='completed'))return false;
 if((value.outcome==='cleanup-failed')!==(value.phase==='cleanup'))return false;
 if(value.outcome==='selection-unverified'&&value.selectionVerified)return false;
 if(['retained-form','url-contract','contract-unavailable'].includes(value.outcome)&&(!value.selectionVerified||value.submission==='not-attempted'||value.navigation!==(value.outcome==='retained-form'?'retained-form':'observed')))return false;
 if(value.outcome==='url-contract'?!validMarriottUrlContract(value.contract,value.optionLabel):value.contract!==null)return false;
 if(value.controls!==null){if(!['selection-unverified','retained-form'].includes(value.outcome)||!validDiscoveryEvidence({readyState:'complete',controls:value.controls,links:[],scripts:[],config:{nextData:false,nextRoot:false,envKeys:[]}},'marriott'))return false;}
 return true;
}
export function marriottNativeSearchMatchesRequest(value:unknown,request:MarriottNativeSearchRequest):value is MarriottNativeSearchResult {return validMarriottNativeSearchRequest(request)&&validMarriottNativeSearchResult(value)&&value.profile===request.profile&&value.optionLabel===request.optionLabel&&Object.hasOwn(value,'inspection')===Object.hasOwn(request,'tabId');}
