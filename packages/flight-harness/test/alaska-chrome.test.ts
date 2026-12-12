// Alaska in the everyday Chrome: routing, the identity a profile established in
// its former managed browser, the search path and the absence of any managed
// launch. A Chrome check, search and recovery run over real files with the real
// readers; only the account host is a double. HOME points at a scratch folder
// outside any checkout before a harness module loads, so no device state is read.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash,generateKeyPairSync} from 'node:crypto';
import type {AccountHost} from '../../credential-worker/src/extension-host.js';
import type {ExtensionBinding} from '../src/extension-binding.js';
import type {AccountBinding} from '../src/account-binding.js';
import type {FlightSearch} from '../src/types.js';
import type {RecoveryEvent} from '../../credential-worker/src/outcome.js';

// The readers refuse any state folder inside a Git checkout, so the scratch home
// is a uniquely named folder of its own beside the device's state, created here
// and removed afterwards; no sibling of it is opened, changed or removed.
const scratchParent=path.join(os.homedir(),'Library','Application Support','Personal Assistant','.test-scratch');
const home=path.join(scratchParent,`alaska-chrome-${process.pid}-${Date.now()}`);
fs.mkdirSync(home,{recursive:true,mode:0o700});
process.env.HOME=home;
test.after(()=>{
 fs.rmSync(home,{recursive:true,force:true});
 try{fs.rmdirSync(scratchParent);}catch{/* another run is using it */}
});

const {extensionId,defaultStateRoot}=await import('../../browser-extension/src/install.js');
const {ProfileStore}=await import('../src/profile.js');
const {identityDigest,establishAccountBinding,newAccountCandidate}=await import('../src/account-binding.js');
const {readAccountProofs,readAccountConnection}=await import('../src/browser-transport.js');
const {routedSession}=await import('../src/providers/routed-session.js');
const {searchAlaska}=await import('../src/providers/alaska-search.js');
const {parseAlaskaResponse,parseAlaskaReturns}=await import('../src/providers/alaska-response.js');
const {validAlaskaSearchRequest}=await import('../../browser-extension/src/alaska-search-protocol.js');
const {routePolicy}=await import('../src/provider-routes.js');
const {routedSearch}=await import('../src/route-search.js');
const {adapterFor}=await import('../src/providers/registry.js');
const {recoverRoutedExtensionAccount}=await import('../../credential-worker/src/routed-extension-recovery.js');

const key=generateKeyPairSync('rsa',{modulusLength:2048,publicKeyEncoding:{type:'spki',format:'der'},privateKeyEncoding:{type:'pkcs8',format:'der'}}).publicKey.toString('base64');
const chromeRoot=defaultStateRoot();assert.ok(chromeRoot.startsWith(home));
const identity='SYNTHETIC_PERSON_A',credential=()=>({username:'SYNTHETIC',password:'SYNTHETIC'});
const proofOf=(binding:{salt:string;identityDigest:string})=>({salt:binding.salt,identityDigest:binding.identityDigest});
const initialRaw=fs.readFileSync(new URL('./fixtures/alaska-roundtrip.ndjson',import.meta.url),'utf8');
const returnRaw=fs.readFileSync(new URL('./fixtures/alaska-return-results.json',import.meta.url),'utf8');
const query:FlightSearch={provider:'alaska',profile:'fixture',origin:'SEA',destination:'SFO',depart:'2026-09-06',returnDate:'2026-09-10',adults:1,children:0,points:false};
const chosen:FlightSearch={...query,outboundFlight:'AS725',outboundFare:'Main'};

