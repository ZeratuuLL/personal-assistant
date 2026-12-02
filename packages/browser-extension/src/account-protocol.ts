import {exactKeys} from './protocol.js';
export type AccountSource='delta'|'united'|'alaska';
export interface ReadinessDiagnostic {status:'unobserved'|'loading'|'complete'|'unloaded'|'other';frozen:boolean|null;discarded:boolean|null;autoDiscardable:boolean|null;attempts:number;probeTimeouts:number;loadingResults:number;readyResults:number;elapsedMs:number}
export function validReadinessDiagnostic(v:unknown):v is ReadinessDiagnostic {return exactKeys(v,['status','frozen','discarded','autoDiscardable','attempts','probeTimeouts','loadingResults','readyResults','elapsedMs'])&&['unobserved','loading','complete','unloaded','other'].includes(String(v.status))&&['frozen','discarded','autoDiscardable'].every(k=>v[k]===null||typeof v[k]==='boolean')&&['attempts','probeTimeouts','loadingResults','readyResults'].every(k=>Number.isSafeInteger(v[k])&&Number(v[k])>=0)&&Number.isSafeInteger(v.elapsedMs)&&Number(v.elapsedMs)>=0;}
export interface AccountScope {source:AccountSource;profile:string}
export interface AccountProof {salt:string;identityDigest:string}
export interface LoginCredential {username:string;password:string}
export const accountCapabilities=['account-check','account-recover','account-diagnostics-v8','account-human-verification-v2','account-manual-v1','account-delta-modal-v1','delta-flight-search-v17','united-flight-search-v15','delta-flight-search-v1'] as const;
// Negotiate only for explicit routed recovery; legacy bindings stay unchanged.
export const routedAccountRecoveryCapability='account-routed-recovery-v1' as const;
export type AccountHumanPolicy='allow'|'after-password';
export type PasswordSubmission=false|true|'unknown';
export interface AccountRecoveryMetadata {passwordSubmission:PasswordSubmission;cleanup:'confirmed'|'unknown';human:'none'|'completed'|'incomplete'}
export const accountFailures=['browser-required','verification-required','credential-rejected','credential-field-unusable','site-error','contract-unobserved','network-error','ready-timeout','flow-timeout','injection-failed','permission-required','cancelled','identity-mismatch','binding-conflict','signed-out','account-unbound','login-required'] as const;
export type AccountFailure=typeof accountFailures[number];
export type AccountStage='browser'|'session'|'sign-out'|'identifier'|'password'|'identity';
export const pageStates=['signed-in','login-entry','identifier','password','credentials','credential-field-unusable','submitted','verification-required','credential-rejected','site-error','unknown'] as const;
export type PageState=typeof pageStates[number];
export type LastPageState=PageState|'unobserved';
export interface FormShape {
 usernameSelector:'matched'|'id-only'|'absent'|'multiple';
 passwordSelector:'matched'|'type-only'|'absent'|'multiple';
 submit:'ready'|'disabled'|'missing'|'multiple';
 requiredInvalid:number;
 providerError:'none'|'required'|'credential-rejected'|'site-error'|'verification';
}
export interface IdentityEndpointDiagnostic {
 endpoint:'profile'|'signin'|'dashboard'|'none';
 transport:'unobserved'|'ok'|'http-error'|'network-error'|'parse-error';
 identityState:'authenticated'|'signed-out'|'unavailable';
 travelers:'absent'|'zero'|'one'|'multiple';
}
export interface IdentityDiagnostic {passive:IdentityEndpointDiagnostic;direct:IdentityEndpointDiagnostic}
export type AccountMenuDiagnostic='menu-opened'|'no-greeting'|'ambiguous'|'form-present'|'already-open'|'scope-refused';
export interface SessionRequestDiagnostic extends IdentityEndpointDiagnostic {headerObserved:boolean}
export const sessionRequestFailures=['none','injection-failed','ready-timeout','cancelled','contract-unobserved','other'] as const;
export interface AccountObservation {sessionRequestFailure:typeof sessionRequestFailures[number];sessionRequest:SessionRequestDiagnostic|null;menu:AccountMenuDiagnostic|null;origin:'allowed'|'pending'|'other'|'unavailable';identity:IdentityDiagnostic|null}
export type AccountDiagnostic={lastPageState:LastPageState;readyOutcome:'ready'|'failed';failureCause:AccountFailure|null;formShape:FormShape|null;observation:AccountObservation|null;structure?:PageStructure};
// Value-free structure of a sign-in page, for adapter repair only (Alaska diagnose).
// Attribute names and redacted attribute values, control kinds and allowlisted words;
// never input values, checked states, account text, URLs' queries or storage.
export interface StructureControl {tag:string;type:string;autocomplete:string;name:string;id:string;role:string;label:string;flags:string}
export interface StructureForm {sameOrigin:boolean;method:string;controls:StructureControl[]}
export interface PageStructure {origin:'www'|'auth0'|'other';path:string;title:string;forms:StructureForm[];loose:StructureControl[];frames:string[];shadowHosts:number;readyState:string}
const token=(v:unknown,max:number)=>typeof v==='string'&&v.length<=max&&/^[A-Za-z0-9 _:./#\[\]\-]*$/.test(v);
function validStructureControl(v:unknown):v is StructureControl {
 return exactKeys(v,['tag','type','autocomplete','name','id','role','label','flags'])&&token(v.tag,16)&&token(v.type,16)&&token(v.autocomplete,40)&&token(v.name,40)&&token(v.id,40)&&token(v.role,24)&&token(v.label,48)&&token(v.flags,24);
}
export function validPageStructure(v:unknown):v is PageStructure {
 if(!exactKeys(v,['origin','path','title','forms','loose','frames','shadowHosts','readyState']))return false;
 return ['www','auth0','other'].includes(String(v.origin))&&token(v.path,80)&&token(v.title,48)&&token(v.readyState,16)&&
  Array.isArray(v.forms)&&v.forms.length<=4&&v.forms.every(f=>exactKeys(f,['sameOrigin','method','controls'])&&typeof f.sameOrigin==='boolean'&&token(f.method,8)&&Array.isArray(f.controls)&&f.controls.length<=14&&f.controls.every(validStructureControl))&&
  Array.isArray(v.loose)&&v.loose.length<=12&&v.loose.every(validStructureControl)&&
  Array.isArray(v.frames)&&v.frames.length<=6&&v.frames.every(f=>['same','alaska','other','blank'].includes(String(f)))&&
  Number.isInteger(v.shadowHosts)&&Number(v.shadowHosts)>=0&&Number(v.shadowHosts)<=99;
}
export type LegacyAccountResult={status:'authenticated';identity:string;passwordAttempted:boolean}|{status:AccountFailure;stage:AccountStage;passwordAttempted:boolean;lastPageState:LastPageState;formShape?:FormShape};
export type RoutedAccountResult=LegacyAccountResult & AccountRecoveryMetadata;
export type AccountResult=LegacyAccountResult|RoutedAccountResult;
export type AccountCheck={status:'authenticated';verified:true}|{status:AccountFailure;stage:AccountStage;lastPageState:LastPageState;formShape?:FormShape};
export type AccountRequest=AccountScope & ({action:'recover';credential:LoginCredential;expected:AccountProof|null;humanPolicy?:AccountHumanPolicy;secondaryExpected?:AccountProof}|{action:'check';expected:AccountProof|null;secondaryExpected?:AccountProof}|{action:'manual';expected:AccountProof}|{action:'diagnose'});
const stages=['browser','session','sign-out','identifier','password','identity'];
const bounded=(v:unknown,max:number):v is string=>typeof v==='string' && v.trim().length>0 && v.length<=max && !/[\u0000-\u001f\u007f]/.test(v);
export function validScope(v:Record<string,unknown>):boolean {
 return (v.source==='delta'||v.source==='united'||v.source==='alaska') && typeof v.profile==='string' && /^[a-z0-9_-]{1,32}$/.test(v.profile);
}
export function validProof(v:unknown):v is AccountProof {
 return exactKeys(v,['salt','identityDigest']) && typeof v.salt==='string' && /^[a-f0-9]{64}$/.test(v.salt) && typeof v.identityDigest==='string' && /^[a-f0-9]{64}$/.test(v.identityDigest);
}
export function validAccountRequest(v:unknown):v is AccountRequest {
 if(!v || typeof v!=='object')return false;
 const r=v as Record<string,unknown>;
 const secondary=Object.hasOwn(r,'secondaryExpected');
 if(secondary&&(!(r.action==='check'||r.action==='recover'&&Object.hasOwn(r,'humanPolicy'))||!validProof(r.expected)||!validProof(r.secondaryExpected)))return false;
 if(!exactKeys(r,[...(r.action==='recover'?['action','source','profile','credential','expected',...(Object.hasOwn(r,'humanPolicy')?['humanPolicy']:[])]:r.action==='diagnose'?['action','source','profile']:['action','source','profile','expected']),...(secondary?['secondaryExpected']:[])]) || !validScope(r) || (r.action!=='diagnose'&&r.expected!==null&&!validProof(r.expected)))return false;
 if(Object.hasOwn(r,'humanPolicy')&&r.humanPolicy!=='allow'&&r.humanPolicy!=='after-password')return false;
 if(r.action==='manual')return validProof(r.expected);
 if(r.action==='check'||r.action==='diagnose')return true;
 return r.action==='recover' && exactKeys(r.credential,['username','password']) && bounded(r.credential.username,1024) && typeof r.credential.password==='string' && r.credential.password.length>0 && r.credential.password.length<=4096;
}
export function validAccountResult(v:unknown):v is AccountResult {
 if(!v||typeof v!=='object')return false;
 const r=v as Record<string,unknown>;
 const metadata=['passwordSubmission','cleanup','human'];
 const routed=metadata.some(key=>Object.hasOwn(r,key));
 if(routed&&!validRecoveryMetadata(r))return false;
 const extra=routed?metadata:[];
 if(r.status==='authenticated')return exactKeys(r,['status','identity','passwordAttempted',...extra]) && bounded(r.identity,256) && typeof r.passwordAttempted==='boolean';
 return exactKeys(r,['status','stage','passwordAttempted','lastPageState',...('formShape' in r?['formShape']:[]),...extra]) && (!('formShape' in r)||validFormShape(r.formShape)) && accountFailures.includes(r.status as AccountFailure) && typeof r.stage==='string' && stages.includes(r.stage) && validPageState(r.lastPageState) && typeof r.passwordAttempted==='boolean';
}
function validRecoveryMetadata(r:Record<string,unknown>):boolean {
 return (r.passwordSubmission===false||r.passwordSubmission===true||r.passwordSubmission==='unknown')&&
  (r.cleanup==='confirmed'||r.cleanup==='unknown')&&(r.human==='none'||r.human==='completed'||r.human==='incomplete')&&
  r.passwordAttempted===(r.passwordSubmission===true)&&
  (r.status!=='authenticated'||r.human!=='incomplete'&&(r.passwordSubmission!=='unknown'||r.human==='completed'));
}
export function validRoutedAccountResult(v:unknown):v is RoutedAccountResult {
 return validAccountResult(v)&&Object.hasOwn(v,'passwordSubmission');
}
export function validAccountResultForRequest(v:unknown,request:AccountRequest):v is AccountResult {
 if(request.action!=='recover'||!validAccountRequest(request)||!validAccountResult(v))return false;
 if(request.humanPolicy===undefined)return !Object.hasOwn(v,'passwordSubmission');
 if(!validRoutedAccountResult(v))return false;
 if(request.humanPolicy==='after-password'&&v.passwordSubmission===false&&v.human!=='none')return false;
 if(v.status==='authenticated'&&request.expected===null&&v.passwordSubmission!==true)return false;
 return v.human==='none'||request.expected!==null||v.passwordSubmission===true;
}
export function validAccountCheck(v:unknown):v is AccountCheck {
 if(!v||typeof v!=='object')return false;
 const r=v as Record<string,unknown>;
 return r.status==='authenticated'?exactKeys(r,['status','verified']) && r.verified===true:
  exactKeys(r,['status','stage','lastPageState',...('formShape' in r?['formShape']:[])]) && (!('formShape' in r)||validFormShape(r.formShape)) && accountFailures.includes(r.status as AccountFailure) && stages.includes(String(r.stage)) && validPageState(r.lastPageState);
}
export async function matchesAccount(proof:AccountProof,identity:string):Promise<boolean> {
 const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(proof.salt+'\0'+identity));
 const digest=[...new Uint8Array(bytes)].map(b=>b.toString(16).padStart(2,'0')).join('');
 let different=0;for(let i=0;i<64;i++)different|=digest.charCodeAt(i)^proof.identityDigest.charCodeAt(i);
 return different===0;
}
export async function classifyAccountProofs(primary:AccountProof,secondary:AccountProof|undefined,identity:string):Promise<'match'|'identity-mismatch'|'binding-conflict'> {
 const [first,second]=await Promise.all([matchesAccount(primary,identity),secondary===undefined?undefined:matchesAccount(secondary,identity)]);
 if(second===undefined)return first?'match':'identity-mismatch';
 return first&&second?'match':first||second?'binding-conflict':'identity-mismatch';
}

