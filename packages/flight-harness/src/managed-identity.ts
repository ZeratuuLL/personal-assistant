// Read-only use of the account binding an Alaska profile established while it
// signed in through its own managed browser. Alaska now runs in the everyday
// Chrome; that binding remains the profile's established identity and is sent to
// the extension as an expected identity, exactly as it was checked before.
// Nothing here writes the binding, and the managed session folder it names is
// only checked for presence, as the binding's reader has always required.
import {readAccountBinding,bindingProvenance,type AccountBinding} from './account-binding.js';
import type {AccountProof} from '../../browser-extension/src/account-protocol.js';

export const managedStampLabel='managed';
export interface ManagedIdentity {binding:AccountBinding;proof:AccountProof;provenance:string}
// Absent: undefined. Malformed, or its session folder missing: the reader's
// ACCOUNT_BINDING_INVALID, never skipped.
export function readManagedIdentity(directory:string,profile:string):ManagedIdentity|undefined {
 const binding=readAccountBinding(directory,'alaska',profile);
 return binding?{binding,proof:{salt:binding.salt,identityDigest:binding.identityDigest},provenance:bindingProvenance(binding)}:undefined;
}
