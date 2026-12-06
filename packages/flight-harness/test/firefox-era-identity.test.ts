// The identity read that survives the removal of Firefox support: a profile once
// bound through Firefox keeps that binding as an expected identity on the Chrome
// route. These cases run a Chrome check and a recovery over real files with
// the real readers; only the account host is a double. HOME points at a scratch
// folder outside any checkout before a harness module loads, so the default
// Chrome and former state folders are synthetic and the device's are never read.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {generateKeyPairSync} from 'node:crypto';
import type {AccountHost} from '../../credential-worker/src/extension-host.js';
import type {ExtensionBinding} from '../src/extension-binding.js';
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
const {recoverRoutedExtensionAccount}=await import('../../credential-worker/src/routed-extension-recovery.js');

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
 const operations={
  check:()=>routedSession(source,store,{host,step:()=>{},record:()=>{}}).checkAuthentication('fixture'),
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

test('a Chrome check sends the Firefox-era identity as the second expected identity and changes no file',async()=>{
 const f=fixture('delta',{chrome:true,former:true}),before=f.state();
 await f.operations.check();
 assert.equal(f.requests.length,1);
 assert.deepEqual(f.requests[0]!.expected,proofOf(f.chrome!));assert.deepEqual(f.requests[0]!.secondaryExpected,proofOf(f.former!));
 assert.equal(f.connections[0]!.port,12345,'The request goes to Chrome');
 assert.deepEqual(f.state(),before,'Profile, former folder and Chrome state are byte-identical');
});
test('with only a Firefox-era binding, a different account at the first Chrome sign-in is refused and nothing is bound',async()=>{
 const f=fixture('delta',{former:true});f.setReply(authenticatedRecovery('SYNTHETIC_ACCOUNT_B'));
 const refused=await f.operations.recovery();
 assert.deepEqual(f.requests[0]!.expected,proofOf(f.former!));
 assert.equal(refused.result,'failed');assert.equal(refused.evidence.disposition,'trust-failure');assert.ok(refused.events.includes('account-mismatch'));
 assert.equal(fs.existsSync(path.join(f.directory,'.extension-account-binding.json')),false);
});
