/** The operator action, and the one registered use: a search whose joint binding is
 * absent associates it once, credential-free, against the same profile's own proof. */
import {assertInstallationTarget,readInstallationConnection,type InstallationTarget} from '../../browser-extension/src/installation-target.js';
import {BridgeError} from '../../browser-extension/src/errors.js';
import {completedJointDeviceStamp} from '../../browser-extension/src/device/joint.js';
import {accountFailures,validAccountCheck} from '../../flight-transport/src/account-protocol.js';
import {createLaneDispatchHost,AccountHostError,LaneUnavailableError,type AccountHost,type AccountHostOptions,type FlightLane} from '../../credential-worker/src/extension-host.js';
import {pinnedFlightLane,readFlightLane} from './browser-transport.js';
import {jointLane} from './lane-selection.js';
import type {Connection} from '../../browser-extension/src/install.js';
import {associateJointProof,associationHostCauses,closedAssociationFailure,type AssociationFailure,type AssociationInput,type AssociationSnapshot} from './extension-runtime/associate-account.js';
import {diagnosticAssociationFailure} from './diagnostics.js';
import {mapExtensionTransport} from './route-errors.js';
import {readExtensionBinding,establishExtensionBinding} from './extension-binding.js';
import {readManagedIdentity} from './managed-identity.js';
import {profiles} from './profile.js';
import {FlightError} from './errors.js';
import {flightTrace} from './flight-trace.js';
import type {AccountSource} from './provider-routes.js';
import type {SignInCause} from './pricing.js';
/** The older extension's connection, read only to find this profile's saved proof. A Mac without
 * it (no older extension ever set up, or its state already gone) has no such proof: undefined, so
 * Alaska's managed identity alone can still prove the association. Any other read failure, such
 * as a malformed connection, still refuses. */
export function incumbentConnection(read:(target:InstallationTarget)=>Connection=readInstallationConnection):Connection|undefined {
 try{return read({kind:'legacy'});}
 catch(error){if(error instanceof BridgeError&&error.code==='BRIDGE_SETUP_REQUIRED')return undefined;throw error;}
}
const proof=(value:{salt:string;identityDigest:string})=>({salt:value.salt,identityDigest:value.identityDigest});
/** Called after association/host cleanup settles. A search reports the account
 * outcomes it already knows (wrong account, unfinished sign-in) by their own codes. */
export function mapJointAssociationError(error:unknown,search=false):never {
 const closed=closedJointAssociation(error);
 if(search&&!(error instanceof FlightError)){
  if(closed.cause==='association-mismatch'||closed.cause==='association-manual-identity-mismatch')throw new FlightError('IDENTITY_MISMATCH');
  if(closed.cause==='association-manual-flow-timeout')throw new FlightError('LOGIN_TIMEOUT');
  if(closed.cause==='association-manual-cancelled'||closed.cause==='association-manual-closed-by-person')throw new FlightError('LOGIN_CANCELLED');
 }
 mapExtensionTransport(error);
}
/** A search association that ended on the person's side (signed-out spec): the search then goes on
 * signed out with this cause. Undefined: it stays an error (the caller's cancellation, a block page,
 * the network, the browser connection, the installation). */
