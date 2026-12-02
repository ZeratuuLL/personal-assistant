import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {readDeviceConnection,defaultStateRoot,type Connection} from '../../browser-extension/src/install.js';
import {readFormerConnection,formerBindingFile,formerStampLabel,type FormerConnection} from './former-identity.js';
import {readExtensionBinding,extensionBindingProvenance,type ExtensionBinding} from './extension-binding.js';
import {FlightError} from './errors.js';
import {readManagedIdentity,managedStampLabel} from './managed-identity.js';
import type {AccountProof} from '../../browser-extension/src/account-protocol.js';
import type {SourceName as AccountSource} from './sources.js';
export type AccountConnection=Connection;
export interface AccountStateRoots {chromeRoot?:string;formerRoot?:string}
export interface AccountProofs {
 binding?:ExtensionBinding;anchor?:AccountProof;expected?:AccountProof;secondaryExpected?:AccountProof;cacheProvenance?:string;
}
// Chrome is the only route. The profile's saved browser choice is not consulted.
export function readAccountConnection(_directory:string,chromeRoot=defaultStateRoot()):AccountConnection {
 return readDeviceConnection(chromeRoot);
}
export function readAccountBinding(directory:string,source:AccountSource,profile:string,connection:AccountConnection):ExtensionBinding|undefined {
 return readExtensionBinding(directory,source,profile,connection.extensionId);
}
function readIdentityAnchor(directory:string,source:AccountSource,profile:string,roots:AccountStateRoots):{binding:ExtensionBinding;connection:FormerConnection}|undefined {
 const file=path.join(directory,formerBindingFile);
 try {
  // A profile without the former binding needs nothing from the former folder.
  // A present proof requires its own validated connection, even if this route
  // already has a usable binding. Never hide malformed or orphaned trust state.
  if(!fs.lstatSync(file,{throwIfNoEntry:false}))return;
  const other=readFormerConnection(roots.formerRoot);
  const binding=readExtensionBinding(directory,source,profile,other.extensionId,formerBindingFile);
  if(!binding)throw new FlightError('ACCOUNT_BINDING_INVALID');
  return {binding,connection:other};
 }catch{throw new FlightError('ACCOUNT_BINDING_INVALID');}
}
// An anchor is an identity expectation, never evidence of a reusable session.
export function readAccountIdentityAnchor(directory:string,source:AccountSource,profile:string,roots:AccountStateRoots={}):AccountProof|undefined {
 return source==='alaska'?readManagedIdentity(directory,profile)?.binding:readIdentityAnchor(directory,source,profile,roots)?.binding;
}
function connectionProvenance(connection:AccountConnection & {origin?:string},label:string):string {
 // Return only the digest; the private bridge token must never reach cache data
 // or diagnostics. Canonical ordering makes JSON serialization order irrelevant.
 return createHash('sha256').update(JSON.stringify([
  'pa.account-connection.v1',label,connection.version,
  connection.token,connection.port,connection.publicKey,connection.extensionId,
  connection.extensionDirectory,connection.origin??null,
 ])).digest('hex');
}
const proof=(binding:ExtensionBinding):AccountProof=>({salt:binding.salt,identityDigest:binding.identityDigest});
// Caller holds the profile lock and compares provenance before/after retrieval.
// Only the browser can determine whether independently salted proofs agree: it
// verifies the observed account against each proof before releasing any result.
export function readAccountProofs(directory:string,source:AccountSource,profile:string,connection:AccountConnection,roots:AccountStateRoots={}):AccountProofs {
 const binding=readAccountBinding(directory,source,profile,connection);
 const browser='chrome';
 if(source==='alaska'){
  // Alaska's established identity is the binding its managed browser left. It is
  // an expected identity on the Chrome route and part of the saved-results stamp.
  const managed=readManagedIdentity(directory,profile),primary=binding?proof(binding):managed?.proof;
  if(!primary)return {};
  const cacheProvenance=createHash('sha256').update(JSON.stringify([
   'pa.account-route-cache-provenance.v1',source,profile,browser,connectionProvenance(connection,browser),
   binding?[browser,extensionBindingProvenance(binding)]:null,
   managed?[managedStampLabel,managed.provenance]:null,
  ])).digest('hex');
  return {binding,anchor:managed?.binding,expected:primary,...(binding&&managed?{secondaryExpected:managed.proof}:{}),cacheProvenance};
 }
 const trustedAnchor=readIdentityAnchor(directory,source,profile,roots);
 const anchor=trustedAnchor?.binding,primary=binding??anchor;
 if(!primary)return {};
 const cacheProvenance=createHash('sha256').update(JSON.stringify([
  'pa.account-route-cache-provenance.v1',source,profile,browser,connectionProvenance(connection,browser),
  binding?[browser,extensionBindingProvenance(binding)]:null,
  trustedAnchor?[formerStampLabel,connectionProvenance(trustedAnchor.connection,formerStampLabel),extensionBindingProvenance(trustedAnchor.binding)]:null,
 ])).digest('hex');
 return {binding,anchor,expected:proof(primary),...(binding&&anchor?{secondaryExpected:proof(anchor)}:{}),cacheProvenance};
}
