import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {AccountTab,AccountTabError,type TabsApi} from '../src/account-tabs.js';
import {runAccountFlow,performAccount,initialAccountIdentity,restoreDeltaAccountEntry,diagnoseAccount,waitForHumanVerification,humanLoginWindowMs,type AccountDriver} from '../src/account-flow.js';
import {validAccountDiagnostic,validAccountRequest,validAccountResult,type AccountRequest,type PageState} from '../src/account-protocol.js';
function fakeBrowser() {
 let removed=0,created=0,documentId='document-a';
 const targets:(string[]|undefined)[]=[];
 const api:TabsApi={
  permissions:{contains:async()=>true},windows:{getAll:async()=>[{id:1,type:'normal'}],update:async()=>({})},
  tabs:{create:async()=>{created++;return {id:2};},update:async()=>({id:2}),get:async()=>({id:2,url:'https://www.delta.com/skymiles/login',status:'loading'}),remove:async()=>{removed++;}},
  scripting:{executeScript:async<T>(options:Parameters<TabsApi['scripting']['executeScript']>[0])=>{
   assert.equal(options.injectImmediately,true);targets.push(options.target.documentIds);
   if(options.target.documentIds?.[0]!==undefined && options.target.documentIds[0]!==documentId)throw new Error('document replaced');
   return [{result:(options.target.documentIds?'synthetic-action':'ready') as T,documentId}];
  }},
 };
 return {api,targets,setDocument:(id:string)=>{documentId=id;},removed:()=>removed,created:()=>created};
}
test('withheld host permission refuses before opening or injecting a tab',async()=>{
 const f=fakeBrowser();f.api.permissions.contains=async()=>false;
 await assert.rejects(AccountTab.open(f.api,'delta',new AbortController().signal),{reason:'permission-required'});
 assert.equal(f.created(),0);assert.equal(f.targets.length,0);
});
test('inspected document is pinned; navigation never retargets a credential action',async()=>{
 const f=fakeBrowser(),tab=await AccountTab.open(f.api,'delta',new AbortController().signal);
 await tab.run('ISOLATED',()=> 'inspect');f.setDocument('document-b');
 await assert.rejects(tab.run('ISOLATED',()=> 'credential-action'),{reason:'injection-failed'});
 assert.deepEqual(f.targets.at(-1),['document-a']);assert.equal(f.removed(),1);
 const calls=f.targets.length;await assert.rejects(tab.run('ISOLATED',()=> 'must-not-dispatch'),{reason:'cancelled'});
 assert.equal(f.targets.length,calls);
});
test('next inspection can adopt a newly committed document',async()=>{
 const f=fakeBrowser(),tab=await AccountTab.open(f.api,'delta',new AbortController().signal);
 f.setDocument('document-b');await tab.ready();await tab.run('ISOLATED',()=> 'inspect');
 assert.deepEqual(f.targets.at(-1),['document-b']);await tab.close();assert.equal(f.removed(),1);
});
test('a stuck readiness injection has a deadline and cannot dispatch a later action',async()=>{
 const f=fakeBrowser(),tab=await AccountTab.open(f.api,'delta',new AbortController().signal);
 let complete:(value:any)=>void=()=>{};
 f.api.scripting.executeScript=()=>new Promise(resolve=>{complete=resolve;});
 await assert.rejects(tab.ready(30),{reason:'ready-timeout'});assert.equal(f.removed(),1);
 complete([{result:'ready',documentId:'late'}]);
 await assert.rejects(tab.run('ISOLATED',()=> 'secret'),{reason:'cancelled'});
});
test('abort cancels a pending command, closes its owned tab, and refuses subsequent commands',async()=>{
 const f=fakeBrowser(),controller=new AbortController(),tab=await AccountTab.open(f.api,'delta',controller.signal);
 f.api.scripting.executeScript=()=>new Promise(()=>{});
 const pending=tab.run('ISOLATED',()=> 'action');controller.abort();
 await assert.rejects(pending,{reason:'cancelled'});assert.equal(f.removed(),1);
 await assert.rejects(tab.run('MAIN',()=> 'later'),{reason:'cancelled'});
});
test('a click-only form attempts once and cannot claim authenticated without server identity',async()=>{
 let attempts=0;
 const driver:AccountDriver={identity:async()=>({state:'signed-out'}),page:async action=>{
  if(action==='password'){attempts++;return 'submitted';}return 'password';
 },beforePassword:async()=>{},wait:async()=>{await new Promise(r=>setTimeout(r,5));}};
 const result=await runAccountFlow({action:'recover',source:'delta',profile:'synthetic',credential:{username:'SYNTHETIC',password:'SYNTHETIC'},expected:null},driver,new AbortController().signal,30);
 // The deadline may expire immediately after the password or on the next
 // identity iteration; both must be terminal without another submission.
 assert.equal(result.status,'flow-timeout');assert.ok('lastPageState' in result);
 assert.ok(result.stage==='password'||result.stage==='identity');assert.equal(result.passwordAttempted,true);assert.equal(result.lastPageState,'password');assert.equal(attempts,1);
 assert.equal(validAccountResult(result),true);assert.equal('passwordSubmitted' in result,false);
});
test('credential-free diagnosis opens Sign in once and returns only finite page state',async()=>{
 const actions:string[]=[];let opened=false;
 const driver:AccountDriver={identity:async()=>({state:'signed-out'}),page:async action=>{
  actions.push(action);if(action==='open-login'){opened=true;return 'submitted';}return opened?'identifier':'unknown';
 },beforePassword:async()=>{throw Error('forbidden');},wait:async()=>{}};
 const result=await diagnoseAccount(driver,new AbortController().signal);
 assert.deepEqual(result,{lastPageState:'identifier',readyOutcome:'ready',failureCause:null,formShape:null,observation:null});
 assert.deepEqual(actions,['inspect','open-login','inspect']);assert.equal(JSON.stringify(result).includes('PRIVATE_SENTINEL'),false);
 assert.equal(validAccountDiagnostic(result),true);
 for(const bad of [{...result,identity:'PRIVATE_SENTINEL'},{...result,lastPageState:'private text'},{...result,readyOutcome:'failed'}])assert.equal(validAccountDiagnostic(bad),false);
 assert.equal(validAccountRequest({action:'diagnose',source:'united',profile:'synthetic'}),true);
 assert.equal(validAccountRequest({action:'diagnose',source:'united',profile:'synthetic',credential:{username:'SECRET',password:'SECRET'}}),false);
});

test('United never submits a password for an account preselected by the site',async()=>{
 const actions:string[]=[];
 const driver:AccountDriver={identity:async()=>({state:'unavailable'}),page:async action=>{
  actions.push(action);return 'password';
 },beforePassword:async()=>{throw Error('must not prepare password');},wait:async()=>{}};
 const result=await runAccountFlow({action:'recover',source:'united',profile:'synthetic',credential:{username:'SYNTHETIC',password:'SYNTHETIC'},expected:null},driver,new AbortController().signal);
 assert.equal(result.status,'contract-unobserved');assert.equal('passwordAttempted' in result&&result.passwordAttempted,false);
 assert.deepEqual(actions,['inspect','inspect','select-account']);
});

