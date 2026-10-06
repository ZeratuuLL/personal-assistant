import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {performMarriottRecovery,marriottResponseSettleMs,marriottDepartureSettleMs} from '../src/hotel/marriott-recovery-flow.js';
import {marriottRecoveryPage,marriottRecoveryShape} from '../src/hotel/marriott-recovery-page.js';
import {marriottResponseReasons,recoveryResultMatchesRequest,validHiltonRecoveryResult,type MarriottFormShape,type MarriottRecoveryOperation} from '../src/hotel/recovery-protocol.js';
import type {HotelBrowserApi,HotelTab} from '../src/hotel/tabs.js';

// Synthetic owned tab only: no browser, provider or credential store.
const loginUrl='https://www.marriott.com/sign-in.mi',salt='c'.repeat(64);
const shape=(reason:MarriottFormShape['reason']):MarriottFormShape=>({reason,forms:'one',usernameText:'none',usernameEmail:'one',usernameOther:'none',passwords:'one',submits:'one',signInSubmits:'one',usernameDisabled:false,passwordDisabled:false,submitDisabled:false,actionSameOrigin:true,targetOwn:true});
// `after` changes only what the existing post-click checks observe.
type After='pending'|'path'|'origin'|'document'|'pin-error'|'page-unknown'|'rejected';
// `inspects` (v7) scripts every inspect after the first, in order (last repeats);
// `allowShow` permits only the manual path's tab display.
// `settle` scripts the owned tab on the n-th `tabs.get` after the click (or after the
// manual display), 1 being the observation's own pin read; `'hang'` never answers.
// Without it, a pending navigation commits a Marriott page from the second read.
// `document` replaces the post-click pinned document id.
function fixture(config:{inspect?:string;shape?:unknown;fill?:string;after?:After;inspects?:string[];allowShow?:boolean;settle?:(tab:HotelTab,n:number)=>void|'hang';document?:string}={}){
 const calls:string[]=[],owned=new Map<number,HotelTab>(),times:{fill?:number;remove?:number;removeGets?:number}={};let filled=false,armed=false,inspected=0,gets=0;
 const api={
  permissions:{contains:async()=>true},windows:{getAll:async()=>[{id:3,type:'normal'}],update:async()=>{if(config.allowShow){calls.push('focus');return {id:3};}throw Error('must not focus');}},
  tabs:{onCreated:{addListener(){},removeListener(){}},create:async(options:any)=>{const tab={id:37,url:'about:blank',status:'complete',windowId:3,...{active:options.active}};owned.set(37,tab);return {...tab};},
   update:async(id:number,options:any)=>{assert.equal(id,37);if(config.allowShow&&options.active===true){calls.push('show');armed=true;return {...owned.get(id)!};}assert.equal(armed,false,'no navigation after the click');assert.deepEqual(options,{url:loginUrl});Object.assign(owned.get(id)!,options);calls.push('navigate');return {...owned.get(id)!};},
   get:async(id:number)=>{
    if(filled&&config.after==='pin-error')throw Error('PRIVATE tab read failure');const tab=owned.get(id);if(!tab)throw Error(`No tab with id: ${id}.`);
    if(armed){
     gets++;calls.push('get');
     if(config.settle){if(config.settle(tab,gets)==='hang')return new Promise<never>(()=>{});}
     else if(config.after==='pending'&&gets>=2){delete tab.pendingUrl;tab.url='https://www.marriott.com/default.mi';}
    }
    return {...tab};
   },query:async()=>[...owned.values()],remove:async(id:number)=>{calls.push('remove');times.remove=Date.now();times.removeGets=gets;owned.delete(id);}},
  scripting:{executeScript:async(options:any)=>{
   assert.equal(options.target.tabId,37);assert.equal(options.world,'ISOLATED');
   if(options.func===marriottRecoveryShape){assert.deepEqual(options.args,[loginUrl]);calls.push('shape');return [{documentId:'login',result:config.shape??shape('submit-disabled')}];}
   if(options.func===marriottRecoveryPage){
    if(options.args[1]==='fill-submit'){
     assert.ok(config.fill,'fill is reached only when configured');calls.push('fill-submit');filled=true;armed=true;times.fill=Date.now();
     const tab=owned.get(37)!;if(config.after==='pending')tab.pendingUrl='https://www.marriott.com/default.mi';if(config.after==='path')tab.url='https://www.marriott.com/default.mi?private=1';if(config.after==='origin')tab.url='https://example.com/private';
     // One absolute expiry, at most 3500ms after dispatch, travels with the fill only.
     const expiry=options.args[3];assert.equal(options.args.length,4);assert.ok(Number.isSafeInteger(expiry)&&expiry>Date.now()&&expiry<=Date.now()+3500,String(expiry));
     return [{documentId:'login',result:config.fill}];
    }
    assert.equal(options.args.length,2,'no credential argument');calls.push(options.args[1]);
    const after=filled?config.after==='page-unknown'?'unknown-page':config.after==='rejected'?'credential-rejected':undefined:undefined;
    const scripted=config.inspects&&inspected++>0?config.inspects[Math.min(inspected-2,config.inspects.length-1)]:undefined;
    return [{documentId:filled?config.document??(config.after==='document'?'login-2':'login'):'login',result:scripted??after??config.inspect??'unknown-page'}];
   }
   calls.push('pin');return [{documentId:filled?config.document??(config.after==='document'?'login-2':'login'):'login',result:'complete'}];
  }},
  runtime:{id:'extension',getURL:()=>{throw Error('no extension page');},onMessage:{addListener(){},removeListener(){}}},
 } as unknown as HotelBrowserApi;
 return {api,calls,times};
}
const probe:MarriottRecoveryOperation={source:'marriott',profile:'synthetic',salt,action:'probe-form',automaticTimeoutMs:60000};