function validPageState(v:unknown):v is LastPageState{return v==='unobserved'||pageStates.includes(v as PageState);}
export function validAccountDiagnostic(v:unknown):v is AccountDiagnostic {
 const structured=!!v&&typeof v==='object'&&Object.hasOwn(v,'structure');
 if(structured&&!validPageStructure((v as {structure:unknown}).structure))return false;
 return exactKeys(v,['lastPageState','readyOutcome','failureCause','formShape','observation',...(structured?['structure']:[])]) && (v.observation===null||validAccountObservation(v.observation)) && (v.formShape===null||validFormShape(v.formShape)) && validPageState(v.lastPageState) &&
  (v.readyOutcome==='ready'||v.readyOutcome==='failed') && (v.failureCause===null||accountFailures.includes(v.failureCause as AccountFailure)) &&
  (v.readyOutcome!=='failed'||v.failureCause!==null);
}

export function validFormShape(v:unknown):v is FormShape {
 return exactKeys(v,['usernameSelector','passwordSelector','submit','requiredInvalid','providerError']) &&
  ['matched','id-only','absent','multiple'].includes(v.usernameSelector as string) && typeof v.usernameSelector==='string' &&
  ['matched','type-only','absent','multiple'].includes(v.passwordSelector as string) && typeof v.passwordSelector==='string' &&
  ['ready','disabled','missing','multiple'].includes(v.submit as string) && typeof v.submit==='string' &&
  Number.isInteger(v.requiredInvalid) && typeof v.requiredInvalid==='number' && v.requiredInvalid>=0 && v.requiredInvalid<=8 &&
  ['none','required','credential-rejected','site-error','verification'].includes(v.providerError as string) && typeof v.providerError==='string';
}

