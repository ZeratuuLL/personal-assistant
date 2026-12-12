import {credentialsEnrolled,enrollCredentials} from './credential-accessor.js';
import {profiles} from './profile.js';
import {adapterFor,type SourceAdapter} from './providers/registry.js';
import {FlightError} from './errors.js';
import type {RecoveryEvent} from '../../credential-worker/src/outcome.js';
import type {AccountSource} from './provider-routes.js';

export interface SetupResult {credentials:'stored';session:'authenticated';account:'verified';method:'password-login'|'credential-recovery'|'manual-login'|'session-reused'}
// Dependencies are test seams only. The CLI accepts no credential or helper path.
export function createAuthSetup(store=profiles,enrolled=credentialsEnrolled,enroll=enrollCredentials,resolve:(source:AccountSource)=>SourceAdapter=adapterFor) {
  return async(source:AccountSource,profile:string,onEnrollmentReady?:()=>void,onVerificationReady?:()=>void):Promise<SetupResult>=>{
    const adapter=resolve(source);
    store.create(source,profile);
    const directory=store.require(source,profile);
    // Validate local transport/binding prerequisites before offering enrollment.
    // Undefined is a valid first-time, unbound profile; thrown errors are not.
    adapter.cacheProvenance(directory,profile);
    if(!await enrolled(source,profile)){onEnrollmentReady?.();await enroll(source,profile);}
    const evidence=new Set<RecoveryEvent>();let handedOff=false;
    const ready=()=>{
      handedOff=true;
      if(onVerificationReady)onVerificationReady();
      else console.log(`Complete login or verification for profile '${profile}' with ${source} in the browser page. This request will resume automatically; close the tab to cancel.`);
    };
    await adapter.login(profile,{interactive:false,allowEnrollment:false,
      onRecoveryEvidence:events=>{for(const event of events)evidence.add(event);},
      onVerificationReady:ready,onManualLoginReady:ready});
    // Login performs the live account check. Provenance validates its saved proof;
    // a legitimate same-account renewal may change the full provenance hash.
    if(!adapter.cacheProvenance(directory,profile))throw new FlightError('ACCOUNT_VERIFICATION_REQUIRED');
    const method=handedOff||evidence.has('manual-login-completed')?'manual-login':evidence.has('password-submitted')?'password-login':evidence.has('password-form-action')?'credential-recovery':'session-reused';
    return {credentials:'stored',session:'authenticated',account:'verified',method};
  };
}
export const setupAuthentication=createAuthSetup();
