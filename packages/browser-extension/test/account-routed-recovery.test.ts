import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {runAccountFlow,performAccount,type AccountDriver} from '../src/account-flow.js';
import {AccountTabError,type TabsApi} from '../src/account-tabs.js';
import {accountCapabilities,routedAccountRecoveryCapability,validAccountRequest,validAccountResult,validRoutedAccountResult,validAccountResultForRequest,type AccountRequest,type AccountHumanPolicy,type PageState} from '../src/account-protocol.js';

// Synthetic accounts and in-memory effects only; no browser, profile or network.
const identity='SYNTHETIC_ACCOUNT',salt='c'.repeat(64);
const expected={salt,identityDigest:createHash('sha256').update(salt+'\0'+identity).digest('hex')};
function request(source:'delta'|'united'='delta',humanPolicy:AccountHumanPolicy|undefined='after-password',bound=true):Extract<AccountRequest,{action:'recover'}> {
 return {action:'recover',source,profile:'synthetic',expected:bound?expected:null,credential:{username:'synthetic@example.invalid',password:'SYNTHETIC_PASSWORD'},...(humanPolicy===undefined?{}:{humanPolicy})};
}
const metadata=(v:unknown)=>{
 assert.ok(validRoutedAccountResult(v),JSON.stringify(v));
 return {passwordSubmission:v.passwordSubmission,cleanup:v.cleanup,human:v.human};
};

test('routed request policy is optional, recover-only and strictly typed; capability stays request-specific',()=>{
 assert.equal(routedAccountRecoveryCapability,'account-routed-recovery-v1');
 assert.equal((accountCapabilities as readonly string[]).includes(routedAccountRecoveryCapability),false);
 for(const humanPolicy of ['allow','after-password'] as const)assert.equal(validAccountRequest(request('delta',humanPolicy)),true);
 const legacy=request();delete legacy.humanPolicy;assert.equal(validAccountRequest(legacy),true);
 for(const humanPolicy of [undefined,null,true,{},[],['allow'],[['after-password']],'invalid'])assert.equal(validAccountRequest({...legacy,humanPolicy}),false);
 for(const action of ['check','manual','diagnose'])assert.equal(validAccountRequest({...legacy,action,humanPolicy:'allow'}),false);
 assert.equal(validAccountRequest({...request(),browser:'firefox'}),false);
});

test('result validators require complete primitive metadata and match explicit versus legacy requests',()=>{
 const legacy={status:'injection-failed',stage:'password',passwordAttempted:false,lastPageState:'password'};
 const routed={...legacy,passwordSubmission:'unknown',cleanup:'confirmed',human:'none'};
 const oldRequest=request();delete oldRequest.humanPolicy;
 assert.equal(validAccountResult(legacy),true);assert.equal(validRoutedAccountResult(legacy),false);
 assert.equal(validAccountResultForRequest(legacy,oldRequest),true);
 assert.equal(validAccountResultForRequest(legacy,request()),false);
 assert.equal(validAccountResultForRequest(routed,request()),true);
 assert.equal(validAccountResultForRequest(routed,oldRequest),false);
 for(const key of ['passwordSubmission','cleanup','human'] as const){
  const missing={...routed};delete (missing as Record<string,unknown>)[key];assert.equal(validAccountResult(missing),false);
  for(const value of [undefined,null,{},[],[routed[key]],[[routed[key]]],'PRIVATE_ERROR'])assert.equal(validAccountResult({...routed,[key]:value}),false);
 }
 for(const change of [{passwordAttempted:true},{passwordSubmission:false,passwordAttempted:true},{passwordSubmission:true,passwordAttempted:false},{extra:'PRIVATE'}])assert.equal(validAccountResult({...routed,...change}),false);
 assert.equal(validAccountResult({...routed,status:'authenticated',identity,stage:undefined,lastPageState:undefined}),false);
 const authenticated={status:'authenticated',identity,passwordAttempted:false,passwordSubmission:'unknown',cleanup:'confirmed',human:'none'};
 assert.equal(validAccountResult(authenticated),false);
 assert.equal(validAccountResult({...authenticated,human:'incomplete'}),false);
 assert.equal(validAccountResult({...authenticated,human:'completed'}),true);
 assert.equal(validAccountResultForRequest({...authenticated,human:'completed'},request('delta','allow',false)),false);
 assert.equal(validAccountResultForRequest({...authenticated,passwordSubmission:false},request('delta','allow',false)),false);
 assert.equal(validAccountResultForRequest({...authenticated,passwordSubmission:false},request('delta','allow')),true);
 const beforeHuman={...routed,passwordSubmission:false,human:'incomplete'};
 assert.equal(validAccountResultForRequest(beforeHuman,request()),false);
 assert.equal(validAccountResultForRequest(beforeHuman,request('delta','allow')),true);
});

