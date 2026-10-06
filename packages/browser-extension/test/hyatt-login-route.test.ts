import test from 'node:test';
import assert from 'node:assert/strict';
import {performHyattFormProbe,type HyattBootstrapDependencies,type HyattBootstrapTabs} from '../src/hotel/hyatt-bootstrap-flow.js';
import {hyattRecoveryPage} from '../src/hotel/hyatt-recovery-page.js';
import {hyattOverviewResourcesPage} from '../src/hotel/hyatt-overview-resources-page.js';
import {hyattLoginFetchPair} from '../src/hotel/hyatt-login-fetch-page.js';
import {hyattBootstrapVersion,validHyattFormProbeRequest,hyattFormProbeResultMatches,validHyattLoginFetchPair,type HyattFormProbeRequest,type HyattOverviewResources,type HyattLoginFetchPair} from '../src/hotel/hyatt-bootstrap-protocol.js';
import {hyattTraditionalLoginUrl} from '../src/hotel/hyatt-recovery-protocol.js';
import type {HotelBrowserApi} from '../src/hotel/tabs.js';

// v17 developer `login-route` target: fixed traditional route, value-free shape and
// the existing resource summary only. No account read, credential or fill exists.
const field=(type:string)=>({labelExact:'one',labelPrefix:'none',ariaExact:'none',autocomplete:'none',control:'nested',type,matchedBy:'label-exact'});
const readyShape={trusted:true,notice:'none',username:field('text'),lastName:field('text'),password:field('password'),passwordInputs:'one',
 submit:{typeAttr:'one',effective:'one',textExact:'one',ariaExact:'none',matched:'one',disabled:false},passwordInForm:true,sameForm:true,fieldsDisabled:false,ready:true};
const pendingShape={...readyShape,ready:false,password:field('none'),passwordInputs:'none'};
const resources:HyattOverviewResources={version:3,components:{tags:[],invalidNames:'none',truncated:false,limit:'complete'},scripts:{paths:[],hosts:[],redacted:'none',nextRedacted:'none',truncated:false},
 timeline:'empty',entries:'none',possiblyTruncated:false,requests:[],requestsTruncated:false,
 navigation:{state:'matched',status:200,type:'navigate',transfer:'1-1023',encoded:'zero',decoded:'zero',worker:false,redirects:'none'}};
// v18 paired fetch summary: cookie-free first, then credentialed.
const fetches:HyattLoginFetchPair={version:1,omit:{status:200,mime:'html',body:'16384-plus',truncated:true,notice:'none'},include:{status:200,mime:'none',body:'zero',truncated:false,notice:'not-html'}};
const request:HyattFormProbeRequest={source:'hyatt',profile:'synthetic',action:'probe-form',automaticTimeoutMs:60000,target:'login-route'};
const scope={source:'hyatt' as const,profile:'synthetic'},routeScope={...scope,target:'login-route' as const};

function fixture(options:{shapes?:unknown[];noPin?:boolean;pinReason?:string;replaceAfter?:number;resources?:unknown;resourcesDocument?:string;fetches?:unknown;fetchesDocument?:string;cleanup?:boolean;timeoutMs?:number}={}){
 let time=1000,shapes=0,expectedPins=0,closed=0;const calls:string[]=[];
 const pin={documentId:'login',href:hyattTraditionalLoginUrl} as const;
 const never=(name:string)=>async()=>{calls.push('forbidden:'+name);throw Error('forbidden '+name);};
 const tabs:HyattBootstrapTabs={initialize:async()=>{calls.push('initialize');},openTraditional:async()=>{calls.push('open-traditional');return 17;},
  openAccount:never('account'),openAccountOverview:never('overview'),openLoyalty:never('loyalty'),inspect:never('inspect'),navigateTraditional:never('navigate'),observeResponse:never('observe'),show:never('show'),
  pinTraditional:async(id,expected,onReason)=>{
   assert.equal(id,17);
   if(!expected){calls.push('pin');if(options.noPin){if(options.pinReason)onReason?.(options.pinReason as never);return null;}return pin;}
   calls.push('pin:expected');expectedPins++;
   return options.replaceAfter!==undefined&&expectedPins>options.replaceAfter?{documentId:'replacement',href:hyattTraditionalLoginUrl}:pin;
  },
  close:async()=>{closed++;calls.push('close');return options.cleanup!==false;}};
 const api={scripting:{executeScript:async({target,world,func,args}:any)=>{
  assert.deepEqual(target,{tabId:17,documentIds:['login']});assert.equal(world,'ISOLATED','no MAIN-world injection');
  if(func===hyattRecoveryPage){assert.deepEqual(args,['shape'],'only the value-free shape read');calls.push('shape');const list=options.shapes??[readyShape];return [{documentId:'login',result:list[Math.min(shapes++,list.length-1)]}];}
  assert.deepEqual(args,[hyattTraditionalLoginUrl],'only the fixed URL');
  if(func===hyattLoginFetchPair){calls.push('fetch-pair');return [{documentId:options.fetchesDocument??'login',result:'fetches' in options?options.fetches:fetches}];}
  assert.equal(func,hyattOverviewResourcesPage);calls.push('resources');
  return [{documentId:options.resourcesDocument??'login',result:'resources' in options?options.resources:resources}];
 }}} as unknown as HotelBrowserApi;
 const dependencies:HyattBootstrapDependencies={now:()=>time,pause:async ms=>{time+=ms;},tabs:()=>tabs};
 const run=(signal=new AbortController().signal)=>performHyattFormProbe({...request,automaticTimeoutMs:options.timeoutMs??60000},api,signal,dependencies);
 return {run,calls,counts:()=>({shapes,closed})};
}
const forbidden=(calls:string[])=>assert.ok(!calls.some(call=>call.startsWith('forbidden')),calls.join(','));

