import {createHash} from 'node:crypto';
import {readDeviceConnection,defaultStateRoot,type Connection} from '../../browser-extension/src/install.js';
import {readExtensionBinding,extensionBindingProvenance,type ExtensionBinding} from './extension-binding.js';
import {readManagedIdentity,managedStampLabel} from './managed-identity.js';
import type {AccountProof} from '../../browser-extension/src/account-protocol.js';
import type {SourceName as AccountSource} from './sources.js';
export type AccountConnection=Connection;
export interface AccountProofs {
 binding?:ExtensionBinding;anchor?:AccountProof;expected?:AccountProof;secondaryExpected?:AccountProof;cacheProvenance?:string;
}
// Chrome is the only route.
export function readAccountConnection(_directory:string,chromeRoot=defaultStateRoot()):AccountConnection {
 return readDeviceConnection(chromeRoot);
}
export function readAccountBinding(directory:string,source:AccountSource,profile:string,connection:AccountConnection):ExtensionBinding|undefined {
 return readExtensionBinding(directory,source,profile,connection.extensionId);
}
function connectionProvenance(connection:AccountConnection,label:string):string {
 // Return only the digest; the private bridge token must never reach cache data
 // or diagnostics. Canonical ordering makes JSON serialization order irrelevant.
 // The final slot is always null, which keeps existing saved-results stamps valid.
 return createHash('sha256').update(JSON.stringify([
  'pa.account-connection.v1',label,connection.version,
  connection.token,connection.port,connection.publicKey,connection.extensionId,
  connection.extensionDirectory,null,
 ])).digest('hex');
}
const proof=(binding:ExtensionBinding):AccountProof=>({salt:binding.salt,identityDigest:binding.identityDigest});
// Caller holds the profile lock and compares provenance before/after retrieval.
// Only the browser can determine whether independently salted proofs agree: it
// verifies the observed account against each proof before releasing any result.
export function readAccountProofs(directory:string,source:AccountSource,profile:string,connection:AccountConnection):AccountProofs {
 const binding=readAccountBinding(directory,source,profile,connection);
 const browser='chrome';
 // Alaska's established identity is also the binding its managed browser left. It
 // is an expected identity on the Chrome route and part of the saved-results stamp.
 const managed=source==='alaska'?readManagedIdentity(directory,profile):undefined;
 const primary=binding?proof(binding):managed?.proof;
 if(!primary)return {};
 const cacheProvenance=createHash('sha256').update(JSON.stringify([
  'pa.account-route-cache-provenance.v1',source,profile,browser,connectionProvenance(connection,browser),
  binding?[browser,extensionBindingProvenance(binding)]:null,
  managed?[managedStampLabel,managed.provenance]:null,
 ])).digest('hex');
 return {binding,anchor:managed?.binding,expected:primary,...(binding&&managed?{secondaryExpected:managed.proof}:{}),cacheProvenance};
}
