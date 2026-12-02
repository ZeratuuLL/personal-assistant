import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {generateKeyPairSync,randomBytes} from 'node:crypto';
import {extensionId} from '../../browser-extension/src/install.js';
import {createSearchService} from '../src/core.js';
import {main} from '../src/cli.js';
import {ProfileStore} from '../src/profile.js';
import {adapterFor,type SourceAdapter} from '../src/providers/registry.js';
import {chromeBindingStamp} from './account-fixture.js';
import {establishExtensionBinding,extensionBindingProvenance,readExtensionBinding} from '../src/extension-binding.js';
import {establishAccountBinding,newAccountCandidate} from '../src/account-binding.js';
import {FlightError} from '../src/errors.js';
import type {FlightSearch,SearchResult} from '../src/types.js';

type Source='delta'|'united';
function fixture(t:{after(fn:()=>void):void},source:Source){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'flight-source-cache-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const stateRoot=path.join(root,'device');fs.mkdirSync(path.join(stateRoot,'extension'),{recursive:true,mode:0o700});
 const publicKey=generateKeyPairSync('rsa',{modulusLength:2048,publicKeyEncoding:{type:'spki',format:'der'},privateKeyEncoding:{type:'pkcs8',format:'der'}}).publicKey.toString('base64');
 const id=extensionId(publicKey);
 const connection={version:2,token:randomBytes(32).toString('hex'),port:12345,publicKey,extensionId:id,extensionDirectory:'extension'};
 const connectionFile=path.join(stateRoot,'connection.json');fs.writeFileSync(connectionFile,JSON.stringify(connection),{mode:0o600});
 const store=new ProfileStore(path.join(root,'profiles'));store.create(source,'fixture');
 const directory=store.require(source,'fixture'),file=path.join(directory,'.extension-account-binding.json');
 const bind=(identity:string)=>establishExtensionBinding(directory,source,'fixture',id,identity,{passwordAttempted:true});
 const binding=bind('SYNTHETIC_ACCOUNT_A');
 // An unrelated managed-browser binding deliberately coexists with the extension one.
 establishAccountBinding(directory,source,'fixture',newAccountCandidate(directory),'SYNTHETIC_MANAGED_ACCOUNT',{passwordSubmitted:true,browserClosed:true});
 const q:FlightSearch={provider:source,profile:'fixture',origin:'SEA',destination:'SFO',depart:'2099-11-09',returnDate:'2099-11-11',adults:1,children:0,points:false};
 let searches=0,logins=0,amount=212;
 const session={...chromeBindingStamp(source,stateRoot),checkAuthentication:async()=>{throw Error('Unexpected browser check');}};
 const data=(query:FlightSearch):SearchResult=>({query,searchedAt:new Date().toISOString(),coverage:'initial-results',warnings:['Synthetic cache fixture; not a live airline quote.'],outbound:[{
  segments:[{marketingAirline:source==='united'?'United':'Delta',flightNumber:source==='united'?'UA 900':'DL 900',origin:'SEA',destination:'SFO',departure:query.depart+'T17:30:00-08:00',arrival:query.depart+'T19:40:00-08:00'}],
  duration:'2h 10m',durationMinutes:130,stops:0,fares:[{product:'Synthetic Standard',available:true,cash:amount,currency:'USD',priceKind:'starting-from',priceBasis:'per-person',priceScope:'round-trip'}],
 }]});
 const adapter:SourceAdapter={...adapterFor(source),...session,supportsSearch:true,search:async query=>{searches++;return data(query);},login:async()=>{logins++;throw Error('Unexpected login');},
  // The service searches through the source's one Chrome route; the stand-ins above serve it.
  routeAdapters:()=>[{route:'chrome',cacheProvenance:(directory,profile)=>adapter.cacheProvenance(directory,profile),search:query=>adapter.search(query)}]};
 const search=createSearchService(store,()=>adapter);
 const rotate=()=>{fs.unlinkSync(file);amount=289;return bind('SYNTHETIC_ACCOUNT_B');};
 return {source,root,stateRoot,connection,connectionFile,directory,file,binding,store,q,adapter,search,rotate,data,counts:()=>({searches,logins})};
}
async function cli(q:FlightSearch,search:ReturnType<typeof createSearchService>,refresh=false){
 const out:string[]=[],err:string[]=[];const log=console.log,error=console.error;
 console.log=(value:unknown)=>out.push(String(value));console.error=(value:unknown)=>err.push(String(value));
 let exit:number;
 try{exit=await main(['search','--source',q.provider,'--profile',q.profile,'--origin',q.origin,'--destination',q.destination,'--depart',q.depart,'--return',q.returnDate!,...(refresh?['--refresh']:[])],search);}
 finally{console.log=log;console.error=error;}
 let diagnosticsVerified=0;
 for(const line of err){
  const match=line.match(/Logs saved at (.+)$/);if(!match)continue;
  const logPath=match[1]!;
  try{
   const diagnostic=JSON.parse(fs.readFileSync(logPath,'utf8'));
   assert.equal(diagnostic.source,q.provider);assert.equal(diagnostic.profile,q.profile);
   assert.equal(fs.statSync(logPath).mode&0o777,0o600);
   diagnosticsVerified++;
  }finally{fs.rmSync(path.dirname(logPath),{recursive:true,force:true});}
 }
 return {exit,out:out.join('\n'),err:err.join('\n'),diagnosticsVerified};
}

