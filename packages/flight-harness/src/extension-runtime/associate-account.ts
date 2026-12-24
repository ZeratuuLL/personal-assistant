/** Credential-free local workflow. Only observation, classification and binding
 * over the existing v4 operation; no login actions or new wire vocabulary. */
import {exactKeys} from '../../../browser-extension/src/protocol.js';
import {accountFailures,validProof,validIdentityDiagnostic,type AccountProof,type AccountSource} from '../../../flight-transport/src/account-protocol.js';
import {validId,errorCodes,type Id} from '../../../flight-transport/src/wire.js';
import {FlightTransportError} from '../../../flight-transport/src/client.js';
import {AccountTab,AccountTabError,pause} from './account-tabs.js';
import {alaskaDriver,initialAccountIdentity,type ObservedIdentity} from './account-flow.js';
import type {FlightPort,ProofOutcome} from './port.js';
import type {Connection} from '../../../browser-extension/src/install.js';
import type {AccountHost} from '../../../credential-worker/src/extension-host.js';
import {FlightError} from '../errors.js';
import {flightTrace,elapsed} from '../flight-trace.js';

export interface AssociationInput {source:AccountSource;profile:string;primary:AccountProof;secondary?:AccountProof}
export interface AssociationProof {status:'associated';proof:AccountProof;primary:AccountProof;secondary?:AccountProof}
export interface AssociationSnapshot {connection:Readonly<Connection>;input:AssociationInput;continuity:string}
const refusals=['cancelled','anchor','signed-out','unavailable','unconfirmed','document','mismatch',
 'delta-direct-http-error','delta-direct-network-error','delta-direct-parse-error','delta-direct-identity-unavailable',
 'manual-challenge','manual-timeout','manual-refused',...accountFailures.map(status=>`manual-${status}` as const)] as const;
export class AssociationRefusal extends Error {
 constructor(readonly cause:typeof refusals[number]){super('association-refused');}
}
const boundaries=['connection','request-validation','operation-begin','workflow','operation-cleanup','proof-validation','unknown'] as const;
const tabCauses=['browser-required','cancelled','network-error','ready-timeout','flow-timeout','injection-failed','permission-required','contract-unobserved','identity-mismatch'] as const;
export const associationHostCauses=['busy','connection-required','reload-required','invalid-response','timeout','cancelled'] as const;
type AssociationCause='unknown'|'invalid-input'|'invalid-proof'|'unconfirmed'|`association-${typeof refusals[number]}`|
 `tab-${typeof tabCauses[number]}`|`transport-${typeof errorCodes[number]|'disconnected'|'invalid-response'}`|`host-${typeof associationHostCauses[number]}`;
export interface AssociationFailure {boundary:typeof boundaries[number];cause:AssociationCause}
const causes:readonly string[]=['unknown','invalid-input','invalid-proof','unconfirmed',...refusals.map(v=>`association-${v}`),
 ...tabCauses.map(v=>`tab-${v}`),...errorCodes.map(v=>`transport-${v}`),'transport-disconnected','transport-invalid-response',...associationHostCauses.map(v=>`host-${v}`)];
/** Unknown/forged values become a fixed record; never invoke property getters. */
export function closedAssociationFailure(value:unknown):AssociationFailure {
 try{
  if(!value||typeof value!=='object'||![Object.prototype,null].includes(Object.getPrototypeOf(value)))throw Error();
  const fields=Object.getOwnPropertyDescriptors(value);
  if(Reflect.ownKeys(fields).length!==2||!fields.boundary||!fields.cause||!('value' in fields.boundary)||!('value' in fields.cause)||
   !(boundaries as readonly unknown[]).includes(fields.boundary.value)||!causes.includes(fields.cause.value))throw Error();
  return {boundary:fields.boundary.value,cause:fields.cause.value};
 }catch{return {boundary:'unknown',cause:'unknown'};}
}
export function associationFailure(boundary:AssociationFailure['boundary'],error:unknown):AssociationFailure {
 let cause='unknown';
 try{
  const own=(key:string)=>{const field=Object.getOwnPropertyDescriptor(error,key);return field&&'value' in field?field.value:undefined;};
  if(error instanceof AssociationRefusal&&refusals.includes(own('cause')))cause=`association-${own('cause')}`;
  else if(error instanceof AccountTabError&&tabCauses.includes(own('reason')))cause=`tab-${own('reason')}`;
  else if(error instanceof FlightTransportError&&[...errorCodes,'disconnected','invalid-response'].includes(own('code')))cause=`transport-${own('code')}`;
 }catch{/* Untrusted exceptions carry no evidence. */}
 return closedAssociationFailure({boundary,cause});
}
const same=(a:AccountProof|undefined,b:AccountProof|undefined)=>a===undefined||b===undefined?a===b:a.salt===b.salt&&a.identityDigest===b.identityDigest;
export function validAssociationProof(value:unknown,input:AssociationInput):value is AssociationProof {
 return exactKeys(value,['status','proof','primary',...(input.secondary?['secondary']:[])])&&value.status==='associated'&&
  validProof(value.proof)&&validProof(value.primary)&&same(value.primary,input.primary)&&
  (!input.secondary||validProof(value.secondary)&&same(value.secondary,input.secondary));
}
export interface AssociationDriver {
 observe():Promise<ObservedIdentity>;
 document():Id|undefined;
 classify(identity:Id,primary:AccountProof,secondary?:AccountProof):Promise<ProofOutcome>;
 bind(identity:Id):Promise<AccountProof|null>;
}
/** The ordinary Delta check's passive unavailable/unknown restoration only.
 * No login-entry action, recovery or second direct identity request. */
