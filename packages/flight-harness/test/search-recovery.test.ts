import test from 'node:test';
import {fixtureAccount} from './account-fixture.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createSearchService} from '../src/core.js';
import {main} from '../src/cli.js';
import {ProfileStore} from '../src/profile.js';
import {SearchCache} from '../src/cache.js';
import {FlightError, SignedOutError, type ErrorCode} from '../src/errors.js';
import {adapterFor, type SourceAdapter} from '../src/providers/registry.js';
import {recoverCredentials} from '../src/credential-accessor.js';
import type {FlightSearch, SearchResult} from '../src/types.js';

const query:FlightSearch={provider:'alaska',profile:'fixture',origin:'SEA',destination:'SFO',depart:'2099-09-15',adults:1,children:0,points:false};
const result=(q=query):SearchResult=>({query:q,searchedAt:new Date().toISOString(),coverage:'initial-results',warnings:[],outbound:[{
  segments:[{marketingAirline:'Alaska',flightNumber:'AS 123',origin:q.origin,destination:q.destination,departure:q.depart+'T17:30:00-07:00',arrival:q.depart+'T19:30:00-07:00'}],
  duration:'2h',durationMinutes:120,stops:0,fares:[{product:'Main',available:true,cash:123,currency:'USD',priceBasis:'per-person',priceScope:'one-way'}],
}]});
function fixture(t:{after:(work:()=>void)=>void}) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'flight-search-recovery-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const store=new ProfileStore(root);store.create('alaska','fixture');
  const provenance=fixtureAccount(store);
  const cache=new SearchCache(path.join(store.directory('alaska','fixture'),'.flight-cache'),Date.now,provenance);
  const adapter:SourceAdapter={...adapterFor('alaska'),search:async q=>result(q),login:async()=>{},checkAuthentication:async()=>{throw Error('Unrequested preflight');}};
  return {store,cache,adapter,search:createSearchService(store,()=>adapter)};
}

test('one ordinary live search recovers once and resumes the exact selected profile/query',async t=>{
  const f=fixture(t);const calls:string[]=[];
  const q={...query,returnDate:'2099-09-17',outboundFlight:'AS725',outboundFare:'Main' as const};
  f.cache.write(result(q));
  f.adapter.search=async input=>{assert.strictEqual(input,q);calls.push('search');if(calls.length===1)throw new SignedOutError();return result(input);};
  f.adapter.login=async(profile,options)=>{
    calls.push('login');assert.equal(profile,q.profile);
    assert.deepEqual(options,{interactive:false,allowEnrollment:false});
    assert.equal(f.cache.read(q),undefined,'Pre-recovery cache must be invalidated');
  };
  const output=await f.search(q,{refresh:true});
  assert.deepEqual(calls,['search','login','search']);assert.equal(output.cache?.source,'live');
  assert.equal(f.cache.read(q)?.outbound[0]?.fares[0]?.cash,123);
});

test('cache hits require neither browser authentication nor credential recovery',async t=>{
  const f=fixture(t);f.cache.write(result());
  f.adapter.search=async()=>{throw Error('Must not fetch');};
  f.adapter.login=async()=>{throw Error('Must not log in');};
  assert.equal((await f.search(query)).cache?.source,'cache');
  assert.equal(f.cache.read({...query,profile:'different'}),undefined);
});

test('unsupported searches fail before profile resolution, cache access or auth',async t=>{
  const f=fixture(t);
  const store=new class extends ProfileStore {override require():string {throw Error('Profile must not be consulted');}}(f.store.root);
  for(const provider of ['delta','united'] as const){
    const unsupported={...adapterFor(provider),supportsSearch:false,login:async()=>{throw Error('Must not log in');},search:async()=>{throw Error('Must not fetch');}};
    await assert.rejects(createSearchService(store,()=>unsupported)({...query,provider}),{code:'SEARCH_NOT_IMPLEMENTED'});
  }
});

test('generic access failures, verification, rejected credentials and unknown errors never trigger login',async t=>{
  const f=fixture(t);let logins=0;f.adapter.login=async()=>{logins++;};
  for(const code of ['AUTH_INTERACTION_REQUIRED','ACCESS_CHALLENGE','RATE_LIMITED','SITE_CHANGED','CREDENTIAL_REJECTED','VERIFICATION_REQUIRED','PAGE_DATA_UNAVAILABLE'] as ErrorCode[]){
    let searches=0;f.adapter.search=async()=>{searches++;throw new FlightError(code);};
    await assert.rejects(f.search(query,{refresh:true}),{code});assert.equal(searches,1);
  }
  f.adapter.search=async()=>{throw new Error('PRIVATE-CANARY');};
  await assert.rejects(f.search(query,{refresh:true}),/PRIVATE-CANARY/);
  assert.equal(logins,0);
});