for(const path of ['normal','remembered'] as const)for(const mode of ['hook-error','lost-before-effect','lost-after-effect','non-submitted','acknowledged'] as const)test(`${path} password evidence survives ${mode} without another dispatch`,async()=>{
 let dispatches=0,effects=0,identityReads=0;
 const submit=async():Promise<PageState>=>{
  dispatches++;assert.equal(dispatches,1);
  if(mode==='lost-before-effect')throw Error('PRIVATE_LOST_REPLY');
  effects++;
  if(mode==='lost-after-effect')throw new AccountTabError('injection-failed');
  return mode==='non-submitted'?'unknown':'submitted';
 };
 const driver:AccountDriver={
  identity:async()=>{if(++identityReads>1)throw new AccountTabError('injection-failed');return {state:'signed-out'};},
  page:async action=>{if(action==='inspect')return 'password';assert.equal(path,'normal');assert.equal(action,'password');return submit();},
  beforePassword:async()=>{if(mode==='hook-error')throw Error('PRIVATE_HOOK');},
  rememberedAccount:async()=> 'bound-match',rememberedPassword:async()=>submit(),wait:async()=>{},
 };
 const r=await runAccountFlow(request(path==='normal'?'delta':'united'),driver,new AbortController().signal);
 assert.equal(r.status,mode==='non-submitted'?'contract-unobserved':'injection-failed');
 assert.deepEqual(metadata(r),{passwordSubmission:mode==='hook-error'?false:mode==='acknowledged'?true:'unknown',cleanup:'unknown',human:'none'});
 assert.equal(r.passwordAttempted,mode==='acknowledged');assert.equal(dispatches,mode==='hook-error'?0:1);
 assert.equal(effects,mode==='hook-error'||mode==='lost-before-effect'?0:1);
 assert.doesNotMatch(JSON.stringify(r),/PRIVATE/);
});

function humanDriver(state:PageState,submission:'none'|'submitted'|'unknown',human:'complete'|'fail'|'mismatch'|'not-opened'='complete') {
 let dispatches=0,handoffs=0;
 const driver:AccountDriver={identity:async()=>({state:'signed-out'}),beforePassword:async()=>{},wait:async()=>{},
  page:async action=>{
   if(action==='password'){dispatches++;assert.equal(dispatches,1);if(submission==='unknown')throw new AccountTabError('injection-failed');return 'submitted';}
   return submission==='none'||dispatches?state:'password';
  },
  verifyWithHuman:async(proof,onReady)=>{
   handoffs++;assert.deepEqual(proof,expected);
   if(human==='not-opened')throw new AccountTabError('cancelled');
   onReady?.();if(human==='fail')throw new AccountTabError('flow-timeout');
   return {state:'authenticated',identity:human==='mismatch'?'OTHER_SYNTHETIC':identity};
  },
 };
 return {driver,counts:()=>({dispatches,handoffs})};
}

for(const policy of ['allow','after-password'] as const)test(`${policy} handles pre-password human policy without credential dispatch`,async()=>{
 const f=humanDriver('verification-required','none');
 const r=await runAccountFlow(request('delta',policy),f.driver,new AbortController().signal);
 assert.equal(r.status,policy==='allow'?'authenticated':'verification-required');
 assert.deepEqual(metadata(r),{passwordSubmission:false,cleanup:'unknown',human:policy==='allow'?'completed':'none'});
 assert.deepEqual(f.counts(),{dispatches:0,handoffs:policy==='allow'?1:0});
});