async function associationIdentity(tab:AccountTab,source:'delta'|'united',signal:AbortSignal):Promise<ObservedIdentity> {
 const end=Date.now()+20000;
 const initial=await initialAccountIdentity(tab,source,signal);
 if(signal.aborted)throw new AssociationRefusal('cancelled');
 if(source!=='delta'||initial.state!=='unavailable')return initial;
 const document=tab.currentDocument();
 const live=()=>{
  if(signal.aborted)throw new AssociationRefusal('cancelled');
  if(!document||tab.currentDocument()!==document)throw new AssociationRefusal('document');
 };
 live();
 if(end-Date.now()<1000)return initial;
 let state=await tab.runBefore(end,'account-page','delta','inspect');live();
 while(state==='unknown'&&end-Date.now()>=1000){
  await pause(400,signal);live();
  if(Date.now()>=end)return initial;
  // Stay on the retained document: page.run validates its pin. A readiness
  // refresh could adopt another document or outlive this observation window.
  const restored=await tab.runBefore(end,'airline-identity','delta','observe') as ObservedIdentity;live();
  if(restored.state==='authenticated'||restored.state==='signed-out')return restored;
  if(Date.now()>=end)return initial;
  state=await tab.runBefore(end,'account-page','delta','inspect');live();
 }
 if(state==='identifier'||state==='password'||state==='credentials')return {state:'signed-out'};
 if(state!=='unknown')throw new AssociationRefusal('unconfirmed');
 return initial;
}
/** A separate seam for pure synthetic evidence; never returns a proof on doubt. */
export async function observeAssociation(input:AssociationInput,driver:AssociationDriver,signal:AbortSignal):Promise<AssociationProof> {
 const live=()=>{if(signal.aborted)throw new AssociationRefusal('cancelled');};
 if(!validProof(input.primary)||input.secondary&&!validProof(input.secondary))throw new AssociationRefusal('anchor');
 live();const observed=await driver.observe();live();
 if(observed.state!=='authenticated'||!validId(observed.identity))throw new AssociationRefusal(observed.state==='signed-out'?'signed-out':observed.state==='unavailable'?'unavailable':'unconfirmed');
 const identity=observed.identity,document=driver.document();
 if(!document||!validId(document))throw new AssociationRefusal('document');
 const sameDocument=()=>{live();if(driver.document()!==document)throw new AssociationRefusal('document');};
 if(await driver.classify(identity,input.primary,input.secondary)!=='match')throw new AssociationRefusal('mismatch');
 sameDocument();
 const proof=await driver.bind(identity);sameDocument();
 if(!validProof(proof))throw new AssociationRefusal('unconfirmed');
 // Recheck the same sealed handle against both the fresh proof and original
 // anchor after binding; no second identity read can substitute another handle.
 if(await driver.classify(identity,proof,input.primary)!=='match')throw new AssociationRefusal('mismatch');
 sameDocument();
 return {status:'associated',proof,primary:input.primary,...(input.secondary?{secondary:input.secondary}:{})};
}
export async function performAssociation(input:AssociationInput,port:FlightPort,signal:AbortSignal):Promise<AssociationProof> {
 const started=performance.now(),source=input.source;
 flightTrace('sign-in','association-proof','start',{source});
 try{
  const proof=await associationWorkflow(input,port,signal);
  flightTrace('sign-in','association-proof','end',{source,outcome:'completed',dur:elapsed(started)});
  return proof;
 }catch(error){
  // The same closed cause the host reports for this workflow's failure.
  const cause=associationFailure('workflow',error).cause;
  flightTrace('sign-in','association-proof','end',{source,outcome:cause==='association-cancelled'||cause==='tab-cancelled'?'cancelled':'failed',error:cause,dur:elapsed(started)});
  throw error;
 }
}
async function associationWorkflow(input:AssociationInput,port:FlightPort,signal:AbortSignal):Promise<AssociationProof> {
 const tab=await AccountTab.open(port,input.source,signal,input.source==='alaska'?undefined:'airline-identity');
 try{
  const check={action:'check' as const,source:input.source,profile:input.profile,expected:input.primary,...(input.secondary?{secondaryExpected:input.secondary}:{})};
  const alaska=input.source==='alaska'?alaskaDriver(tab,check,signal,undefined,()=>{}):undefined;
  return await observeAssociation(input,{
   observe:()=>alaska?alaska.identity():associationIdentity(tab,input.source as 'delta'|'united',signal),
   document:()=>tab.currentDocument(),classify:(identity,primary,secondary)=>tab.classify(identity,primary,secondary),bind:identity=>tab.bind(identity),
  },signal);
 }catch(error){
  if(input.source==='delta'&&error instanceof AssociationRefusal&&error.cause==='unavailable'){
   if(signal.aborted)throw new AssociationRefusal('cancelled');
   const document=tab.currentDocument();
   let cause:typeof refusals[number]|undefined;
   if(document&&validId(document))try{
    // Snapshot only the already-recorded outcome, in the same owned document.
    // This operation does not read identity again or make a provider request.
    const diagnostic=await tab.run('airline-identity','delta','diagnose');
    if(!signal.aborted&&tab.currentDocument()===document&&validIdentityDiagnostic(diagnostic)&&
     diagnostic.direct.endpoint==='dashboard'&&diagnostic.direct.identityState==='unavailable'&&diagnostic.direct.travelers==='absent'){
     switch(diagnostic.direct.transport){
      case 'http-error':cause='delta-direct-http-error';break;
      case 'network-error':cause='delta-direct-network-error';break;
      case 'parse-error':cause='delta-direct-parse-error';break;
      case 'ok':cause='delta-direct-identity-unavailable';break;
     }
    }
   }catch{/* Failed or inconsistent diagnostic evidence cannot refine the refusal. */}
   if(signal.aborted)throw new AssociationRefusal('cancelled');
   if(cause)throw new AssociationRefusal(cause);
  }
  throw error;
 }finally{await tab.close();}
}

