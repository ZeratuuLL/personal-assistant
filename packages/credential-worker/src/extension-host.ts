import {firefoxModeCapability,firefoxModeAllows,validFirefoxMode,type FirefoxRuntimeMode} from '../../browser-extension/src/firefox-mode.js';
import {validDeltaDomSearchRequest,validDeltaDomSearchResult,type DeltaDomSearchRequest,type DeltaDomSearchResult} from '../../browser-extension/src/delta-dom-search-protocol.js';
import {validUnitedSearchRequest,validUnitedSearchResult,type UnitedSearchRequest,type UnitedSearchResult} from '../../browser-extension/src/united-search-protocol.js';
import {validDeltaSearchRequest,validDeltaSearchResult,type DeltaSearchRequest,type DeltaSearchResult} from '../../browser-extension/src/delta-search-protocol.js';
import http from 'node:http';
import {randomBytes,timingSafeEqual} from 'node:crypto';
import {WebSocket,WebSocketServer} from 'ws';
import {binding,exactKeys} from '../../browser-extension/src/protocol.js';
import {validAccountRequest,validAccountCheck,validAccountResultForRequest,validAccountDiagnostic,type AccountDiagnostic,type AccountRequest,type AccountResult,type AccountCheck} from '../../browser-extension/src/account-protocol.js';
import type {Connection} from '../../browser-extension/src/install.js';
export class AccountHostError extends Error {
 constructor(readonly reason:'busy'|'connection-required'|'reload-required'|'invalid-response'|'timeout'|'cancelled'){super(reason);}
}
type BrowserRequest=DeltaDomSearchRequest|AccountRequest|DeltaSearchRequest|UnitedSearchRequest;
type BrowserResult=DeltaDomSearchResult|AccountResult|AccountCheck|AccountDiagnostic|DeltaSearchResult|UnitedSearchResult;
export interface AccountHost {
 wait(signal:AbortSignal,timeout?:number):Promise<void>;
 run<R extends BrowserRequest>(request:R,signal:AbortSignal,timeout?:number|null,onVerificationReady?:()=>void):Promise<R extends {action:'delta-dom-search'}?DeltaDomSearchResult:R extends {action:'united-search'}?UnitedSearchResult:R extends {action:'delta-search'}?DeltaSearchResult:R extends {action:'diagnose'}?AccountDiagnostic:AccountResult|AccountCheck>;
 close():Promise<void>;
}
// The signed worker owns this listener. There is no HTTP API and no relay process
// between the Keychain helper's stdin pipe and the pinned browser extension.
export interface AccountHostOptions {prepare?:()=>Promise<void>;firefoxMode?:FirefoxRuntimeMode;onUncleanDisconnect?:()=>void;cleanupTimeoutMs?:number;routed?:true}
export async function createAccountHost(connection:Pick<Connection,'port'|'token'|'extensionId'> & {origin?:string},options:AccountHostOptions={}):Promise<AccountHost> {
 if(!Number.isInteger(connection.port)||connection.port<1024||connection.port>65535||!/^[a-f0-9]{64}$/.test(connection.token)||!/^[a-p]{32}$/.test(connection.extensionId))throw new AccountHostError('invalid-response');
 const origin=connection.origin??`chrome-extension://${connection.extensionId}`;
 if(connection.origin&&!/^moz-extension:\/\/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(origin))throw new AccountHostError('invalid-response');
 const firefoxMode=connection.origin?(options.firefoxMode??'headed'):undefined;
 const routed=options.routed===true,requiresCleanup=!!firefoxMode||routed;
 if((options.firefoxMode!==undefined&&!connection.origin)||(firefoxMode!==undefined&&!validFirefoxMode(firefoxMode)))throw new AccountHostError('invalid-response');
 let browser:WebSocket|undefined,closed=false,prepared=false;
 let lastFailure:AccountHostError|undefined;
 let pending:{id:string;source:string;profile:string;action:BrowserRequest['action'];request:BrowserRequest;verificationSeen?:boolean;stopReason?:'cancelled'|'timeout';cancel():void;settled:Promise<void>;progress?:()=>void;resolve(value:BrowserResult):void;reject(error:AccountHostError):void}|undefined;
 const markUnclean=()=>{if(firefoxMode){try{options.onUncleanDisconnect?.();}catch{/* The operation still fails; no cleanup success is reported. */}}};
 const waiters=new Set<{resolve():void;reject(error:AccountHostError):void}>();
 const failure=(reason:AccountHostError['reason'])=>{
  if(pending)markUnclean();
  const error=new AccountHostError(reason);lastFailure=error;pending?.reject(error);pending=undefined;
  for(const waiter of waiters)waiter.reject(error);
 };
 const server=http.createServer((req,res)=>{req.resume();res.writeHead(404,{'Cache-Control':'no-store'});res.end();});
 server.requestTimeout=5000;server.headersTimeout=5000;
 const maxSearchFrameBytes=1000000;
 const sockets=new WebSocketServer({noServer:true,maxPayload:maxSearchFrameBytes});
 server.on('upgrade',(req,socket,head)=>{
  if(!prepared||req.url!=='/browser'||req.headers.host!==`127.0.0.1:${connection.port}`||req.headers.origin!==origin){socket.destroy();return;}
  sockets.handleUpgrade(req,socket,head,ws=>sockets.emit('connection',ws));
 });
 sockets.on('connection',(ws:WebSocket)=>{
  let ready=false;const deadline=setTimeout(()=>ws.terminate(),3000);deadline.unref();
  ws.on('message',raw=>{
   const text=raw.toString();
   // United reserves space for this envelope below the same 1 MB wire cap.
   // Auth/control messages retain their smaller allowance; count UTF-8 bytes.
   if(Buffer.byteLength(text,'utf8')>(ready&&pending&&['delta-search','united-search','delta-dom-search'].includes(pending.action)?maxSearchFrameBytes:8192)){if(browser===ws)failure('invalid-response');ws.terminate();return;}
   let value:unknown;try{value=JSON.parse(text);}catch{ws.terminate();return;}
   if(!ready){
    const base=binding();
    const expected={...base,capabilities:firefoxMode?[...base.capabilities,firefoxModeCapability]:base.capabilities};
    if(!value||typeof value!=='object'||Array.isArray(value)){ws.terminate();return;}
    const hello=value as Record<string,unknown>;
    // Authenticate before classifying a legacy schema as an update requirement.
    if(hello.type!=='hello'||typeof hello.token!=='string'||!/^[a-f0-9]{64}$/.test(hello.token)||!timingSafeEqual(Buffer.from(hello.token),Buffer.from(connection.token))){ws.terminate();return;}
    if(!exactKeys(hello,['type','token','version','capabilities'])||hello.version!==expected.version||JSON.stringify(hello.capabilities)!==JSON.stringify(expected.capabilities)){failure('reload-required');ws.terminate();return;}
    if(browser){ws.terminate();return;}
    ready=true;clearTimeout(deadline);browser=ws;lastFailure=undefined;ws.send(JSON.stringify({type:'ready',...(firefoxMode?{runtimeMode:firefoxMode}:{})}));for(const waiter of waiters)waiter.resolve();return;
   }
   if(browser!==ws)return;
   if(exactKeys(value,['type'])&&value.type==='ping'){ws.send(JSON.stringify({type:'pong'}));return;}
   const current=pending;
   if(!current)return;
   try {
    if(!value||typeof value!=='object'||(value as {id?:unknown}).id!==current.id)return;
    const r=value as Record<string,unknown>;
    if(r.type==='account-progress'){
     if(current.stopReason)return;
     if(!exactKeys(r,['type','id','source','profile','event'])||r.source!==current.source||r.profile!==current.profile||r.event!=='verification-ready'||!['recover','manual'].includes(current.action)||!current.progress)throw new AccountHostError('invalid-response');
     const progress=current.progress;current.progress=undefined;current.verificationSeen=true;progress();return;
    }
    if(requiresCleanup&&r.type==='account-result'&&r.cleanupComplete!==true)throw new AccountHostError('invalid-response');
    if(current.stopReason&&exactKeys(r,['type','id','source','profile','ok',...(requiresCleanup?['cleanupComplete']:[]),...(r.ok===true?['result']:[])])&&r.type==='account-result'&&r.source===current.source&&r.profile===current.profile){
     pending=undefined;current.reject(new AccountHostError(current.stopReason));return;
    }
    if(!exactKeys(r,['type','id','source','profile','ok',...(requiresCleanup?['cleanupComplete']:[]),...(r.ok===true?['result']:[])])||r.type!=='account-result'||r.source!==current.source||r.profile!==current.profile||r.ok!==true||
      !(current.action==='delta-dom-search'?validDeltaDomSearchResult(r.result):current.action==='united-search'?validUnitedSearchResult(r.result):current.action==='delta-search'?validDeltaSearchResult(r.result):current.action==='diagnose'?validAccountDiagnostic(r.result):(current.action==='check'||current.action==='manual')?validAccountCheck(r.result):validAccountResultForRequest(r.result,current.request as AccountRequest)))throw new AccountHostError('invalid-response');
    if(routed&&current.action==='recover'&&current.verificationSeen&&(r.result as {human?:unknown}).human==='none')throw new AccountHostError('invalid-response');
    pending=undefined;current.resolve(r.result as BrowserResult);
   }catch{markUnclean();pending=undefined;current.reject(new AccountHostError('invalid-response'));ws.terminate();}
  });
  ws.on('error',()=>{});
  ws.on('close',()=>{clearTimeout(deadline);if(browser===ws){browser=undefined;failure('connection-required');}});
 });
 const close=async()=>{
  if(closed)return;
  if(requiresCleanup&&pending){const finishing=pending;finishing.cancel();await finishing.settled;}
  closed=true;failure('cancelled');for(const socket of sockets.clients)socket.terminate();
  await new Promise<void>(resolve=>sockets.close(()=>resolve()));server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));
 };
 try {await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(connection.port,'127.0.0.1',()=>{server.off('error',reject);resolve();});});}
 catch {await close();throw new AccountHostError('busy');}
 // Binding the exclusive device port is the runtime lease. Preparation may
 // restart only an idle managed browser. Pre-prepare sockets are never accepted.
 try {await options.prepare?.();prepared=true;}catch(error){await close();throw error;}
 return {close,
  wait:(signal,timeout=35000)=>new Promise<void>((resolve,reject)=>{
   if(signal.aborted||closed){reject(new AccountHostError('cancelled'));return;}
   if(lastFailure){reject(lastFailure);return;}
   if(browser?.readyState===WebSocket.OPEN){resolve();return;}
   const cleanup=()=>{clearTimeout(timer);waiters.delete(waiter);signal.removeEventListener('abort',abort);};
   const waiter={resolve:()=>{cleanup();resolve();},reject:(e:AccountHostError)=>{cleanup();reject(e);}};
   const abort=()=>waiter.reject(new AccountHostError('cancelled'));
   const timer=setTimeout(()=>waiter.reject(new AccountHostError('connection-required')),timeout);waiters.add(waiter);signal.addEventListener('abort',abort,{once:true});
  }),
  run:(request,signal,timeout=75000,onVerificationReady)=>new Promise((resolve,reject)=>{
   if(!validAccountRequest(request)&&!validDeltaSearchRequest(request)&&!validUnitedSearchRequest(request)&&!validDeltaDomSearchRequest(request)){reject(new AccountHostError('invalid-response'));return;}
   if(signal.aborted||closed){reject(new AccountHostError('cancelled'));return;}
   if(request.action==='recover'&&request.humanPolicy!==undefined&&!routed){reject(new AccountHostError('invalid-response'));return;}
   if(request.action==='recover'&&routed&&request.humanPolicy===undefined){reject(new AccountHostError('invalid-response'));return;}
   if(firefoxMode&&!firefoxModeAllows(firefoxMode,request)){reject(new AccountHostError('invalid-response'));return;}
   if(pending){reject(new AccountHostError('busy'));return;}
   if(browser?.readyState!==WebSocket.OPEN){reject(new AccountHostError('connection-required'));return;}
   const id=randomBytes(16).toString('hex');
   let cleanupTimer:ReturnType<typeof setTimeout>|undefined;
   const cleanup=()=>{clearTimeout(timer);clearTimeout(cleanupTimer);signal.removeEventListener('abort',abort);};
   const stop=(reason:'cancelled'|'timeout')=>{const current=pending;if(current?.id!==id)return;
    if(requiresCleanup&&browser?.readyState===WebSocket.OPEN){
     // The final response follows awaited owned-tab cleanup. Keep the listener
     // (and caller's promise) until then, so the next operation cannot restart it.
     if(current.stopReason)return;current.stopReason=reason;clearTimeout(timer);
     cleanupTimer=setTimeout(()=>{if(pending?.id===id){failure('connection-required');browser?.terminate();}},options.cleanupTimeoutMs??15000);
     browser.send(JSON.stringify({type:'account-cancel',id,source:request.source,profile:request.profile,...(firefoxMode?{runtimeMode:firefoxMode}:{})}),error=>{if(error)failure('connection-required');});return;
    }
    pending=undefined;current.reject(new AccountHostError(reason));browser?.terminate();
   };
   const abort=()=>stop('cancelled');
   const timer=timeout===null?undefined:setTimeout(()=>stop('timeout'),timeout);
   signal.addEventListener('abort',abort,{once:true});
   let finish!:()=>void;const settled=new Promise<void>(resolve=>{finish=resolve;});
   pending={id,cancel:abort,settled,source:request.source,profile:request.profile,action:request.action,request,progress:['recover','manual'].includes(request.action)&&onVerificationReady?()=>{clearTimeout(timer);onVerificationReady();}:undefined,resolve:v=>{cleanup();finish();resolve(v as never);},reject:e=>{cleanup();finish();reject(e);}};
   browser.send(JSON.stringify({type:'account-command',id,request,...(firefoxMode?{runtimeMode:firefoxMode}:{}),...(routed?{routingVersion:1}:{})}),error=>{if(error)failure('connection-required');});
  }),
 };
}