test('diagnosis never opens login after a positive private identity',async()=>{
 const driver:AccountDriver={identity:async()=>({state:'authenticated',identity:'PRIVATE_SENTINEL'}),page:async()=>{throw Error('must not navigate');},beforePassword:async()=>{},wait:async()=>{}};
 const result=await diagnoseAccount(driver,new AbortController().signal);
 assert.deepEqual(result,{lastPageState:'signed-in',readyOutcome:'ready',failureCause:null,formShape:null,observation:null});
 assert.equal(JSON.stringify(result).includes('PRIVATE_SENTINEL'),false);
});

test('only post-password verification hands off; pause can outlive the automatic deadline and cannot repeat credentials',async()=>{
 for(const challengeFirst of [false,true]){
  let attempted=0,promoted=0;
  const driver:AccountDriver={identity:async()=>({state:'signed-out'}),page:async action=>{
   if(action==='password'){attempted++;return 'submitted';}
   return challengeFirst||attempted?'verification-required':'password';
  },beforePassword:async()=>{},wait:async()=>{},verifyWithHuman:async()=>{promoted++;await new Promise(r=>setTimeout(r,60));return {state:'authenticated',identity:'SYNTHETIC_ACCOUNT'};}};
  const result=await runAccountFlow({action:'recover',source:'delta',profile:'fixture',credential:{username:'SYNTHETIC_ACCOUNT',password:'SYNTHETIC_PASSWORD'},expected:null},driver,new AbortController().signal,20);
  assert.equal(result.status,challengeFirst?'verification-required':'authenticated');assert.equal(attempted,challengeFirst?0:1);assert.equal(promoted,challengeFirst?0:1);
 }
});
test('human wait tolerates an untrusted hop without inspection, bounds abandonment, and stops on tab close',async()=>{
 let polls=0,reads=0;
 const driver={ready:async()=>++polls>=3,inspect:async()=>{assert.ok(polls>=3);return 'signed-in' as const;},identity:async()=>{reads++;return {state:'authenticated' as const,identity:'SYNTHETIC_ACCOUNT'};},wait:async()=>new Promise<void>(r=>setTimeout(r,5))};
 assert.equal((await waitForHumanVerification(driver,new AbortController().signal,200)).identity,'SYNTHETIC_ACCOUNT');assert.equal(reads,1);
 await assert.rejects(waitForHumanVerification({...driver,ready:async()=>false},new AbortController().signal,15),{reason:'flow-timeout'});
 await assert.rejects(waitForHumanVerification({...driver,ready:async()=>{throw new AccountTabError('cancelled');}},new AbortController().signal),{reason:'cancelled'});
});
test('human off-origin navigation is observed without an injection or tab closure',async()=>{
 const f=fakeBrowser();let url='https://www.delta.com/skymiles/login';
 f.api.tabs.get=async()=>({id:2,windowId:1,url});
 const tab=await AccountTab.open(f.api,'delta',new AbortController().signal);await tab.showForVerification();
 url='https://idp.example.invalid/verify';const before=f.targets.length;
 assert.equal(await tab.humanPageReady(),false);assert.equal(f.targets.length,before);assert.equal(f.removed(),0);
 url='https://www.delta.com/';assert.equal(await tab.humanPageReady(),true);await tab.close();
});

test('initializer runs while the trusted document is loading, once per document and pinned to it',async()=>{
 const f=fakeBrowser();let ready=false,documentId='document-a',initializations=0;
 f.api.scripting.executeScript=async<T>(options:Parameters<TabsApi['scripting']['executeScript']>[0])=>{
  if(options.target.documentIds){initializations++;assert.equal(ready,false);assert.deepEqual(options.target.documentIds,[documentId]);assert.deepEqual(options.args,['delta','install']);ready=true;return [{documentId,result:'installed' as T}];}
  return [{documentId,result:(ready?'ready':'loading') as T}];
 };
 const tab=await AccountTab.open(f.api,'delta',new AbortController().signal,()=> 'installed');
 assert.equal(initializations,1);await tab.ready();assert.equal(initializations,1);
 documentId='document-b';ready=false;await tab.ready();assert.equal(initializations,2);await tab.close();
});
test('an observed login entry is recoverable without asserting sign-out',async()=>{
 const driver:AccountDriver={identity:async()=>({state:'unavailable'}),page:async()=> 'login-entry',beforePassword:async()=>{},wait:async()=>{}};
 assert.deepEqual(await runAccountFlow({action:'check',source:'delta',profile:'fixture',expected:null},driver,new AbortController().signal),
  {status:'login-required',stage:'session',passwordAttempted:false,lastPageState:'login-entry'});
 let opened=0;driver.page=async action=>{if(action==='open-login'){opened++;return 'unknown';}return 'login-entry';};
 const r=await runAccountFlow({action:'recover',source:'delta',profile:'fixture',expected:null,credential:{username:'SYNTHETIC',password:'SYNTHETIC'}},driver,new AbortController().signal);
 assert.equal(r.status,'contract-unobserved');assert.equal(opened,1);
});

test('a failed early read-only initializer preserves the tab for a successful late observation',async()=>{
 const f=fakeBrowser();let attempts=0;
 f.api.scripting.executeScript=async<T>(options:Parameters<TabsApi['scripting']['executeScript']>[0])=>{
  if(options.world==='MAIN'&&++attempts===1)throw Error('Synthetic document replacement');
  return [{documentId:'document-a',result:(options.world==='MAIN'?'late identity':'ready') as T}];
 };
 const tab=await AccountTab.open(f.api,'delta',new AbortController().signal,()=> 'installed');
 assert.equal(attempts,1);assert.equal(f.removed(),0);
 assert.equal(await tab.run('MAIN',()=> 'late identity'),'late identity');assert.equal(attempts,2);
 await tab.close();assert.equal(f.removed(),1);
});

test('ready runs every initializer before returning even when the document starts ready',async()=>{
 const f=fakeBrowser(),calls:string[]=[];let doc='ready-a';
 f.api.scripting.executeScript=async<T>(o:Parameters<TabsApi['scripting']['executeScript']>[0])=>{
  if(o.world==='MAIN'){calls.push(o.func.name);assert.deepEqual(o.target.documentIds,[doc]);}
  return [{documentId:doc,result:'ready' as T}];
 };
 const tab=await AccountTab.open(f.api,'delta',new AbortController().signal,[function search(){return 'installed';},function identity(){return 'installed';}]);
 assert.deepEqual(calls,['search','identity']);await tab.ready();assert.equal(calls.length,2);
 doc='ready-b';await tab.ready();assert.deepEqual(calls,['search','identity','search','identity']);await tab.close();
});