export function validAccountObservation(v:unknown):v is AccountObservation {
 return exactKeys(v,['origin','identity','menu','sessionRequest','sessionRequestFailure'])&&typeof v.sessionRequestFailure==='string'&&sessionRequestFailures.includes(v.sessionRequestFailure as typeof sessionRequestFailures[number])&&(v.sessionRequestFailure==='none'||v.sessionRequest===null)&&(v.sessionRequest===null||validSessionRequestDiagnostic(v.sessionRequest))&&(v.menu===null||typeof v.menu==='string'&&['menu-opened','no-greeting','ambiguous','form-present','already-open','scope-refused'].includes(v.menu))&&typeof v.origin==='string'&&['allowed','pending','other','unavailable'].includes(v.origin)&&(v.identity===null||validIdentityDiagnostic(v.identity));
}
export function validIdentityDiagnostic(v:unknown):v is IdentityDiagnostic {
 const endpoint=(x:unknown)=>exactKeys(x,['endpoint','transport','identityState','travelers'])&&typeof x.endpoint==='string'&&['profile','signin','dashboard','none'].includes(x.endpoint)&&
  typeof x.transport==='string'&&['unobserved','ok','http-error','network-error','parse-error'].includes(x.transport)&&
  typeof x.identityState==='string'&&['authenticated','signed-out','unavailable'].includes(x.identityState)&&
  typeof x.travelers==='string'&&['absent','zero','one','multiple'].includes(x.travelers);
 return exactKeys(v,['passive','direct'])&&endpoint(v.passive)&&endpoint(v.direct);
}

export function validSessionRequestDiagnostic(v:unknown):v is SessionRequestDiagnostic {
 if(!exactKeys(v,['headerObserved','endpoint','transport','identityState','travelers'])||typeof v.headerObserved!=='boolean')return false;
 const {headerObserved,...endpoint}=v;return validIdentityDiagnostic({passive:endpoint,direct:endpoint})&&['profile','none'].includes(String(endpoint.endpoint))&&(headerObserved?endpoint.endpoint==='profile':endpoint.endpoint==='none'&&endpoint.identityState==='unavailable'&&endpoint.travelers==='absent');
}
