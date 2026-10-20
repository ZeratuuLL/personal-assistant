import {exactKeys} from '../protocol.js';
import {validProof,type AccountProof} from '../account-protocol.js';
import {hotelFailures,hotelAccountStages,type HotelAccountStage} from './protocol.js';

export type HotelRecoverySource='hilton'|'ihg'|'marriott';
export type HotelRecoveryScope={source:'hilton'|'ihg';profile:string;expected:AccountProof}|{source:'marriott';profile:string;salt:string};
export type HotelRecoveryRequest=HotelRecoveryScope&{
 action:'recover';credential:{username:string;password:string};automaticTimeoutMs:number;
};
export type HiltonRecoveryScope=HotelRecoveryScope&{source:'hilton'};
export type HiltonRecoveryRequest=HotelRecoveryRequest&{source:'hilton'};
export type IhgRecoveryScope=HotelRecoveryScope&{source:'ihg'};
export type IhgRecoveryRequest=HotelRecoveryRequest&{source:'ihg'};
export type MarriottRecoveryScope=HotelRecoveryScope&{source:'marriott'};
export type MarriottRecoveryRequest=HotelRecoveryRequest&{source:'marriott'};
export interface MarriottManualRecoveryRequest extends MarriottRecoveryScope {action:'manual';automaticTimeoutMs:number}
// Credential-free form investigation: the type has no credential field and its
// validator refuses one, so this operation can never fill or submit.

export type MarriottRecoveryOperation=MarriottRecoveryRequest|MarriottManualRecoveryRequest;
// Finite, value-free reasons for the sign-in form, in the same order as the
// page's own `inspect` checks: the first failing check, or `ready`.
export const marriottFormReasons=['untrusted','notice','forms-none','forms-many','username-count','password-count','submit-count','detached','field-disabled','submit-disabled','action-foreign','target-foreign','read-failed','ready'] as const;
export type MarriottFormReason=typeof marriottFormReasons[number];
export type MarriottFormStage=`marriott-form-${Exclude<MarriottFormReason,'ready'>}`;
export const marriottFormStages=marriottFormReasons.filter(reason=>reason!=='ready').map(reason=>`marriott-form-${reason}`) as MarriottFormStage[];
// Marriott capability v6: the fixed exit of the response-phase observation loop
// when it ends `password-effect-unknown`. `response` follows either the one
// credential click or a manual/challenge observation, so these name only how
// observation stopped, never whether a password was submitted. Categories come
// from the URL/document checks the loop already performs; nothing else is read.
export const marriottResponseReasons=['pending','path','origin','document','pin-error','page-unknown','deadline'] as const;
export type MarriottResponseReason=typeof marriottResponseReasons[number];
export type MarriottResponseStage=`marriott-response-${typeof marriottResponseReasons[number]}`;
export const marriottResponseStages=marriottResponseReasons.map(reason=>`marriott-response-${reason}` as const);
export type MarriottFormCount='none'|'one'|'many';
// Counts are of visible inputs inside the single password form (all `none`
// otherwise). `username*` buckets the visible text-like inputs by type only.
export interface MarriottFormShape {
 reason:MarriottFormReason;forms:MarriottFormCount;usernameText:MarriottFormCount;usernameEmail:MarriottFormCount;usernameOther:MarriottFormCount;
 passwords:MarriottFormCount;submits:MarriottFormCount;signInSubmits:MarriottFormCount;
 usernameDisabled:boolean;passwordDisabled:boolean;submitDisabled:boolean;actionSameOrigin:boolean;targetOwn:boolean;
}

const formCounts=['none','one','many'];
export function validMarriottFormShape(value:unknown):value is MarriottFormShape {
 return exactKeys(value,['reason','forms','usernameText','usernameEmail','usernameOther','passwords','submits','signInSubmits','usernameDisabled','passwordDisabled','submitDisabled','actionSameOrigin','targetOwn'])&&
  marriottFormReasons.includes(value.reason as MarriottFormReason)&&[value.forms,value.usernameText,value.usernameEmail,value.usernameOther,value.passwords,value.submits,value.signInSubmits].every(count=>formCounts.includes(count as string))&&
  [value.usernameDisabled,value.passwordDisabled,value.submitDisabled,value.actionSameOrigin,value.targetOwn].every(flag=>typeof flag==='boolean');
}