test('login-route protocol: v19, exact target, strict result binding and stage allowlist',()=>{
 assert.equal(hyattBootstrapVersion,19);
 assert.equal(validHyattFormProbeRequest(request),true);
 for(const value of [{...request,url:hyattTraditionalLoginUrl},{...request,credential:{}},{...request,target:'login'},{...request,target:hyattTraditionalLoginUrl}])assert.equal(validHyattFormProbeRequest(value),false,JSON.stringify(value));
 const good={status:'login-route',shape:readyShape,resources,fetches};
 assert.equal(hyattFormProbeResultMatches(good,routeScope),true);
 assert.equal(hyattFormProbeResultMatches({status:'login-route',shape:readyShape,resources},routeScope),false,'v18 requires the fetch summary');
 for(const other of [scope,{...scope,target:'login-form' as const},{...scope,target:'account-structure' as const},{...scope,target:'account-overview-structure' as const}])assert.equal(hyattFormProbeResultMatches(good,other),false,JSON.stringify(other));
 // Other targets' successes never bind to login-route.
 for(const bad of [{status:'form-ready',shape:readyShape},{status:'form-unrecognized',shape:readyShape},{status:'session-present'},{...good,extra:true},{status:'login-route',shape:readyShape},{status:'login-route',resources},
  {...good,shape:{...readyShape,value:'PRIVATE'}},{...good,resources:{...resources,version:2}},{...good,resources:{...resources,navigation:{...resources.navigation,status:'200'}}}])
  assert.equal(hyattFormProbeResultMatches(bad,routeScope),false,JSON.stringify(bad).slice(0,120));
 // Failures: only the route's own fixed stages.
 for(const stage of ['login-pin-path-mismatch','login-pin-navigation-pending','login-form-unpinned','login-form-unrecognized','document-changing'])
  assert.equal(hyattFormProbeResultMatches({status:'unknown-page',phase:'form',stage},routeScope),true,stage);
 assert.equal(hyattFormProbeResultMatches({status:'timeout',phase:'login-document'},routeScope),true);
 for(const stage of ['account-profile-body-empty','account-signed-out-unconfirmed','overview-route-login-path','identity-unavailable','route-changed','PRIVATE'])
  assert.equal(hyattFormProbeResultMatches({status:'unknown-page',phase:'form',stage},routeScope),false,stage);
 // Legacy login-form still accepts account inspection stages.
 assert.equal(hyattFormProbeResultMatches({status:'unknown-page',phase:'initial-account',stage:'account-profile-body-empty'},scope),true);
});

test('login-route opens only the fixed route, reads shape and resources of one pinned document, and cleans up',async()=>{
 const f=fixture(),answer=await f.run();
 assert.deepEqual(answer,{result:{status:'login-route',shape:readyShape,resources,fetches},cleanupComplete:true});
 assert.deepEqual(f.calls,['initialize','open-traditional','pin','pin:expected','shape','pin:expected','resources','pin:expected','fetch-pair','pin:expected','close']);
 assert.ok(hyattFormProbeResultMatches(answer.result,routeScope));forbidden(f.calls);
});

test('login-route repeats shape reads until ready or a notice, else returns the last shape at the form deadline',async()=>{
 const late=fixture({shapes:[pendingShape,pendingShape,readyShape]}),ready=await late.run();
 assert.equal(ready.result.status,'login-route');assert.equal(late.counts().shapes,3);assert.deepEqual((ready.result as {shape:unknown}).shape,readyShape);forbidden(late.calls);
 const notice={...pendingShape,notice:'challenge'},stop=fixture({shapes:[notice]}),stopped=await stop.run();
 assert.deepEqual((stopped.result as {shape:unknown}).shape,notice);assert.equal(stop.counts().shapes,1);
 const never=fixture({shapes:[pendingShape]}),last=await never.run();
 assert.equal(last.result.status,'login-route');assert.deepEqual((last.result as {shape:unknown}).shape,pendingShape);assert.ok(never.counts().shapes>1);assert.equal(never.counts().closed,1);
});