// The old managed artifacts: what no Alaska command may write after the move.
function managedArtifacts(directory:string):unknown[] {
 const walk=(root:string):unknown[]=>fs.readdirSync(root).sort().map(name=>{
  const file=path.join(root,name),stat=fs.lstatSync(file);
  return [name,stat.mode,stat.mtimeMs,stat.isDirectory()?walk(file):createHash('sha256').update(fs.readFileSync(file)).digest('hex')];
 });
 const cache=path.join(directory,'.flight-cache');
 return fs.readdirSync(directory).sort().filter(name=>name==='.account-binding.json'||name==='.harness-profile.json'||name.startsWith('.account-session-')).map(name=>{
  const file=path.join(directory,name),stat=fs.lstatSync(file);
  return [name,stat.mode,stat.mtimeMs,stat.isDirectory()?walk(file):createHash('sha256').update(fs.readFileSync(file)).digest('hex')];
 }).concat(fs.existsSync(cache)?fs.readdirSync(cache).sort().filter(name=>name!=='chrome').map(name=>['.flight-cache/'+name,createHash('sha256').update(fs.readFileSync(path.join(cache,name))).digest('hex')]):[]);
}
let profiles=0;
function fixture(has:{managed?:boolean|string;chrome?:boolean|string}={}) {
 fs.rmSync(chromeRoot,{recursive:true,force:true});fs.mkdirSync(path.join(chromeRoot,'extension'),{recursive:true,mode:0o700});
 fs.chmodSync(chromeRoot,0o700);fs.chmodSync(path.dirname(chromeRoot),0o700);
 fs.writeFileSync(path.join(chromeRoot,'connection.json'),JSON.stringify({version:2,token:'1'.repeat(64),port:12345,publicKey:key,extensionId:extensionId(key),extensionDirectory:'extension'}),{mode:0o600});
 const store=new ProfileStore(path.join(home,'profiles-'+(++profiles)));store.create('alaska','fixture');
 const directory=store.require('alaska','fixture');
 let managed:AccountBinding|undefined,chrome:ExtensionBinding|undefined;
 if(has.managed){
  managed=establishAccountBinding(directory,'alaska','fixture',newAccountCandidate(directory),typeof has.managed==='string'?has.managed:identity,{passwordSubmitted:true,browserClosed:true});
  // A session file and a saved result from the managed era.
  fs.writeFileSync(path.join(directory,managed.browserSubdir,'Cookies'),'synthetic managed session',{mode:0o600});
  fs.mkdirSync(path.join(directory,'.flight-cache'),{mode:0o700});fs.writeFileSync(path.join(directory,'.flight-cache','saved-before.json'),'{"old":true}',{mode:0o600});
 }
 if(has.chrome){
  const salt='a'.repeat(64);
  chrome={version:2,transport:'extension',source:'alaska',profile:'fixture',extensionId:extensionId(key),salt,identityDigest:identityDigest(salt,typeof has.chrome==='string'?has.chrome:identity),establishedAt:123456789};
  fs.writeFileSync(path.join(directory,'.extension-account-binding.json'),JSON.stringify(chrome),{mode:0o600});
 }
 const requests:Record<string,unknown>[]=[],connections:Record<string,unknown>[]=[];
 let reply:(request:Record<string,unknown>)=>unknown=request=>request.action==='check'?{status:'authenticated',verified:true}:{status:'captured',data:{results:initialRaw,returns:null}};
 const host=(async(connection:Record<string,unknown>,options:Record<string,unknown>)=>{
  connections.push({...connection,options});
  return {wait:async()=>{},close:async()=>{},run:async(request:Record<string,unknown>)=>{requests.push(request);return reply(request);}} as unknown as AccountHost;
 }) as unknown as typeof import('../../credential-worker/src/extension-host.js').createAccountHost;
 const operations={
  check:()=>routedSession('alaska',store,{host,step:()=>{},record:()=>{}}).checkAuthentication('fixture'),
  search:()=>searchAlaska(query,store,{host}),
  recovery:async()=>{
   const events:RecoveryEvent[]=[];
   const recovered=await recoverRoutedExtensionAccount(directory,'alaska','fixture',credential(),new AbortController().signal,{browser:'chrome',humanPolicy:'allow'},event=>events.push(event),undefined,{host});
   return {...recovered,events};
  },
 };
 return {store,directory,managed,chrome,requests,connections,operations,host,setReply:(next:typeof reply)=>{reply=next;},artifacts:()=>managedArtifacts(directory),
  chromeBinding:()=>{const file=path.join(directory,'.extension-account-binding.json');return fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')) as ExtensionBinding:undefined;}};
}
const authenticatedRecovery=(who=identity,passwordSubmission=false)=>()=>({status:'authenticated',identity:who,passwordAttempted:passwordSubmission,passwordSubmission,cleanup:'confirmed',human:'none'});

test('Alaska has exactly one route, the everyday Chrome, for its session and its search',()=>{
 assert.deepEqual(routePolicy.alaska,['chrome']);
 assert.deepEqual(adapterFor('alaska').routeAdapters?.().map(adapter=>adapter.route),['chrome']);
});

test('a profile holding only the managed-era binding: check, search and recovery send its proof as the expected identity',async()=>{
 for(const operation of ['check','search','recovery'] as const){
  const f=fixture({managed:true}),before=f.artifacts();assert.ok(before.length>=4);
  if(operation==='recovery')f.setReply(authenticatedRecovery());
  await f.operations[operation]();
  assert.equal(f.requests.length,1);assert.equal(f.requests[0]!.source,'alaska');
  assert.deepEqual(f.requests[0]!.expected,proofOf(f.managed!));assert.equal('secondaryExpected' in f.requests[0]!,false);
  assert.equal(f.connections[0]!.port,12345);assert.deepEqual(f.connections[0]!.options,{routed:true});
  assert.deepEqual(f.artifacts(),before,'The old managed artifacts are byte-identical');
 }
});

test('with both bindings, the Chrome proof is expected and the managed-era proof is the second expected identity',async()=>{
 const f=fixture({managed:true,chrome:true}),before=f.artifacts();
 await f.operations.check();
 assert.equal(f.requests.length,1);
 assert.deepEqual(f.requests[0]!.expected,proofOf(f.chrome!));assert.deepEqual(f.requests[0]!.secondaryExpected,proofOf(f.managed!));
 assert.deepEqual(f.artifacts(),before);
});

// Through the real classifier and the real coordinator: only the account host and
// the recovery call are doubles, and the recovery double counts its invocations.
test('another account signed in to the everyday Chrome is refused: no recovery, no data, no binding change',async()=>{
 const mismatch=(status:'identity-mismatch'|'binding-conflict')=>(request:Record<string,unknown>)=>request.action==='check'||request.action==='manual'
  ?{status,stage:'identity',lastPageState:'signed-in'}:{status:'account-required',account:{status,stage:'identity',lastPageState:'signed-in'}};
 for(const status of ['identity-mismatch','binding-conflict'] as const)for(const bindings of [{managed:true},{managed:true,chrome:true},{chrome:true}]){
  const f=fixture(bindings),before=f.artifacts(),chromeBefore=f.chromeBinding(),files=()=>fs.readdirSync(f.directory).filter(name=>name!=='.flight-cache'&&name!=='.locks').sort();
  const present=files();let recoveries=0,prompts=0;
  const recover=(async()=>{recoveries++;return assert.fail('Recovery must not be invoked after a mismatch');}) as unknown as typeof import('../src/credential-accessor.js').recoverRoutedCredentials;
  f.setReply(mismatch(status));
  const session=routedSession('alaska',f.store,{host:f.host,recover,step:()=>{},record:()=>{}});
  const adapters=[{route:'chrome' as const,cacheProvenance:()=>readAccountProofs(f.directory,'alaska','fixture',readAccountConnection(f.directory)).cacheProvenance,
   search:(q:FlightSearch,_scope:unknown,signal?:AbortSignal)=>searchAlaska(q,f.store,{host:f.host,signal})}];
  const commands:[string,()=>Promise<unknown>][]=[
   ['auth check',()=>session.checkAuthentication('fixture')],
   ['auth login',()=>session.login('fixture',{onVerificationReady:()=>{prompts++;}})],
   ['auth login --interactive',()=>session.login('fixture',{interactive:true,onVerificationReady:()=>{prompts++;}})],
   ['search',()=>routedSearch('alaska',f.directory,query,{refresh:true},adapters,{recover,record:()=>{}})],
  ];
  for(const [name,command] of commands){
   const sent=f.requests.length;
   const outcome=await command().then(value=>({value}),error=>({error}));
   assert.ok('error' in outcome,name+' returns no account data');
   assert.equal((outcome.error as {code?:string}).code,'IDENTITY_MISMATCH',name+' '+status);
   assert.deepEqual(f.requests.slice(sent).map(request=>request.action),[name==='search'?'alaska-search':'check'],name+': one read, then nothing');
  }
  assert.equal(recoveries,0);assert.equal(prompts,0,'No sign-in is offered');
  assert.deepEqual(f.artifacts(),before);assert.deepEqual(f.chromeBinding(),chromeBefore);assert.deepEqual(files(),present,'No binding file appears or disappears');
 }
});

test('the search returns what the parser produces from the captured responses',async()=>{
 const f=fixture({managed:true});
 const initial=await searchAlaska(query,f.store,{host:f.host});
 const expected=parseAlaskaResponse(initialRaw,query,initial.searchedAt);
 assert.deepEqual(initial,expected);assert.ok(initial.outbound.length>0);
 assert.deepEqual(f.requests[0]!.query,{origin:'SEA',destination:'SFO',depart:'2026-09-06',returnDate:'2026-09-10',adults:1,children:0,points:false,outboundFlight:null,outboundFare:null});
 assert.ok(validAlaskaSearchRequest(f.requests[0]));
 f.setReply(()=>({status:'captured',data:{results:initialRaw,returns:returnRaw}}));
 const returns=await searchAlaska(chosen,f.store,{host:f.host});
 const selected=parseAlaskaResponse(initialRaw,chosen).outbound[0]!;
 assert.deepEqual(returns,parseAlaskaReturns(returnRaw,chosen,selected,returns.searchedAt));
 assert.equal(returns.coverage,'return-results');assert.equal(returns.outbound.length,4);
 assert.deepEqual([f.requests[1]!.query].map(q=>[(q as {outboundFlight:string}).outboundFlight,(q as {outboundFare:string}).outboundFare]),[['AS725','Main']]);
});