test('bound recovery hands off before password and after a stalled form; unknown pages stay terminal',async()=>{
 const salt='c'.repeat(64),identity='SYNTHETIC_ACCOUNT';
 const {identityDigest}=await import('../../flight-harness/src/account-binding.js');
 const expected={salt,identityDigest:identityDigest(salt,identity)};
 for(const mode of ['verification-required','credential-rejected','site-error','stall','unknown'] as const){
  let attempts=0,handoffs=0;
  const credential={username:identity,password:'SYNTHETIC_PASSWORD'};
  const driver:AccountDriver={identity:async()=>({state:'unavailable'}),beforePassword:async()=>{},
   page:async action=>{if(action==='password'){attempts++;return 'submitted';}return mode==='stall'?'password':mode;},
   wait:()=>new Promise(r=>setTimeout(r,5)),verifyWithHuman:async proof=>{handoffs++;assert.deepEqual(proof,expected);assert.equal(credential.password,'');return {state:'authenticated',identity};}};
  const result=await runAccountFlow({action:'recover',source:'delta',profile:'fixture',expected,credential},driver,new AbortController().signal,40);
  assert.equal(result.status,mode==='unknown'?'flow-timeout':'authenticated');
  assert.equal(handoffs,mode==='unknown'?0:1);assert.equal(attempts,mode==='stall'?1:0);
 }
});
test('manual request requires proof, forbids credentials and never performs a form action',async()=>{
 const {identityDigest}=await import('../../flight-harness/src/account-binding.js');
 const expected={salt:'d'.repeat(64),identityDigest:identityDigest('d'.repeat(64),'SYNTHETIC_ACCOUNT')};
 const request={action:'manual' as const,source:'delta' as const,profile:'fixture',expected};
 assert.equal(validAccountRequest(request),true);
 for(const invalid of [{...request,expected:null},{...request,credential:{username:'PRIVATE',password:'PRIVATE'}},{...request,url:'https://example.com'}])assert.equal(validAccountRequest(invalid),false);
 let handoffs=0;
 const driver:AccountDriver={identity:async()=>({state:'unavailable'}),page:async()=>{throw Error('Manual must not automate the form');},beforePassword:async()=>{throw Error('Manual must not prepare credentials');},wait:async()=>{},verifyWithHuman:async proof=>{assert.deepEqual(proof,expected);handoffs++;return {state:'authenticated',identity:'SYNTHETIC_ACCOUNT'};}};
 const result=await runAccountFlow(request,driver,new AbortController().signal);
 assert.equal(result.status,'authenticated');assert.equal(result.passwordAttempted,false);assert.equal(handoffs,1);
});
test('human correction waits through page errors and wrong identity; expiry never releases wrong-account data',async()=>{
 const {identityDigest}=await import('../../flight-harness/src/account-binding.js');
 const expected={salt:'e'.repeat(64),identityDigest:identityDigest('e'.repeat(64),'RIGHT')};
 let polls=0;
 const driver={ready:async()=>true,inspect:async()=>++polls===1?'site-error' as const:'signed-in' as const,identity:async()=>({state:'authenticated' as const,identity:polls<3?'WRONG':'RIGHT'}),wait:()=>new Promise<void>(r=>setTimeout(r,5))};
 assert.equal((await waitForHumanVerification(driver,new AbortController().signal,200,expected)).identity,'RIGHT');
 await assert.rejects(waitForHumanVerification({...driver,identity:async()=>({state:'authenticated',identity:'WRONG'})},new AbortController().signal,30,expected),{reason:'identity-mismatch'});
});

test('human navigation observes only its owned trusted tab and removes the listener on close',async()=>{
 const f=fakeBrowser();
 type Listener=NonNullable<TabsApi['tabs']['onUpdated']>['addListener'] extends (listener:infer L)=>void?L:never;
 let listener:Listener|undefined,removed=0;
 const emit=(...args:Parameters<Listener>)=>{assert.ok(listener);listener(...args);};
 let doc='a',url='https://www.delta.com/',installs=0;
 f.api.tabs.get=async()=>({id:2,windowId:1,url});
 f.api.tabs.onUpdated={addListener:l=>{assert.equal(listener,undefined);listener=l;},removeListener:l=>{if(listener===l){listener=undefined;removed++;}}};
 f.api.scripting.executeScript=async<T>(o:Parameters<TabsApi['scripting']['executeScript']>[0])=>{
  if(o.world==='MAIN'){installs++;assert.deepEqual(o.target.documentIds,[doc]);assert.deepEqual(o.args,['delta','install']);}
  return [{documentId:doc,result:'ready' as T}];
 };
 const tab=await AccountTab.open(f.api,'delta',new AbortController().signal,()=> 'installed');
 assert.equal(listener,undefined);assert.equal(installs,1);await tab.showForVerification();assert.ok(listener);
 emit(3,{status:'complete'},{id:3,url});emit(2,{status:'complete'},{id:2,url:'https://elsewhere.invalid/'});
 emit(2,{status:'loading'},{id:2,url,pendingUrl:url+'next'});
 await new Promise(r=>setTimeout(r,10));assert.equal(installs,1);
 doc='b';emit(2,{status:'complete'},{id:2,url});await new Promise(r=>setTimeout(r,10));assert.equal(installs,2);
 // Only ordinary ready() adopts the new document for subsequent operations.
 await tab.ready();assert.equal(installs,3);await tab.close();assert.equal(removed,1);assert.equal(listener,undefined);
});

test('United summary probe changes only the fixed diagnostic route',async()=>{
 for(const action of ['diagnose','check'] as const){
  const f=fakeBrowser(),urls:string[]=[];let url='about:blank';
  f.api.tabs.update=async(_id,options)=>{if(options.url){url=options.url;urls.push(url);}return {id:2,url};};
  f.api.tabs.get=async()=>({id:2,url,status:'complete'});
  f.api.scripting.executeScript=async<T>(options:Parameters<TabsApi['scripting']['executeScript']>[0])=>{
   let result:unknown='ready';
   if(options.func.name==='unitedAccountSummaryIdentity')result={state:'authenticated',identity:'PRIVATE123'};
   if(options.func.name==='airlineIdentity')result=options.args[1]==='diagnose'?{passive:{endpoint:'profile',transport:'ok',identityState:'authenticated',travelers:'one'},direct:{endpoint:'none',transport:'unobserved',identityState:'unavailable',travelers:'absent'}}:{state:'authenticated',identity:'PRIVATE_SENTINEL'};
   return [{result:result as T,documentId:'fixture-document'}];
  };
  await performAccount(action==='diagnose'?{action,source:'united',profile:'fixture'}:{action,source:'united',profile:'fixture',expected:null},f.api,new AbortController().signal);
  assert.deepEqual(urls,action==='diagnose'?['https://www.united.com/en/us/myunited']:['https://www.united.com/en/us/myunited']);
  assert.equal(f.removed(),1);
 }
});

