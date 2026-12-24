import {createHash} from 'node:crypto';
import {readDeviceConnection,defaultStateRoot,readFlightLanes,type Connection} from '../../browser-extension/src/install.js';
import {flightLaneSources,type FlightLaneSource} from '../../flight-transport/src/lane-sources.js';
import type {FlightLane} from '../../credential-worker/src/extension-host.js';
import {readExtensionBinding,extensionBindingProvenance,type ExtensionBinding} from './extension-binding.js';
import {readManagedIdentity,managedStampLabel} from './managed-identity.js';
import type {AccountProof} from '../../flight-transport/src/account-protocol.js';
import type {SourceName as AccountSource} from './sources.js';
import {flightInstallation,assertFlightTarget,scopedFlightConnection,assertScopedFlightBinding,flightOperationGuard} from './installation.js';
import {installationRoot, readInstallationConnection, type InstallationTarget} from '../../browser-extension/src/installation-target.js';
import {FlightError} from './errors.js';
export type AccountConnection=Connection;
export interface AccountProofs {
 binding?:ExtensionBinding;anchor?:AccountProof;expected?:AccountProof;secondaryExpected?:AccountProof;cacheProvenance?:string;
}
// Chrome is the only route.
export function readAccountConnection(_directory:string,chromeRoot?:string,target=flightInstallation()):AccountConnection {
 assertFlightTarget(target);
 flightOperationGuard()?.();
 if(target?.kind==='joint'){
  if(chromeRoot!==undefined)throw new FlightError('INVALID_INPUT');
  return scopedFlightConnection(target);
 }
 return readDeviceConnection(chromeRoot??defaultStateRoot());
}
/** The lane of `source` when the installation has flight lanes; undefined selects the
 * base-port (legacy) path. Selected from local installation state, never from a peer. */
export function readFlightLane(source:AccountSource,connection:AccountConnection,chromeRoot?:string,target=flightInstallation()):FlightLane|undefined {
 assertFlightTarget(target);
 flightOperationGuard(connection)?.();
 const root=target?.kind==='joint'?installationRoot('joint'):chromeRoot??defaultStateRoot();
 const lanes=readFlightLanes(root,connection);
 if(!lanes)return undefined;
 if(!(flightLaneSources as readonly string[]).includes(source))throw new FlightError('INVALID_INPUT');
 return {source:source as FlightLaneSource,port:lanes.lanes[source as FlightLaneSource]};
}
/** A lane resolver pinned to the lane an operation selected (lane-selection.ts): only the selected
 * source, and only while the installation still names the selected port. */
export function pinnedFlightLane(selected:FlightLane,read:(source:FlightLaneSource)=>FlightLane|undefined):(source:FlightLaneSource)=>FlightLane|undefined {
 return source=>{
  if(source!==selected.source)return undefined;
  const lane=read(source);
  return lane&&lane.port===selected.port?lane:undefined;
 };
}
export function readAccountBinding(directory:string,source:AccountSource,profile:string,connection:AccountConnection,target=flightInstallation()):ExtensionBinding|undefined {
 assertFlightTarget(target);
 flightOperationGuard(connection)?.();
 if(target?.kind==='joint'&&readInstallationConnection(target).extensionId!==connection.extensionId)throw new FlightError('ACCOUNT_BINDING_INVALID');
 const binding=readExtensionBinding(directory,source,profile,connection.extensionId,target);
 assertScopedFlightBinding(binding);
 return binding;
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
export function readAccountProofs(directory:string,source:AccountSource,profile:string,connection:AccountConnection,target:InstallationTarget|undefined=flightInstallation()):AccountProofs {
 const binding=readAccountBinding(directory,source,profile,connection,target);
 if(target?.kind==='joint'&&!binding)throw new FlightError('ACCOUNT_BINDING_INVALID');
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
 return {binding,anchor:target?.kind==='joint'?undefined:managed?.binding,expected:primary,...(binding&&managed?{secondaryExpected:managed.proof}:{}),cacheProvenance};
}
