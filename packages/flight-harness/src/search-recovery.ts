import {accountRecoveryAllowed} from './recoverability.js';
import {setTimeout as pause} from 'node:timers/promises';
import {diagnosticStep} from './diagnostics.js';
import {FlightError} from './errors.js';
import type {SourceAdapter} from './providers/registry.js';
import type {FlightSearch} from './types.js';

// Called only for live searches. Browser cleanup releases the profile lock before
// login starts; the native Keychain Accessor must acquire that same lock itself.
export async function searchWithRecovery<T>(query:FlightSearch, adapter:Pick<SourceAdapter,'login'>&{search(query:FlightSearch):Promise<T>},
  invalidateCache:()=>void):Promise<T> {
  let recovered = false;
  let networkRetries = 1;
  for (;;) {
    try { return await adapter.search(query); }
    catch (error) {
      if (accountRecoveryAllowed(query.provider,error)) {
        if (recovered) {
          diagnosticStep('search-recovery-exhausted');
          throw new FlightError('RECOVERY_FAILED');
        }
        recovered = true;
        diagnosticStep('search-auth-recovery');
        invalidateCache();
        // Login owns credential recovery and any final human handoff. Its errors
        // leave directly, never entering the fetch retry loop.
        await adapter.login(query.profile, {interactive:false, allowEnrollment:false});
        diagnosticStep('search-resumed');
        console.log(`Sign-in verified for profile '${query.profile}' with ${query.provider}. Continuing flight search.`);
        continue;
      }
      if (error instanceof FlightError && error.code === 'NETWORK_ERROR' && networkRetries > 0) {
        networkRetries--;
        diagnosticStep('search-network-retry');
        await pause(500);
        continue;
      }
      throw error;
    }
  }
}
