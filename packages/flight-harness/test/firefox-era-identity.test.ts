// The identity read that survives the removal of Firefox support: a profile once
// bound through Firefox keeps that binding as an expected identity on the Chrome
// route. These cases run a Chrome check, search and recovery over real files with
// the real readers; only the account host is a double. HOME points at a scratch
// folder outside any checkout before a harness module loads, so the default
// Chrome and former state folders are synthetic and the device's are never read.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {generateKeyPairSync} from 'node:crypto';
import type {AccountHost} from '../../credential-worker/src/extension-host.js';
import type {ExtensionBinding} from '../src/extension-binding.js';
import type {FlightSearch} from '../src/types.js';
import type {RecoveryEvent} from '../../credential-worker/src/outcome.js';

// The readers refuse any state folder inside a Git checkout, so the scratch home
// cannot live under the checkout's .dev folder. It is a uniquely named folder of
// its own beside the device's state, created here and removed afterwards; no
// sibling of it is opened, changed or removed.
const scratchParent=path.join(os.homedir(),'Library','Application Support','Personal Assistant','.test-scratch');
const home=path.join(scratchParent,`firefox-era-identity-${process.pid}-${Date.now()}`);
fs.mkdirSync(home,{recursive:true,mode:0o700});
process.env.HOME=home;
test.after(()=>{
 fs.rmSync(home,{recursive:true,force:true});
 // Drop the shared parent only when this run left it empty.
 try{fs.rmdirSync(scratchParent);}catch{/* another run is using it */}
});

const {extensionId,defaultStateRoot}=await import('../../browser-extension/src/install.js');
const {ProfileStore}=await import('../src/profile.js');
const {identityDigest}=await import('../src/account-binding.js');
const {defaultFormerRoot}=await import('../src/former-identity.js');
const {routedSession}=await import('../src/providers/routed-session.js');
const {searchDeltaDom}=await import('../src/providers/delta-dom-search.js');
const {searchUnited}=await import('../src/providers/united-search.js');
const {recoverRoutedExtensionAccount}=await import('../../credential-worker/src/routed-extension-recovery.js');
const {recoverExtensionAccount}=await import('../../credential-worker/src/extension-recovery.js');

const key=()=>generateKeyPairSync('rsa',{modulusLength:2048,publicKeyEncoding:{type:'spki',format:'der'},privateKeyEncoding:{type:'pkcs8',format:'der'}}).publicKey.toString('base64');
const keys={chrome:key(),former:key()};
const chromeRoot=defaultStateRoot(),formerRoot=defaultFormerRoot(),uuid='11111111-2222-4333-8444-555555555555';
assert.ok(chromeRoot.startsWith(home)&&formerRoot.startsWith(home));
const identity='SYNTHETIC_ACCOUNT_A',credential=()=>({username:'SYNTHETIC',password:'SYNTHETIC'});
const proofOf=(binding:ExtensionBinding)=>({salt:binding.salt,identityDigest:binding.identityDigest});
function snapshot(root:string):unknown[] {
 if(!fs.existsSync(root))return ['absent'];
 return fs.readdirSync(root).sort().map(name=>{
  const file=path.join(root,name),stat=fs.lstatSync(file);
  return [name,stat.mode,stat.mtimeMs,stat.isDirectory()?snapshot(file):fs.readFileSync(file,'utf8')];
 });
}
let profiles=0;
function fixture(source:'delta'|'united',has:{chrome?:boolean;former?:boolean}) {
 for(const root of [chromeRoot,formerRoot]){fs.rmSync(root,{recursive:true,force:true});fs.mkdirSync(path.join(root,'extension'),{recursive:true,mode:0o700});fs.chmodSync(root,0o700);}
 fs.chmodSync(path.dirname(chromeRoot),0o700);
 fs.writeFileSync(path.join(chromeRoot,'connection.json'),JSON.stringify({version:2,token:'1'.repeat(64),port:12345,publicKey:keys.chrome,extensionId:extensionId(keys.chrome),extensionDirectory:'extension'}),{mode:0o600});
 const formerConnection=path.join(formerRoot,'connection.json');
 fs.writeFileSync(formerConnection,JSON.stringify({version:2,token:'2'.repeat(64),port:12346,publicKey:keys.former,extensionId:extensionId(keys.former),extensionDirectory:'extension',origin:'moz-extension://'+uuid,uuid,gecko:'personal-assistant@local.invalid'}),{mode:0o600});
 const store=new ProfileStore(path.join(home,'profiles-'+(++profiles)));store.create(source,'fixture');
 const directory=store.require(source,'fixture');
 const write=(kind:'chrome'|'former',who=identity):ExtensionBinding=>{
  const salt=(kind==='chrome'?'a':'b').repeat(64);
  const binding:ExtensionBinding={version:2,transport:'extension',source,profile:'fixture',extensionId:extensionId(keys[kind]),salt,identityDigest:identityDigest(salt,who),establishedAt:123456789};
  fs.writeFileSync(path.join(directory,kind==='chrome'?'.extension-account-binding.json':'.firefox-account-binding.json'),JSON.stringify(binding),{mode:0o600});return binding;
 };
 const chrome=has.chrome?write('chrome'):undefined,former=has.former?write('former'):undefined;
 const requests:Record<string,unknown>[]=[],connections:Record<string,unknown>[]=[];
 let reply:(request:Record<string,unknown>)=>unknown=request=>request.action==='check'?{status:'authenticated',verified:true}:{status:'search-error',reason:'no-results'};
 const host=(async(connection:Record<string,unknown>)=>{
  connections.push(connection);
  return {wait:async()=>{},close:async()=>{},run:async(request:Record<string,unknown>)=>{requests.push(request);return reply(request);}} as unknown as AccountHost;
 }) as unknown as typeof import('../../credential-worker/src/extension-host.js').createAccountHost;
 const query:FlightSearch={provider:source,profile:'fixture',origin:'SEA',destination:'SFO',depart:'2099-02-02',returnDate:'2099-02-09',adults:1,children:0,points:false};
 const operations={
  check:()=>routedSession(source,store,{host,step:()=>{},record:()=>{}}).checkAuthentication('fixture'),
  search:()=>(source==='delta'?searchDeltaDom:searchUnited)(query,store,{host,routed:true}),
  recovery:async()=>{
   const events:RecoveryEvent[]=[];
   const recovered=await recoverRoutedExtensionAccount(directory,source,'fixture',credential(),new AbortController().signal,{browser:'chrome',humanPolicy:'allow'},event=>events.push(event),undefined,{host});
   return {...recovered,events};
  },
 };
 return {store,directory,formerConnection,chrome,former,write,requests,connections,operations,setReply:(next:typeof reply)=>{reply=next;},
  state:()=>[snapshot(directory),snapshot(formerRoot),snapshot(chromeRoot)]};
}
const authenticatedRecovery=(who=identity)=>()=>({status:'authenticated',identity:who,passwordAttempted:false,passwordSubmission:false,cleanup:'confirmed',human:'none'});

