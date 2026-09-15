import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {createHash,webcrypto} from 'node:crypto';
import {build} from 'esbuild';

function deferred(){let resolve!:()=>void;const promise=new Promise<void>(r=>{resolve=r;});return {promise,resolve};}
const turn=()=>new Promise<void>(resolve=>setImmediate(resolve));
const identity='SYNTHETIC_ROUTED_CHROME_ACCOUNT',salt='a'.repeat(64);
const proof={salt,identityDigest:createHash('sha256').update(salt+'\0'+identity).digest('hex')};
let bundle:Promise<string>|undefined;
function workerBundle(){return bundle??=build({entryPoints:['packages/browser-extension/src/worker.ts'],bundle:true,write:false,platform:'browser',format:'iife',target:'chrome120',define:{PA_FIREFOX:'false'},logLevel:'silent'}).then(result=>result.outputFiles[0]!.text);}

// The actual packaged worker runs against synthetic native APIs in an isolated
// VM. No browser, installed extension, provider or device state is contacted.
async function fixture(options:{create?:'reject'|'missing-id';removeRejects?:boolean;holdNavigation?:boolean;holdRemoval?:boolean}={}){
 const sent:Record<string,any>[]=[],calls:string[]=[],timers=new Set<ReturnType<typeof setTimeout>>();
 let socket!:Socket,url='about:blank',removing=false;
 const navigation=deferred(),navigationGate=deferred(),removal=deferred(),removalGate=deferred();
 const event={addListener(){},removeListener(){}};
 class Socket {
  static CONNECTING=0;static OPEN=1;readyState=1;
  onopen!:()=>void;onmessage!:(event:{data:string})=>Promise<void>;
  constructor(){socket=this;}send(text:string){sent.push(JSON.parse(text));}
 }
 const chrome={
  action:{setBadgeText:async()=>{}},permissions:{contains:async()=>true},
  windows:{getAll:async()=>[{id:1,type:'normal'}],update:async()=>{assert.fail('a check never focuses a browser window');}},
  runtime:{onInstalled:event,onStartup:event},alarms:{get:async()=>({}),create:async()=>{},onAlarm:event},
  tabs:{onUpdated:event,
   create:async()=>{calls.push('create');if(options.create==='reject')throw Error('synthetic lost create reply');return options.create==='missing-id'?{}:{id:2,windowId:1};},
   update:async(id:number,change:{url?:string})=>{calls.push('update');if(change.url)url=change.url;navigation.resolve();if(options.holdNavigation)await navigationGate.promise;return {id,windowId:1,url};},
   get:async(id:number)=>{calls.push('get');if(removing&&options.removeRejects)throw Error('synthetic lookup failure');return {id,windowId:1,url};},
   remove:async()=>{calls.push('remove');removing=true;removal.resolve();if(options.holdRemoval)await removalGate.promise;if(options.removeRejects)throw Error('synthetic lost remove reply');},
  },
  scripting:{executeScript:async(options:{func:Function;args:unknown[]})=>{
   calls.push('script');let result:unknown;
   if(options.func.name==='documentReadiness')result='ready';
   else if(options.func.name==='airlineIdentity'&&options.args[1]==='install')result={installed:true};
   else if(options.func.name==='airlineIdentity'&&['read','observe'].includes(String(options.args[1])))result={state:'authenticated',identity};
   else assert.fail('unexpected page action: '+options.func.name);
   return [{result,documentId:'synthetic-document'}];
  }},
 };
 vm.runInNewContext(await workerBundle(),{
  chrome,BRIDGE:{url:'ws://127.0.0.1:45678/browser',token:'a'.repeat(64)},importScripts(){},WebSocket:Socket,
  URL,AbortSignal,AbortController,TextDecoder,TextEncoder,performance,crypto:webcrypto,
  setInterval:()=>1,clearInterval(){},setTimeout:(fn:()=>void,ms:number)=>{const timer=setTimeout(fn,ms);timers.add(timer);return timer;},clearTimeout,
 });
 await turn();socket.onopen();
 const receive=(message:unknown)=>socket.onmessage({data:JSON.stringify(message)});
 await receive({type:'ready'});
 const scope={id:'b'.repeat(32),source:'delta',profile:'fixture'};
 const command={type:'account-command',id:scope.id,routingVersion:1,request:{action:'check',source:scope.source,profile:scope.profile,expected:proof}};
 return {sent,calls,receive,scope,command,navigation,navigationGate,removal,removalGate,
  cleanup(){navigationGate.resolve();removalGate.resolve();for(const timer of timers)clearTimeout(timer);}};
}