test('United diagnosis preserves a failed injection as a finite cause without private error text',async()=>{
 const f=fakeBrowser();let url='about:blank';
 f.api.tabs.update=async(_id,options)=>{if(options.url)url=options.url;return {id:2,url};};f.api.tabs.get=async()=>({id:2,url,status:'complete'});
 f.api.scripting.executeScript=async<T>(options:Parameters<TabsApi['scripting']['executeScript']>[0])=>{
  if(options.func.name==='unitedAccountSummaryIdentity')throw new Error('PRIVATE_INJECTION_DETAILS');
  let result:unknown='ready';
  if(options.func.name==='airlineIdentity')result=options.args[1]==='diagnose'?{passive:{endpoint:'profile',transport:'ok',identityState:'authenticated',travelers:'one'},direct:{endpoint:'none',transport:'unobserved',identityState:'unavailable',travelers:'absent'}}:{state:'authenticated',identity:'PRIVATE_ID'};
  return [{result:result as T,documentId:'fixture-document'}];
 };
 const result=await performAccount({action:'diagnose',source:'united',profile:'fixture'},f.api,new AbortController().signal);
 assert.ok(validAccountDiagnostic(result));assert.equal(result.observation,null);assert.equal(result.failureCause,'injection-failed');assert.equal(f.removed(),1);assert.doesNotMatch(JSON.stringify(result),/PRIVATE/);
});

test('session observation deadline does not start a readiness check with one millisecond left',async t=>{
 const times=[0,9998,9998,9999,9999];let reads=0,readiness=0;
 t.mock.method(Date,'now',()=>times.shift()??10001);
 const owned={run:async()=>{reads++;return {state:'unavailable'};},ready:async(budget:number)=>{readiness++;assert.ok(budget>=1000,'normal observation expiry must not close a usable tab');}} as unknown as AccountTab;
 assert.deepEqual(await initialAccountIdentity(owned,'delta',new AbortController().signal),{state:'unavailable'});assert.equal(readiness,0);assert.equal(reads,3);
});

test('session observation still polls and accepts matching response evidence with time remaining',async t=>{
 let now=0,reads=0;const budgets:number[]=[];
 t.mock.method(Date,'now',()=>now);
 const owned={run:async()=>++reads===4?{state:'authenticated',identity:'SYNTHETIC_ACCOUNT'}:{state:'unavailable'},ready:async(budget:number)=>{now=400;budgets.push(budget);}} as unknown as AccountTab;
 assert.deepEqual(await initialAccountIdentity(owned,'delta',new AbortController().signal),{state:'authenticated',identity:'SYNTHETIC_ACCOUNT'});assert.deepEqual(budgets,[2000]);assert.equal(reads,4);
});

test('Delta unknown check only reobserves passively and retains account boundaries',async t=>{
 const {identityDigest}=await import('../../flight-harness/src/account-binding.js');
 const salt='a'.repeat(64),expected={salt,identityDigest:identityDigest(salt,'SYNTHETIC_EXPECTED')};
 for(const outcome of ['matching','wrong','unbound','signed-out','form','missing'] as const){
  let now=0,cold=0,passive=0; t.mock.method(Date,'now',()=>now);
  const driver:AccountDriver={identity:async()=>{cold++;now=11000;return {state:'unavailable'};},observeIdentity:async()=>{
   passive++;return now<12000||outcome==='missing'?{state:'unavailable'}:outcome==='signed-out'?{state:'signed-out'}:{state:'authenticated',identity:outcome==='wrong'?'SYNTHETIC_WRONG':'SYNTHETIC_EXPECTED'};
  },page:async action=>{assert.equal(action,'inspect');return outcome==='form'?'identifier':'unknown';},wait:async()=>{now+=400;},beforePassword:async()=>{throw Error('must not log in');}};
  const result=await runAccountFlow({action:'check',source:'delta',profile:'fixture',expected:outcome==='unbound'?null:expected},driver,new AbortController().signal);
  assert.equal(result.status,({matching:'authenticated',wrong:'identity-mismatch',unbound:'account-unbound','signed-out':'signed-out',form:'signed-out',missing:'contract-unobserved'} as const)[outcome]);
  assert.equal(cold,1);assert.ok(now<=20000);assert.equal(passive===0,outcome==='form');t.mock.restoreAll();
 }
});

test('United summary readiness failures retain their cause and do not attempt a fallback on the closed tab',async()=>{
 let reads=0;
 const owned={ready:async()=>{throw new AccountTabError('ready-timeout');},run:async()=>{reads++;throw new AccountTabError('cancelled');}} as unknown as AccountTab;
 await assert.rejects(initialAccountIdentity(owned,'united',new AbortController().signal),{reason:'ready-timeout'});assert.equal(reads,0);
});

test('readiness timeout reports finite pending, loading and probe causes without URLs or page data',async()=>{
 for(const cause of ['pending-navigation','document-loading','probe-timeout'] as const){
  const f=fakeBrowser(),tab=await AccountTab.open(f.api,'delta',new AbortController().signal);
  if(cause==='pending-navigation')f.api.tabs.get=async()=>({id:2,url:'https://www.delta.com/',pendingUrl:'https://www.delta.com/PRIVATE_URL'});
  else f.api.scripting.executeScript=cause==='probe-timeout'?()=>new Promise(()=>{}):async<T>()=>[{result:'loading' as T,documentId:'fixture'}];
  await assert.rejects(tab.ready(30),(error:unknown)=>error instanceof AccountTabError&&error.reason==='ready-timeout'&&error.readinessCause===cause&&!JSON.stringify(error).includes('PRIVATE'));
  assert.equal(f.removed(),1);
 }
});

test('a stalled read-only readiness probe retries within its allowance and late results cannot retarget actions',async()=>{
 const f=fakeBrowser(),tab=await AccountTab.open(f.api,'delta',new AbortController().signal,()=> 'installed');
 const original=f.api.scripting.executeScript;let probes=0,late:(value:any)=>void=()=>{};
 f.setDocument('document-b');
 f.api.scripting.executeScript=async<T>(options:Parameters<TabsApi['scripting']['executeScript']>[0])=>{
  if(!options.target.documentIds&&++probes===1)return new Promise(resolve=>{late=resolve;});
  return await original(options) as {result?:T;documentId?:string}[];
 };
 await tab.ready(4500);assert.equal(probes,2);assert.equal(f.removed(),0);
 late([{result:'ready',documentId:'obsolete-document'}]);await Promise.resolve();await Promise.resolve();
 await tab.run('ISOLATED',()=> 'inspect');assert.deepEqual(f.targets.at(-1),['document-b']);
 assert.ok(!f.targets.some(ids=>ids?.includes('obsolete-document')));
 await tab.close();assert.equal(f.removed(),1);
});

test('repeated read-only probe timeouts still expire and reject late actions',async()=>{
 const f=fakeBrowser(),tab=await AccountTab.open(f.api,'delta',new AbortController().signal);let probes=0;
 f.api.scripting.executeScript=()=>{probes++;return new Promise(()=>{});};
 await assert.rejects(tab.ready(2800),(error:unknown)=>error instanceof AccountTabError&&error.reason==='ready-timeout'&&error.readinessCause==='probe-timeout');
 assert.equal(probes,2);assert.equal(f.removed(),1);
 await assert.rejects(tab.run('ISOLATED',()=> 'must-not-run'),{reason:'cancelled'});assert.equal(probes,2);
});

