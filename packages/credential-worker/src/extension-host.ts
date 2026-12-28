import type {AlaskaSearchFailureDiagnostic} from '../../flight-harness/src/extension-runtime/alaska-search-diagnostic.js';
import {validDeltaDomSearchRequest,validDeltaDomSearchResult,type DeltaDomSearchRequest,type DeltaDomSearchResult} from '../../flight-harness/src/providers/delta/dom-protocol.js';
import {validUnitedSearchRequest,validUnitedSearchResult,type UnitedSearchRequest,type UnitedSearchResult} from '../../flight-harness/src/providers/united/protocol.js';
import {validDeltaSearchRequest,validDeltaSearchResult,type DeltaSearchRequest,type DeltaSearchResult} from '../../flight-harness/src/providers/delta/search-protocol.js';
import {validAlaskaSearchRequest,validAlaskaSearchResult,type AlaskaSearchRequest,type AlaskaSearchResult} from '../../flight-harness/src/providers/alaska/protocol.js';
import http from 'node:http';
import {randomBytes,timingSafeEqual} from 'node:crypto';
import {WebSocket,WebSocketServer} from 'ws';
import {validAccountRequest,validAccountCheck,validAccountDiagnostic,type AccountDiagnostic,type AccountRequest,type AccountCheck} from '../../flight-transport/src/account-protocol.js';
import type {Connection} from '../../browser-extension/src/install.js';
import {classifyHello,limits,newId,utf8Bytes} from '../../flight-transport/src/wire.js';
import {createTransportSession,FlightTransportError,type FlightTransportSession} from '../../flight-transport/src/client.js';
import {operationPort,guardedAccountPort,type FlightPort} from '../../flight-harness/src/extension-runtime/port.js';
import {performAccount,signInHandoffCapMs} from '../../flight-harness/src/extension-runtime/account-flow.js';
import {validAccountOutcome,type AccountOutcome} from '../../flight-harness/src/extension-runtime/account-result.js';
import {performAlaskaSearch} from '../../flight-harness/src/extension-runtime/alaska-search-flow.js';
import {performDeltaDomSearch} from '../../flight-harness/src/extension-runtime/delta-dom-search-flow.js';
import {performDeltaSearch} from '../../flight-harness/src/extension-runtime/delta-search-flow.js';
import {performUnitedSearch} from '../../flight-harness/src/extension-runtime/united-search-flow.js';
import {performAssociation,validAssociationProof,associationFailure,closedAssociationFailure,type AssociationFailure,type AssociationInput,type AssociationProof} from '../../flight-harness/src/extension-runtime/associate-account.js';
import {flightInstallation,flightOperationGuard} from '../../flight-harness/src/installation.js';
import type {InstallationTarget} from '../../browser-extension/src/installation-target.js';
import {AsyncLocalStorage} from 'node:async_hooks';
import {flightTrace,elapsed,heldTraceHooks} from '../../flight-harness/src/flight-trace.js';
import {trace,traceChildTab,traceDirectory,traceRelayed} from '../../domain_api/request-trace.js';
import fs from 'node:fs';
import path from 'node:path';
import {observeAccount,type AccountObserver,type AlaskaDateReveal} from '../../flight-harness/src/extension-runtime/operation-observation.js';
import {flightLaneSources,type FlightLaneSource} from '../../flight-transport/src/lane-sources.js';
import {laneCredentialBytes,laneCredentialCapability,laneCredentialTimeoutMs,laneFrameType,laneMaxReplyBytes,validLaneCredentialReply,validLaneHello,validPolicyResult,
 type LaneCredentialReply,type LanePolicyResult} from '../../flight-transport/src/lane-wire.js';
import {flightReady,verifyFlightExtension,type FlightHello,type FlightReady} from '../../browser-extension/src/primitives/handshake.js';
import {PrimitiveError,type PrimitiveClient,type PrimitiveGrant,type PrimitiveTransport} from '../../browser-extension/src/primitives/client.js';
import {readFlightLane} from '../../flight-harness/src/browser-transport.js';
import {performUnitedSearchPrimitive} from '../../flight-harness/src/providers/united/search-flow.js';
import {AssociationCleanupUnconfirmed,performPrimitiveAccount,performPrimitiveAssociation,type PasswordExtensionRoute,type PrimitiveAccountRequest} from '../../flight-harness/src/account/flow.js';
import type {CredentialChannel} from '../../flight-harness/src/account/credential-entry.js';
import type {AirlineAccountAdapter} from '../../flight-harness/src/account/sign-in.js';
import {alaskaAccountAdapter} from '../../flight-harness/src/providers/alaska/account.js';
import {deltaAccountAdapter,deltaAccountChecks,deltaSignedOutChecks} from '../../flight-harness/src/providers/delta/account-adapter.js';
import {unitedAccountAdapter} from '../../flight-harness/src/providers/united/account-adapter.js';
import {performDeltaPrimitiveSearch} from '../../flight-harness/src/providers/delta/search.js';
import type {CommandFrame} from '../../browser-extension/src/primitives/wire.js';
import {openPrimitiveClient} from '../../browser-policy/load.js';
import {openPasswordSide,passwordChannel,passwordRoute} from '../../password-extension/src/local/index.js';
const observers=new AsyncLocalStorage<AccountObserver>();
export function withAccountObservation<T>(observer:AccountObserver|undefined,work:()=>T):T{return observer?observers.run(observer,work):work();}
export class AccountHostError extends Error {
 readonly associationFailure?:AssociationFailure;
 // `credential-unavailable`: a lane recovery without a credential channel; it never falls back to passing the secret.
 constructor(readonly reason:'busy'|'connection-required'|'reload-required'|'invalid-response'|'timeout'|'cancelled'|'credential-unavailable',failure?:unknown){
  super(reason);if(failure!==undefined)this.associationFailure=Object.freeze(closedAssociationFailure(failure));
 }
}
type BrowserRequest=DeltaDomSearchRequest|AccountRequest|DeltaSearchRequest|UnitedSearchRequest|AlaskaSearchRequest;
type BrowserResult=DeltaDomSearchResult|AccountOutcome|AccountCheck|AccountDiagnostic|DeltaSearchResult|UnitedSearchResult|AlaskaSearchResult;
// `bind`: a recovery without a saved binding asks for a new proof of the account.
export interface AccountRunOptions {bind?:boolean;onAlaskaFailure?:(failure:AlaskaSearchFailureDiagnostic)=>void;observe?:AccountObserver}
export interface AccountHost {
 /** Local operator-only method; ordinary check/run never yields a binding. */
 associate?(input:AssociationInput,signal:AbortSignal):Promise<AssociationProof>;
 wait(signal:AbortSignal,timeout?:number):Promise<void>;
 run<R extends BrowserRequest>(request:R,signal:AbortSignal,timeout?:number|null,onVerificationReady?:()=>void,options?:AccountRunOptions):Promise<R extends {action:'alaska-search'}?AlaskaSearchResult:R extends {action:'delta-dom-search'}?DeltaDomSearchResult:R extends {action:'united-search'}?UnitedSearchResult:R extends {action:'delta-search'}?DeltaSearchResult:R extends {action:'diagnose'}?AccountDiagnostic:AccountOutcome|AccountCheck>;
 close():Promise<void>;
}
// The signed worker owns this listener. There is no HTTP API and no relay process
// between the Keychain helper's stdin pipe and the pinned browser extension. The
// workflows run here; the extension carries out one bounded browser step at a time.
// `credentials`: the lane account path's credential injection point. It builds K's channel
// (preparedCredentialChannel with `relay`) for one lane run; `relay` carries the worker's frames
// over that lane. Without it a lane recovery fails `credential-unavailable`; the legacy
// credential field is never sent.
// `ready`: checked before a lane recovery opens its flow. A refusal there (K's `pairing-required`)
// is thrown as-is, so it is not lost as an unknown entry inside the flow.
export type LaneCredentialChannel=CredentialChannel&{ready?():Promise<void>};
export type LaneCredentials=(lane:{source:FlightLaneSource;relay(frame:unknown,signal:AbortSignal):Promise<unknown>})=>LaneCredentialChannel;
export interface AccountHostOptions {prepare?:()=>Promise<void>;cleanupTimeoutMs?:number;routed?:true;guard?:()=>void;observe?:AccountObserver;leaseWaitMs?:number;credentials?:LaneCredentials}
/** The production lane credentials: K's prepared channel over the unchanged accessor ABI, its
 * worker frames relayed over this lane. The route is joint only. Each lane attempt (one channel)
 * selects the one existing joint pairing once (K's read-only `selectJointPairing`) and passes its
 * installation ID; `ready` selects it before the flow opens a tab. No joint target or no pairing
 * is K's `pairing-required`, several pairings its `pairing-ambiguous`, both thrown as-is. Nothing
 * is shared across lanes. `select` is a test seam. K's modules load on use only. */