test('Marriott form probe pins the owned login document, reads only the shape and closes',async()=>{
 const f=fixture(),answer=await performMarriottRecovery(probe,f.api,new AbortController().signal);
 assert.deepEqual(answer,{result:{status:'form-shape',shape:shape('submit-disabled')},cleanupComplete:true});
 assert.equal(f.calls.includes('inspect'),false);assert.equal(f.calls.filter(call=>call==='shape').length,1);assert.ok(f.calls.includes('remove'));
 // A malformed shape is never echoed.
 const bad=fixture({shape:{...shape('ready'),value:'PRIVATE'}}),value=await performMarriottRecovery(probe,bad.api,new AbortController().signal);
 assert.deepEqual(value,{result:{status:'unknown-page',phase:'form'},cleanupComplete:true});
});

test('a credential attempt refused before fill carries the fixed first-failing form stage',async()=>{
 const credential={username:'member',password:'SYNTHETIC_SECRET'};
 const request:MarriottRecoveryOperation={source:'marriott',profile:'synthetic',salt,action:'recover',credential,automaticTimeoutMs:60000};
 const f=fixture(),answer=await performMarriottRecovery(request,f.api,new AbortController().signal);
 assert.deepEqual(answer,{result:{status:'unknown-page',phase:'form',stage:'marriott-form-submit-disabled'},cleanupComplete:true});
 assert.deepEqual(f.calls.filter(call=>['inspect','shape'].includes(call)),['inspect','shape']);assert.deepEqual(credential,{username:'',password:''});
 // A shape that reads `ready` (the page changed) adds no stage.
 const raced=fixture({shape:shape('ready')});
 assert.deepEqual((await performMarriottRecovery({...request,credential:{username:'member',password:'x'}},raced.api,new AbortController().signal)).result,{status:'unknown-page',phase:'form'});
});

// v4: a fill whose submit the site never enabled is a finite no-click status.
test('a fill whose submit never enabled is password-submit-not-ready, never a submission',async()=>{
 const request:MarriottRecoveryOperation={source:'marriott',profile:'synthetic',salt,action:'recover',credential:{username:'member',password:'SYNTHETIC_SECRET'},automaticTimeoutMs:60000};
 const f=fixture({inspect:'ready',fill:'submit-unavailable'}),answer=await performMarriottRecovery(request,f.api,new AbortController().signal);
 assert.deepEqual(answer,{result:{status:'password-submit-not-ready',phase:'submission'},cleanupComplete:true});
 assert.deepEqual(f.calls.filter(call=>['inspect','fill-submit','shape'].includes(call)),['inspect','fill-submit']);
});