/** Pure coordinator. Production supplies locked readers and an exclusive writer;
 * no association is published until the host has confirmed operation cleanup. */
export async function associateJointProof(read:()=>AssociationSnapshot,open:(connection:Readonly<Connection>)=>Promise<Pick<AccountHost,'wait'|'associate'|'close'>>,
 publish:(result:AssociationProof,revalidate:()=>void)=>void,signal:AbortSignal):Promise<void> {
 const observed=read();
 const initial:AssociationSnapshot={...observed,connection:Object.freeze({...observed.connection}),input:Object.freeze({...observed.input,
  primary:Object.freeze({...observed.input.primary}),...(observed.input.secondary?{secondary:Object.freeze({...observed.input.secondary})}:{})})};
 const captured=JSON.stringify(initial);
 const revalidate=()=>{if(signal.aborted)throw new FlightError('LOGIN_CANCELLED');if(JSON.stringify(read())!==captured)throw new FlightError('ACCOUNT_BINDING_INVALID');};
 revalidate();let host:Pick<AccountHost,'wait'|'associate'|'close'>|undefined,closeAttempted=false;
 try{
  host=await open(initial.connection);revalidate();await host.wait(signal);revalidate();
  if(!host.associate)throw new FlightError('EXTENSION_UPDATE_REQUIRED');
  const result=await host.associate(initial.input,signal);
  const valid=validAssociationProof(result,initial.input);
  flightTrace('read','association-result','point',{source:initial.input.source,outcome:valid?'completed':'refused',...(valid?{}:{error:'invalid-proof'}),counts:{anchors:initial.input.secondary?2:1}});
  if(!valid)throw new FlightError('ACCOUNT_BINDING_INVALID');
  closeAttempted=true;await host.close();revalidate();
  publish(result,revalidate);
  flightTrace('sign-in','association-binding','point',{source:initial.input.source,outcome:'completed'});
 }finally{if(host&&!closeAttempted)await host.close();}
}