export function preparedLaneCredentials(target:InstallationTarget|undefined,select?:(target:InstallationTarget)=>Promise<string>):LaneCredentials {
 return lane=>{
  let selected:Promise<string>|undefined;
  const pairing=()=>selected??=(async()=>{
   const [{selectJointPairing},{ConnectorError}]=await Promise.all([import('./prepared-recovery/transport.js'),import('../../browser-extension/src/hotel/connector/transport/wire.js')]);
   if(target?.kind!=='joint')throw new ConnectorError('pairing-required');
   return (select??selectJointPairing)(target);
  })();
  return {
   ready:async()=>{await pairing();},
   enter:async(request,signal)=>{
    const installationId=await pairing();
    const [{accessorInvoke,preparedCredentialChannel},{ConnectorError}]=await Promise.all([import('./prepared-recovery/channel.js'),import('../../browser-extension/src/hotel/connector/transport/wire.js')]);
    const result=await preparedCredentialChannel({invoke:accessorInvoke(target),installationId,relay:lane.relay}).enter(request,signal);
    // The accessor's own update result is the same pre-dispatch refusal as a thrown one.
    if(result.submitted==='not-dispatched'&&result.stage==='update-required')throw new ConnectorError('update-required');
    return result;
   },
  };
 };
}
// Every flight source shares the one device port, and the browser runs one flight
// operation at a time. Another source's operation holding the port is waited for
// within this budget rather than refused at once (observed hold: 48 s of recovery).
// Only processes running this source wait and publish the note below: the
// installed signed worker (the credential-recovery path) keeps its earlier build,
// still refusing a held port at once and publishing no note, until it is rebuilt.
export const flightLeaseWaitMs=90000;
const leaseNoteMarginMs=2*60*1000;
const leasePollMs=1000;
// While its operation waits for a person, the port holder publishes a value-free
// note (source, phase, start, holder pid) so a waiter refuses at once instead of
// waiting out its budget. A holder that exits frees the port; its note is ignored.
const leaseNote=(port:number)=>path.join(path.dirname(traceDirectory()),'flight-lease',`${port}.json`);
function publishLeaseNote(port:number,source:string):void{
 try{
  const file=leaseNote(port),dir=path.dirname(file),temp=`${file}.${process.pid}.tmp`;
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  fs.writeFileSync(temp,JSON.stringify({source,phase:'human-wait',startedAt:Date.now(),pid:process.pid}),{mode:0o600});
  fs.renameSync(temp,file);
 }catch{/* A missing note only means a waiter uses its whole budget. */}
}
function withdrawLeaseNote(port:number):void{
 try{const file=leaseNote(port);if(JSON.parse(fs.readFileSync(file,'utf8')).pid===process.pid)fs.rmSync(file,{force:true});}catch{/* Nothing to withdraw. */}
}
function holderInHumanWait(port:number):boolean{
 try{
  const note=JSON.parse(fs.readFileSync(leaseNote(port),'utf8'));
  if(note?.phase!=='human-wait'||!Number.isSafeInteger(note.pid)||note.pid===process.pid)return false;
  // No human wait outlives its window: an older note is a crashed holder's, whose pid may be reused.
  if(!Number.isSafeInteger(note.startedAt)||Date.now()-note.startedAt>signInHandoffCapMs+leaseNoteMarginMs)return false;
  process.kill(note.pid,0);return true;
 }catch{return false;}
}
// `lane`: the port is one airline's lane, so whoever holds it runs the same source.
// The bind is then that lane's harness-tier admission: a T1 wait while the port is
// held, a grant once bound (released by the host's close).
async function listenForLease(server:http.Server,port:number,budgetMs:number,lane?:FlightLaneSource):Promise<void>{
 const listen=()=>new Promise<void>((resolve,reject)=>{
  const failed=(error:Error)=>{server.off('listening',done);reject(error);};
  const done=()=>{server.off('error',failed);resolve();};
  server.once('error',failed);server.once('listening',done);server.listen(port,'127.0.0.1');
 });
 const started=performance.now();let waiting=false;
 const blocker=lane?{source:lane,lane,kind:'flight-port'}:undefined;
 const end=(outcome:'completed'|'refused'|'timeout'|'failed',cause?:string)=>{
  if(!waiting)return;
  flightTrace('admission','flight-port-wait','end',{outcome,...(cause?{cause}:{}),dur:elapsed(started)});
  if(lane)flightTrace('admission','wait','end',{source:lane,lane,blocker,outcome});
 };
 for(;;){
  try{
   await listen();end('completed');
   if(lane)flightTrace('admission','grant','start',{source:lane,lane,cause:waiting?'after-wait':'uncontended'});
   return;
  }
  catch(error){
   if((error as NodeJS.ErrnoException).code!=='EADDRINUSE'){end('failed','listen-error');throw error;}
   if(!waiting&&budgetMs>0){
    waiting=true;flightTrace('admission','flight-port-wait','start',{cause:'flight-port-held'});
    if(lane)flightTrace('admission','wait','start',{source:lane,lane,blocker});
   }
   if(holderInHumanWait(port)){end('refused','holder-human-wait');throw error;}
   if(elapsed(started)+leasePollMs>budgetMs){end('timeout','flight-port-held');throw error;}
   await new Promise(resolve=>setTimeout(resolve,leasePollMs));
  }
 }
}
/** Ordinary joint calls retain the captured admission across connection waits,
 * workflows and cleanup. The factory receives the same fence for every step. */