export function associationSignInCause(closed:AssociationFailure):SignInCause|undefined {
 switch(closed.cause){
  case 'association-manual-closed-by-person':return 'tab_closed';
  case 'association-manual-flow-timeout':return 'timed_out';
  case 'association-mismatch':case 'association-manual-identity-mismatch':case 'association-manual-binding-conflict':return 'other_account';
  case 'association-manual-credential-rejected':return 'not_accepted';
  case 'association-manual-signed-out':case 'association-manual-login-required':case 'association-manual-verification-required':
  case 'association-manual-sign-in-required':case 'association-manual-account-unbound':return 'unknown';
  default:return undefined;
 }
}
function closedJointAssociation(error:unknown):AssociationFailure {
 let detail:unknown={boundary:'unknown',cause:'unknown'};
 try{
  if(error instanceof AccountHostError){
   const record=Object.getOwnPropertyDescriptor(error,'associationFailure');
   const reason=Object.getOwnPropertyDescriptor(error,'reason');
   detail=record&&(!('value' in record)||record.value!==undefined)?('value' in record?record.value:undefined):
    {boundary:'connection',cause:reason&&'value' in reason&&associationHostCauses.includes(reason.value)?`host-${reason.value}`:'unknown'};
  }
 }catch{detail={boundary:'unknown',cause:'unknown'};}
 diagnosticAssociationFailure(detail);
 // Where the association stopped, as the host's closed boundary and cause.
 const closed=closedAssociationFailure(detail);
 flightTrace('sign-in','association','end',{outcome:closed.cause.endsWith('cancelled')?'cancelled':closed.cause.endsWith('timeout')?'timeout':'failed',error:closed.boundary,cause:closed.cause});
 return closed;
}
type EligibilityReaders={completed:typeof completedJointDeviceStamp;connection:typeof readInstallationConnection;binding:typeof readExtensionBinding;managed:typeof readManagedIdentity};
const eligibilityReaders:EligibilityReaders={completed:completedJointDeviceStamp,connection:readInstallationConnection,binding:readExtensionBinding,managed:readManagedIdentity};
/** Only an absent joint binding of a completed installation, with this same
 * source/profile's own saved proof: its legacy binding, or for Alaska alone its
 * managed identity. A malformed or present binding is never eligible. */
export function jointAssociationEligible(target:InstallationTarget,directory:string,source:AccountSource,profile:string,read:EligibilityReaders=eligibilityReaders):boolean {
 try{
  assertInstallationTarget(target);if(target.kind!=='joint')return false;
  const completion=read.completed(target);if(typeof completion!=='string'||!/^[a-f0-9]{64}$/.test(completion))return false;
  const connection=read.connection(target);if(connection.extensionId!==target.extensionId)return false;
  if(read.binding(directory,source,profile,connection.extensionId,target)!==undefined)return false;
  const incumbent=incumbentConnection(read.connection);
  if(incumbent&&read.binding(directory,source,profile,incumbent.extensionId,{kind:'legacy'}))return true;
  return source==='alaska'&&!!read.managed(directory,profile);
 }catch{return false;}
}
/** A joint search's admission. When admission refuses only because the joint
 * binding is absent and the profile is eligible, the association runs once (a
 * person may be asked to sign in); its failure, including a different account,
 * ends the call without writing anything, and admission is then read once more.
 * With `signedOut` (signed-out spec), a profile that is not set up here, or an association that ends
 * on the person's side, goes on as a signed-out search with its cause instead. */
export async function admitSearchWithAssociation<T,S=never>(admit:()=>T,eligible:()=>boolean,associate:()=>Promise<void>,source:AccountSource,signedOut?:(cause:SignInCause)=>S):Promise<T|S> {
 try{return admit();}
 catch(error){
  if(!(error instanceof FlightError)||error.code!=='ACCOUNT_BINDING_INVALID')throw error;
  if(!eligible()){if(signedOut)return signedOut('not_set_up');throw error;}
 }
 flightTrace('sign-in','search-association','start',{source});
 try{await associate();}
 catch(error){
  flightTrace('sign-in','search-association','end',{source,outcome:'failed'});
  if(!signedOut||error instanceof FlightError)mapJointAssociationError(error,true);
  const cause=associationSignInCause(closedJointAssociation(error));
  if(!cause)mapExtensionTransport(error);
  return signedOut(cause);
 }
 flightTrace('sign-in','search-association','end',{source,outcome:'completed'});
 return admit();
}
function snapshot(target:InstallationTarget,directory:string,source:AccountSource,profile:string):AssociationSnapshot {
 const completion=completedJointDeviceStamp(target);
 const connection=readInstallationConnection(target);
 if(readExtensionBinding(directory,source,profile,connection.extensionId,target))throw new FlightError('ACCOUNT_BINDING_INVALID');
 const incumbent=incumbentConnection();
 const binding=incumbent?readExtensionBinding(directory,source,profile,incumbent.extensionId,{kind:'legacy'}):undefined;
 const managed=source==='alaska'?readManagedIdentity(directory,profile):undefined;
 const primary=binding?proof(binding):managed?.proof;
 if(!primary)throw new FlightError('ACCOUNT_BINDING_INVALID');
 const input:AssociationInput={source,profile,primary,...(binding&&managed?{secondary:managed.proof}:{})};
 return {connection:Object.freeze({...connection}),input,continuity:JSON.stringify([target,completion,connection,incumbent,binding??null,managed??null])};
}