test('readiness retry rechecks origin and cannot adopt a probe after cancellation',async()=>{
 for(const mode of ['origin','cancel'] as const){
  const f=fakeBrowser(),controller=new AbortController(),tab=await AccountTab.open(f.api,'delta',controller.signal);let probes=0;
  f.api.scripting.executeScript=()=>{probes++;if(mode==='origin')f.api.tabs.get=async()=>({id:2,url:'https://untrusted.example/'});return new Promise(()=>{});};
  const pending=tab.ready(4500);if(mode==='cancel')setTimeout(()=>controller.abort(),20);
  await assert.rejects(pending,{reason:mode==='origin'?'contract-unobserved':'cancelled'});
  assert.equal(probes,1);assert.equal(f.removed(),1);
 }
});

test('United resets a remembered account once before selecting the requested identifier and password',async()=>{
 const {identityDigest}=await import('../../flight-harness/src/account-binding.js');
 const expected={salt:'9'.repeat(64),identityDigest:identityDigest('9'.repeat(64),'REQUESTED')};
 for(const wrong of [false,true]){
  let state:'password'|'identifier'|'signed-in'='password',selected=false,authenticated=false;
  const actions:string[]=[];
  const driver:AccountDriver={identity:async()=>authenticated?{state:'authenticated',identity:wrong?'WRONG':'REQUESTED'}:{state:'signed-out'},
   page:async(action,credential)=>{
    actions.push(action);
    if(action==='select-account'){assert.equal(credential,undefined);state='identifier';return 'submitted';}
    if(action==='identifier'){assert.equal(state,'identifier');assert.deepEqual(credential,{username:'REQUESTED',password:''});selected=true;state='password';return 'submitted';}
    if(action==='password'){assert.equal(selected,true);assert.equal(credential?.password,'SYNTHETIC_PASSWORD');authenticated=true;state='signed-in';return 'submitted';}
    return state;
   },beforePassword:async()=>{assert.equal(selected,true);},wait:async()=>{}};
  const result=await runAccountFlow({action:'recover',source:'united',profile:'fixture',expected,credential:{username:'REQUESTED',password:'SYNTHETIC_PASSWORD'}},driver,new AbortController().signal);
  assert.equal(result.status,wrong?'identity-mismatch':'authenticated');
  assert.deepEqual(actions.filter(a=>a!=='inspect'),['select-account','identifier','password']);
 }
});

test('United remembered-account failure never enters a password and hands off only a bound recognized form',async()=>{
 const {identityDigest}=await import('../../flight-harness/src/account-binding.js');
 const expected={salt:'8'.repeat(64),identityDigest:identityDigest('8'.repeat(64),'REQUESTED')};
 for(const mode of ['missing','noop','unknown','transport','cancel'] as const)for(const bound of [false,true]){
  const controller=new AbortController();let selections=0,handoffs=0;
  const credential={username:'REQUESTED',password:'SYNTHETIC_PASSWORD'};
  const driver:AccountDriver={identity:async()=>({state:'signed-out'}),
   page:async action=>{
    if(action==='inspect')return mode==='unknown'&&selections?'unknown':'password';
    assert.equal(action,'select-account');assert.equal(++selections,1);
    if(mode==='transport')throw new AccountTabError('network-error');
    if(mode==='cancel'){controller.abort();throw new AccountTabError('cancelled');}
    return mode==='missing'?'password':'submitted';
   },beforePassword:async()=>{throw Error('must not prepare password');},wait:()=>new Promise(r=>setTimeout(r,2)),
   verifyWithHuman:async proof=>{handoffs++;assert.deepEqual(proof,expected);assert.deepEqual(credential,{username:'',password:''});return {state:'authenticated',identity:'REQUESTED'};}};
  const result=await runAccountFlow({action:'recover',source:'united',profile:'fixture',expected:bound?expected:null,credential},driver,controller.signal,25);
  assert.equal(selections,1);assert.equal(result.passwordAttempted,false);
  const eligible=bound&&(mode==='missing'||mode==='noop');assert.equal(handoffs,eligible?1:0);
  assert.equal(result.status,eligible?'authenticated':mode==='missing'?'contract-unobserved':mode==='transport'?'network-error':mode==='cancel'?'cancelled':'flow-timeout');
 }
});

test('United combined login submits selected credentials once and requires the expected final identity',async()=>{
 const {identityDigest}=await import('../../flight-harness/src/account-binding.js');
 const expected={salt:'6'.repeat(64),identityDigest:identityDigest('6'.repeat(64),'REQ00001')};
 for(const remembered of [false,true])for(const wrong of [false,true]){
  let state:'password'|'credentials'|'signed-in'=remembered?'password':'credentials',authenticated=false,attempts=0,switches=0;
  const driver:AccountDriver={identity:async()=>authenticated?{state:'authenticated',identity:wrong?'OTHER002':'REQ00001'}:{state:'signed-out'},
   page:async(action,credential)=>{
    if(action==='inspect')return state;
    if(action==='select-account'){assert.equal(++switches,1);assert.equal(credential,undefined);state='credentials';return 'submitted';}
    assert.equal(action,'password');assert.equal(state,'credentials');assert.deepEqual(credential,{username:'REQ00001',password:'SYNTHETIC_PASSWORD'});
    assert.equal(++attempts,1);authenticated=true;state='signed-in';return 'submitted';
   },beforePassword:async()=>{assert.equal(state,'credentials');},wait:async()=>{}};
  const result=await runAccountFlow({action:'recover',source:'united',profile:'fixture',expected,credential:{username:'REQ00001',password:'SYNTHETIC_PASSWORD'}},driver,new AbortController().signal);
  assert.equal(result.status,wrong?'identity-mismatch':'authenticated');assert.equal(result.passwordAttempted,true);assert.equal(switches,remembered?1:0);
  assert.equal(validAccountResult(result),true);
 }
});

test('United combined identifier incompatibility is precise, has no retry, and only hands off a bound alias',async()=>{
 const {identityDigest}=await import('../../flight-harness/src/account-binding.js');
 const expected={salt:'5'.repeat(64),identityDigest:identityDigest('5'.repeat(64),'REQ00001')};
 for(const bound of [false,true])for(const human of [false,true]){
  const credential={username:'synthetic@example.invalid',password:'SYNTHETIC_PASSWORD'};let actions=0,handoffs=0;
  const driver:AccountDriver={identity:async()=>({state:'signed-out'}),page:async action=>{
   if(action==='inspect')return 'credentials';assert.equal(action,'password');actions++;return 'credential-field-unusable';
  },beforePassword:async()=>{},wait:async()=>{throw Error('refusal must not retry');},
  ...(human?{verifyWithHuman:async()=>{handoffs++;assert.deepEqual(credential,{username:'',password:''});return {state:'authenticated' as const,identity:'REQ00001'};}}:{})};
  const result=await runAccountFlow({action:'recover',source:'united',profile:'fixture',expected:bound?expected:null,credential},driver,new AbortController().signal);
  assert.equal(actions,1);assert.equal(result.passwordAttempted,false);assert.equal(handoffs,bound&&human?1:0);
  assert.equal(result.status,bound&&human?'authenticated':'credential-field-unusable');assert.equal(validAccountResult(result),true);
 }
});