export async function createScopedAccountHost(connection:Pick<Connection,'port'|'token'|'extensionId'>,options?:AccountHostOptions,create:typeof createAccountHost=createAccountHost):Promise<AccountHost> {
 // Capability selection: an installation with flight-lanes.json advertises browser-primitives.v1.
 // An injected host factory (tests) always keeps the legacy path.
 if(create===createAccountHost&&'extensionDirectory' in connection){
  const full=connection as Connection;
  // The lane path enters credentials through K's channel for the operation's installation.
  if(readFlightLane('united',full))return createLaneDispatchHost(full,source=>readFlightLane(source,full),{...options,credentials:options?.credentials??preparedLaneCredentials(flightInstallation())},()=>legacyScopedHost(connection,options,create));
 }
 return legacyScopedHost(connection,options,create);
}
async function legacyScopedHost(connection:Pick<Connection,'port'|'token'|'extensionId'>,options:AccountHostOptions|undefined,create:typeof createAccountHost):Promise<AccountHost> {
 const admitted=flightOperationGuard(connection);
 if(!admitted)return options===undefined?create(connection):create(connection,options);
 const guard=()=>{admitted();options?.guard?.();};
 guard();const host=await create(connection,{...options,guard});
 try{guard();}catch(error){await host.close();throw error;}
 return fenceAccountHost(host,guard);
}
/** Pure host boundary; close always reaches the owned host before revalidation. */
export function fenceAccountHost(host:AccountHost,guard:()=>void):AccountHost {
 return {...host,
  ...(host.associate?{associate:async(input:AssociationInput,signal:AbortSignal)=>{guard();const result=await host.associate!(input,signal);guard();return result;}}:{}),
  wait:async(signal,timeout)=>{guard();await host.wait(signal,timeout);guard();},
  run:(async(request,signal,timeout,onReady,options)=>{
   guard();const result=await host.run(request,signal,timeout,onReady,options);guard();return result;
  }) as AccountHost['run'],
  close:async()=>{await host.close();guard();},
 };
}
// One workflow over one operation. It ends with the operation's own cleanup.
async function perform(request:BrowserRequest,port:FlightPort,signal:AbortSignal,onVerificationReady:(()=>void)|undefined,options:AccountRunOptions,onDateReveal?:(value:AlaskaDateReveal)=>void):Promise<BrowserResult> {
 switch(request.action){
  case 'alaska-search':return performAlaskaSearch(request,port,signal,undefined,options.onAlaskaFailure,onDateReveal);
  case 'delta-dom-search':return performDeltaDomSearch(request,port,signal);
  case 'united-search':return performUnitedSearch(request,port,signal);
  case 'delta-search':return performDeltaSearch(request,port,signal);
  default:return performAccount(request,port,signal,(request.action==='recover'||request.action==='manual')?onVerificationReady:undefined,{...(request.action==='recover'&&options.bind?{bind:true}:{}),observe:options.observe});
 }
}
function validResult(request:BrowserRequest,result:unknown,options:AccountRunOptions):boolean {
 switch(request.action){
  case 'alaska-search':return validAlaskaSearchResult(result);
  case 'delta-dom-search':return validDeltaDomSearchResult(result);
  case 'united-search':return validUnitedSearchResult(result);
  case 'delta-search':return validDeltaSearchResult(result);
  case 'diagnose':return validAccountDiagnostic(result);
  case 'check':case 'manual':return validAccountCheck(result);
  default:return validAccountOutcome(result,request,options);
 }
}
const ping=(value:unknown)=>!!value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===1&&(value as {type?:unknown}).type==='ping';
const pong=JSON.stringify({type:'pong'});
export async function createAccountHost(connection:Pick<Connection,'port'|'token'|'extensionId'>,options:AccountHostOptions={}):Promise<AccountHost> {
 const observer=options.observe??observers.getStore();
 const accountObservation=(...args:Parameters<AccountObserver>)=>observeAccount(observer,...args);
 if(!Number.isInteger(connection.port)||connection.port<1024||connection.port>65535||!/^[a-f0-9]{64}$/.test(connection.token)||!/^[a-p]{32}$/.test(connection.extensionId))throw new AccountHostError('invalid-response');
 const origin=`chrome-extension://${connection.extensionId}`;
 const routed=options.routed===true;
 let browser:{ws:WebSocket;session:FlightTransportSession}|undefined,closed=false,prepared=false;
 let lastFailure:AccountHostError|undefined;
 let pending:{reject(error:AccountHostError):void;cancel():void;abort():void;settled:Promise<void>}|undefined;
 const waiters=new Set<{resolve():void;reject(error:AccountHostError):void}>();
 const failure=(reason:AccountHostError['reason'])=>{
  const error=new AccountHostError(reason);lastFailure=error;pending?.reject(error);
  for(const waiter of waiters)waiter.reject(error);
 };
 const server=http.createServer((req,res)=>{req.resume();res.writeHead(404,{'Cache-Control':'no-store'});res.end();});
 server.requestTimeout=5000;server.headersTimeout=5000;
 const sockets=new WebSocketServer({noServer:true,maxPayload:limits.frameBytes});
 server.on('upgrade',(req,socket,head)=>{
  if(!prepared||req.url!=='/browser'||req.headers.host!==`127.0.0.1:${connection.port}`||req.headers.origin!==origin){socket.destroy();return;}
  sockets.handleUpgrade(req,socket,head,ws=>sockets.emit('connection',ws));
 });
 sockets.on('connection',(ws:WebSocket)=>{
  let session:FlightTransportSession|undefined;const deadline=setTimeout(()=>ws.terminate(),3000);deadline.unref();
  ws.on('message',raw=>{
   const text=raw.toString();
   if(utf8Bytes(text)>(session?limits.frameBytes:limits.handshakeFrameBytes)){if(browser?.ws===ws)failure('invalid-response');ws.terminate();return;}
   let value:unknown;try{value=JSON.parse(text);}catch{ws.terminate();return;}
   if(session){
    // The extension's keep-alive is exactly `{type:'ping'}` and is answered at once.
    // Any other frame, including a malformed control, goes to the transport session,
    // which treats it as a contract violation.
    if(ping(value)){if(ws.readyState===WebSocket.OPEN)ws.send(pong);return;}
    session.receive(value);return;
   }
   const hello=classifyHello(value);
   // Authenticate before classifying an older vocabulary as an update requirement.
   if(hello.compatibility==='invalid'||!timingSafeEqual(Buffer.from(hello.token),Buffer.from(connection.token))){ws.terminate();return;}
   if(hello.compatibility==='incompatible'){failure('reload-required');ws.terminate();return;}
   if(browser){ws.terminate();return;}
   const id=newId();
   session=createTransportSession({session:id,
    send:frame=>{if(ws.readyState!==WebSocket.OPEN)throw new Error('closed');ws.send(frame);},
    // A peer that breaks the contract loses the connection and every request on it.
    violation:()=>{if(browser?.ws===ws)failure('invalid-response');ws.terminate();}});
   clearTimeout(deadline);browser={ws,session};lastFailure=undefined;
   ws.send(JSON.stringify({type:'ready',session:id}));for(const waiter of waiters)waiter.resolve();
  });
  ws.on('error',()=>{});
  ws.on('close',()=>{clearTimeout(deadline);session?.disconnected();if(browser?.ws===ws){browser=undefined;failure('connection-required');pending?.abort();}});
 });
 const close=async()=>{
  if(closed)return;
  if(routed&&pending){const finishing=pending;finishing.cancel();await finishing.settled;}
  closed=true;failure('cancelled');pending?.abort();if(prepared)withdrawLeaseNote(connection.port);for(const socket of sockets.clients)socket.terminate();
  await new Promise<void>(resolve=>sockets.close(()=>resolve()));server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));
 };
 try {await listenForLease(server,connection.port,options.leaseWaitMs??flightLeaseWaitMs);}
 catch {await close();throw new AccountHostError('busy');}
 // Binding the exclusive device port is the runtime lease. Preparation may
 // restart only an idle managed browser. Pre-prepare sockets are never accepted.
 try {await options.prepare?.();prepared=true;}catch(error){await close();throw error;}
 const wait:AccountHost['wait']=(signal,timeout=35000)=>new Promise<void>((resolve,reject)=>{
   if(signal.aborted||closed){reject(new AccountHostError('cancelled'));return;}
   if(lastFailure){reject(lastFailure);return;}
   if(browser?.ws.readyState===WebSocket.OPEN){resolve();return;}
   const cleanup=()=>{clearTimeout(timer);waiters.delete(waiter);signal.removeEventListener('abort',abort);};
   const waiter={resolve:()=>{cleanup();resolve();},reject:(e:AccountHostError)=>{cleanup();reject(e);}};
   const abort=()=>waiter.reject(new AccountHostError('cancelled'));
   const timer=setTimeout(()=>waiter.reject(new AccountHostError('connection-required')),timeout);waiters.add(waiter);signal.addEventListener('abort',abort,{once:true});
  });
 const execute=(request:BrowserRequest,signal:AbortSignal,timeout:number|null=75000,onVerificationReady?:()=>void,runOptions:AccountRunOptions={},association?:AssociationInput):Promise<BrowserResult|AssociationProof>=>new Promise((resolve,reject)=>{
   const associationError=(reason:AccountHostError['reason'],boundary:AssociationFailure['boundary'],cause:AssociationFailure['cause'])=>
    new AccountHostError(reason,association?{boundary,cause}:undefined);
   if(!validAccountRequest(request)&&!validDeltaSearchRequest(request)&&!validUnitedSearchRequest(request)&&!validDeltaDomSearchRequest(request)&&!validAlaskaSearchRequest(request)){reject(associationError('invalid-response','request-validation','invalid-input'));return;}
   if(signal.aborted||closed){reject(associationError('cancelled','request-validation','host-cancelled'));return;}
   if(request.action==='recover'&&request.humanPolicy!==undefined&&!routed){reject(new AccountHostError('invalid-response'));return;}
   if(request.action==='recover'&&routed&&request.humanPolicy===undefined){reject(new AccountHostError('invalid-response'));return;}
   if(pending){reject(associationError('busy','request-validation','host-busy'));return;}
   const current=browser;
   if(current?.ws.readyState!==WebSocket.OPEN){reject(associationError('connection-required','connection','host-connection-required'));return;}
   const controller=new AbortController();
   let stopReason:'cancelled'|'timeout'|undefined,verificationSeen=false,answered=false,cleanupTimer:ReturnType<typeof setTimeout>|undefined;
   let observedStage:'account-proof'|'search'|undefined;
   let finish!:()=>void;const settled=new Promise<void>(done=>{finish=done;});
   const answer=(outcome:{value:BrowserResult|AssociationProof}|{error:AccountHostError})=>{
    if(answered)return;answered=true;clearTimeout(timer);signal.removeEventListener('abort',cancel);
    if(verificationSeen)withdrawLeaseNote(connection.port);
    if('error' in outcome&&observedStage)accountObservation(observedStage,'end',outcome.error.reason==='cancelled'?'cancelled':outcome.error.reason==='timeout'?'timeout':'refused',outcome.error.reason==='cancelled'?'cancelled':outcome.error.reason==='timeout'?'timeout':'unknown');
    if('value' in outcome)resolve(outcome.value as never);else reject(outcome.error);
   };
   const stop=(reason:'cancelled'|'timeout')=>{
    if(stopReason||answered)return;stopReason=reason;controller.abort();
    // An unrouted caller is released now; this host stays busy until the
    // workflow has closed its tab. A routed caller waits for that cleanup.
    if(!routed){answer({error:new AccountHostError(reason)});return;}
    cleanupTimer=setTimeout(()=>{if(!answered){accountObservation('cleanup','end','unknown','cleanup-unconfirmed');answer({error:associationError('connection-required','operation-cleanup','unconfirmed')});current.ws.terminate();}},options.cleanupTimeoutMs??15000);
   };
   const cancel=()=>stop('cancelled');
   const timer=timeout===null?undefined:setTimeout(()=>stop('timeout'),timeout);
   signal.addEventListener('abort',cancel,{once:true});
   const progress=onVerificationReady?()=>{
    // The human window has its own deadline; the caller's timeout ends here.
    if(controller.signal.aborted)return;
    clearTimeout(timer);
    if(!verificationSeen)publishLeaseNote(connection.port,request.source);
    verificationSeen=true;
    try{onVerificationReady();}catch{/* The caller's notice is best effort. */}
   }:undefined;
   pending={reject:error=>answer({error}),cancel,abort:()=>controller.abort(),settled};
   void withAccountObservation(observer,async()=>{
    try{
     let operation;
     accountObservation('admission','start','started');
     try{operation=await current.session.begin(request.source,limits.operationLifetimeMs);}
     catch(error){
      accountObservation('admission','end','refused','unknown');
      answer({error:new AccountHostError(error instanceof FlightTransportError&&error.code==='operation-busy'?'busy':error instanceof FlightTransportError&&error.code==='disconnected'?'connection-required':'invalid-response',association?associationFailure('operation-begin',error):undefined)});
      return;
     }
     accountObservation('admission','end','acknowledged');
     const stage=association||request.action==='check'||request.action==='manual'||request.action==='recover'?'account-proof':'search';
     observedStage=stage;
     accountObservation(stage,'start','started');
     let result:unknown,failed=false,workflowFailure:AssociationFailure|undefined;
     let dateReveal:AlaskaDateReveal|undefined,revealSeen=false;
     const bufferReveal=(value:unknown)=>{
      try {
       if(revealSeen){dateReveal=undefined;return;}
       revealSeen=true;
       if(value==='dates-reveal-refused'||value==='dates-reveal-pending')dateReveal=value;
      } catch { /* Optional local evidence never changes the workflow. */ }
     };
     try{
      const raw=operationPort(operation),port=options.guard?guardedAccountPort(raw,options.guard):raw;
      result=association?await performAssociation(association,port,controller.signal):await perform(request,port,controller.signal,progress,{...runOptions,observe:observer},observer?bufferReveal:undefined);
     }catch(error){failed=true;if(association)workflowFailure=associationFailure('workflow',error);}
     // The extension closes whatever the workflow left open and confirms it.
     accountObservation('cleanup','start','started');
     const cleanup=await operation.end();
     accountObservation('cleanup','end',cleanup==='confirmed'?'completed':'unknown',cleanup==='confirmed'?'none':'cleanup-unconfirmed');
     // A routed caller owns the tab lease: unconfirmed cleanup is never a clean stop.
     if(routed&&cleanup!=='confirmed'){answer({error:associationError('invalid-response','operation-cleanup','unconfirmed')});return;}
     if(stopReason){answer({error:associationError(stopReason,'workflow',`host-${stopReason}`)});return;}
     if(failed||!(association?validAssociationProof(result,association):validResult(request,result,runOptions))){answer({error:new AccountHostError('invalid-response',association?(failed?workflowFailure:{boundary:'proof-validation',cause:'invalid-proof'}):undefined)});return;}
     // A new proof authorizes saving a binding: on any route, only after the
     // extension confirmed that every tab of this operation is closed.
     if(cleanup!=='confirmed'&&(result as {proof?:unknown}).proof!==undefined){answer({error:associationError('invalid-response','operation-cleanup','unconfirmed')});return;}
     if(routed&&verificationSeen&&(result as {human?:unknown}).human==='none'){answer({error:new AccountHostError('invalid-response')});return;}
     const status=(result as {status?:unknown}).status;
     // Only the validated terminal result after confirmed operation cleanup may
     // publish this companion; legacy results and their diagnostic stay intact.
     try {
      if(!association&&request.action==='alaska-search'&&cleanup==='confirmed'&&!controller.signal.aborted&&dateReveal&&status==='search-error'&&(result as {reason?:unknown}).reason==='page-unrecognized')
       accountObservation(dateReveal,'end','failed','none');
     } catch { /* Observation cannot replace the validated result. */ }
     accountObservation(stage,'end',status==='authenticated'||status==='associated'?'authenticated':status==='signed-out'?'signed-out':status==='captured'?'completed':'unknown');
     answer({value:result as BrowserResult|AssociationProof});
    }finally{clearTimeout(cleanupTimer);if(pending?.settled===settled)pending=undefined;finish();}
   });
  });
 return {close,wait,run:execute as AccountHost['run'],
  associate:(input,signal)=>execute({action:'check',source:input.source,profile:input.profile,expected:input.primary,...(input.secondary?{secondaryExpected:input.secondary}:{})},signal,75000,undefined,{},input) as Promise<AssociationProof>};
}