test('ordinary Delta and United CLI results reuse only their extension-account cache',async t=>{
 for(const source of ['delta','united'] as const){
  const f=fixture(t,source);
  const first=await cli(f.q,f.search);assert.equal(first.exit,0,first.err);assert.match(first.out,/212/);assert.match(first.out,/Synthetic cache fixture/);
  const expected=f.adapter.cacheProvenance(f.directory,'fixture');assert.equal(expected,extensionBindingProvenance(f.binding));
  // Reordered valid JSON keys cannot cause a cache miss; managed state is irrelevant.
  fs.writeFileSync(f.file,JSON.stringify(Object.fromEntries(Object.entries(f.binding).reverse())));
  fs.writeFileSync(path.join(f.directory,'.account-binding.json'),'malformed unrelated managed state');
  const second=await cli(f.q,f.search);assert.equal(second.exit,0,second.err);assert.match(second.out,/cache/i);assert.deepEqual(f.counts(),{searches:1,logins:0});
  assert.equal(f.adapter.cacheProvenance(f.directory,'fixture'),expected);
  console.log(`${source}: first ordinary CLI result followed by a cache hit; one provider fetch, zero auth/browser calls; managed state and JSON key order did not affect cache.`);
  console.log(second.out);
  f.rotate();const third=await cli(f.q,f.search);assert.equal(third.exit,0,third.err);assert.deepEqual(f.counts(),{searches:2,logins:0});assert.notEqual(f.adapter.cacheProvenance(f.directory,'fixture'),expected);
  assert.match(third.out,/289/);assert.doesNotMatch(third.out,/212/);
  console.log(`${source}: replacing the extension account binding invalidated the prior cache and fetched the new account's $289 synthetic fare.`);
  console.log(third.out);
 }
});

test('a binding changed during retrieval withholds the CLI result and writes no cache',async t=>{
 for(const source of ['delta','united'] as const){
  const f=fixture(t,source);f.adapter.search=async q=>{f.rotate();return f.data(q);};
  const output=await cli(f.q,f.search,true);
  assert.notEqual(output.exit,0);assert.match(output.err,/account|profile/i);assert.doesNotMatch(output.out,/212|289|UA 900|DL 900/);
  assert.equal(fs.existsSync(path.join(f.directory,'.flight-cache')),false);
  assert.deepEqual(f.counts(),{searches:0,logins:0});
  assert.equal(output.diagnosticsVerified,1);
  console.log(`${source}: mid-fetch account replacement withheld the fare/result and cache (exit ${output.exit}).`);
  console.log(output.err);
  console.log('The private diagnostic was verified, then removed by fixture cleanup.');
 }
});

