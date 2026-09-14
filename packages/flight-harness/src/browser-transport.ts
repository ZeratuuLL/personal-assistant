import type {AccountHostOptions} from '../../credential-worker/src/extension-host.js';
import type {FirefoxRuntimeMode} from '../../browser-extension/src/firefox-mode.js';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {readDeviceConnection,defaultStateRoot,type Connection} from '../../browser-extension/src/install.js';
import {readProfileBrowser,readFirefoxConnection,defaultFirefoxRoot,ensureFirefox,invalidateFirefoxRuntime} from '../../browser-extension/src/firefox-runtime.js';
import {readExtensionBinding,extensionBindingProvenance,type ExtensionBinding} from './extension-binding.js';
import {FlightError} from './errors.js';
import type {AccountProof,AccountSource} from '../../browser-extension/src/account-protocol.js';
export type AccountBrowser='chrome'|'firefox';
export type AccountConnection=Connection & {origin?:string};
export interface AccountStateRoots {chromeRoot?:string;firefoxRoot?:string}
export interface AccountProofs {
 binding?:ExtensionBinding;anchor?:ExtensionBinding;expected?:AccountProof;secondaryExpected?:AccountProof;cacheProvenance?:string;
}
export function accountBrowser(connection:AccountConnection):AccountBrowser {return connection.origin?'firefox':'chrome';}
// Explicit routes never consult or update the profile's legacy browser selector.
export function readAccountConnection(directory:string,chromeRoot=defaultStateRoot(),browser?:AccountBrowser,firefoxRoot=defaultFirefoxRoot()):AccountConnection {
 if(browser!==undefined&&browser!=='chrome'&&browser!=='firefox')throw new FlightError('INVALID_INPUT');
 return (browser??readProfileBrowser(directory))==='firefox'?readFirefoxConnection(firefoxRoot):readDeviceConnection(chromeRoot);
}
// Pass preparation to the host: a busy device port must fail before any restart.
export function accountHostOptions(connection:AccountConnection,mode:FirefoxRuntimeMode='headed',signal?:AbortSignal):AccountHostOptions {
 return accountBrowser(connection)==='firefox'?{firefoxMode:mode,onUncleanDisconnect:()=>invalidateFirefoxRuntime(),prepare:async()=>{await ensureFirefox(undefined,mode,signal);}}:{};
}
export function readAccountBinding(directory:string,source:AccountSource,profile:string,connection:AccountConnection):ExtensionBinding|undefined {
 return readExtensionBinding(directory,source,profile,connection.extensionId,accountBrowser(connection));
}
function readIdentityAnchor(directory:string,source:AccountSource,profile:string,connection:AccountConnection,roots:AccountStateRoots):{binding:ExtensionBinding;connection:AccountConnection}|undefined {
 const browser=accountBrowser(connection)==='chrome'?'firefox':'chrome';
 const file=path.join(directory,browser==='firefox'?'.firefox-account-binding.json':'.extension-account-binding.json');
 try {
  // An uninstalled other browser is irrelevant only when it has no alias proof.
  // A present proof requires its own validated connection, even if this route
  // already has a usable binding. Never hide malformed or orphaned trust state.
  if(!fs.lstatSync(file,{throwIfNoEntry:false}))return;
  const other=readAccountConnection(directory,roots.chromeRoot,browser,roots.firefoxRoot);
  const binding=readAccountBinding(directory,source,profile,other);
  if(!binding)throw new FlightError('ACCOUNT_BINDING_INVALID');
  return {binding,connection:other};
 }catch{throw new FlightError('ACCOUNT_BINDING_INVALID');}
}
// An anchor is an identity expectation, never evidence of a reusable session.
export function readAccountIdentityAnchor(directory:string,source:AccountSource,profile:string,connection:AccountConnection,roots:AccountStateRoots={}):ExtensionBinding|undefined {
 return readIdentityAnchor(directory,source,profile,connection,roots)?.binding;
}
function connectionProvenance(connection:AccountConnection):string {
 // Return only the digest; the private bridge token must never reach cache data
 // or diagnostics. Canonical ordering makes JSON serialization order irrelevant.
 return createHash('sha256').update(JSON.stringify([
  'pa.account-connection.v1',accountBrowser(connection),connection.version,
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
 const trustedAnchor=readIdentityAnchor(directory,source,profile,connection,roots);
 const anchor=trustedAnchor?.binding,primary=binding??anchor;
 if(!primary)return {};
 const browser=accountBrowser(connection);
 const cacheProvenance=createHash('sha256').update(JSON.stringify([
  'pa.account-route-cache-provenance.v1',source,profile,browser,connectionProvenance(connection),
  binding?[browser,extensionBindingProvenance(binding)]:null,
  trustedAnchor?[accountBrowser(trustedAnchor.connection),connectionProvenance(trustedAnchor.connection),extensionBindingProvenance(trustedAnchor.binding)]:null,
 ])).digest('hex');
 return {binding,anchor,expected:proof(primary),...(binding&&anchor?{secondaryExpected:proof(anchor)}:{}),cacheProvenance};
}
