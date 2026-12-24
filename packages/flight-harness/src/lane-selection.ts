/** The one lane-selection rule for a joint installation's credential recovery and association.
 * Search (route-search.ts) and association (joint-association.ts) each choose their path here, once
 * per operation:
 * - flight-lanes.json names the source's lane: that lane, pinned to that source and port; it fails
 *   closed if the lane's port changes or the lane disappears during the run (browser-transport.ts
 *   `pinnedFlightLane`);
 * - no flight-lanes.json, one without the source's lane, or one that cannot be read: refused with
 *   LaneUnavailableError, never the base port.
 * Outside a joint installation nothing is recovered: every airline command that can recover runs on one. */
import {readFlightLanes,type Connection} from '../../browser-extension/src/install.js';
import {installationRoot,readInstallationConnection,type InstallationTarget} from '../../browser-extension/src/installation-target.js';
import {LaneUnavailableError,type FlightLane} from '../../credential-worker/src/extension-host.js';
import type {RecoveryRoute} from '../../credential-worker/src/recovery-route.js';
import {recoverLaneRouted} from './lane-recovery.js';
import {flightInstallation} from './installation.js';
import {flightTrace} from './flight-trace.js';
import type {AccountSource,RecoveryOutcome} from './provider-routes.js';

/** `readFlightLanes` accepts only a file naming every flight source's lane, so a file without this
 * source's lane is one it cannot read. */
export function jointLane(source:AccountSource,target:InstallationTarget,connection:Pick<Connection,'port'|'extensionDirectory'>=readInstallationConnection(target)):FlightLane {
 let lanes:ReturnType<typeof readFlightLanes>;
 try{lanes=readFlightLanes(installationRoot('joint'),connection);}catch{throw new LaneUnavailableError();}
 if(!lanes)throw new LaneUnavailableError();
 return {source,port:lanes.lanes[source]};
}

type RecoveryContext=Parameters<typeof recoverLaneRouted>[3];
export type InstallationRecovery=(source:AccountSource,profile:string,route:RecoveryRoute,context:RecoveryContext)=>Promise<RecoveryOutcome>;
/** Search's recover step, chosen when the operation starts. A refusal is raised when recovery runs,
 * so it reaches the caller's `recoveryRefusals` with its own code. */
export function installationRecovery(source:AccountSource):InstallationRecovery {
 const target=flightInstallation();
 if(target?.kind!=='joint')return s=>unavailable(s);
 let lane:FlightLane|undefined,refusal:unknown;
 try{lane=jointLane(source,target);}catch(error){refusal=error;}
 return (s,profile,route,context)=>lane?recoverLaneRouted(s,profile,route,context,{lane}):Promise.reject(refusal);
}
/** No joint installation: no recovery path, nothing invoked and no password used. */
function unavailable(source:AccountSource):Promise<RecoveryOutcome> {
 flightTrace('sign-in','recovery','point',{source,outcome:'refused',cause:'no-joint-installation'});
 return Promise.resolve({kind:'failure',reason:'recovery-unavailable',evidence:'unverified',passwordSubmission:false,cleanup:'confirmed',human:'none',eligibility:'terminal'});
}