/* Flight lanes (protocol v5, flight-transport/src/lane-wire.ts). An installation with
 * flight-lanes.json gives every airline its own port. One lane host serves one operation
 * of that lane's source: it binds the lane port (the harness-tier admission; another
 * holder of the port is the same source), proves itself to the extension, verifies the
 * extension's proof and then hands out exactly one PrimitiveClient per connection, built
 * by `openPrimitiveClient` with the lane's own policy. It shares no port, lease, socket
 * or state with another lane or with the base-port host above. */
export interface FlightLane {source:FlightLaneSource;port:number}
export interface FlightLaneHost {
 readonly source:FlightLaneSource;
 /** Resolves once a proven extension connection is open on this lane. */
 wait(signal:AbortSignal,timeout?:number):Promise<void>;
 /** The lane's client for this operation; one per connection. */
 client(operation:string):Promise<PrimitiveClient>;
 /** While the operation waits for a person, same-source waiters refuse at once. Returns the withdrawal. */
 humanWait():()=>void;
 /** Relays one prepared-credential frame (K6) to the extension on this lane's current connection
  * and resolves with its reply. Refuses when the connection did not negotiate prepared credentials. */
 relay(frame:unknown,signal:AbortSignal):Promise<unknown>;
 close():Promise<void>;
}
/** The extension refused a relayed credential frame; `code` is a value-free slug. */
export class LaneCredentialError extends Error { constructor(readonly code:string){super(code);} }
/** Every grant a flight lane client opens records its child-tab events for the whole grant in this
 * call's trace (request-trace.ts `traceChildTab`, as the hotel operation does), under the client's
 * own call identity. Evidence only: nothing here decides or closes anything. */