test('United combined form is signed-out evidence for checks and lost submission is never replayed',async()=>{
 const actions:string[]=[];
 const driver:AccountDriver={identity:async()=>({state:'unavailable'}),page:async action=>{
  actions.push(action);if(action==='inspect')return 'credentials';throw new AccountTabError('injection-failed');
 },beforePassword:async()=>{},wait:async()=>{throw Error('no retry');}};
 const check=await runAccountFlow({action:'check',source:'united',profile:'fixture',expected:null},driver,new AbortController().signal);
 assert.equal(check.status,'signed-out');assert.deepEqual(actions,['inspect']);actions.length=0;
 const failed=await runAccountFlow({action:'recover',source:'united',profile:'fixture',expected:null,credential:{username:'REQ00001',password:'SYNTHETIC_PASSWORD'}},driver,new AbortController().signal);
 assert.equal(failed.status,'injection-failed');assert.equal(actions.filter(a=>a==='password').length,1);
});

test('United remembered permission is separate from identifier entry and still needs final identity',async()=>{
 const {identityDigest}=await import('../../flight-harness/src/account-binding.js');
 const expected={salt:'8'.repeat(64),identityDigest:identityDigest('8'.repeat(64),'REQ00001')};
 for(const mode of ['match','wrong-final','lost-reply','unbound','mismatch','unknown'] as const){
  let probed=0,submitted=0,selected=0;
  const driver:AccountDriver={identity:async()=>submitted&&mode!=='lost-reply'?{state:'authenticated',identity:mode==='wrong-final'?'OTHER002':'REQ00001'}:{state:'signed-out'},
   page:async action=>{if(action==='inspect')return submitted?'signed-in':'password';assert.equal(action,'select-account');selected++;return 'password';},
   rememberedAccount:async()=>{probed++;return mode==='mismatch'?'no-match':mode==='unknown'?'not-recognized':'bound-match';},
   rememberedPassword:async(p,password)=>{assert.deepEqual(p,expected);assert.equal(password,'SYNTHETIC_PASSWORD');submitted++;if(mode==='lost-reply')throw new AccountTabError('injection-failed');return 'submitted';},
   beforePassword:async()=>{},wait:async()=>{}};
  const result=await runAccountFlow({action:'recover',source:'united',profile:'fixture',expected:mode==='unbound'?null:expected,credential:{username:'synthetic@example.invalid',password:'SYNTHETIC_PASSWORD'}},driver,new AbortController().signal);
  const match=['match','wrong-final','lost-reply'].includes(mode);
  assert.equal(probed,mode==='unbound'?0:1);assert.equal(submitted,match?1:0);assert.equal(selected,match?0:1);
  assert.equal(result.status,mode==='match'?'authenticated':mode==='wrong-final'?'identity-mismatch':mode==='lost-reply'?'injection-failed':'contract-unobserved');
 }
});

test('remembered permission cannot survive a document replacement or readiness failure',async()=>{
 for(const changed of [false,true]){
  const f=fakeBrowser(),tab=await AccountTab.open(f.api,'delta',new AbortController().signal);
  const permit=tab.currentDocument();assert.ok(permit);
  if(changed)f.setDocument('document-b');await tab.ready();
  assert.equal(tab.currentDocument()===permit,!changed);
  await tab.close();assert.equal(tab.currentDocument(),undefined);
 }
});

test('production remembered driver sends minimal arguments and never retargets or replays password actions',async()=>{
 const {identityDigest}=await import('../../flight-harness/src/account-binding.js');
 const expected={salt:'8'.repeat(64),identityDigest:identityDigest('8'.repeat(64),'REQ00001')};
 for(const mode of ['success','navigation','untrusted','lost-reply'] as const){
  const f=fakeBrowser();let doc='document-a',probed=false,actions=0,url='https://www.united.com/en/us/myunited';
  f.api.tabs.get=async()=>({id:2,windowId:1,url});
  f.api.scripting.executeScript=async<T>(o:Parameters<TabsApi['scripting']['executeScript']>[0])=>{
   const activeDoc=doc;if(o.target.documentIds)assert.deepEqual(o.target.documentIds,[activeDoc]);
   let result:unknown;
   if(!o.target.documentIds)result='ready';
   else if(o.func.name==='unitedAccountSummaryIdentity')result=actions?{state:'authenticated',identity:'REQ00001'}:{state:'unavailable'};
   else if(o.func.name==='airlineIdentity'){
    result={state:'unavailable'};
    if(probed&&mode==='navigation')doc='document-b';
    if(probed&&mode==='untrusted')url='https://untrusted.example/';
   }else if(o.args[1]==='inspect-shape')result={state:actions?'signed-in':'password',formShape:null};
   else if(o.args[1]==='remembered-proof'){
    assert.equal(o.world,'ISOLATED');assert.deepEqual(o.args,['united','remembered-proof',null,{salt:expected.salt}]);
    probed=true;result=expected.identityDigest;
   }else if(o.args[1]==='remembered-password'){
    assert.equal(o.world,'ISOLATED');assert.deepEqual(o.args,['united','remembered-password',null,{...expected,password:'SYNTHETIC_PASSWORD'}]);
    actions++;if(mode==='lost-reply')throw Error('Synthetic lost action reply');result='submitted';
   }else throw Error('Unexpected fixed operation');
   return [{documentId:activeDoc,result:result as T}];
  };
  const result=await performAccount({action:'recover',source:'united',profile:'fixture',expected,credential:{username:'synthetic@example.invalid',password:'SYNTHETIC_PASSWORD'}},f.api,new AbortController().signal);
  assert.ok('status' in result);assert.equal(result.status,mode==='success'?'authenticated':mode==='untrusted'?'contract-unobserved':'injection-failed');
  assert.equal(actions,mode==='success'||mode==='lost-reply'?1:0);assert.equal(f.removed(),1);
 }
});

test('Delta fallback preserves positive identity and signed-out evidence; unknown pages do not navigate',async()=>{
 for(const state of ['authenticated','signed-out','unavailable'] as const){
  let probes=0,navigations=0;const identity=state==='authenticated'?{state,identity:'SYNTHETIC'}:{state};
  const owned={run:async()=>{probes++;return false;},openLogin:async()=>{navigations++;}} as unknown as AccountTab;
  assert.deepEqual(await restoreDeltaAccountEntry(owned,identity,'recover'),identity);
  assert.equal(probes,state==='unavailable'?1:0);assert.equal(navigations,0);
 }
});
test('observed Delta empty homepage uses one existing login navigation before a fresh identity read',async()=>{
 const calls:string[]=[];
 const owned={run:async(world:string,_fn:unknown,...args:unknown[])=>{calls.push(world);return world==='ISOLATED'?true:{state:'signed-out'};},openLogin:async()=>{calls.push('navigate');}} as unknown as AccountTab;
 assert.deepEqual(await restoreDeltaAccountEntry(owned,{state:'unavailable'},'recover'),{state:'signed-out'});
 assert.deepEqual(calls,['ISOLATED','navigate','MAIN']);
});