// v6: an unknown-effect response exit names only which existing check stopped observation.
test('a response observation that cannot continue names its fixed exit without changing the result',async()=>{
 const scope={source:'marriott' as const,profile:'synthetic',salt};
 // `page-unknown` after the click is covered by the v7 bounded-window test below.
 for(const [after,reason] of [['pending','pending'],['path','path'],['origin','origin'],['document','document'],['pin-error','pin-error']] as const){
  const request:MarriottRecoveryOperation={source:'marriott',profile:'synthetic',salt,action:'recover',credential:{username:'member',password:'SYNTHETIC_SECRET'},automaticTimeoutMs:60000};
  const f=fixture({inspect:'ready',fill:'submitted',after}),answer=await performMarriottRecovery(request,f.api,new AbortController().signal);
  assert.deepEqual(answer.result,{status:'password-effect-unknown',phase:'response',stage:`marriott-response-${reason}`},after);
  assert.equal(f.calls.filter(call=>call==='fill-submit').length,1,after);assert.equal(answer.cleanupComplete,true,after);
  assert.equal(recoveryResultMatchesRequest(answer.result,scope),true,after);assert.doesNotMatch(JSON.stringify(answer),/PRIVATE|example\.com|default\.mi|SYNTHETIC/,after);
 }
 // A terminal page state keeps its existing result and carries no stage.
 const rejected=fixture({inspect:'ready',fill:'submitted',after:'rejected'}),answer=await performMarriottRecovery({source:'marriott',profile:'synthetic',salt,action:'recover',credential:{username:'member',password:'x'},automaticTimeoutMs:60000},rejected.api,new AbortController().signal);
 assert.deepEqual(answer.result,{status:'credential-rejected',phase:'response'});
});

// v7: after the one click, an unknown read of the same pinned document is re-read
// read-only for one bounded window; manual observation is unchanged.
const recover=():MarriottRecoveryOperation=>({source:'marriott',profile:'synthetic',salt,action:'recover',credential:{username:'member',password:'SYNTHETIC_SECRET'},automaticTimeoutMs:60000});
const count=(calls:string[],name:string)=>calls.filter(call=>call===name).length;
test('an in-flight unknown read after the click is re-read until a terminal state, with one click',async()=>{
 const f=fixture({inspect:'ready',fill:'submitted',inspects:['unknown-page','unknown-page','credential-rejected']}),answer=await performMarriottRecovery(recover(),f.api,new AbortController().signal);
 assert.deepEqual(answer,{result:{status:'credential-rejected',phase:'response'},cleanupComplete:true});
 assert.equal(count(f.calls,'fill-submit'),1);assert.equal(count(f.calls,'inspect'),4,'initial inspect plus three read-only re-reads');
 const denied=fixture({inspect:'ready',fill:'submitted',inspects:['unknown-page','access-denied']});
 assert.deepEqual((await performMarriottRecovery(recover(),denied.api,new AbortController().signal)).result,{status:'access-denied',phase:'response'});assert.equal(count(denied.calls,'fill-submit'),1);
});
test('a persisting unknown read after the click ends with its stage after the bounded window, with one click',async()=>{
 const started=Date.now(),f=fixture({inspect:'ready',fill:'submitted',inspects:['unknown-page']}),answer=await performMarriottRecovery(recover(),f.api,new AbortController().signal),elapsed=Date.now()-started;
 assert.deepEqual(answer,{result:{status:'password-effect-unknown',phase:'response',stage:'marriott-response-page-unknown'},cleanupComplete:true});
 assert.ok(elapsed>=marriottResponseSettleMs&&elapsed<marriottResponseSettleMs+4000,String(elapsed));
 assert.equal(count(f.calls,'fill-submit'),1);assert.ok(count(f.calls,'inspect')>3,'re-read during the window');
 assert.equal(f.calls.some(call=>call==='shape'),false,'no other page read');
});
test('manual observation keeps returning an unknown read immediately',async()=>{
 const manual:MarriottRecoveryOperation={source:'marriott',profile:'synthetic',salt,action:'manual',automaticTimeoutMs:60000};
 const started=Date.now(),f=fixture({inspect:'ready',inspects:['unknown-page'],allowShow:true}),answer=await performMarriottRecovery(manual,f.api,new AbortController().signal);
 assert.deepEqual(answer,{result:{status:'password-effect-unknown',phase:'response',stage:'marriott-response-page-unknown'},cleanupComplete:true});
 assert.ok(Date.now()-started<marriottResponseSettleMs,'no settle window');assert.equal(count(f.calls,'inspect'),2);assert.equal(count(f.calls,'fill-submit'),0);
});