// N1a Marriott sign-in page facts: closed classes only, never a value, label,
// notice text, event payload or URL. N1d registers the IDs. Form facts are
// `marriott.login-shape.<field>` and recorder facts `marriott.login-event.<field>`,
// both read by document.probe on the owned sign-in document (ISOLATED world).
// `none` means the control or single password form was not resolved.
export const marriottNoticeClasses=['none','credential-rejected','cannot-sign-in','challenge','access-denied','locked','rate-limited','validation','other-alert'] as const;
export const marriottLoginFormFacts={
 'notice-class':marriottNoticeClasses,
 'submit-label-source':['none','value','inner-text','aria-label','text-content','many'],
 'form-method':['none','get','post','dialog'],
 'effective-action':['none','same-origin','foreign'],
 'effective-target':['none','own','other'],
 'username-state':['none','editable','readonly','disabled'],
 'username-prefill':['none','empty','prefilled'],
 'hidden-identifier':['absent','empty','present','unknown'],
 'password-role':['none','current-password','new-password','unspecified'],
 'password-fill':['none','empty','filled'],
 'username-validity':['none','valid','invalid'],
 'password-validity':['none','valid','invalid'],
 'submit-enabled':['none','enabled','disabled'],
} as const;
// The recorder is armed by the first read of any of these facts in a document
// (`recorder: armed`) and reports what it has seen since (`recording`). Events
// count only when their target is inside a form holding a password input.
export const marriottLoginEventNames=['focus','beforeinput','input','change','blur','click','submit','invalid'] as const;
const eventSeen=['not-seen','trusted','synthetic','both'] as const;
export const marriottLoginEventFacts={
 recorder:['armed','recording'],
 focus:eventSeen,beforeinput:eventSeen,input:eventSeen,change:eventSeen,blur:eventSeen,click:eventSeen,submit:eventSeen,invalid:eventSeen,
 'submit-default':['not-seen','cancelled','not-cancelled','both'],
 'page-error':['not-seen','seen'],
 'control-continuity':['none','same','replaced'],
 'notice-change':['unchanged','changed'],
} as const satisfies Record<'recorder'|typeof marriottLoginEventNames[number]|'submit-default'|'page-error'|'control-continuity'|'notice-change',readonly string[]>;
// MAIN-world control facts (account-page.ts `marriottLoginControlsPage`): the
// site's recognized React props on the resolved username/password. `unknown`
// means no recognized internals; it never claims hydration or authentication.
// `different` means the rendered controlled value differs from the DOM value.
export const marriottHandlerClasses=['present','absent','unknown'] as const;
export const marriottControlledValueClasses=['equal','different','uncontrolled','unknown'] as const;
export interface MarriottLoginControls {
 usernameHandler:typeof marriottHandlerClasses[number];usernameValue:typeof marriottControlledValueClasses[number];
 passwordHandler:typeof marriottHandlerClasses[number];passwordValue:typeof marriottControlledValueClasses[number];
}
export function validMarriottLoginControls(value:unknown):value is MarriottLoginControls {
 return exactKeys(value,['usernameHandler','usernameValue','passwordHandler','passwordValue'])&&[value.usernameHandler,value.passwordHandler].every(v=>(marriottHandlerClasses as readonly unknown[]).includes(v))&&[value.usernameValue,value.passwordValue].every(v=>(marriottControlledValueClasses as readonly unknown[]).includes(v));
}