for(const submission of ['submitted','unknown'] as const)for(const human of ['complete','fail','mismatch','not-opened'] as const)test(`bound ${submission} permits only existing human continuation: ${human}`,async()=>{
 const f=humanDriver('verification-required',submission,human),r=await runAccountFlow(request(),f.driver,new AbortController().signal);
 assert.equal(r.status,human==='complete'?'authenticated':human==='fail'?'flow-timeout':human==='mismatch'?'identity-mismatch':submission==='unknown'?'injection-failed':'cancelled');
 assert.deepEqual(metadata(r),{passwordSubmission:submission==='submitted'?true:'unknown',cleanup:'unknown',human:human==='complete'?'completed':human==='not-opened'?'none':'incomplete'});
 assert.deepEqual(f.counts(),{dispatches:1,handoffs:1});
});

test('unbound unknown cannot adopt identity or authorize human/password replay',async()=>{
 const f=humanDriver('verification-required','unknown');
 const r=await runAccountFlow(request('delta','allow',false),f.driver,new AbortController().signal);
 assert.equal(r.status,'injection-failed');assert.deepEqual(metadata(r),{passwordSubmission:'unknown',cleanup:'unknown',human:'none'});
 assert.deepEqual(f.counts(),{dispatches:1,handoffs:0});
});

test('unbound acknowledged password can finish human verification, but cancellation cannot open a handoff',async()=>{
 const f=humanDriver('verification-required','submitted');
 f.driver.verifyWithHuman=async(proof,onReady)=>{assert.equal(proof,null);onReady?.();return {state:'authenticated',identity};};
 const r=await runAccountFlow(request('delta','after-password',false),f.driver,new AbortController().signal);
 assert.equal(r.status,'authenticated');assert.deepEqual(metadata(r),{passwordSubmission:true,cleanup:'unknown',human:'completed'});
 const controller=new AbortController(),g=humanDriver('verification-required','unknown');
 const page=g.driver.page;
 g.driver.page=async(action,credential)=>{try{return await page(action,credential);}catch(error){if(action==='password'){controller.abort();throw new AccountTabError('cancelled');}throw error;}};
 const cancelled=await runAccountFlow(request(),g.driver,controller.signal);
 assert.equal(cancelled.status,'cancelled');assert.deepEqual(metadata(cancelled),{passwordSubmission:'unknown',cleanup:'unknown',human:'none'});
 assert.deepEqual(g.counts(),{dispatches:1,handoffs:0});
});

test('legacy lost reply keeps its original exact shape and does not acquire routed human behavior',async()=>{
 const f=humanDriver('verification-required','unknown'),req=request();delete req.humanPolicy;
 assert.deepEqual(await runAccountFlow(req,f.driver,new AbortController().signal),{status:'injection-failed',stage:'password',passwordAttempted:false,lastPageState:'password'});
 assert.deepEqual(f.counts(),{dispatches:1,handoffs:0});
});

function browserFixture(path:'normal'|'remembered',mode:'success'|'lost-reply'|'lost-cleanup-error'|'cleanup-error'|'ambiguous-cleanup'|'open-error'|'open-cleanup-error'|'create-error'|'permission') {
 let actions=0,removed=0,created=0,closed=false;
 const api={
  permissions:{contains:async()=>mode!=='permission'},windows:{getAll:async()=>[{id:1,type:'normal'}],update:async()=>({})},
  tabs:{
   create:async()=>{created++;if(mode==='create-error')throw Error('PRIVATE_CREATE');return {id:2};},
   update:async()=>{if(mode==='open-error'||mode==='open-cleanup-error')throw Error('PRIVATE_OPEN');return {id:2};},
   get:async()=>{if(closed)throw Error('PRIVATE_LOOKUP');return {id:2,windowId:1,url:'https://www.united.com/en/us/myunited'};},
   remove:async()=>{removed++;if(mode==='ambiguous-cleanup')closed=true;if(['cleanup-error','ambiguous-cleanup','lost-cleanup-error','open-cleanup-error'].includes(mode))throw Error('PRIVATE_REMOVE');closed=true;},
  },
  scripting:{executeScript:async(o:any)=>{
   let result:unknown='ready';
   if(o.func.name==='unitedAccountSummaryIdentity')result=actions?{state:'authenticated',identity}:{state:'unavailable'};
   else if(o.func.name==='airlineIdentity')result={state:'unavailable'};
   else if(o.func.name==='accountPage'){
    if(o.args[1]==='inspect-shape')result={state:actions?'signed-in':path==='remembered'?'password':'credentials',formShape:null};
    else if(o.args[1]==='remembered-proof')result=expected.identityDigest;
    else if(o.args[1]==='password'||o.args[1]==='remembered-password'){
     assert.equal(o.args[1],path==='normal'?'password':'remembered-password');actions++;assert.equal(actions,1);
     if(mode==='lost-reply'||mode==='lost-cleanup-error')throw Error('PRIVATE_ACTION');result='submitted';
    }else throw Error('Unexpected operation');
   }
   return [{documentId:'synthetic-document',result}];
  }},
 } as unknown as TabsApi;
 return {api,counts:()=>({actions,removed,created})};
}

