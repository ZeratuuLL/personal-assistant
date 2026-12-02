// Alaska in the everyday Chrome: routing, the identity a profile established in
// its former managed browser, the search path and the absence of any managed
// launch. A Chrome check, search and recovery run over real files with the real
// readers; only the account host is a double. HOME points at a scratch folder
// outside any checkout before a harness module loads, so no device state is read.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {createHash,generateKeyPairSync} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {WebSocket} from 'ws';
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
const {binding:hello}=await import('../../browser-extension/src/protocol.js');
const {ProfileStore}=await import('../src/profile.js');
const {identityDigest,establishAccountBinding,newAccountCandidate,bindingProvenance}=await import('../src/account-binding.js');
const {extensionBindingProvenance}=await import('../src/extension-binding.js');
const {readAccountProofs,readAccountConnection}=await import('../src/browser-transport.js');
const {routedSession}=await import('../src/providers/routed-session.js');
const {searchAlaska,alaskaQuery}=await import('../src/providers/alaska-search.js');
const {parseAlaskaResponse,parseAlaskaReturns}=await import('../src/providers/alaska-response.js');
const {validAlaskaSearchRequest,validAlaskaSearchResult,alaskaCaptureLimit}=await import('../src/providers/alaska-wire.js');
const {routePolicy}=await import('../src/provider-routes.js');
const {routedSearch}=await import('../src/route-search.js');
const {adapterFor}=await import('../src/providers/registry.js');
const {workerRecoversAlaskaInChrome,installedWorkerManifest}=await import('../src/installed-worker.js');
const {createAccountHost}=await import('../../credential-worker/src/extension-host.js');
const {recoverRoutedExtensionAccount}=await import('../../credential-worker/src/routed-extension-recovery.js');
const {validOutcome}=await import('../../credential-worker/src/outcome.js');
const {validScope}=await import('../../browser-extension/src/account-protocol.js');
// The worker validates an account result against the extension package's own
// request rules. Until that package admits `alaska` as an account source (the
// extension half of this migration), the result of an Alaska recovery cannot be
// accepted, so the cases that assert on it are skipped rather than weakened.
const wire=validScope({source:'alaska',profile:'fixture'})?{}:{skip:"needs the extension protocol to admit 'alaska' as an account source"};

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

test('the first Chrome sign-in records the managed-era identity; a different account is refused',wire,async()=>{
 const f=fixture({managed:true}),before=f.artifacts();
 f.setReply(authenticatedRecovery());
 const recovered=await f.operations.recovery();
 assert.equal(recovered.result,'authenticated');assert.ok(recovered.events.includes('account-bound'));
 assert.deepEqual(recovered.evidence,{source:'alaska',route:{browser:'chrome',humanPolicy:'allow'},passwordSubmission:false,cleanup:'confirmed',human:'none',disposition:'authenticated'});
 assert.equal(validOutcome({version:2,helperPid:1,startedAt:1,result:recovered.result,events:['worker-started',...recovered.events],...recovered.evidence}),true,'The worker can record it');
 const created=f.chromeBinding()!;
 assert.equal(created.source,'alaska');assert.equal(created.extensionId,extensionId(key));
 assert.equal(created.identityDigest,identityDigest(created.salt,identity),'The Chrome binding carries the established identity');
 assert.notEqual(created.salt,f.managed!.salt);
 assert.deepEqual(f.artifacts(),before,'The managed-era binding is not rewritten');
 // Afterwards both proofs are sent.
 f.setReply(()=>({status:'authenticated',verified:true}));
 await f.operations.check();
 assert.deepEqual(f.requests.at(-1)!.expected,proofOf(created));assert.deepEqual(f.requests.at(-1)!.secondaryExpected,proofOf(f.managed!));

 const g=fixture({managed:true}),untouched=g.artifacts();
 g.setReply(authenticatedRecovery('SYNTHETIC_PERSON_B',true));
 const refused=await g.operations.recovery();
 assert.equal(refused.result,'failed');assert.equal(refused.evidence.disposition,'trust-failure');assert.ok(refused.events.includes('account-mismatch'));
 assert.equal(g.chromeBinding(),undefined,'No binding is written');assert.deepEqual(g.artifacts(),untouched);
});