// Per-operation Hilton recovery negotiation (credential-free probe). v12 adds
// readiness, a scoped native-submit guard and handler-error evidence.
// v13: the post-guest login-state read is pending (not signed out) for a missing
// method, a non-boolean, or `false` without visible sign-in evidence.
// v14: an SDK-false sign-in negative is signed-out only after two further
// samples of the same complete document read the same branch (shared inspect).
// v15: preserve finite reasons when a negative sample cannot stabilize.
// v16: a never-ready submit check reports finite `readiness` evidence.
// v17: an authenticated result carries `passwordSubmission` and `human`.
export const hiltonRecoveryVersion=17;
// Finite reasons the read-only submit check gives instead of `ready`, one per
// precondition the click itself enforces (same function, same order).
export const hiltonSubmitCheckReasons=['route','form-count','form-target','control-count','control-form','control-disabled','button-target','own-override','prototype','empty-value','native-invalid','handler-pending','exception'] as const;
export type HiltonSubmitCheckReason=typeof hiltonSubmitCheckReasons[number];
// Flow-level additions: a missing or mismatched result row, and the 2 s budget ending.
export const hiltonSubmitReadinessReasons=[...hiltonSubmitCheckReasons,'document-mismatch','deadline'] as const;
export type HiltonSubmitReadinessReason=typeof hiltonSubmitReadinessReasons[number];
export const hiltonSubmitCheckBuckets=['0','1','2-4','5-9','10+'] as const;
export type HiltonSubmitCheckBucket=typeof hiltonSubmitCheckBuckets[number];
export interface HiltonSubmitReadiness {first:HiltonSubmitReadinessReason;last:HiltonSubmitReadinessReason;checks:HiltonSubmitCheckBucket}
export function hiltonSubmitCheckBucket(count:number):HiltonSubmitCheckBucket{return count<=0?'0':count===1?'1':count<=4?'2-4':count<=9?'5-9':'10+';}
export function validHiltonSubmitReadiness(value:unknown):value is HiltonSubmitReadiness {
 return exactKeys(value,['first','last','checks'])&&hiltonSubmitReadinessReasons.includes(value.first as HiltonSubmitReadinessReason)&&hiltonSubmitReadinessReasons.includes(value.last as HiltonSubmitReadinessReason)&&hiltonSubmitCheckBuckets.includes(value.checks as HiltonSubmitCheckBucket);
}
export const recoveryFailures=[...hotelFailures,'challenge','credential-rejected','unknown-page','password-effect-unknown','password-native-invalid','password-submit-not-reached','password-submit-unhandled','password-request-unobserved','password-akamai-replay','password-rhf-invalid','password-rhf-reset','password-submit-no-request','password-response-unfinished','password-response-unrecognized','password-submit-not-ready','password-submit-handler-error','budget-insufficient'] as const;
export const recoveryPhases=['initialization','initial-account','login-document','form','submission','response','fresh-document','final-account','verification','cleanup'] as const;
export type HotelRecoveryPhase=typeof recoveryPhases[number];
// IHG only (account capability v11): how an authenticated recovery was reached.
// `passwordSubmission` is `true` only for a site-acknowledged action (Gigya
// `errorCode` 0, or a completed native submit click), never independent causal
// proof; `'unknown'` once a dispatch may have started without a valid
// acknowledgment; `false` when no dispatch started. `human` is `completed` once
// the flow entered human completion. Marriott results never carry them.
// Hilton (recovery v17) carries the same two fields with a stricter `true`: the
// response observer classified the page's single login request as `accepted`
// (a submit event alone is never `true`); `'unknown'` once the one click started
// without that; `false` when no click started.
export type HotelPasswordSubmission=boolean|'unknown';
export type HotelHumanCompletion='none'|'completed';
export type HotelRecoveryResult={status:'authenticated';proof:AccountProof;passwordSubmission?:HotelPasswordSubmission;human?:HotelHumanCompletion}|{status:typeof recoveryFailures[number];phase?:HotelRecoveryPhase;stage?:HotelAccountStage|MarriottFormStage|MarriottResponseStage;readiness?:HiltonSubmitReadiness};
export type HotelRecoveryProgress='verification-ready';
export const recoveryHumanTimeoutMs=15*60*1000;
export function validHiltonRecoveryRequest(value:unknown):value is HiltonRecoveryRequest {
 return validHotelRecoveryRequest(value)&&value.source==='hilton';
}
export function validIhgRecoveryRequest(value:unknown):value is IhgRecoveryRequest {
 return validHotelRecoveryRequest(value)&&value.source==='ihg';
}
export function validMarriottRecoveryRequest(value:unknown):value is MarriottRecoveryRequest {
 return validHotelRecoveryRequest(value)&&value.source==='marriott';
}
export function validMarriottRecoveryOperation(value:unknown):value is MarriottRecoveryOperation {
 if(validMarriottRecoveryRequest(value))return true;
 return exactKeys(value,['action','source','profile','salt','automaticTimeoutMs'])&&value.action==='manual'&&value.source==='marriott'&&typeof value.profile==='string'&&/^[a-z0-9_-]{1,32}$/.test(value.profile)&&typeof value.salt==='string'&&/^[a-f0-9]{64}$/.test(value.salt)&&Number.isInteger(value.automaticTimeoutMs)&&Number(value.automaticTimeoutMs)>=1000&&Number(value.automaticTimeoutMs)<=80000;
}
export function validHotelRecoveryRequest(value:unknown):value is HotelRecoveryRequest {
 if(!value||typeof value!=='object'||Array.isArray(value))return false;
 const record=value as Record<string,unknown>,marriott=record.source==='marriott';
 if(!exactKeys(value,['action','source','profile',marriott?'salt':'expected','credential','automaticTimeoutMs'])||record.action!=='recover'||(!marriott&&record.source!=='hilton'&&record.source!=='ihg')||typeof record.profile!=='string'||!/^[a-z0-9_-]{1,32}$/.test(record.profile)||(marriott?(typeof record.salt!=='string'||!/^[a-f0-9]{64}$/.test(record.salt)):!validProof(record.expected)))return false;
 if(!Number.isInteger(record.automaticTimeoutMs)||Number(record.automaticTimeoutMs)<1000||Number(record.automaticTimeoutMs)>80000)return false;
 const c=record.credential;
 return exactKeys(c,['username','password'])&&typeof c.username==='string'&&c.username.length>0&&c.username.length<=1024&&typeof c.password==='string'&&c.password.length>0&&c.password.length<=4096;
}
// `source` selects the authenticated shape: IHG and Hilton require their two
// evidence fields; Marriott (and an unscoped check) refuses them.
export function validHotelRecoveryResult(value:unknown,source?:HotelRecoverySource):value is HotelRecoveryResult {
 if(!value||typeof value!=='object')return false;
 const v=value as Record<string,unknown>;
 if(v.status==='authenticated')return source==='ihg'||source==='hilton'?
  exactKeys(v,['status','proof','passwordSubmission','human'])&&validProof(v.proof)&&[true,false,'unknown'].includes(v.passwordSubmission as HotelPasswordSubmission)&&(v.human==='none'||v.human==='completed'):
  exactKeys(v,['status','proof'])&&validProof(v.proof);
 const hasPhase=Object.hasOwn(v,'phase'),hasStage=Object.hasOwn(v,'stage'),hasReadiness=Object.hasOwn(v,'readiness');
 // Readiness evidence belongs only to a never-ready submit check, with no stage.
 if(hasReadiness&&(v.status!=='password-submit-not-ready'||v.phase!=='submission'||hasStage||!validHiltonSubmitReadiness(v.readiness)))return false;
 // Account stages belong to account phases; the fixed Marriott form stages only
 // to the form phase; Marriott response stages only to an unknown-effect
 // `response` result. Nothing else may carry a stage.
 return exactKeys(v,['status',...(hasPhase?['phase']:[]),...(hasStage?['stage']:[]),...(hasReadiness?['readiness']:[])])&&recoveryFailures.includes(v.status as typeof recoveryFailures[number])&&
  (!hasPhase||recoveryPhases.includes(v.phase as HotelRecoveryPhase))&&(!hasStage||hasPhase&&(['initial-account','final-account','verification'].includes(String(v.phase))&&hotelAccountStages.includes(v.stage as HotelAccountStage)||v.phase==='form'&&marriottFormStages.includes(v.stage as MarriottFormStage)||v.phase==='response'&&v.status==='password-effect-unknown'&&(marriottResponseStages as readonly string[]).includes(String(v.stage))));
}

// This matcher needs no credential or serialized request.
export function recoveryResultMatchesRequest(value:unknown,scope:HotelRecoveryScope):value is HotelRecoveryResult {
 const validScope=/^[a-z0-9_-]{1,32}$/.test(scope.profile)&&(scope.source==='marriott'?/^[a-f0-9]{64}$/.test(scope.salt):validProof(scope.expected));

 // Marriott response stages are valid only for a Marriott scope.
 return validScope&&validHotelRecoveryResult(value,scope.source)&&(scope.source==='marriott'||value.status==='authenticated'||!(marriottResponseStages as readonly string[]).includes(String(value.stage)))&&(value.status!=='authenticated'||(scope.source==='marriott'?value.proof.salt===scope.salt:value.proof.salt===scope.expected.salt&&value.proof.identityDigest===scope.expected.identityDigest));
}
// Release intentional JS references. This is not a secure memory erasure claim.
export function clearRecoveryCredential(value:unknown):void {
 if(!value||typeof value!=='object')return;
 const credential=(value as {credential?:unknown}).credential;
 if(!credential||typeof credential!=='object')return;
 try{(credential as {username?:unknown}).username='';(credential as {password?:unknown}).password='';}catch{}
}