test('explicit navigation waits for a new document even when the browser omits pendingUrl',async()=>{
 const f=fakeBrowser(),tab=await AccountTab.open(f.api,'delta',new AbortController().signal);
 let navigationRequested=false;
 f.api.tabs.update=async()=>{navigationRequested=true;setTimeout(()=>f.setDocument('document-b'),40);return {id:2};};
 await tab.openLogin();
 assert.equal(navigationRequested,true);assert.equal(tab.currentDocument(),'document-b');
 await tab.run('ISOLATED',()=> 'inspected-new-page');
 assert.deepEqual(f.targets.at(-1),['document-b']);await tab.close();
});

for(const transient of ['rejected','empty'] as const)test('read-only readiness tolerates document replacement: '+transient,async()=>{
 const f=fakeBrowser(),tab=await AccountTab.open(f.api,'delta',new AbortController().signal),original=f.api.scripting.executeScript;let reads=0;
 f.api.scripting.executeScript=async options=>{if(!options.target.documentIds&&++reads===1){if(transient==='rejected')throw Error('document replaced');return [];}return original(options);};
 await tab.ready(1000);assert.equal(reads,2);assert.equal(f.removed(),0);await tab.close();
});

for(const action of ['check','diagnose'] as const)test('Delta '+action+' never navigates an unavailable identity to login',async()=>{
 const owned={run:async()=>{assert.fail('observational check must not trigger login fallback');},openLogin:async()=>{assert.fail('observational check navigated to login');}} as unknown as AccountTab;
 assert.deepEqual(await restoreDeltaAccountEntry(owned,{state:'unavailable'},action),{state:'unavailable'});
});

test('only the known Delta unavailable entry permits recovery without navigating or asserting sign-out',async()=>{
 for(const [source,known,identity,expected] of [['delta',true,'unavailable','login-required'],['delta',false,'unavailable','contract-unobserved'],['united',true,'unavailable','contract-unobserved'],['delta',true,'signed-out','signed-out']] as const){
  let probes=0;const driver:AccountDriver={identity:async()=>({state:identity}),page:async action=>{assert.equal(action,'inspect');return 'unknown';},beforePassword:async()=>{assert.fail('check submitted password');},wait:async()=>{},recoveryEntryUnavailable:async()=>{probes++;return known;}};
  const result=await runAccountFlow({action:'check',source,profile:'fixture',expected:null},driver,new AbortController().signal);
  assert.equal(result.status,expected);assert.ok('lastPageState' in result);assert.equal(result.lastPageState,'unknown');assert.equal(probes,source==='delta'&&identity==='unavailable'?1:0);
 }
});
test('late Delta account evidence wins before unavailable-entry recovery classification',async()=>{
 const driver:AccountDriver={identity:async()=>({state:'unavailable'}),observeIdentity:async()=>({state:'authenticated',identity:'SYNTHETIC'}),page:async()=> 'unknown',beforePassword:async()=>{assert.fail('password forbidden');},wait:async()=>{},recoveryEntryUnavailable:async()=>{assert.fail('late identity ignored');}};
 const result=await runAccountFlow({action:'check',source:'delta',profile:'fixture',expected:null},driver,new AbortController().signal);
 assert.equal(result.status,'account-unbound');
});

// A1 LW-3: the 10-minute human login window at the extension account operation.
// Entry is performAccount with its real AccountTab, flow deadline and polling,
// a fake tab interface and a mocked clock (setTimeout and Date). No browser,
// provider, account or real password; each case runs in well under a second.
const windowMs=10*60*1000,earlierWorkMs=3*60*1000;
const windowIdentity='SYNTHETIC_ACCOUNT',windowSalt='f'.repeat(64);
const windowProof={salt:windowSalt,identityDigest:createHash('sha256').update(windowSalt+'\0'+windowIdentity).digest('hex')};
type WindowCase='complete'|'never'|'changes'|'closed'|'interrupted'|'network'|'wrong';
type WindowAction='manual'|'recover';
function windowRequest(source:'delta'|'united',action:WindowAction):Exclude<AccountRequest,{action:'diagnose'|'check'}> {
 return action==='manual'?{action,source,profile:'synthetic',expected:windowProof}:
  {action,source,profile:'synthetic',expected:windowProof,credential:{username:'synthetic@example.invalid',password:'SYNTHETIC_PASSWORD'},humanPolicy:'allow'};
}
function windowBrowser(t:{mock:{timers:{tick(ms:number):void}}},source:'delta'|'united',mode:WindowCase,controller:AbortController) {
 const home=source==='delta'?'https://www.delta.com/':'https://www.united.com/en/us/myunited';
 let promptAt:number|undefined,removedAt:number|undefined,listener:unknown,listenerRemoved=0,prompts=0,focus=0,scripts=0;
 const inspections:{at:number;state:PageState}[]=[],formActions:string[]=[];
 const elapsed=()=>promptAt===undefined?-1:Date.now()-promptAt;
 // Case c: a verification challenge, a corrected form error, a repeated
 // sign-in prompt, then the challenge again. Each phase is a new document.
 const phase=()=>mode==='changes'?Math.min(3,Math.floor(Math.max(0,elapsed())/120000)):0;
 const pageState=():PageState=>promptAt===undefined?'verification-required':mode==='wrong'&&elapsed()>=60000||mode==='complete'&&elapsed()>=windowMs-1000?'signed-in':(['verification-required','credential-rejected','identifier','verification-required'] as const)[phase()]!;
 const identityNow=()=>{
  const e=elapsed();
  if(mode==='complete'&&e>=windowMs-1000)return {state:'authenticated',identity:windowIdentity};
  if(mode==='wrong'&&e>=60000)return {state:'authenticated',identity:'SYNTHETIC_OTHER_ACCOUNT'};
  return {state:'unavailable'};
 };
 const api:TabsApi={
  permissions:{contains:async()=>true},
  windows:{getAll:async()=>[{id:1,type:'normal'}],update:async()=>{focus++;return {};}},
  tabs:{
   onUpdated:{addListener:l=>{listener=l;},removeListener:l=>{if(listener===l){listener=undefined;listenerRemoved++;}}},
   // Earlier work in the same command: 3 simulated minutes before the prompt.
   create:async()=>{t.mock.timers.tick(earlierWorkMs);return {id:2};},
   update:async()=>({id:2}),
   get:async()=>{
    if(removedAt!==undefined)throw Error('PRIVATE_TAB_GONE');
    if(mode==='closed'&&elapsed()>=300000)throw Error('PRIVATE_TAB_CLOSED_BY_PERSON');
    if(mode==='interrupted'&&elapsed()>=300000&&!controller.signal.aborted)controller.abort();
    return {id:2,windowId:1,status:'complete',url:mode==='network'&&elapsed()>=300000?'chrome-error://chromewebdata/':home};
   },
   remove:async()=>{removedAt=Date.now();},
  },
  scripting:{executeScript:async<T>(o:Parameters<TabsApi['scripting']['executeScript']>[0])=>{
   scripts++;const documentId=`synthetic-document-${phase()}`;let result:unknown;
   const name=o.func.name;
   if(name==='documentReadiness')result='ready';
   else if(name==='airlineIdentity')result=o.args[1]==='install'?'installed':identityNow();
   else if(name==='unitedAccountSummaryIdentity')result=identityNow();
   else if(name==='deltaLoginEntryUnavailable')result=false;
   else if(name==='accountPage'){
    const action=o.args[1];
    if(action==='inspect-shape')result={state:pageState(),formShape:null};
    else if(action==='inspect'){result=pageState();if(promptAt!==undefined)inspections.push({at:elapsed(),state:result as PageState});}
    else{formActions.push(String(action));throw Error('form action forbidden in this fixture');}
   }else throw Error(`unexpected script ${name}`);
   return [{documentId,result:result as T}];
  }},
 };
 return {api,onPrompt:()=>{prompts++;promptAt=Date.now();},
  state:()=>({promptAt,removedAt,inspections,formActions,listener,listenerRemoved,prompts,focus,scripts})};
}
// Advances the mocked clock in small steps, draining real microtasks and
// immediates between steps, until the operation settles.
async function settleOnMockedClock<T>(t:{mock:{timers:{tick(ms:number):void}}},operation:Promise<T>,limitMs=20*60*1000):Promise<{value:T;at:number}> {
 let done=false,value:T|undefined,failure:unknown,at=0;
 operation.then(v=>{done=true;value=v;at=Date.now();},e=>{done=true;failure=e;at=Date.now();});
 const start=Date.now();
 while(!done&&Date.now()-start<limitMs){await new Promise(r=>setImmediate(r));if(!done)t.mock.timers.tick(200);}
 for(let i=0;i<5;i++)await new Promise(r=>setImmediate(r));
 if(!done)throw Error('operation did not settle on the mocked clock');
 if(failure)throw failure;
 return {value:value as T,at};
}
async function runWindow(t:TestContext,source:'delta'|'united',action:WindowAction,mode:WindowCase) {
 t.mock.timers.enable({apis:['setTimeout','Date'],now:0});
 const controller=new AbortController(),f=windowBrowser(t,source,mode,controller),request=windowRequest(source,action);
 const {value,at}=await settleOnMockedClock(t,performAccount(request,f.api,controller.signal,f.onPrompt));
 const s=f.state();assert.ok(s.promptAt!==undefined,'the person was asked to act');
 // T24: nothing runs in the owned tab after the operation has returned.
 const scripts=s.scripts;t.mock.timers.tick(60000);for(let i=0;i<5;i++)await new Promise(r=>setImmediate(r));
 assert.equal(f.state().scripts,scripts);
 t.diagnostic(`simulated: prompt ${s.promptAt} ms after operation start; result ${at-s.promptAt!} ms after prompt; tab closed ${s.removedAt===undefined?'never':`${s.removedAt-s.promptAt!} ms`} after prompt`);
 return {result:value as Record<string,unknown>,after:at-s.promptAt!,request,...s};
}
const windowStatus=(r:Record<string,unknown>)=>r.status;