for(const source of ['delta','united'] as const){
 test(`${source}: a Chrome check, search and recovery each send the Firefox-era identity as the second expected identity`,async()=>{
  for(const operation of ['check','search','recovery'] as const){
   const f=fixture(source,{chrome:true,former:true}),before=f.state();
   if(operation==='recovery')f.setReply(authenticatedRecovery());
   await f.operations[operation]();
   assert.equal(f.requests.length,1);
   assert.deepEqual(f.requests[0]!.expected,proofOf(f.chrome!));assert.deepEqual(f.requests[0]!.secondaryExpected,proofOf(f.former!));
   assert.equal(f.connections[0]!.port,12345,'The request goes to Chrome');assert.equal('origin' in f.connections[0]!,false);
   if(operation==='recovery')assert.deepEqual([f.requests[0]!.action,f.requests[0]!.humanPolicy],['recover','allow']);
   assert.deepEqual(f.state(),before,'Profile, former folder and Chrome state are byte-identical');
  }
 });
 test(`${source}: a Firefox-era binding alone is the expected identity, and a first Chrome sign-in records it`,async()=>{
  for(const operation of ['check','search'] as const){
   const f=fixture(source,{former:true}),before=f.state();
   await f.operations[operation]();
   assert.deepEqual(f.requests[0]!.expected,proofOf(f.former!));assert.equal('secondaryExpected' in f.requests[0]!,false);
   assert.deepEqual(f.state(),before);
  }
  const f=fixture(source,{former:true}),formerBefore=[snapshot(defaultFormerRoot()),fs.readFileSync(path.join(f.directory,'.firefox-account-binding.json'),'utf8')];
  f.setReply(authenticatedRecovery());
  const recovered=await f.operations.recovery();
  assert.equal(recovered.result,'authenticated');assert.ok(recovered.events.includes('account-bound'));
  assert.deepEqual(f.requests[0]!.expected,proofOf(f.former!));
  const created=JSON.parse(fs.readFileSync(path.join(f.directory,'.extension-account-binding.json'),'utf8')) as ExtensionBinding;
  assert.equal(created.extensionId,extensionId(keys.chrome));assert.equal(created.identityDigest,identityDigest(created.salt,identity),'The Chrome binding carries the Firefox-era identity');
  assert.deepEqual([snapshot(defaultFormerRoot()),fs.readFileSync(path.join(f.directory,'.firefox-account-binding.json'),'utf8')],formerBefore);
  // A different account is refused and nothing is bound.
  const g=fixture(source,{former:true});g.setReply(authenticatedRecovery('SYNTHETIC_ACCOUNT_B'));
  const refused=await g.operations.recovery();
  assert.equal(refused.result,'failed');assert.equal(refused.evidence.disposition,'trust-failure');assert.ok(refused.events.includes('account-mismatch'));
  assert.equal(fs.existsSync(path.join(g.directory,'.extension-account-binding.json')),false);
 });
 test(`${source}: a malformed Firefox-era binding, or one whose connection file is missing, stops every Chrome request`,async()=>{
  for(const damage of ['malformed-binding','missing-connection','missing-folder'] as const)for(const chrome of [true,false])for(const operation of ['check','search','recovery'] as const){
   const f=fixture(source,{chrome,former:true});
   if(damage==='malformed-binding')fs.writeFileSync(path.join(f.directory,'.firefox-account-binding.json'),'malformed',{mode:0o600});
   else if(damage==='missing-connection')fs.rmSync(f.formerConnection);
   else fs.rmSync(defaultFormerRoot(),{recursive:true});
   const before=f.state();
   if(operation==='recovery'){
    const recovered=await f.operations.recovery();
    // The worker reports an invalid binding as a trust failure, as it does today.
    assert.equal(recovered.result,'failed');assert.equal(recovered.evidence.disposition,'trust-failure');
    assert.equal(recovered.evidence.passwordSubmission,false);
   }else await assert.rejects(f.operations[operation](),{code:'ACCOUNT_BINDING_INVALID'});
   assert.deepEqual(f.requests,[],'No request reaches the browser');assert.deepEqual(f.connections,[]);
   assert.deepEqual(f.state(),before);
  }
 });
 test(`${source}: a saved Firefox browser choice is not opened and stays byte-identical`,async t=>{
  for(const contents of [JSON.stringify({version:1,browser:'firefox'})+'\n','malformed'])for(const operation of ['check','search','recovery'] as const){
   const f=fixture(source,{chrome:true}),selector=path.join(f.directory,'.browser-transport.json');
   fs.writeFileSync(selector,contents,{mode:0o600});const before=f.state();
   if(operation==='recovery')f.setReply(authenticatedRecovery());
   const seen:string[]=[];
   for(const name of ['openSync','readFileSync','lstatSync','statSync','existsSync','accessSync'] as const){
    const original=fs[name] as (...args:unknown[])=>unknown;
    t.mock.method(fs,name,(...args:unknown[])=>{if(String(args[0])===selector)seen.push(name);return original.apply(fs,args);});
   }
   try{await f.operations[operation]();}finally{t.mock.restoreAll();}
   assert.deepEqual(seen,[],'The saved choice is not opened');
   assert.equal(f.requests.length,1);assert.equal(f.connections[0]!.port,12345,'Chrome, whatever the saved choice says');
   assert.equal(fs.readFileSync(selector,'utf8'),contents);assert.deepEqual(f.state(),before);
  }
 });
 test(`${source}: the worker's route-less recovery keeps the same check and ignores a saved Firefox choice`,async()=>{
  const cancelled=new AbortController();cancelled.abort();
  const f=fixture(source,{chrome:true,former:true}),selector=path.join(f.directory,'.browser-transport.json');
  fs.writeFileSync(selector,JSON.stringify({version:1,browser:'firefox'}),{mode:0o600});
  // Uses a free port: this path builds the real host, which the cancelled signal stops at once.
  const port=await new Promise<number>(resolve=>{const server=net.createServer();server.listen(0,'127.0.0.1',()=>{const value=(server.address() as net.AddressInfo).port;server.close(()=>resolve(value));});});
  const file=path.join(defaultStateRoot(),'connection.json');fs.writeFileSync(file,JSON.stringify({...JSON.parse(fs.readFileSync(file,'utf8')),port}),{mode:0o600});
  const before=f.state();
  assert.equal(await recoverExtensionAccount(f.directory,source,'fixture',credential(),cancelled.signal,()=>{}),'failed');
  assert.deepEqual(f.state(),before);
  fs.writeFileSync(path.join(f.directory,'.firefox-account-binding.json'),'malformed',{mode:0o600});
  await assert.rejects(recoverExtensionAccount(f.directory,source,'fixture',credential(),cancelled.signal,()=>{}),{code:'ACCOUNT_BINDING_INVALID'});
 });
}