function childTabTraced(client:PrimitiveClient,call:{source:string;operation:string}):PrimitiveClient {
 return {get source(){return client.source;},get policyDigest(){return client.policyDigest;},
  open:async options=>{const grant=await client.open(options);grant.onEvent(event=>traceChildTab(call,event));return grant;}};
}
export interface FlightLaneOptions {prepare?:()=>Promise<void>;leaseWaitMs?:number;guard?:()=>void;policyTimeoutMs?:number;open?:typeof openPrimitiveClient}
interface LanePeer {ws:WebSocket;pending:Map<string,(reply:unknown)=>void>;policy?:(result:LanePolicyResult|undefined)=>void;listeners:Set<(frame:unknown)=>void>;client:boolean;
 credentials:boolean;credentialPending:Map<string,(reply:LaneCredentialReply|undefined)=>void>;credentialAbandoned:Set<string>}
export async function openFlightLane(connection:Pick<Connection,'port'|'token'|'extensionId'>,lane:FlightLane,options:FlightLaneOptions={}):Promise<FlightLaneHost> {
 if(!/^[a-f0-9]{64}$/.test(connection.token)||!/^[a-p]{32}$/.test(connection.extensionId)||!(flightLaneSources as readonly string[]).includes(lane.source)||
  !Number.isInteger(lane.port)||lane.port<1024||lane.port>65535||lane.port===connection.port)throw new AccountHostError('invalid-response');
 // Joint calls keep their captured admission: the base connection identifies the installation.
 const admitted=flightOperationGuard(connection),guard=()=>{admitted?.();options.guard?.();};
 guard();
 const {source,port}=lane,token=connection.token,origin=`chrome-extension://${connection.extensionId}`;
 let peer:LanePeer|undefined,closed=false,prepared=false,bound=false,lastFailure:AccountHostError|undefined;
 // `extension-connect`: from the bound lane to the extension's first proven connection, with the
 // upgrades this lane refused and the handshakes it began. The extension dials; this host only listens.
 // Socket callbacks run outside the operation's trace scope, so the end is recorded in the opener's.
 const inOpenerScope=AsyncLocalStorage.snapshot();
 let connecting:number|undefined,upgraded:number|undefined,refusedUpgrades=0,handshakes=0;
 const connected=(outcome:'completed'|'cancelled')=>{
  if(connecting===undefined)return;
  // `upgrade-ms`: when the first accepted upgrade arrived, apart from the handshake that followed it.
  const counts={handshakes,refused:refusedUpgrades,...upgraded!==undefined?{'upgrade-ms':upgraded}:{}},dur=elapsed(connecting);
  inOpenerScope(()=>flightTrace('admission','extension-connect','end',{source,lane:source,outcome,dur,counts}));
  connecting=undefined;upgraded=undefined;
 };
 const waiters=new Set<{resolve():void;reject(error:AccountHostError):void}>();
 const failure=(reason:AccountHostError['reason'])=>{const error=new AccountHostError(reason);lastFailure=error;for(const waiter of waiters)waiter.reject(error);};
 const drop=(current:LanePeer)=>{
  if(peer!==current)return;
  peer=undefined;
  for(const resolve of current.pending.values())resolve({lost:true});current.pending.clear();
  for(const resolve of current.credentialPending.values())resolve(undefined);current.credentialPending.clear();
  current.policy?.(undefined);
  failure('connection-required');
 };
 const server=http.createServer((req,res)=>{req.resume();res.writeHead(404,{'Cache-Control':'no-store'});res.end();});
 server.requestTimeout=5000;server.headersTimeout=5000;
 const sockets=new WebSocketServer({noServer:true,maxPayload:limits.frameBytes});
 server.on('upgrade',(req,socket,head)=>{
  if(!prepared||closed||req.url!=='/browser'||req.headers.host!==`127.0.0.1:${port}`||req.headers.origin!==origin){refusedUpgrades++;socket.destroy();return;}
  if(connecting!==undefined&&upgraded===undefined)upgraded=elapsed(connecting);
  sockets.handleUpgrade(req,socket,head,ws=>sockets.emit('connection',ws));
 });
 sockets.on('connection',(ws:WebSocket)=>{
  let hello:FlightHello|undefined,ready:FlightReady|undefined,current:LanePeer|undefined,handshaking=false;
  handshakes++;
  const deadline=setTimeout(()=>ws.terminate(),3000);deadline.unref();
  ws.on('message',async raw=>{
   const text=raw.toString();
   if(utf8Bytes(text)>(current?limits.frameBytes:limits.handshakeFrameBytes)){ws.terminate();return;}
   let value:unknown;try{value=JSON.parse(text);}catch{ws.terminate();return;}
   if(current){
    const type=laneFrameType(value),frame=value as {reply?:{id?:unknown};event?:unknown};
    if(ping(value)){if(ws.readyState===WebSocket.OPEN)ws.send(pong);return;}
    if(type==='policy-result'&&current.policy&&validPolicyResult(value)){current.policy(value);return;}
    if(type==='primitive-reply'&&typeof frame.reply?.id==='string'&&current.pending.has(frame.reply.id)){
     const resolve=current.pending.get(frame.reply.id)!;current.pending.delete(frame.reply.id);resolve(frame.reply);return;
    }
    if(type==='credential-reply'&&validLaneCredentialReply(value)&&current.credentialPending.has(value.id)){
     const resolve=current.credentialPending.get(value.id)!;current.credentialPending.delete(value.id);resolve(value);return;
    }
    // A late answer to a relay its caller abandoned (abort or deadline) is dropped, not a contract break.
    if(type==='credential-reply'&&validLaneCredentialReply(value)&&current.credentialAbandoned.delete(value.id))return;
    if(type==='primitive-event'||type==='primitive-admission'){
     const pushed={type:type==='primitive-event'?'event':'admission',event:frame.event};
     for(const listener of current.listeners)try{listener(pushed);}catch{/* listener isolation */}
     return;
    }
    // Anything else breaks the lane contract: this connection and its requests end.
    ws.terminate();return;
   }
   if(handshaking)return;handshaking=true;
   try{
    if(!hello){
     // Only this version, with this lane's name, is served on this port. The server proves itself first.
     if(!validLaneHello(value,source)||peer||closed){ws.terminate();return;}
     hello=value;ready=await flightReady(token,hello,newId());
     if(ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify(ready));
     return;
    }
    if(!await verifyFlightExtension(token,hello,ready!,value)||peer||closed){ws.terminate();return;}
    clearTimeout(deadline);
    current={ws,pending:new Map(),listeners:new Set(),client:false,credentials:hello.capabilities.includes(laneCredentialCapability),credentialPending:new Map(),credentialAbandoned:new Set()};peer=current;lastFailure=undefined;
    connected('completed');
    for(const waiter of waiters)waiter.resolve();
   }finally{handshaking=false;}
  });
  ws.on('error',()=>{});
  ws.on('close',()=>{clearTimeout(deadline);if(current)drop(current);});
 });
 const transport=(current:LanePeer):PrimitiveTransport=>({
  maxReplyBytes:laneMaxReplyBytes,
  sendPolicy:envelope=>new Promise((resolve,reject)=>{
   if(peer!==current||current.policy){reject(new PrimitiveError('epoch-lost','none'));return;}
   // The extension may first wait for this lane's previous connection to close its tabs.
   const started=performance.now();flightTrace('admission','policy','start',{source,lane:source});
   const inCallerScope=AsyncLocalStorage.snapshot();
   const traced=(outcome:'completed'|'refused'|'timeout'|'cancelled',cause?:string)=>{const dur=elapsed(started);
    inCallerScope(()=>flightTrace('admission','policy','end',{source,lane:source,outcome,...(cause?{cause}:{}),dur}));};
   const timer=setTimeout(()=>{current.policy=undefined;traced('timeout');reject(new PrimitiveError('epoch-lost','none'));current.ws.terminate();},options.policyTimeoutMs??30000);
   current.policy=result=>{clearTimeout(timer);current.policy=undefined;
    traced(!result?'cancelled':result.accepted?'completed':'refused',result&&!result.accepted?result.code??'policy-refused':undefined);
    if(result)resolve({accepted:result.accepted,...(result.code?{code:result.code}:{})});else reject(new PrimitiveError('epoch-lost','none'));};
   current.ws.send(JSON.stringify({type:'policy',envelope}));
  }),
  send:(frame:CommandFrame)=>new Promise(resolve=>{
   if(peer!==current||current.ws.readyState!==WebSocket.OPEN||current.pending.has(frame.id)){resolve({lost:true});return;}
   // The extension answers within the frame's own deadline; a reply that never comes ends the session.
   const timer=setTimeout(()=>{if(current.pending.delete(frame.id)){resolve({lost:true});current.ws.terminate();}},frame.timeoutMs+limits.responseGraceMs);
   current.pending.set(frame.id,reply=>{clearTimeout(timer);resolve(reply);});
   current.ws.send(JSON.stringify({type:'primitive',frame}));
  }),
  onFrame:listener=>{current.listeners.add(listener);return ()=>current.listeners.delete(listener);},
 });
 const close=async()=>{
  if(closed)return;
  closed=true;failure('cancelled');withdrawLeaseNote(port);connected('cancelled');
  for(const socket of sockets.clients)socket.terminate();
  await new Promise<void>(resolve=>sockets.close(()=>resolve()));server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));
  if(bound)flightTrace('admission','grant','end',{source,lane:source,outcome:'completed'});
 };
 try{await listenForLease(server,port,options.leaseWaitMs??flightLeaseWaitMs,source);bound=true;}
 catch{await close();throw new AccountHostError('busy');}
 try{await options.prepare?.();prepared=true;}catch(error){await close();throw error;}
 connecting=performance.now();flightTrace('admission','extension-connect','start',{source,lane:source});
 return {
  source,
  wait:(signal,timeout=35000)=>new Promise<void>((resolve,reject)=>{
   if(signal.aborted||closed){reject(new AccountHostError('cancelled'));return;}
   if(peer){resolve();return;}
   if(lastFailure&&lastFailure.reason!=='connection-required'){reject(lastFailure);return;}
   const cleanup=()=>{clearTimeout(timer);waiters.delete(waiter);signal.removeEventListener('abort',abort);};
   const waiter={resolve:()=>{cleanup();resolve();},reject:(e:AccountHostError)=>{if(e.reason==='connection-required')return;cleanup();reject(e);}};
   const abort=()=>{cleanup();reject(new AccountHostError('cancelled'));};
   const timer=setTimeout(()=>{cleanup();reject(new AccountHostError('connection-required'));},timeout);
   waiters.add(waiter);signal.addEventListener('abort',abort,{once:true});
  }),
  async client(operation){
   guard();
   const current=peer;
   if(closed||!current)throw new AccountHostError('connection-required');
   if(current.client)throw new AccountHostError('busy');
   current.client=true;
   const client=childTabTraced(await (options.open??openPrimitiveClient)(transport(current),{source,operation,trace:heldTraceHooks({trace,relayed:traceRelayed})}),{source,operation});
   guard();return client;
  },
  humanWait(){publishLeaseNote(port,source);return ()=>withdrawLeaseNote(port);},
  relay:(frame,signal)=>new Promise<unknown>((resolve,reject)=>{
   const current=peer;
   if(closed||signal.aborted){reject(new AccountHostError('cancelled'));return;}
   if(!current||current.ws.readyState!==WebSocket.OPEN){reject(new AccountHostError('connection-required'));return;}
   if(!current.credentials){reject(new AccountHostError('credential-unavailable'));return;}
   if(utf8Bytes(JSON.stringify(frame??null))>laneCredentialBytes){reject(new AccountHostError('invalid-response'));return;}
   const id=randomBytes(16).toString('hex');
   // The reply is bound to this connection: a disconnect, the deadline or the caller's abort ends the wait.
   const finish=(reply:LaneCredentialReply|undefined,error?:AccountHostError)=>{
    clearTimeout(timer);signal.removeEventListener('abort',abort);
    if(current.credentialPending.delete(id)&&error){
     current.credentialAbandoned.add(id);
     if(current.credentialAbandoned.size>64)current.credentialAbandoned.delete(current.credentialAbandoned.values().next().value!);
    }
    if(error)reject(error);else if(!reply)reject(new AccountHostError('connection-required'));else if(reply.ok)resolve(reply.reply);else reject(new LaneCredentialError(reply.code));
   };
   const abort=()=>finish(undefined,new AccountHostError('cancelled'));
   const timer=setTimeout(()=>finish(undefined,new AccountHostError('timeout')),laneCredentialTimeoutMs);
   signal.addEventListener('abort',abort,{once:true});
   current.credentialPending.set(id,reply=>finish(reply));
   current.ws.send(JSON.stringify({type:'credential',id,frame}));
  }),
  async close(){await close();guard();},
 };
}