// v8: after the one click, a departure from the login document is observed read-only
// (`tabs.get` only) for one absolute window before the owned tab is closed.
// Slow scenarios run on mocked setTimeout/Date, advanced in small steps.
async function drive<T>(t:TestContext,run:()=>Promise<T>):Promise<T>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:1_700_000_000_000});
 let done=false;const pending=run().finally(()=>{done=true;});
 while(!done){await new Promise(resolve=>setImmediate(resolve));t.mock.timers.tick(50);}
 return pending;
}
const departureCapMs=marriottDepartureSettleMs+1500;
test('a redirect after the click is not closed before its URL settles, with one click and its original stage',async()=>{
 // Pending, then a loading commit, then two complete reads of the same Marriott page.
 const f=fixture({inspect:'ready',fill:'submitted',after:'pending',settle:(tab,n)=>{if(n===3){delete tab.pendingUrl;tab.url='https://www.marriott.com/default.mi';tab.status='loading';}if(n>=4)tab.status='complete';}});
 const answer=await performMarriottRecovery(recover(),f.api,new AbortController().signal);
 assert.deepEqual(answer,{result:{status:'password-effect-unknown',phase:'response',stage:'marriott-response-pending'},cleanupComplete:true});
 assert.ok(f.times.removeGets!>=5,`closed after ${f.times.removeGets} reads`);assert.equal(count(f.calls,'fill-submit'),1);
 assert.equal(f.calls.slice(f.calls.indexOf('fill-submit')).some(call=>['inspect','shape','navigate','show','focus'].includes(call)),false,'tab reads only');
 assert.doesNotMatch(JSON.stringify(answer),/default\.mi|SYNTHETIC/);
});
test('a foreign pending or committed URL during the departure window ends it at once as origin',async()=>{
 for(const field of ['pendingUrl','url'] as const){
  const f=fixture({inspect:'ready',fill:'submitted',after:'pending',settle:(tab,n)=>{if(n>=2){if(field==='url')delete tab.pendingUrl;tab[field]='https://example.com/private';}}});
  const answer=await performMarriottRecovery(recover(),f.api,new AbortController().signal);
  assert.deepEqual(answer.result,{status:'password-effect-unknown',phase:'response',stage:'marriott-response-origin'},field);
  assert.equal(f.times.removeGets!<=3,true,field);assert.doesNotMatch(JSON.stringify(answer),/example\.com/,field);
 }
});
test('a departure that settles back on the exact login page is reinspected read-only once for a terminal state',async()=>{
 const f=fixture({inspect:'ready',fill:'submitted',after:'path',document:'login-2',inspects:['credential-rejected'],settle:(tab,n)=>{if(n>=2)tab.url=loginUrl;}});
 assert.deepEqual(await performMarriottRecovery(recover(),f.api,new AbortController().signal),{result:{status:'credential-rejected',phase:'response'},cleanupComplete:true});
 assert.equal(count(f.calls,'fill-submit'),1);assert.equal(count(f.calls,'inspect'),2,'initial inspect plus one reinspection');
 // A settled login page without a terminal state keeps the original stage.
 const ready=fixture({inspect:'ready',fill:'submitted',after:'path',document:'login-2',settle:(tab,n)=>{if(n>=2)tab.url=loginUrl;}});
 assert.deepEqual((await performMarriottRecovery(recover(),ready.api,new AbortController().signal)).result,{status:'password-effect-unknown',phase:'response',stage:'marriott-response-path'});
 // Another settled Marriott page, even with a terminal-looking script, is never inspected.
 const other=fixture({inspect:'ready',fill:'submitted',after:'path',inspects:['credential-rejected']});
 assert.deepEqual((await performMarriottRecovery(recover(),other.api,new AbortController().signal)).result,{status:'password-effect-unknown',phase:'response',stage:'marriott-response-path'});
 assert.equal(count(other.calls,'inspect'),1);
});
test('URL changes never extend the departure window',async t=>{
 const f=fixture({inspect:'ready',fill:'submitted',after:'path',settle:(tab,n)=>{tab.url=`https://www.marriott.com/default.mi?step=${n}`;}});
 const answer=await drive(t,()=>performMarriottRecovery(recover(),f.api,new AbortController().signal)),elapsed=f.times.remove!-f.times.fill!;
 assert.deepEqual(answer,{result:{status:'password-effect-unknown',phase:'response',stage:'marriott-response-path'},cleanupComplete:true});
 assert.ok(elapsed>=marriottDepartureSettleMs-500&&elapsed<=departureCapMs,String(elapsed));assert.equal(count(f.calls,'fill-submit'),1);
});
test('a tabs.get that never answers is capped to the remaining departure window',async t=>{
 const f=fixture({inspect:'ready',fill:'submitted',after:'pending',settle:(_tab,n)=>n===2?'hang':undefined});
 const answer=await drive(t,()=>performMarriottRecovery(recover(),f.api,new AbortController().signal)),elapsed=f.times.remove!-f.times.fill!;
 assert.deepEqual(answer,{result:{status:'password-effect-unknown',phase:'response',stage:'marriott-response-pending'},cleanupComplete:true});
 assert.ok(elapsed>=marriottDepartureSettleMs-500&&elapsed<=departureCapMs,String(elapsed));
});
test('the departure window ends inside the flow budget',async t=>{
 // A 16s budget leaves 8s of work after the 8s cleanup reserve: the window ends
 // 1s before that work end, well short of its own 10s (50ms tick granularity).
 const f=fixture({inspect:'ready',fill:'submitted',after:'path',settle:(tab,n)=>{tab.url=`https://www.marriott.com/default.mi?step=${n}`;}});
 const started={value:0},answer=await drive(t,()=>{started.value=Date.now();return performMarriottRecovery({...recover(),automaticTimeoutMs:16000},f.api,new AbortController().signal);});
 assert.deepEqual(answer.result,{status:'password-effect-unknown',phase:'response',stage:'marriott-response-path'});
 assert.ok(f.times.remove!-started.value<=16000-8000-1000+200,String(f.times.remove!-started.value));
});
test('cancellation during the departure window cancels and still closes the owned tab',async()=>{
 const controller=new AbortController();
 const f=fixture({inspect:'ready',fill:'submitted',after:'path',settle:(tab,n)=>{tab.url=`https://www.marriott.com/default.mi?step=${n}`;if(n===3)controller.abort();}});
 const answer=await performMarriottRecovery(recover(),f.api,controller.signal);
 assert.deepEqual(answer,{result:{status:'cancelled'},cleanupComplete:true});assert.ok(f.calls.includes('remove'));assert.equal(count(f.calls,'fill-submit'),1);
});
test('manual observation still ends at once when the tab leaves the login page',async()=>{
 const manual:MarriottRecoveryOperation={source:'marriott',profile:'synthetic',salt,action:'manual',automaticTimeoutMs:60000};
 const f=fixture({inspect:'ready',allowShow:true,settle:tab=>{tab.url='https://www.marriott.com/default.mi';}});
 const answer=await performMarriottRecovery(manual,f.api,new AbortController().signal);
 assert.deepEqual(answer,{result:{status:'password-effect-unknown',phase:'response',stage:'marriott-response-path'},cleanupComplete:true});
 assert.equal(f.times.removeGets!<=3,true,String(f.times.removeGets));
});

test('Marriott response stages are closed to their exact status, phase and source',()=>{
 const marriott={source:'marriott' as const,profile:'synthetic',salt},hilton={source:'hilton' as const,profile:'synthetic',expected:{salt,identityDigest:'d'.repeat(64)}};
 for(const reason of marriottResponseReasons){
  const value={status:'password-effect-unknown',phase:'response',stage:`marriott-response-${reason}`};
  assert.equal(validHiltonRecoveryResult(value),true,reason);assert.equal(recoveryResultMatchesRequest(value,marriott),true,reason);
  assert.equal(recoveryResultMatchesRequest(value,hilton),false,reason+': never a Hilton result');
 }
 for(const value of [{status:'unknown-page',phase:'response',stage:'marriott-response-path'},{status:'password-effect-unknown',phase:'submission',stage:'marriott-response-path'},{status:'password-effect-unknown',phase:'response',stage:'marriott-response-PRIVATE'},{status:'password-effect-unknown',phase:'response',stage:'marriott-form-submit-disabled'}])
  assert.equal(validHiltonRecoveryResult(value),false,JSON.stringify(value));
});