test('one shared network retry budget works before or after recovery and never retries recovery',async t=>{
  for(const sequence of [
    ['NETWORK_ERROR','signed-out','ok'],['signed-out','NETWORK_ERROR','ok'],
    ['NETWORK_ERROR','signed-out','NETWORK_ERROR'],['NETWORK_ERROR','NETWORK_ERROR'],
  ]) {
    const f=fixture(t);let logins=0;let searches=0;
    f.adapter.login=async()=>{logins++;};
    f.adapter.search=async()=>{const state=sequence[searches++];if(state==='signed-out')throw new SignedOutError();if(state==='NETWORK_ERROR')throw new FlightError(state);return result();};
    if(sequence.at(-1)==='ok')assert.equal((await f.search(query,{refresh:true})).cache?.source,'live');
    else await assert.rejects(f.search(query,{refresh:true}),{code:'NETWORK_ERROR'});
    assert.equal(searches,sequence.length);assert.equal(logins,sequence.includes('signed-out')?1:0);
  }
  const f=fixture(t);let searches=0;let recoveries=0;
  f.adapter.search=async()=>{searches++;throw new SignedOutError();};
  f.adapter.login=async()=>{recoveries++;throw new FlightError('NETWORK_ERROR');};
  await assert.rejects(f.search(query,{refresh:true}),{code:'NETWORK_ERROR'});
  assert.equal(searches,1);assert.equal(recoveries,1);
});

test('second sign-out terminates recovery; failed forced refresh never returns stale data',async t=>{
  const f=fixture(t);let logins=0;let searches=0;f.cache.write(result());
  f.adapter.login=async()=>{logins++;};f.adapter.search=async()=>{searches++;throw new SignedOutError();};
  await assert.rejects(f.search(query,{refresh:true}),{code:'RECOVERY_FAILED'});
  assert.equal(logins,1);assert.equal(searches,2);assert.equal(f.cache.read(query),undefined);
});

test('search recovery never invokes enrollment or repeats terminal native-helper failures',async t=>{
  const f=fixture(t);
  f.adapter.search=async()=>{throw new SignedOutError();};
  for(const [helperResult,code] of [['not-enrolled','KEYCHAIN_SETUP_REQUIRED'],['credential-rejected','CREDENTIAL_REJECTED'],['verification-required','VERIFICATION_REQUIRED']] as const){
    const operations:string[]=[];
    f.adapter.login=async(profile,options)=>{
      const state=await recoverCredentials('alaska',profile,{allowEnrollment:options?.allowEnrollment,onEnrollmentReady:()=>{throw Error('Unexpected UI');}},async operation=>{operations.push(operation);return helperResult;});
      if(state==='verification-required')throw new FlightError('VERIFICATION_REQUIRED');
    };
    await assert.rejects(f.search(query,{refresh:true}),{code});
    assert.deepEqual(operations,['recover']);
  }
});

test('normal CLI renders a recovered result or one sanitized search-context error',async t=>{
  const f=fixture(t);let calls=0;f.adapter.search=async q=>{if(calls++===0)throw new SignedOutError();return result(q);};
  const logs:string[]=[];const errors:string[]=[];
  const log=console.log;const error=console.error;
  console.log=(message:unknown)=>logs.push(String(message));console.error=(message:unknown)=>errors.push(String(message));
  t.after(()=>{console.log=log;console.error=error;});
  const args=['search','--source','alaska','--profile','fixture','--origin','SEA','--destination','SFO','--depart','2099-09-15','--refresh'];
  assert.equal(await main(args,f.search),0);
  assert.match(logs.join('\n'),/AS 123/);assert.equal(errors.length,0);
  assert.doesNotMatch(logs.join('\n'),/auth login|Sign in|Checking the saved session/);
  f.adapter.search=async()=>{throw new SignedOutError();};
  f.adapter.login=async()=>{throw new Error('PRIVATE-CANARY');};
  assert.equal(await main(args,f.search),12);assert.equal(errors.length,1);
  assert.match(errors[0]!,/fixture.*search.*alaska/);assert.doesNotMatch(errors[0]!,/PRIVATE-CANARY/);
  const logPath=errors[0]!.match(/Logs saved at (.+)$/)![1]!;
  t.after(()=>fs.rmSync(path.dirname(logPath),{recursive:true,force:true}));
  const diagnostic=fs.readFileSync(logPath,'utf8');
  assert.doesNotMatch(diagnostic,/PRIVATE-CANARY/);
  assert.match(diagnostic,/search-auth-recovery/);assert.match(diagnostic,/UNEXPECTED_RESPONSE/);
});