/* Capability-selected dispatch. On an installation with flight lanes, an action listed in
 * `laneDispatch` runs its browser-primitives performer on the request source's own lane;
 * every other action keeps the legacy base-port operation, which the new build still
 * serves. Each later performer is one entry here. */
export interface LaneRun {
 request:BrowserRequest;client:PrimitiveClient;signal:AbortSignal;timeout:number|undefined;
 /** The person-facing readiness notice; it also publishes this lane's human-wait note. */
 onVerificationReady:(()=>void)|undefined;options:AccountRunOptions;
 /** AccountHostOptions.credentials; undefined means no credential can be entered. */
 channel:LaneCredentialChannel|undefined;
 /** The site is switched on: the password extension enters, and `channel` is undefined. */
 password?:PasswordExtensionRoute;
}
export interface LaneEntry {operation:string;perform(run:LaneRun):Promise<unknown>}
const humanOnly=(request:BrowserRequest)=>request.action==='recover'&&'humanPolicy' in request&&request.humanPolicy==='human-only';
const laneAccountAdapters:Record<FlightLaneSource,AirlineAccountAdapter>={alaska:alaskaAccountAdapter,delta:deltaAccountAdapter,united:unitedAccountAdapter};
/** The shared sign-in flow with the source's adapter. A recovery enters credentials only through
 * the channel: the request's legacy credential field is dropped here and never reaches a lane. */