test('a deliberate sign-in is held to the managed-era identity and writes no binding',async()=>{
 const f=fixture({managed:true}),before=f.artifacts();let prompts=0,signedIn=false;
 f.setReply(request=>request.action==='manual'?(signedIn=true,{status:'authenticated',verified:true}):signedIn?{status:'authenticated',verified:true}:{status:'signed-out',stage:'session',lastPageState:'login-entry'});
 await routedSession('alaska',f.store,{host:f.host,step:()=>{},record:()=>{},recover:async()=>assert.fail('No credential is read')}).login('fixture',{interactive:true,onVerificationReady:()=>{prompts++;}});
 assert.deepEqual(f.requests.map(request=>request.action),['check','manual','check']);
 for(const request of f.requests)assert.deepEqual(request.expected,proofOf(f.managed!));
 assert.equal(f.chromeBinding(),undefined);assert.deepEqual(f.artifacts(),before);
 // Without any identity there is nothing to hold the person to.
 const g=fixture();
 await assert.rejects(routedSession('alaska',g.store,{host:g.host,step:()=>{},record:()=>{}}).login('fixture',{interactive:true,onVerificationReady:()=>{}}),{code:'ACCOUNT_VERIFICATION_REQUIRED'});
 assert.deepEqual(g.requests,[]);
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

test('both bindings are sent as independent proofs, including conflicting identities',async()=>{
 const recoveryResults=!('skip' in wire);
 for(const other of [identity,'SYNTHETIC_PERSON_B'])for(const operation of ['check','search','recovery'] as const){
  const f=fixture({managed:other,chrome:true}),before=f.artifacts();
  // The extension reports the conflict; nothing is returned or written here.
  if(operation==='recovery')f.setReply(()=>({status:'binding-conflict',stage:'identity',passwordAttempted:false,lastPageState:'signed-in',passwordSubmission:false,cleanup:'confirmed',human:'none'}));
  else if(other!==identity)f.setReply(request=>request.action==='check'?{status:'binding-conflict',stage:'identity',lastPageState:'signed-in'}:{status:'account-required',account:{status:'binding-conflict',stage:'identity',lastPageState:'signed-in'}});
  const outcome=await f.operations[operation]().then(value=>value,error=>error);
  assert.deepEqual(f.requests[0]!.expected,proofOf(f.chrome!));assert.deepEqual(f.requests[0]!.secondaryExpected,proofOf(f.managed!));
  if(operation==='recovery'){if(recoveryResults)assert.equal(outcome.evidence.disposition,'identity-conflict');}
  else if(other!==identity)assert.equal(outcome.code,'IDENTITY_MISMATCH');
  assert.deepEqual(f.artifacts(),before);assert.deepEqual(f.chromeBinding(),f.chrome);
 }
});

test('a malformed managed-era binding, or one whose session folder is missing, stops every request',async()=>{
 for(const damage of ['malformed','session-folder-missing','unsafe-mode'] as const)for(const chrome of [false,true])for(const operation of ['check','search','recovery'] as const){
  const f=fixture({managed:true,chrome}),file=path.join(f.directory,'.account-binding.json');
  if(damage==='malformed')fs.writeFileSync(file,'malformed',{mode:0o600});
  else if(damage==='session-folder-missing')fs.rmSync(path.join(f.directory,f.managed!.browserSubdir),{recursive:true});
  else fs.chmodSync(file,0o644);
  if(operation==='recovery'){
   const recovered=await f.operations.recovery();
   assert.equal(recovered.result,'failed');assert.equal(recovered.evidence.disposition,'trust-failure');assert.equal(recovered.evidence.passwordSubmission,false);
  }else await assert.rejects(f.operations[operation](),{code:'ACCOUNT_BINDING_INVALID'});
  assert.deepEqual(f.requests,[],'No request reaches the browser');assert.deepEqual(f.connections,[]);
 }
});

test('with no binding at all, the first-binding rule of Delta and United applies',async()=>{
 const f=fixture();
 await assert.rejects(f.operations.check(),{code:'ACCOUNT_VERIFICATION_REQUIRED'});
 await assert.rejects(f.operations.search(),{code:'ACCOUNT_VERIFICATION_REQUIRED'});
 assert.deepEqual(f.requests,[],'Nothing is sent without an expected identity');
 if('skip' in wire)return;
 // A sign-in the tool did not submit a password for cannot establish a binding:
 // with no expected identity such a result is not even a valid reply.
 f.setReply(authenticatedRecovery(identity,false));
 const unproven=await f.operations.recovery();
 assert.equal(unproven.result,'failed');assert.equal(f.chromeBinding(),undefined);assert.equal((f.requests as Record<string,unknown>[])[0]!.expected,null);
 f.setReply(authenticatedRecovery(identity,true));
 const bound=await f.operations.recovery();
 assert.equal(bound.result,'authenticated');assert.equal(f.chromeBinding()!.identityDigest,identityDigest(f.chromeBinding()!.salt,identity));
});

test('the saved-results stamp covers the Chrome connection, the Chrome binding and the managed-era binding',()=>{
 const f=fixture({managed:true}),connection=readAccountConnection(f.directory);
 const connectionStamp=createHash('sha256').update(JSON.stringify(['pa.account-connection.v1','chrome',connection.version,connection.token,connection.port,connection.publicKey,connection.extensionId,connection.extensionDirectory,null])).digest('hex');
 const stamp=(own:ExtensionBinding|undefined,managed:AccountBinding|undefined)=>createHash('sha256').update(JSON.stringify([
  'pa.account-route-cache-provenance.v1','alaska','fixture','chrome',connectionStamp,own?['chrome',extensionBindingProvenance(own)]:null,managed?['managed',bindingProvenance(managed)]:null])).digest('hex');
 const proofs=()=>readAccountProofs(f.directory,'alaska','fixture',readAccountConnection(f.directory));
 assert.equal(proofs().cacheProvenance,stamp(undefined,f.managed));
 const g=fixture({managed:true,chrome:true});
 const both=readAccountProofs(g.directory,'alaska','fixture',readAccountConnection(g.directory));
 assert.equal(both.cacheProvenance,stamp(g.chrome,g.managed));assert.deepEqual(both.anchor,g.managed);assert.deepEqual(both.binding,g.chrome);
 const h=fixture({chrome:true});
 assert.equal(readAccountProofs(h.directory,'alaska','fixture',readAccountConnection(h.directory)).cacheProvenance,stamp(h.chrome,undefined));
 assert.deepEqual(readAccountProofs(fixture().directory,'alaska','fixture',connection),{});
 assert.doesNotMatch(JSON.stringify(both),new RegExp(identity+'|'+'1'.repeat(64)));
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
 // A selection the captured list does not offer, and replies that do not fit the request.
 await assert.rejects(searchAlaska({...chosen,outboundFlight:'AS9999'},f.store,{host:f.host}),{code:'NO_RESULTS'});
 f.setReply(()=>({status:'captured',data:{results:initialRaw,returns:null}}));
 await assert.rejects(searchAlaska(chosen,f.store,{host:f.host}),{code:'UNEXPECTED_RESPONSE'});
 f.setReply(()=>({status:'captured',data:{results:initialRaw,returns:returnRaw}}));
 await assert.rejects(searchAlaska(query,f.store,{host:f.host}),{code:'UNEXPECTED_RESPONSE'});
});

test('search failures and an account the extension does not accept keep their outcomes',async()=>{
 const f=fixture({managed:true});
 for(const [reason,code] of [['timed-out','SEARCH_TIMEOUT'],['browser-required','BROWSER_CONNECTION_REQUIRED'],['cancelled','LOGIN_CANCELLED'],['network-error','NETWORK_ERROR'],
  ['rate-limited','RATE_LIMITED'],['forbidden','AUTH_INTERACTION_REQUIRED'],['page-unrecognized','SITE_CHANGED'],['selection-unavailable','NO_RESULTS']] as const){
  f.setReply(()=>({status:'search-error',reason}));
  await assert.rejects(searchAlaska(query,f.store,{host:f.host}),{code});
 }
 f.setReply(()=>({status:'account-required',account:{status:'signed-out',stage:'session',lastPageState:'login-entry'}}));
 await assert.rejects(searchAlaska(query,f.store,{host:f.host}),(error:{code?:string;failure?:{eligibility?:string}})=>error.code==='ACCOUNT_VERIFICATION_REQUIRED'&&error.failure?.eligibility==='credentials');
 for(const bad of [{status:'captured',data:{results:''}},{status:'captured',data:{results:initialRaw,returns:null,extra:1}},{status:'search-error',reason:'invented'},{status:'captured',data:{results:'x'.repeat(alaskaCaptureLimit+1),returns:null}},null]){
  assert.equal(validAlaskaSearchResult(bad),false);f.setReply(()=>bad);
  await assert.rejects(searchAlaska(query,f.store,{host:f.host}),{code:'UNEXPECTED_RESPONSE'});
 }
 assert.throws(()=>alaskaQuery({...query,origin:'SEATTLE'}),{code:'INVALID_INPUT'});
});

test("the worker's real host carries an Alaska search to the extension and validates the reply",async()=>{
 const server=net.createServer();await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 const port=(server.address() as net.AddressInfo).port;await new Promise<void>(resolve=>server.close(()=>resolve()));
 const connection={port,token:'c'.repeat(64),extensionId:'c'.repeat(32)},host=await createAccountHost(connection,{routed:true});
 const ws=new WebSocket(`ws://127.0.0.1:${port}/browser`,{origin:'chrome-extension://'+connection.extensionId});
 const commands:Record<string,unknown>[]=[];let answer:unknown={status:'captured',data:{results:initialRaw,returns:null}};
 ws.on('error',()=>{});ws.on('open',()=>ws.send(JSON.stringify({type:'hello',token:connection.token,...hello()})));
 ws.on('message',raw=>{const message=JSON.parse(raw.toString());if(message.type!=='account-command')return;commands.push(message);
  ws.send(JSON.stringify({type:'account-result',id:message.id,source:'alaska',profile:'fixture',ok:true,cleanupComplete:true,result:answer}));});
 const request={action:'alaska-search' as const,source:'alaska' as const,profile:'fixture',expected:{salt:'a'.repeat(64),identityDigest:'b'.repeat(64)},query:alaskaQuery(query)};
 try{
  const signal=new AbortController().signal;await host.wait(signal,2000);
  assert.deepEqual(await host.run(request,signal,2000),answer);
  assert.deepEqual(Object.keys(commands[0]!).sort(),['id','request','routingVersion','type']);assert.deepEqual(commands[0]!.request,request);
  // A reply larger than an account frame is accepted, as for the other searches.
  answer={status:'captured',data:{results:'x'.repeat(200_000),returns:null}};
  assert.deepEqual(await host.run(request,signal,2000),answer);
  await assert.rejects(host.run({...request,query:{...request.query,origin:'sea'}},signal,2000),{reason:'invalid-response'});
  answer={status:'search-error',reason:'invented'};
  await assert.rejects(host.run(request,signal,2000),{reason:'invalid-response'});
 }finally{ws.terminate();await host.close();}
});

test('the installed-worker gate needs exactly the marker; the sources list never satisfies it',()=>{
 const file=installedWorkerManifest();assert.ok(file.startsWith(home));
 assert.equal(workerRecoversAlaskaInChrome(),false,'No worker installed');
 fs.mkdirSync(path.dirname(file),{recursive:true});
 const today={sources:['alaska','delta','united','marriott','hilton','ihg'],hotelCredentialChannel:1,accessorProtocol:{minimum:4,maximum:4}};
 for(const [contents,ready] of [[JSON.stringify(today),false],[JSON.stringify({...today,flightAlaskaRecovery:'extension-v1'}),true],[JSON.stringify({...today,flightAlaskaRecovery:'extension-v2'}),false],
  [JSON.stringify({...today,flightAlaskaRecovery:['extension-v1']}),false],[JSON.stringify(['extension-v1']),false],['',false],['{',false],
  [JSON.stringify({...today,flightAlaskaRecovery:'extension-v1',padding:'x'.repeat(4096)}),false]] as const){
  fs.writeFileSync(file,contents);assert.equal(workerRecoversAlaskaInChrome(),ready,contents.slice(0,60));
 }
 fs.rmSync(file);fs.symlinkSync(path.join(home,'elsewhere.json'),file);fs.writeFileSync(path.join(home,'elsewhere.json'),JSON.stringify({flightAlaskaRecovery:'extension-v1'}));
 assert.equal(workerRecoversAlaskaInChrome(),false,'A link is not followed');fs.rmSync(file);
});

test('the worker build declares the marker, and no Alaska command can reach a managed browser launch',async()=>{
 const root=path.join(path.dirname(fileURLToPath(import.meta.url)),'..','..','..');
 assert.match(fs.readFileSync(path.join(root,'packages/credential-worker/build.mjs'),'utf8'),/flightAlaskaRecovery:'extension-v1'/);
 const graph=async(entry:string)=>Object.entries((await build({entryPoints:[path.join(root,entry)],bundle:true,platform:'node',format:'esm',write:false,metafile:true,logLevel:'silent',external:['ws','playwright-core']})).metafile.inputs);
 for(const entry of ['packages/flight-harness/src/cli.ts','packages/credential-worker/src/entry.ts']){
  const inputs=await graph(entry);
  assert.ok(inputs.length>20);
  assert.deepEqual(inputs.filter(([file])=>/flight-harness\/src\/(?:browser|manual-browser)\.ts$|credential-worker\/src\/account-recovery\.ts$/.test(file)).map(([file])=>file),[],entry);
  assert.deepEqual(inputs.filter(([,input])=>input.imports.some(each=>each.path==='playwright-core')).map(([file])=>file),[],entry+' imports no browser launcher');
 }
});