test('A1 LW-3 window constant is 10 minutes',()=>{assert.equal(humanLoginWindowMs,windowMs);});

for(const source of ['delta','united'] as const)for(const action of ['manual','recover'] as const){
 test(`A1 T21a ${source} ${action}: sign-in at 9:59 after the prompt is accepted past every surrounding limit`,async t=>{
  const r=await runWindow(t,source,action,'complete');
  assert.ok(r.promptAt!>=earlierWorkMs,'earlier work preceded the prompt');
  assert.equal(windowStatus(r.result),'authenticated');
  if(action==='recover')assert.equal(r.result.human,'completed');
  assert.ok(r.after>=windowMs-1000&&r.after<windowMs,`accepted at ${r.after} ms after the prompt`);
  assert.equal(r.prompts,1);assert.deepEqual(r.formActions,[]);
 });
 test(`A1 T21b/T24 ${source} ${action}: no sign-in ends at 10 minutes after the prompt, closes the tab, sends nothing`,async t=>{
  const r=await runWindow(t,source,action,'never');
  assert.equal(windowStatus(r.result),'flow-timeout');assert.equal(r.result.stage,'identity');
  assert.ok(r.after>=windowMs&&r.after<windowMs+2000,`ended at ${r.after} ms after the prompt`);
  assert.ok(r.inspections.some(i=>i.at>=windowMs-1000-200),'still waiting at 9:59');
  assert.equal(r.removedAt,r.promptAt!+r.after,'owned tab closed before the result returned');
  assert.equal(r.listener,undefined);assert.equal(r.listenerRemoved,1);
  assert.equal(r.prompts,1);assert.equal(r.focus,1);assert.deepEqual(r.formActions,[]);
  if(action==='recover'){assert.equal(r.result.human,'incomplete');assert.equal(r.result.cleanup,'confirmed');assert.equal(r.result.passwordSubmission,false);
   assert.deepEqual((r.request as {credential:unknown}).credential,{username:'',password:''});}
 });
 test(`A1 T21c ${source} ${action}: polling and page changes never restart the window`,async t=>{
  const r=await runWindow(t,source,action,'changes');
  assert.equal(windowStatus(r.result),'flow-timeout');
  assert.ok(r.after>=windowMs&&r.after<windowMs+2000,`ended at ${r.after} ms after the first prompt`);
  const states=r.inspections.map(i=>i.state).filter((s,i,a)=>i===0||a[i-1]!==s);
  assert.deepEqual(states,['verification-required','credential-rejected','identifier','verification-required']);
  // The normal one-second poll continues through every change.
  assert.ok(r.inspections.length>=550,`${r.inspections.length} polls`);
  // United's identity read inspects again within the same poll (gap 0).
  const gaps=r.inspections.slice(1).map((v,i)=>v.at-r.inspections[i]!.at).filter(g=>g>0);
  assert.ok(gaps.every(g=>g>=1000&&g<=1400),'polled at the normal interval');
  assert.equal(r.prompts,1);assert.deepEqual(r.formActions,[]);
 });
 for(const [mode,status] of [['closed','cancelled'],['interrupted','cancelled'],['network','network-error'],['wrong','identity-mismatch']] as const)
  test(`A1 T23 ${source} ${action}: ${mode} keeps its own outcome`,async t=>{
   const r=await runWindow(t,source,action,mode);
   assert.equal(windowStatus(r.result),status);
   if(mode==='wrong')assert.ok(r.after>=windowMs&&r.after<windowMs+2000,'wrong account is reported when the window ends');
   else assert.ok(r.after>=300000&&r.after<302000,`ended at ${r.after} ms after the prompt`);
   assert.ok(r.removedAt!==undefined,'owned tab closed');assert.deepEqual(r.formActions,[]);
   assert.doesNotMatch(JSON.stringify(r.result),/PRIVATE|SYNTHETIC_OTHER|LOGIN_TIMEOUT/);
  });
}