async function laneAccount(run:LaneRun):Promise<unknown> {
 const request=run.request as AccountRequest,adapter=laneAccountAdapters[request.source as FlightLaneSource];
 if(!adapter)throw new AccountHostError('invalid-response');
 let primitive:PrimitiveAccountRequest;
 // A human-only recovery runs with no channel at all (and no pairing `ready`): the person signs in.
 const human=humanOnly(request);
 if(request.action==='recover'){
  if(!human&&!run.password){
   if(!run.channel)throw new AccountHostError('credential-unavailable');
   await run.channel.ready?.();
  }
  const {credential:_credential,...rest}=request;primitive=rest;
 }else primitive=request;
 return performPrimitiveAccount(primitive,run.client,adapter,request.action==='recover'&&!human?run.channel:undefined,run.signal,
  {operation:request.action==='recover'?'login':'account',...(run.options.bind?{bind:true}:{}),...(request.action==='recover'&&run.password?{password:run.password}:{}),...(run.onVerificationReady?{onVerificationReady:run.onVerificationReady}:{})});
}
/** What one lane operation may enter a password with. Read once, before anything of either route exists:
 * a switched-on site never builds the browser extension's channel, and there is no way back to it in the
 * same operation. A human-only recovery has neither. */
export function laneEntry(request:BrowserRequest,channel:()=>LaneCredentialChannel|undefined,route:typeof passwordRoute=passwordRoute):Pick<LaneRun,'channel'|'password'> {
 if(humanOnly(request))return {channel:undefined};
 if(route(request.source)!=='password-extension')return {channel:channel()};
 const source=request.source as FlightLaneSource,target=flightInstallation();
 return {channel:undefined,password:{open:signal=>openPasswordSide({source,signal}),channel:(side,fence)=>passwordChannel(side,{target,fence})}};
}
const deltaSearchGrantMs=5*60_000;
export const laneDispatch:Partial<Record<BrowserRequest['action'],LaneEntry>>={
 'united-search':{operation:'search',perform:run=>performUnitedSearchPrimitive(run.request as Parameters<typeof performUnitedSearchPrimitive>[0],run.client,run.signal,run.timeout===undefined?{}:{timeout:run.timeout})},
 // Delta's account check runs before and after the capture; `before` opens its own grant on this lane.
 'delta-dom-search':{operation:'search',async perform(run){
  const request=run.request as DeltaDomSearchRequest;
  // Signed out (expected null, route-search.ts): no account is read before or after.
  const checks=request.expected===null?deltaSignedOutChecks:deltaAccountChecks(deltaAccountAdapter,{client:run.client,profile:request.profile,expected:request.expected,operation:'search'});
  const grant=await run.client.open({classes:['tab','read','act','observe','request'],ttlMs:deltaSearchGrantMs+(run.timeout??120_000)});
  try{return await performDeltaPrimitiveSearch(request,grant,checks,run.signal,run.timeout);}
  finally{await grant.close().catch(()=>undefined);}
 }},
 check:{operation:'account',perform:laneAccount},
 manual:{operation:'account',perform:laneAccount},
 diagnose:{operation:'account',perform:laneAccount},
 recover:{operation:'login',perform:laneAccount},
};
/** The dispatching host. Its `wait` defers: a lane action waits for its lane inside `run`,
 * and a legacy action waits for the base-port host there, created once and kept until close. */