/** The association's host, on the lane the shared lane-selection rule chose (lane-selection.ts): the
 * manual sign-in and the proof run there, and nothing falls back to the base port. The joint target is
 * the locked snapshot's, passed explicitly: a search's association runs before the operation's
 * installation scope exists. */
async function associationHost(connection:Readonly<Connection>,target:InstallationTarget,selected:FlightLane,options:AccountHostOptions):Promise<AccountHost> {
 // Pinned to the selected source and port: a changed port is refused, never followed.
 const lane=pinnedFlightLane(selected,source=>readFlightLane(source,connection,undefined,target));
 return createLaneDispatchHost(connection,lane,options,()=>Promise.reject(new LaneUnavailableError()));
}
export async function associateJointAccount(source:AccountSource,profile:string,target:InstallationTarget,signal:AbortSignal,interactive=false,onVerificationReady?:()=>void):Promise<void> {
 assertInstallationTarget(target);if(target.kind!=='joint')throw new FlightError('INVALID_INPUT');
 const fixed=Object.freeze({...target});
 await profiles.withLock(source,profile,async (directory,assertHeld)=>{
  if(!assertHeld)throw new FlightError('ACCOUNT_BINDING_INVALID');
  const read=()=>{assertHeld();return snapshot(fixed,directory,source,profile);};
  const initial=interactive?read():undefined,captured=initial?JSON.stringify(initial):undefined;
  let invalidated=false,lane:FlightLane|undefined;
  const revalidate=()=>{
   if(signal.aborted)throw new FlightError('LOGIN_CANCELLED');
   if(invalidated)throw new FlightError('ACCOUNT_BINDING_INVALID');
   try{if(captured!==undefined&&JSON.stringify(read())!==captured)throw new FlightError('ACCOUNT_BINDING_INVALID');}
   catch(error){invalidated=true;throw error;}
  };
  await associateJointProof(()=>{if(interactive)revalidate();return read();},async connection=>{
   // The lane is chosen once, for the association's first host.
   lane??=jointLane(source,fixed,connection);
   if(!interactive)return associationHost(connection,fixed,lane,{routed:true});
   revalidate();
   const host=await associationHost(connection,fixed,lane,{routed:true,guard:revalidate});
   try{
    revalidate();await host.wait(signal);revalidate();
    const result=await host.run({action:'manual',source,profile,expected:initial!.input.primary},signal,undefined,onVerificationReady??(()=>{}));
    revalidate();
    // A refused proof is traced once, with its boundary and cause, where the association ends.
    if(!validAccountCheck(result))throw new AccountHostError('invalid-response',{boundary:'proof-validation',cause:'invalid-proof'});
    if(result.status!=='authenticated'){
     const cause:AssociationFailure['cause']=accountFailures.includes(result.status)?`association-manual-${result.status}`:'association-manual-refused';
     throw new AccountHostError('invalid-response',{boundary:'workflow',cause});
    }
    // Routed run returns only after confirmed operation cleanup. The existing
    // coordinator now observes a fresh identity and compares every captured
    // anchor, including Alaska's secondary; manual success never binds.
    return host;
   }catch(error){await host.close();throw error;}
  },(result,revalidate)=>{
   establishExtensionBinding(directory,source,profile,fixed.extensionId,result.proof,
    {passwordAttempted:false,identityAnchor:result.primary,verification:{primary:result.primary,...(result.secondary?{secondary:result.secondary}:{}),outcome:'match'},revalidate},undefined,fixed);
  },signal);
 });
}