for(const create of ['reject','missing-id'] as const)test('packaged routed Chrome preserves uncertain creation: '+create,{timeout:5000},async t=>{
 const f=await fixture({create});t.after(()=>f.cleanup());
 await f.receive(f.command);
 const routed=f.sent.at(-1)!;
 assert.equal(routed.type,'account-result');assert.equal(routed.cleanupComplete,false);
 assert.equal(routed.id,f.scope.id);assert.equal(routed.source,'delta');assert.equal(routed.profile,'fixture');
 assert.deepEqual(f.calls,['create']);
 const {routingVersion,...legacy}=f.command;
 await f.receive({...legacy,id:'c'.repeat(32)});
 const legacyResult=f.sent.at(-1)!;
 assert.deepEqual(Object.keys(legacyResult).sort(),['id','ok','profile','result','source','type']);
 assert.equal(Object.hasOwn(legacyResult,'cleanupComplete'),false);
 assert.deepEqual(f.calls,['create','create']);
 assert.equal(f.sent.filter(message=>message.type==='account-progress').length,0);
});

test('packaged routed Chrome returns a verified check only with acknowledged tab removal',{timeout:5000},async t=>{
 const f=await fixture({holdRemoval:true});t.after(()=>f.cleanup());
 let settled=false;const operation=f.receive(f.command).then(()=>{settled=true;});
 await f.removal.promise;await turn();
 assert.equal(settled,false);assert.equal(f.sent.filter(message=>message.type==='account-result').length,0);
 f.removalGate.resolve();await operation;
 const result=f.sent.at(-1)!;
 assert.equal(result.cleanupComplete,true);assert.equal(result.ok,true);assert.deepEqual(result.result,{status:'authenticated',verified:true});
 assert.equal(f.calls.filter(call=>call==='create').length,1);assert.equal(f.calls.filter(call=>call==='remove').length,1);
 assert.doesNotMatch(JSON.stringify(result),/SYNTHETIC_ROUTED_CHROME_ACCOUNT/);
});

test('packaged routed Chrome does not infer cleanup from swallowed remove and lookup failures',{timeout:5000},async t=>{
 const f=await fixture({removeRejects:true});t.after(()=>f.cleanup());
 await f.receive(f.command);
 const result=f.sent.at(-1)!;
 assert.equal(result.type,'account-result');assert.equal(result.cleanupComplete,false);
 assert.deepEqual(f.calls.slice(-2),['remove','get']);
 assert.equal(f.calls.filter(call=>call==='create').length,1);assert.equal(f.calls.filter(call=>call==='remove').length,1);
});

for(const removeRejects of [false,true])test('packaged routed Chrome cancellation is exact and waits for cleanup: '+(removeRejects?'lost reply':'acknowledged'),{timeout:5000},async t=>{
 const f=await fixture({holdNavigation:true,holdRemoval:true,removeRejects});t.after(()=>f.cleanup());
 let settled=false;const operation=f.receive(f.command).then(()=>{settled=true;});
 await f.navigation.promise;
 for(const change of [{id:'c'.repeat(32)},{source:'united'},{profile:'other'},{runtimeMode:'headed'},{routingVersion:1}]){
  await f.receive({type:'account-cancel',...f.scope,...change});
  assert.equal(f.calls.includes('remove'),false,'a different scope or extra envelope field must not cancel');
 }
 await f.receive({type:'account-cancel',...f.scope});await f.removal.promise;
 f.navigationGate.resolve();await turn();
 assert.equal(settled,false);assert.equal(f.sent.filter(message=>message.type==='account-result').length,0);
 f.removalGate.resolve();await operation;
 const result=f.sent.at(-1)!;
 assert.equal(result.type,'account-result');assert.equal(result.cleanupComplete,!removeRejects);
 assert.equal(f.calls.filter(call=>call==='create').length,1);assert.equal(f.calls.filter(call=>call==='remove').length,1);
 assert.equal(f.calls.includes('script'),false);assert.equal(f.sent.filter(message=>message.type==='account-progress').length,0);
});