export function createLaneDispatchHost(connection:Connection,lanes:(source:FlightLaneSource)=>FlightLane|undefined,options:AccountHostOptions|undefined,
 legacy:()=>Promise<AccountHost>,dispatch:Partial<Record<BrowserRequest['action'],LaneEntry>>=laneDispatch,laneOptions:FlightLaneOptions={}):AccountHost {
 let base:Promise<AccountHost>|undefined,closed=false,running=false;
 const legacyHost=async(signal:AbortSignal)=>{
  const first=!base;base??=legacy();const host=await base;
  if(first)await host.wait(signal);
  return host;
 };
 // One operation on its source's lane: bound, connected and closed here.
 const withLane=async<T>(lane:FlightLane,operation:string,signal:AbortSignal,work:(client:PrimitiveClient,host:FlightLaneHost)=>Promise<T>):Promise<T>=>{
  if(running)throw new AccountHostError('busy');
  running=true;
  try{
   const host=await openFlightLane(connection,lane,{...laneOptions,...(options?.guard?{guard:options.guard}:{}),...(options?.leaseWaitMs!==undefined?{leaseWaitMs:options.leaseWaitMs}:{})});
   try{await host.wait(signal);return await work(await host.client(operation),host);}
   finally{await host.close();}
  }finally{running=false;}
 };
 const onLane=(entry:LaneEntry,lane:FlightLane,request:BrowserRequest,signal:AbortSignal,timeout:number|null|undefined,onReady:(()=>void)|undefined,runOptions:AccountRunOptions)=>
  withLane(lane,entry.operation,signal,async(client,host)=>{
   let withdraw:(()=>void)|undefined;
   try{
    const enters=laneEntry(request,()=>options?.credentials?.({source:host.source,relay:(frame,relaySignal)=>host.relay(frame,relaySignal)}));
    const result=await entry.perform({request,client,signal,timeout:timeout??undefined,options:runOptions,...enters,
     onVerificationReady:onReady&&(()=>{withdraw??=host.humanWait();try{onReady();}catch{/* best effort */}})});
    // A search result is built by its flow in this process, so no frame size applies. Its capture,
    // read from the page, gets its one check where the adapter turns it into a result
    // (united-normalize.ts, delta-normalize.ts); a malformed one fails there as UNEXPECTED_RESPONSE.
    if(entry.operation!=='search'&&!validResult(request,result,runOptions))throw new AccountHostError('invalid-response');
    return result;
   }finally{withdraw?.();}
  });
 const laneFor=(source:string)=>(flightLaneSources as readonly string[]).includes(source)?lanes(source as FlightLaneSource):undefined;
 return {
  wait:async signal=>{if(signal.aborted||closed)throw new AccountHostError('cancelled');},
  run:(async(request:BrowserRequest,signal:AbortSignal,timeout?:number|null,onReady?:()=>void,runOptions:AccountRunOptions={})=>{
   if(closed||signal.aborted)throw new AccountHostError('cancelled');
   const entry=dispatch[request.action],lane=entry&&laneFor(request.source);
   if(!entry||!lane){const host=await legacyHost(signal);return host.run(request,signal,timeout,onReady,runOptions);}
   return onLane(entry,lane,request,signal,timeout,onReady,runOptions);
  }) as AccountHost['run'],
  // The association proof on the source's lane (flow.ts `performPrimitiveAssociation`); a failure keeps
  // the association's closed boundary and cause, as the legacy operation reports it.
  associate:async(input,signal)=>{
   const lane=laneFor(input.source);
   if(!lane){const host=await legacyHost(signal);if(!host.associate)throw new AccountHostError('invalid-response');return host.associate(input,signal);}
   if(closed||signal.aborted)throw new AccountHostError('cancelled',{boundary:'request-validation',cause:'host-cancelled'});
   return withLane(lane,'account',signal,async client=>{
    let result:AssociationProof;
    try{result=await performPrimitiveAssociation(input,client,laneAccountAdapters[lane.source],signal);}
    catch(error){
     if(error instanceof AccountHostError)throw error;
     if(error instanceof AssociationCleanupUnconfirmed)throw new AccountHostError('invalid-response',{boundary:'operation-cleanup',cause:'unconfirmed'});
     throw new AccountHostError(signal.aborted?'cancelled':'invalid-response',associationFailure('workflow',error));
    }
    if(!validAssociationProof(result,input))throw new AccountHostError('invalid-response',{boundary:'proof-validation',cause:'invalid-proof'});
    return result;
   });
  },
  close:async()=>{closed=true;if(base)await (await base.catch(()=>undefined))?.close();},
 };
}
/** The source has no flight lane, or its lane disappeared during the operation. A pinned lane
 * host refuses with it instead of using the base-port host. */
export class LaneUnavailableError extends Error { constructor(){super('lane-unavailable');} }
/** A dispatching host pinned to one source's lane (a joint installation's credential recovery,
 * flight-harness/src/lane-recovery.ts). Only that source's lane actions run, each on the lane read
 * at that moment; every other request, an action without a lane performer, and a lane that is gone
 * refuse with `LaneUnavailableError`. It never creates the base-port host, so no request (and no
 * placeholder credential) can reach it. Credentials enter through `options.credentials`, by
 * default K's prepared channel for the operation's installation. */
export function createPinnedLaneHost(connection:Connection,source:FlightLaneSource,options:AccountHostOptions={},
 lanes:(source:FlightLaneSource)=>FlightLane|undefined=lane=>readFlightLane(lane,connection)):AccountHost {
 if(!lanes(source))throw new LaneUnavailableError();
 return createLaneDispatchHost(connection,lane=>lane===source?lanes(lane):undefined,{...options,credentials:options.credentials??preparedLaneCredentials(flightInstallation())},
  ()=>Promise.reject(new LaneUnavailableError()));
}
/** Alaska's seam (providers/alaska-search.ts `dependencies.primitives`): the lane's client
 * for one search, or undefined on an installation without lanes (the legacy path). The
 * search opens exactly one grant; closing it also closes the lane. */
export function flightPrimitives(source:FlightLaneSource,resolve:(connection:Connection)=>FlightLane|undefined=connection=>readFlightLane(source,connection),
 options:FlightLaneOptions&{connectMs?:number}={}):(connection:Connection)=>Promise<PrimitiveClient|undefined> {
 return async connection=>{
  const lane=resolve(connection);
  if(!lane)return undefined;
  const host=await openFlightLane(connection,lane,options);
  try{
   await host.wait(new AbortController().signal,options.connectMs);
   const client=await host.client('search');
   let opened=false;
   return {source:client.source,policyDigest:client.policyDigest,async open(grantOptions){
    if(opened)throw new AccountHostError('busy');
    opened=true;
    let grant:PrimitiveGrant;
    try{grant=await client.open(grantOptions);}catch(error){await host.close();throw error;}
    return {id:grant.id,deadline:grant.deadline,epoch:grant.epoch,call:grant.call.bind(grant),onEvent:listener=>grant.onEvent(listener),
     close:async()=>{try{return await grant.close();}finally{await host.close();}}};
   }};
  }catch(error){await host.close();throw error;}
 };
}