test('login-route reports only fixed pin reasons when the route never pins or the shape is never valid',async()=>{
 for(const [reason,stage] of [['path-mismatch','login-pin-path-mismatch'],['query-mismatch','login-pin-query-mismatch'],[undefined,'login-form-unpinned']] as const){
  const f=fixture({noPin:true,...(reason?{pinReason:reason}:{})}),answer=await f.run();
  assert.deepEqual(answer,{result:{status:'unknown-page',phase:'form',stage},cleanupComplete:true});
  assert.ok(!f.calls.includes('shape')&&!f.calls.includes('resources'));assert.equal(f.counts().closed,1);forbidden(f.calls);
  assert.doesNotMatch(JSON.stringify(answer),/hyatt\.com|returnUrl/);assert.ok(hyattFormProbeResultMatches(answer.result,routeScope));
 }
 const invalid=fixture({shapes:[{...readyShape,text:'PRIVATE'}]}),bad=await invalid.run();
 assert.deepEqual(bad,{result:{status:'unknown-page',phase:'form',stage:'login-form-unrecognized'},cleanupComplete:true});assert.ok(!invalid.calls.includes('resources'));assert.doesNotMatch(JSON.stringify(bad),/PRIVATE/);
});

test('login-route fails closed when the document changes or the resource summary is invalid',async()=>{
 // Replaced before the resource read, before the fetch pair, or at the final pin.
 for(const replaceAfter of [1,2,3]){
  const f=fixture({replaceAfter}),answer=await f.run();
  assert.deepEqual(answer,{result:{status:'site-changed',phase:'form',stage:'document-changing'},cleanupComplete:true});assert.equal(f.counts().closed,1);
  assert.equal(f.calls.includes('resources'),replaceAfter>=2);assert.equal(f.calls.includes('fetch-pair'),replaceAfter>=3);
 }
 for(const patch of [{resources:null},{resources:{...resources,version:2}},{resources:{...resources,scripts:{...resources.scripts,paths:['/u/PRIVATE123/a.js']}}},{resourcesDocument:'replacement'},
  {fetches:null},{fetchesDocument:'replacement'},{fetches:{...fetches,omit:{...fetches.omit,body:'PRIVATE'}}},{fetches:{...fetches,include:'skipped'}},{fetches:{...fetches,url:'PRIVATE'}}]){
  const answer=await fixture(patch).run();
  assert.deepEqual(answer,{result:{status:'site-changed',phase:'form',stage:'document-changing'},cleanupComplete:true});assert.doesNotMatch(JSON.stringify(answer),/PRIVATE/);
 }
});

test('login-route cleanup failure dominates; budget and cancellation keep their meaning',async()=>{
 const failed=fixture({cleanup:false}),answer=await failed.run();
 assert.deepEqual(answer,{result:{status:'cleanup-failed',phase:'cleanup'},cleanupComplete:false});
 const small=fixture({timeoutMs:1000}),budget=await small.run();
 assert.equal(budget.result.status,'budget-insufficient');assert.ok(!small.calls.includes('open-traditional'));
 const controller=new AbortController();controller.abort();
 const cancelled=fixture(),stopped=await cancelled.run(controller.signal);
 assert.equal(stopped.result.status,'cancelled');assert.ok(!cancelled.calls.includes('shape'));assert.equal(cancelled.counts().closed,1);
});

test('fetch pair validator: finite rows, consistent classes, and include skipped only after an explicit refusal',()=>{
 const row=(patch:Record<string,unknown>={})=>({status:200,mime:'html',body:'1024-16383',truncated:false,notice:'none',...patch});
 assert.ok(validHyattLoginFetchPair(fetches));
 for(const omit of [row({status:403}),row({status:429}),row({notice:'denied'}),row({notice:'challenge'}),row({notice:'rate-limited'})])assert.ok(validHyattLoginFetchPair({version:1,omit,include:'skipped'}),JSON.stringify(omit));
 for(const status of ['network-error','timeout','opaque-redirect'])assert.ok(validHyattLoginFetchPair({version:1,omit:row({status,mime:'none',body:'unavailable',notice:'unavailable'}),include:row()}),status);
 for(const bad of [
  {version:1,omit:row(),include:'skipped'},{version:1,omit:row({status:403}),include:row()},{version:2,omit:row(),include:row()},{version:1,omit:row(),include:row(),extra:true},
  {version:1,omit:row({status:99}),include:row()},{version:1,omit:row({status:600}),include:row()},{version:1,omit:row({status:'200'}),include:row()},
  {version:1,omit:row({truncated:true}),include:row()},{version:1,omit:row({mime:'json',notice:'none'}),include:row()},{version:1,omit:row({notice:'not-html'}),include:row()},
  {version:1,omit:row({status:'timeout'}),include:row()},{version:1,omit:row({body:'PRIVATE'}),include:row()},{version:1,omit:{...row(),url:'PRIVATE'},include:row()},
 ])assert.equal(validHyattLoginFetchPair(bad),false,JSON.stringify(bad));
});