test('source-aware search recovery shares session rules and stops after failed final verification',async()=>{
 const {searchWithRecovery}=await import('../src/search-recovery.js');
 for(const provider of ['alaska','delta','united'] as const)for(const code of ['SESSION_UNCONFIRMED','IDENTITY_MISMATCH','VERIFICATION_REQUIRED','SOURCE_CONTRACT_UNOBSERVED','UNEXPECTED_RESPONSE'] as const){
  let searches=0,logins=0;
  const allowed=(provider==='delta'||provider==='united')&&code==='VERIFICATION_REQUIRED'||provider==='delta'&&(code==='SESSION_UNCONFIRMED'||code==='IDENTITY_MISMATCH')||provider==='united'&&code==='IDENTITY_MISMATCH';
  const adapter={search:async()=>{searches++;throw new FlightError(code);},login:async()=>{logins++;}};
  await assert.rejects(searchWithRecovery({...query,provider},adapter,()=>{}),{code:allowed?'RECOVERY_FAILED':code});
  assert.equal(searches,allowed?2:1);assert.equal(logins,allowed?1:0);
 }
 let searches=0,logins=0;
 const adapter={search:async()=>{searches++;throw new FlightError('SESSION_UNCONFIRMED');},login:async()=>{logins++;throw new FlightError('SESSION_UNCONFIRMED');}};
 await assert.rejects(searchWithRecovery({...query,provider:'delta'},adapter,()=>{}),{code:'SESSION_UNCONFIRMED'});assert.equal(searches,1);assert.equal(logins,1);
});

test('search deadline stays terminal without another search or login attempt',async()=>{
 const {searchWithRecovery}=await import('../src/search-recovery.js');let calls=0,logins=0;
 for(const provider of ['united','delta'] as const){
  const q={...query,provider,returnDate:'2099-09-17'};
  await assert.rejects(searchWithRecovery(q,{search:async()=>{calls++;throw new FlightError('SEARCH_TIMEOUT');},login:async()=>{logins++;}},()=>{}),{code:'SEARCH_TIMEOUT'});
 }
 assert.equal(calls,2);assert.equal(logins,0);
});

test('ordinary recovery keeps the canonical capture scope on both attempts',async t=>{
 const f=fixture(t),seen:unknown[]=[];
 f.adapter.search=async(q,scope)=>{seen.push(scope);if(seen.length===1)throw new SignedOutError();return {...result(q),captureFilters:scope};};
 const filters={outboundDeparture:{start:1020,end:1080}};
 await f.search(query,{refresh:true,filters});
 assert.deepEqual(seen,[{outboundDeparture:[[1020,1080]]},{outboundDeparture:[[1020,1080]]}]);
 assert.equal(f.cache.read(query),undefined);assert.ok(f.cache.read(query,filters));
});

test('verified recovery supersedes its human prompt before the resumed search; failed recovery does not',async t=>{
 const {searchWithRecovery}=await import('../src/search-recovery.js');
 const lines:string[]=[];t.mock.method(console,'log',(message:unknown)=>lines.push(String(message)));
 for(const outcome of ['verified','failed'] as const){
  lines.length=0;let searches=0;
  const task=searchWithRecovery({...query,provider:'delta'},{
   search:async()=>{
    if(searches++===0)throw new FlightError('SESSION_UNCONFIRMED');
    assert.match(lines.at(-1)!,/Sign-in verified.*fixture.*delta.*Continuing flight search/);
    return result();
   },
   login:async()=>{
    console.log('Complete login or verification in the browser page.');
    await Promise.resolve();
    assert.equal(lines.length,1,'Do not announce verification before the adapter proves it');
    if(outcome==='failed')throw new FlightError('ACCOUNT_VERIFICATION_REQUIRED');
   },
  },()=>{});
  if(outcome==='verified'){await task;assert.equal(searches,2);assert.equal(lines.length,2);}
  else{await assert.rejects(task,{code:'ACCOUNT_VERIFICATION_REQUIRED'});assert.equal(searches,1);assert.equal(lines.length,1);}
 }
});

test('cancelled account observation never starts credential recovery or retries the search',async()=>{
 const {searchWithRecovery}=await import('../src/search-recovery.js');
 let searches=0,logins=0;
 const adapter={search:async()=>{searches++;throw new FlightError('LOGIN_CANCELLED');},login:async()=>{logins++;}};
 await assert.rejects(searchWithRecovery({...query,provider:'delta'},adapter,()=>{}),{code:'LOGIN_CANCELLED'});
 assert.equal(searches,1);assert.equal(logins,0);
 assert.doesNotMatch(new FlightError('LOGIN_CANCELLED').message,/expired|sign in|log in/i);
});
