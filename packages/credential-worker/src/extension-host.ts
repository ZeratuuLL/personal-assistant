import {validDeltaDomSearchRequest,validDeltaDomSearchResult,type DeltaDomSearchRequest,type DeltaDomSearchResult} from '../../browser-extension/src/delta-dom-search-protocol.js';
import {validUnitedSearchRequest,validUnitedSearchResult,type UnitedSearchRequest,type UnitedSearchResult} from '../../browser-extension/src/united-search-protocol.js';
import {validDeltaSearchRequest,validDeltaSearchResult,type DeltaSearchRequest,type DeltaSearchResult} from '../../browser-extension/src/delta-search-protocol.js';
import http from 'node:http';
import {randomBytes,timingSafeEqual} from 'node:crypto';
import {WebSocket,WebSocketServer} from 'ws';
import {binding,exactKeys} from '../../browser-extension/src/protocol.js';
import {validAccountRequest,validAccountCheck,validAccountResult,validAccountDiagnostic,type AccountDiagnostic,type AccountRequest,type AccountResult,type AccountCheck} from '../../browser-extension/src/account-protocol.js';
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
export async function createAccountHost(connection:Pick<Connection,'port'|'token'|'extensionId'> & {origin?:string}):Promise<AccountHost> {
 if(!Number.isInteger(connection.port)||connection.port<1024||connection.port>65535||!/^[a-f0-9]{64}$/.test(connection.token)||!/^[a-p]{32}$/.test(connection.extensionId))throw new AccountHostError('invalid-response');
 const origin=connection.origin??`chrome-extension://${connection.extensionId}`;
 if(connection.origin&&!/^moz-extension:\/\/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(origin))throw new AccountHostError('invalid-response');
 let browser:WebSocket|undefined,closed=false;
 let pending:{id:string;source:string;profile:string;action:BrowserRequest['action'];progress?:()=>void;resolve(value:BrowserResult):void;reject(error:AccountHostError):void}|undefined;
 const waiters=new Set<{resolve():void;reject(error:AccountHostError):void}>();
 const failure=(reason:AccountHostError['reason'])=>{
  const error=new AccountHostError(reason);pending?.reject(error);pending=undefined;
  for(const waiter of waiters)waiter.reject(error);
 };
 const server=http.createServer((req,res)=>{req.resume();res.writeHead(404,{'Cache-Control':'no-store'});res.end();});
 server.requestTimeout=5000;server.headersTimeout=5000;
 const maxSearchFrameBytes=1000000;
 const sockets=new WebSocketServer({noServer:true,maxPayload:maxSearchFrameBytes});
 server.on('upgrade',(req,socket,head)=>{
  if(req.url!=='/browser'||req.headers.host!==`127.0.0.1:${connection.port}`||req.headers.origin!==origin){socket.destroy();return;}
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
    const expected=binding();
    if(!value||typeof value!=='object'||Array.isArray(value)){ws.terminate();return;}
    const hello=value as Record<string,unknown>;
    // Authenticate before classifying a legacy schema as an update requirement.
    if(hello.type!=='hello'||typeof hello.token!=='string'||!/^[a-f0-9]{64}$/.test(hello.token)||!timingSafeEqual(Buffer.from(hello.token),Buffer.from(connection.token))){ws.terminate();return;}
    if(!exactKeys(hello,['type','token','version','capabilities'])||hello.version!==expected.version||JSON.stringify(hello.capabilities)!==JSON.stringify(expected.capabilities)){failure('reload-required');ws.terminate();return;}
    if(browser){ws.terminate();return;}
    ready=true;clearTimeout(deadline);browser=ws;ws.send(JSON.stringify({type:'ready'}));for(const waiter of waiters)waiter.resolve();return;
   }
   if(browser!==ws)return;
   if(exactKeys(value,['type'])&&value.type==='ping'){ws.send(JSON.stringify({type:'pong'}));return;}
   const current=pending;
   if(!current)return;
   try {
    if(!value||typeof value!=='object'||(value as {id?:unknown}).id!==current.id)return;
    const r=value as Record<string,unknown>;
    if(r.type==='account-progress'){
     if(!exactKeys(r,['type','id','source','profile','event'])||r.source!==current.source||r.profile!==current.profile||r.event!=='verification-ready'||!['recover','manual'].includes(current.action)||!current.progress)throw new AccountHostError('invalid-response');
     const progress=current.progress;current.progress=undefined;progress();return;
    }
    if(!exactKeys(r,['type','id','source','profile','ok',...(r.ok===true?['result']:[])])||r.type!=='account-result'||r.source!==current.source||r.profile!==current.profile||r.ok!==true||
      !(current.action==='delta-dom-search'?validDeltaDomSearchResult(r.result):current.action==='united-search'?validUnitedSearchResult(r.result):current.action==='delta-search'?validDeltaSearchResult(r.result):current.action==='diagnose'?validAccountDiagnostic(r.result):(current.action==='check'||current.action==='manual')?validAccountCheck(r.result):validAccountResult(r.result)))throw new AccountHostError('invalid-response');
    pending=undefined;current.resolve(r.result as BrowserResult);
   }catch{pending=undefined;current.reject(new AccountHostError('invalid-response'));ws.terminate();}
  });
  ws.on('error',()=>{});
  ws.on('close',()=>{clearTimeout(deadline);if(browser===ws){browser=undefined;failure('connection-required');}});
 });
 const close=async()=>{
  if(closed)return;closed=true;failure('cancelled');for(const socket of sockets.clients)socket.terminate();
  await new Promise<void>(resolve=>sockets.close(()=>resolve()));server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));
 };
 try {await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(connection.port,'127.0.0.1',()=>{server.off('error',reject);resolve();});});}
 catch {await close();throw new AccountHostError('busy');}
 return {close,
  wait:(signal,timeout=35000)=>new Promise<void>((resolve,reject)=>{
   if(signal.aborted||closed){reject(new AccountHostError('cancelled'));return;}
   if(browser?.readyState===WebSocket.OPEN){resolve();return;}
   const cleanup=()=>{clearTimeout(timer);waiters.delete(waiter);signal.removeEventListener('abort',abort);};
   const waiter={resolve:()=>{cleanup();resolve();},reject:(e:AccountHostError)=>{cleanup();reject(e);}};
   const abort=()=>waiter.reject(new AccountHostError('cancelled'));
   const timer=setTimeout(()=>waiter.reject(new AccountHostError('connection-required')),timeout);waiters.add(waiter);signal.addEventListener('abort',abort,{once:true});
  }),
  run:(request,signal,timeout=75000,onVerificationReady)=>new Promise((resolve,reject)=>{
   if(!validAccountRequest(request)&&!validDeltaSearchRequest(request)&&!validUnitedSearchRequest(request)&&!validDeltaDomSearchRequest(request)){reject(new AccountHostError('invalid-response'));return;}
   if(signal.aborted||closed){reject(new AccountHostError('cancelled'));return;}
   if(pending){reject(new AccountHostError('busy'));return;}
   if(browser?.readyState!==WebSocket.OPEN){reject(new AccountHostError('connection-required'));return;}
   const id=randomBytes(16).toString('hex');
   const cleanup=()=>{clearTimeout(timer);signal.removeEventListener('abort',abort);};
   const abort=()=>{const current=pending;if(current?.id===id){pending=undefined;current.reject(new AccountHostError('cancelled'));browser?.terminate();}};
   const timer=timeout===null?undefined:setTimeout(()=>{const current=pending;if(current?.id===id){pending=undefined;current.reject(new AccountHostError('timeout'));browser?.terminate();}},timeout);
   signal.addEventListener('abort',abort,{once:true});
   pending={id,source:request.source,profile:request.profile,action:request.action,progress:['recover','manual'].includes(request.action)&&onVerificationReady?()=>{clearTimeout(timer);onVerificationReady();}:undefined,resolve:v=>{cleanup();resolve(v as never);},reject:e=>{cleanup();reject(e);}};
   browser.send(JSON.stringify({type:'account-command',id,request}),error=>{if(error)failure('connection-required');});
  }),
 };
}