for(const path of ['normal','remembered'] as const)for(const mode of ['success','lost-reply','lost-cleanup-error','cleanup-error','ambiguous-cleanup'] as const)test(`actual ${path} driver preserves evidence through ${mode} and closes once`,async()=>{
 const f=browserFixture(path,mode),req=request('united'),original=structuredClone(req);
 let humanReady=0;
 const r=await performAccount(req,f.api,new AbortController().signal,()=>{humanReady++;});
 assert.ok(validAccountResultForRequest(r,original));
 const lost=mode==='lost-reply'||mode==='lost-cleanup-error',unclean=['cleanup-error','ambiguous-cleanup','lost-cleanup-error'].includes(mode);
 assert.deepEqual(metadata(r),{passwordSubmission:lost?'unknown':true,cleanup:unclean?'unknown':'confirmed',human:'none'});
 assert.ok('status' in r);assert.equal(r.status,unclean?'browser-required':lost?'injection-failed':'authenticated');
 assert.deepEqual(f.counts(),{actions:1,removed:1,created:1});assert.equal(humanReady,0);
 assert.deepEqual(req.credential,{username:'',password:''});assert.doesNotMatch(JSON.stringify(r),/PRIVATE/);
});

for(const mode of ['open-error','open-cleanup-error','create-error','permission'] as const)test(`opening failure ${mode} distinguishes positive cleanup from missing acknowledgment`,async()=>{
 const f=browserFixture('normal',mode),r=await performAccount(request('united'),f.api,new AbortController().signal);
 assert.deepEqual(metadata(r),{passwordSubmission:false,cleanup:mode==='create-error'||mode==='open-cleanup-error'?'unknown':'confirmed',human:'none'});
 assert.deepEqual(f.counts(),{actions:0,removed:mode==='open-error'||mode==='open-cleanup-error'?1:0,created:mode==='permission'?0:1});
});

for(const handoff of ['complete','callback-error','not-opened'] as const)test(`actual human readiness metadata follows owned page opening: ${handoff}`,async()=>{
 const f=browserFixture('normal','success');let opened=false,readiness=0;
 f.api.windows.update=async()=>{if(handoff==='not-opened')throw Error('PRIVATE_WINDOW');opened=true;return {};};
 const execute=f.api.scripting.executeScript;
 f.api.scripting.executeScript=async<T>(o:Parameters<TabsApi['scripting']['executeScript']>[0])=>{
  let result:unknown;
  if(o.func.name==='unitedAccountSummaryIdentity')result=opened?{state:'authenticated',identity}:{state:'unavailable'};
  else if(o.func.name==='accountPage')result=o.args[1]==='inspect-shape'?{state:'verification-required',formShape:null}:'signed-in';
  else return execute(o) as Promise<{documentId?:string;result?:T}[]>;
  return [{documentId:'synthetic-document',result:result as T}];
 };
 const r=await performAccount(request('united','allow'),f.api,new AbortController().signal,()=>{readiness++;if(handoff==='callback-error')throw Error('PRIVATE_CALLBACK');});
 assert.deepEqual(metadata(r),{passwordSubmission:false,cleanup:'confirmed',human:handoff==='complete'?'completed':handoff==='callback-error'?'incomplete':'none'});
 assert.ok('status' in r);assert.equal(r.status,handoff==='complete'?'authenticated':'injection-failed');
 assert.equal(readiness,handoff==='not-opened'?0:1);assert.equal(f.counts().actions,0);assert.equal(f.counts().removed,1);
 assert.doesNotMatch(JSON.stringify(r),/PRIVATE/);
});