test('missing extension proof cannot use managed proof; invalid extension/device files are errors',async t=>{
 for(const source of ['delta','united'] as const){
  const f=fixture(t,source);const original=fs.readFileSync(f.file,'utf8');
  fs.unlinkSync(f.file);assert.equal(f.adapter.cacheProvenance(f.directory,'fixture'),undefined);
  // The stand-in search answers without any proof; the service still withholds its result.
  await assert.rejects(f.search(f.q),{code:'ACCOUNT_BINDING_INVALID'});
  const missing=await cli(f.q,f.search);assert.equal(missing.exit,37);assert.equal(missing.diagnosticsVerified,1);assert.equal(missing.out,'');
  console.log(`${source}: missing account proof (exit ${missing.exit}): ${missing.err}`);
  assert.equal(fs.existsSync(path.join(f.directory,'.flight-cache')),false);
  for(const change of [null,{...f.binding,source:source==='united'?'delta':'united'},{...f.binding,profile:'someone_else'},{...f.binding,extensionId:'b'.repeat(32)}]){
   fs.writeFileSync(f.file,change===null?'malformed':JSON.stringify(change),{mode:0o600});
   assert.throws(()=>f.adapter.cacheProvenance(f.directory,'fixture'),{code:'ACCOUNT_BINDING_INVALID'});
   await assert.rejects(f.search(f.q),{code:'ACCOUNT_BINDING_INVALID'});
  }
  const invalid=await cli(f.q,f.search);assert.equal(invalid.exit,37);assert.equal(invalid.diagnosticsVerified,1);assert.equal(invalid.out,'');
  console.log(`${source}: invalid account proof (exit ${invalid.exit}): ${invalid.err}`);
  console.log('These private diagnostics were verified, then removed by fixture cleanup.');
  fs.writeFileSync(f.file,original,{mode:0o600});fs.chmodSync(f.file,0o644);
  assert.throws(()=>f.adapter.cacheProvenance(f.directory,'fixture'),{code:'ACCOUNT_BINDING_INVALID'});fs.chmodSync(f.file,0o600);
  assert.throws(()=>f.adapter.cacheProvenance(f.directory,'other_profile'),{code:'ACCOUNT_BINDING_INVALID'});
  fs.writeFileSync(f.connectionFile,'malformed');assert.throws(()=>f.adapter.cacheProvenance(f.directory,'fixture'),{code:'ACCOUNT_BINDING_INVALID'});
  fs.unlinkSync(f.connectionFile);assert.throws(()=>f.adapter.cacheProvenance(f.directory,'fixture'),{code:'EXTENSION_SETUP_REQUIRED'});
  console.log(`${source}: missing extension proof never used managed proof; malformed, wrong-scope, wrong-device and unsafe-permission state returned explicit errors.`);
 }
});

test('failed forced refresh never substitutes a previously cached extension result',async t=>{
 for(const source of ['delta','united'] as const){
  const f=fixture(t,source);await f.search(f.q);f.adapter.search=async()=>{throw new FlightError('SOURCE_CONTRACT_UNOBSERVED');};
  await assert.rejects(f.search(f.q,{refresh:true}),{code:'UNEXPECTED_RESPONSE'});
  const failed=await cli(f.q,f.search,true);assert.equal(failed.exit,12);assert.equal(failed.diagnosticsVerified,1);assert.equal(failed.out,'');
  console.log(`${source}: failed refresh withheld cached fares (exit ${failed.exit}): ${failed.err}`);
  console.log('The private diagnostic was verified, then removed by fixture cleanup.');
 }
});
