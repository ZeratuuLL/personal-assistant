/** Credential recovery on a joint installation: the coordinator's recover step for search
 * (route-search.ts) when the shared lane-selection rule (lane-selection.ts) picks the source's lane.
 * It is the only credential recovery path.
 *
 * The joint extension serves flight lanes only, so recovery runs here, in the harness, on the
 * source's own lane: the worker's routed recovery (`recoverRoutedExtensionAccount`, with its
 * installation and binding continuity) over a host pinned to that lane (`createPinnedLaneHost`).
 * Credentials enter through K's prepared channel, one accessor invocation
 * (`recover SOURCE PROFILE --credential prepared` with the joint selector) per entry.
 *
 * Locks. No harness profile lock is held here: the prepared channel's accessor takes the target
 * profile lock for each entry, and it must not already be held (one lock file per source and
 * profile, profile-lock.ts and the accessor's Lock.swift). Same-source exclusion is the lane port
 * lease, which this recovery holds from its first page read to cleanup; another source has its own
 * lane and never waits on this one.
 *
 * The one window: the session search releases the lane before recovery binds it again, so another
 * operation of the same source can run in between (for example another recovery that signs in).
 * That is safe because recovery starts with the shared flow's session check, before any entry: a
 * session that is now valid ends the recovery authenticated, with nothing entered.
 *
 * The lane is pinned and fails closed: a source without its lane, a lane that disappears
 * mid-recovery, or a request the lane cannot serve refuses with `LaneUnavailableError`. Nothing
 * reaches the base-port host, so the worker's placeholder credential (the lane never sends a
 * credential field; laneAccount drops it) cannot be submitted anywhere.
 *
 * Typed refusals (K's pairing-required and pairing-ambiguous, update-required, lane-unavailable)
 * are thrown as themselves for the caller's `recoveryRefusals`; the worker's recovery would
 * otherwise report them as an unknown error. A cancellation takes precedence over them. */
import {recoverRoutedExtensionAccount} from '../../credential-worker/src/routed-extension-recovery.js';
import {createPinnedLaneHost,LaneUnavailableError,type AccountHost,type AccountHostOptions,type FlightLane} from '../../credential-worker/src/extension-host.js';
import {pinnedFlightLane,readFlightLane} from './browser-transport.js';
import type {RecoveryRoute} from '../../credential-worker/src/recovery-route.js';
import type {RecoveryEvent} from '../../credential-worker/src/outcome.js';
import type {Connection} from '../../browser-extension/src/install.js';
import type {FlightLaneSource} from '../../flight-transport/src/lane-sources.js';
import {contractCause,type AccountSource,type RecoveryOutcome as RoutedOutcome} from './provider-routes.js';
import {preDispatchRefusal} from './account/credential-entry.js';
import {flightInstallation} from './installation.js';
import {profiles} from './profile.js';
import {FlightError} from './errors.js';
import {flightTrace,closedLabel,elapsed} from './flight-trace.js';

/** Only a typed refusal is kept; every other error keeps the worker's own classification. */
const refusalOf=(error:unknown)=>error instanceof LaneUnavailableError||preDispatchRefusal(error)?error:undefined;

export async function recoverLaneRouted(source:AccountSource,profile:string,route:RecoveryRoute,
 context:{signal:AbortSignal;onVerificationReady?:()=>void;onRecoveryEvidence?:(events:RecoveryEvent[])=>void;allowEnrollment?:boolean},
 /** `lane`: the source and port the operation selected (lane-selection.ts); a lane whose port has
  * changed since is refused. */
 dependencies:{store?:Pick<typeof profiles,'require'>;lane?:FlightLane}={}):Promise<RoutedOutcome> {
 const target=flightInstallation();
 if(target?.kind!=='joint')throw new FlightError('INVALID_INPUT');
 const directory=(dependencies.store??profiles).require(source,profile);
 const started=performance.now();
 // The policy in force, closed: 'human-only' recovers with no credential channel.
 flightTrace('sign-in','lane-recovery','start',{source,cause:route.humanPolicy});
 let refusal:unknown,prompted=false,result:RoutedOutcome|undefined;
 const events:RecoveryEvent[]=['worker-started'];
 const emit=(event:RecoveryEvent)=>{if(!events.includes(event)&&events.length<24)events.push(event);};
 const relay=context.onVerificationReady??(()=>console.log(`Complete login or verification for profile '${profile}' with ${source} in the browser page. This request will resume automatically; close the tab to cancel.`));
 const record=(error:unknown)=>{refusal??=refusalOf(error);return error;};
 const host=async(connection:Pick<Connection,'port'|'token'|'extensionId'>,options:AccountHostOptions={}):Promise<AccountHost>=>{
  let pinned:AccountHost;
  const selected=dependencies.lane,lanes=selected&&pinnedFlightLane(selected,lane=>readFlightLane(lane,connection as Connection));
  try{pinned=createPinnedLaneHost(connection as Connection,source as FlightLaneSource,options,lanes);}catch(error){throw record(error);}
  return {...pinned,run:(async(...args:Parameters<AccountHost['run']>)=>{try{return await pinned.run(...args);}catch(error){throw record(error);}}) as AccountHost['run']};
 };
 try{
  const recovered=await recoverRoutedExtensionAccount(directory,source,profile,{username:'',password:''},context.signal,route,emit,()=>{prompted=true;relay();},{host},target);
  if(context.signal.aborted)return result={kind:'failure',reason:'cancelled',evidence:'unverified',passwordSubmission:recovered.evidence.passwordSubmission,cleanup:'unknown',human:'none',eligibility:'terminal'};
  if(refusal)throw refusal;
  context.onRecoveryEvidence?.(events);
  const evidence=recovered.evidence,reason=evidence.disposition==='authenticated'?'none':evidence.disposition;
  // The routed outcome by the same rules as a validated v2 receipt (credential-accessor.ts): the
  // evidence comes from the worker's own recovery, run in this process.
  if(prompted&&recovered.result==='failed'&&evidence.disposition==='human-incomplete'&&evidence.human==='incomplete')
   return result={kind:'failure',reason:'login-timeout',evidence:'validated-v2',passwordSubmission:evidence.passwordSubmission,cleanup:evidence.cleanup,human:evidence.human,eligibility:'terminal'};
  const eligible=['browser-unavailable','setup-missing','provider-failure','network-failure'].includes(reason);
  return result={kind:recovered.result==='authenticated'?'authenticated':'failure',reason,evidence:'validated-v2',passwordSubmission:evidence.passwordSubmission,
   cleanup:evidence.cleanup,human:evidence.human,eligibility:eligible?'next-route':'terminal',...contractCause(reason,events)};
 }finally{
  // The route decision, or the typed refusal, and whether a person was asked.
  flightTrace('sign-in','lane-recovery','end',{source,outcome:!result?'refused':result.kind==='authenticated'?'completed':result.reason==='cancelled'?'cancelled':'failed',
   error:result?closedLabel(result.reason):refusal instanceof LaneUnavailableError?'lane-unavailable':closedLabel(preDispatchRefusal(refusal)??'unclassified'),
   dur:elapsed(started),counts:{events:events.length,prompted:prompted?1:0}});
 }
}
