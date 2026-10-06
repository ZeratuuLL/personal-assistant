import test from 'node:test';
import assert from 'node:assert/strict';
import {performHyattPublicPriceSearch} from '../src/hotel/hyatt-public-price-flow.js';
import {hyattPublicResultsUrl} from '../src/hotel/hyatt-public-query.js';
import {hyattPublicPricesMatch,validHyattInitialCaptureDiagnostic,validHyattPublicPriceDiagnostic,type HyattPublicPriceRequest,type HyattInitialCaptureDiagnostic} from '../src/hotel/hyatt-public-price-protocol.js';
import {validFlightPropsPage,type FlightPropsPageResult,type FlightPropsStatus,type FlightPublicPage} from '../src/hotel/hyatt-initial-data-protocol.js';
import {flightPropsPage} from '../src/hotel/hyatt-initial-data-page.js';
import {hyattNativeResultDocument} from '../src/hotel/hyatt-native-result-document.js';
import type {HotelBrowserApi,HotelTab} from '../src/hotel/tabs.js';
import {initialRequest as request,initialHref as href,parsedInitial,initialModel,pointsRequest,pointsModel} from './hyatt-initial-price-fixture.js';

function fixture(activeRequest:HyattPublicPriceRequest=request,model=initialModel()){
 const href=hyattPublicResultsUrl(activeRequest.query)!;
 const calls:string[]=[],owned=new Map<number,HotelTab>(),capture=parsedInitial(model,'',href);let documentId='original',listener:((tab:HotelTab)=>void)|undefined;
 const hooks={permission:async()=>true,windows:async()=>[{id:3,type:'normal'}],create:async()=>{const tab={id:37,url:'about:blank'};owned.set(37,tab);return tab;},update:async()=>{const tab={id:37,url:href,status:'complete'};owned.set(37,tab);return tab;},get:async(id:number):Promise<HotelTab>=>({...owned.get(id)!}),pin:async():Promise<any[]>=>[{documentId,result:'ready'}],page:async():Promise<any[]>=>[{documentId,result:structuredClone(capture)}],remove:async(id:number)=>{assert.notEqual(id,91);owned.delete(id);}};
 const api:HotelBrowserApi={permissions:{contains:async value=>{assert.deepEqual(value,{permissions:['scripting'],origins:['https://www.hyatt.com/*']});calls.push('permission');return hooks.permission();}},windows:{getAll:async()=>hooks.windows(),update:async()=>{throw Error('No focus');}},
  tabs:{onCreated:{addListener:fn=>{listener=fn;},removeListener:fn=>{assert.equal(fn,listener);calls.push('unlisten');}},create:async value=>{assert.deepEqual(value,{windowId:3,url:'about:blank',active:false});calls.push('create');return hooks.create();},update:async(id,value)=>{assert.equal(id,37);assert.deepEqual(value,{url:href});calls.push('navigate');return hooks.update();},get:async id=>{assert.equal(id,37);calls.push('get');return hooks.get(id);},query:async()=>[{id:91,url:'https://example.invalid/user'},...owned.values()],remove:async id=>{calls.push('remove-'+id);return hooks.remove(id);}},
  scripting:{executeScript:async(options:any)=>{assert.equal(options.world,'ISOLATED');assert.equal(options.injectImmediately,true);assert.equal(options.target.tabId,37);assert.deepEqual(options.args,[href]);if(options.func===hyattNativeResultDocument){calls.push('pin');return hooks.pin() as any;}assert.equal(options.func,flightPropsPage,'ordinary wrapper must select initial reader only');assert.deepEqual(options.target.documentIds,['original']);calls.push('capture');return hooks.page() as any;}},runtime:{id:'extension',getURL:()=>{throw Error('No UI');},onMessage:{addListener:()=>{},removeListener:()=>{}}}};
 return {request:activeRequest,api,hooks,calls,owned,replace:()=>{documentId='replaced';},changeURL:()=>{owned.set(37,{id:37,url:href+'&kids=0'});},child:()=>{const child={id:38,openerTabId:37};owned.set(38,child);listener?.(child);},run:(signal=new AbortController().signal)=>performHyattPublicPriceSearch(activeRequest,api,signal)};
}
async function flush(){for(let i=0;i<180;i++)await Promise.resolve();}
async function drive(t:any,f:ReturnType<typeof fixture>,signal?:AbortSignal){let done=false;const pending=f.run(signal).finally(()=>{done=true;});for(let i=0;i<305&&!done;i++){await flush();if(!done)t.mock.timers.tick(250);}assert.ok(done,'flow remains bounded');const value=await pending;assert.ok(hyattPublicPricesMatch(value.result,f.request),JSON.stringify(value.result));return value;}

test('ordinary wrapper uses one synchronous capture in an inactive owned tab with original pre/post pins and descendant cleanup',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});const f=fixture(),page=f.hooks.page;f.hooks.page=async()=>{f.child();return page();};const value=await drive(t,f);
 assert.equal(value.result.status,'ready');assert.equal(value.cleanupComplete,true);assert.ok('initialData' in value.result);assert.equal(value.result.initialData!.properties[0]!.amount,198.94);assert.deepEqual(value.result.operations,{currency:null,guests:null});assert.equal(value.result.page,null);assert.equal(value.result.bindingEvidence,null);assert.equal(f.calls.filter(v=>v==='capture').length,1);assert.equal(f.calls.filter(v=>v==='pin').length,4);assert.ok(f.calls.includes('remove-37'));assert.ok(f.calls.includes('remove-38'));assert.equal(f.calls.includes('remove-91'),false);assert.equal(f.calls.at(-1),'unlisten');assert.doesNotMatch(JSON.stringify(value.result),/PRIVATE|hotelSummaries|quickbookModel|userProfile/);
});
test('proof failure returns normalized proof without any properties or DOM fallback',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});const f=fixture(),model=initialModel();model.quickbookModel.children=1;const page=parsedInitial(model);f.hooks.page=async()=>[{documentId:'original',result:page}];const value=await drive(t,f);assert.equal(value.result.status,'query-unverified');assert.ok('initialData' in value.result);assert.equal(value.result.initialData!.proof.occupancy,'mismatch');assert.deepEqual(value.result.initialData!.properties,[]);assert.equal(f.calls.filter(v=>v==='capture').length,1);assert.equal(value.cleanupComplete,true);
});
test('changed document/URL, malformed captures and parse failures discard all initial data without retry',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});
 for(const mode of ['document','url','malformed','parse','reject']){const f=fixture(),page=f.hooks.page;f.hooks.page=async()=>{if(mode==='reject')throw Error('PRIVATE failure');const rows=await page();if(mode==='document')f.replace();if(mode==='url')f.changeURL();if(mode==='malformed')rows[0].result.extra=true;if(mode==='parse'){rows[0].result.status='parse-incomplete';rows[0].result.props=null;}return rows;};const value=await drive(t,f);assert.equal(value.result.status,mode==='reject'?'network-error':'site-changed');assert.equal(value.cleanupComplete,true);assert.ok('initialData' in value.result);assert.equal(value.result.initialData,null);assert.equal(JSON.parse(JSON.stringify(value.result)).initialData,null);assert.equal(f.calls.filter(v=>v==='capture').length,1);assert.doesNotMatch(JSON.stringify(value.result),/PRIVATE/);}
});
test('loading settles within 12 seconds; wrong exact URL is terminal before capture',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});
 for(const mode of ['loading','forever','drift']){const f=fixture(),get=f.hooks.get;let reads=0;f.hooks.get=async id=>mode==='drift'?{id,url:href+'&kids=0'}:mode==='forever'||reads++<2?{id,status:'loading'}:get(id);const value=await drive(t,f);assert.equal(value.result.status,mode==='loading'?'ready':mode==='forever'?'timeout':'site-changed');assert.equal(f.calls.filter(v=>v==='capture').length,mode==='loading'?1:0);assert.equal(value.cleanupComplete,true);}
});
test('a throttled inactive-tab pause still performs strict post-wake result pinning',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});const f=fixture(pointsRequest,pointsModel()),get=f.hooks.get;let reads=0,done=false;
 f.hooks.get=async id=>f.calls.includes('navigate')&&reads++<1?{id,status:'loading'}:get(id);
 const pending=f.run().finally(()=>{done=true;});
 for(let i=0;i<20&&!f.calls.includes('pin');i++)await flush();
 assert.equal(f.calls.filter(v=>v==='pin').length,0,JSON.stringify(f.calls));assert.equal(done,false);
 // Reproduce the live receipt: Chrome delivered the intended 250 ms timer more
 // than 20 seconds later. The old 12-second loop timed out without another pin.
 t.mock.timers.tick(20251);await flush();
 for(let i=0;i<120&&!done;i++){await flush();if(!done)t.mock.timers.tick(1);}
 const value=await pending;assert.equal(value.result.status,'ready');assert.equal(value.cleanupComplete,true);
 assert.ok('initialData' in value.result);assert.equal(value.result.initialData!.payment,'points');
 assert.equal(f.calls.filter(v=>v==='capture').length,1);assert.equal(f.calls.filter(v=>v==='pin').length,4);assert.equal(f.owned.size,0);
});
test('8-second capture timeout and cancellation retain null branch and immutable output after late resolution',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});
 for(const cancel of [false,true]){const f=fixture(),controller=new AbortController();let resolve!:(value:any[])=>void;f.hooks.page=()=>new Promise(yes=>{resolve=yes;});const pending=f.run(controller.signal);await flush();t.mock.timers.tick(250);await flush();assert.equal(f.calls.filter(v=>v==='capture').length,1);if(cancel)controller.abort();else t.mock.timers.tick(8000);await flush();const value=await pending;assert.equal(value.result.status,cancel?'cancelled':'timeout');assert.ok('initialData' in value.result);assert.equal(value.result.initialData,null);assert.equal(value.cleanupComplete,true);assert.ok(hyattPublicPricesMatch(value.result,request));if(cancel)assert.equal(value.result.diagnostic?.read,null);else assert.equal(value.result.diagnostic?.read?.operation,'price-page');const saved=JSON.stringify(value),count=f.calls.length;resolve([{documentId:'original',result:parsedInitial()}]);await flush();assert.equal(JSON.stringify(value),saved);assert.equal(f.calls.length,count);}
});
test('capture floor prevents dispatch below 4 seconds and global deadline is never extended',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});
 for(const time of [65001,70000]){t.mock.timers.setTime(10000);const f=fixture(),pin=f.hooks.pin;let calls=0;f.hooks.pin=async()=>{if(++calls===3)t.mock.timers.setTime(time);return pin();};const value=await drive(t,f);assert.equal(value.result.status,'timeout');assert.equal(f.calls.includes('capture'),false);assert.equal(value.cleanupComplete,true);}
});
test('permission/browser/preflight failure stays a JSON-null initial branch; supplied tab selects legacy branch',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});
 for(const mode of ['permission','browser','cancel']){const f=fixture(),controller=new AbortController();if(mode==='permission')f.hooks.permission=async()=>false;if(mode==='browser')f.hooks.windows=async()=>[];if(mode==='cancel')controller.abort();const value=await drive(t,f,controller.signal);assert.equal(value.result.status,mode==='permission'?'permission-required':mode==='browser'?'browser-required':'cancelled');assert.equal(f.calls.includes('create'),false);assert.equal(JSON.parse(JSON.stringify(value.result)).initialData,null);}
 const f=fixture();f.hooks.permission=async()=>false;const supplied={...request,tabId:37},legacy=await performHyattPublicPriceSearch(supplied,f.api,new AbortController().signal);assert.equal(legacy.result.status,'permission-required');assert.equal(Object.hasOwn(legacy.result,'initialData'),false);assert.ok(hyattPublicPricesMatch(legacy.result,supplied));
});
test('cleanup failure or cancellation during cleanup clears previously accepted normalized prices',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});
 for(const cancel of [false,true]){const f=fixture(),controller=new AbortController(),remove=f.hooks.remove;f.hooks.remove=async id=>{if(cancel){controller.abort();return remove(id);}throw Error('PRIVATE cleanup');};const value=await drive(t,f,controller.signal);assert.equal(value.result.status,cancel?'cancelled':'cleanup-failed');assert.equal(value.cleanupComplete,cancel);assert.ok('initialData' in value.result);assert.equal(value.result.initialData,null);assert.equal(value.result.diagnostic?.stage,'cleanup');assert.equal(value.result.diagnostic?.read,null);assert.equal(JSON.parse(JSON.stringify(value.result)).initialData,null);}
});
test('ordinary points uses the same single-capture inactive owned lifecycle and exact points URL',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});const f=fixture(pointsRequest,pointsModel()),value=await drive(t,f);
 assert.equal(value.result.status,'ready');assert.ok('initialData' in value.result);assert.equal(value.result.initialData!.payment,'points');assert.equal(value.result.initialData!.properties[0]!.payment,'points');assert.equal(value.result.initialData!.properties[0]!.amount,8000);assert.equal(value.result.initialData!.properties[0]!.reference,hyattPublicResultsUrl(pointsRequest.query));assert.equal(f.calls.filter(x=>x==='capture').length,1);assert.equal(f.calls.filter(x=>x==='pin').length,4);assert.equal(value.cleanupComplete,true);assert.equal(f.owned.size,0);
});
test('points mode ignored by provider returns query-unverified without DOM fallback',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});const f=fixture(pointsRequest),value=await drive(t,f);
 assert.equal(value.result.status,'query-unverified');assert.ok('initialData' in value.result);assert.equal(value.result.initialData!.proof.paymentMode,'mismatch');assert.deepEqual(value.result.initialData!.properties,[]);assert.equal(value.cleanupComplete,true);assert.equal(f.calls.filter(x=>x==='capture').length,1);
});
test('points API failures and cleanup failures retain valid JSON-null initial failures',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});
 for(const mode of ['page','cleanup','cancel']){const f=fixture(pointsRequest,pointsModel()),controller=new AbortController(),remove=f.hooks.remove;if(mode==='page')f.hooks.page=async()=>{throw Error('PRIVATE');};else f.hooks.remove=async id=>{if(mode==='cancel'){controller.abort();return remove(id);}throw Error('PRIVATE');};const value=await drive(t,f,controller.signal);assert.equal(value.result.status,mode==='page'?'network-error':mode==='cleanup'?'cleanup-failed':'cancelled');assert.equal(JSON.parse(JSON.stringify(value.result)).initialData,null);assert.equal(value.cleanupComplete,mode!=='cleanup');assert.doesNotMatch(JSON.stringify(value.result),/PRIVATE/);}
});
test('supplied-tab points requests reject before any browser API call',async()=>{
 const f=fixture(pointsRequest,pointsModel());await assert.rejects(performHyattPublicPriceSearch({...pointsRequest,tabId:37},f.api,new AbortController().signal),/site-changed/);assert.deepEqual(f.calls,[]);
});

function rejectedReader(status:Exclude<FlightPropsStatus,'captured'>):FlightPropsPageResult {
 const counters={...parsedInitial().counters};
 if(status==='not-found')counters.candidates=0;
 if(status==='ambiguous')counters.candidates=2;
 if(status==='context-changed')for(const key of Object.keys(counters) as (keyof typeof counters)[])counters[key]=0;
 const result:FlightPropsPageResult={state:status==='context-changed'?'context-changed':'ready',status,counters,props:null};
 assert.ok(validFlightPropsPage(result));return result;
}

test('same single capture retains every validated reader rejection without raw props, prices or another call',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});
 const statuses:Exclude<FlightPropsStatus,'captured'>[]=['not-found','parse-incomplete','ambiguous','script-budget','script-bytes','total-bytes','row-budget','node-budget','depth-budget','reference-budget','string-budget','output-budget','context-changed'];
 for(const status of statuses){
  const f=fixture(),page=rejectedReader(status);f.hooks.page=async()=>[{documentId:'original',result:page}];const value=await drive(t,f);
  assert.equal(value.result.status,'site-changed');assert.equal(value.result.diagnostic?.stage,'price-read');assert.equal(value.result.diagnostic?.reason,'page-invalid');
  assert.deepEqual(value.result.diagnostic?.initialCapture,{outcome:'reader-rejected',state:page.state,status,counters:page.counters});
  assert.ok('initialData' in value.result);assert.equal(value.result.initialData,null);assert.equal(value.cleanupComplete,true);
  assert.equal(f.calls.filter(v=>v==='capture').length,1);assert.equal(f.calls.filter(v=>v==='pin').length,3);assert.equal(f.owned.size,0);
  assert.equal(value.result.diagnostic?.read?.budgetMs,8000);assert.doesNotMatch(JSON.stringify(value.result),/hotelSummaries|quickbookModel|Synthetic Miami Hotel|198\.94|PRIVATE/);
  const frozen=JSON.stringify(value.result);page.counters.scripts=0;assert.equal(JSON.stringify(value.result),frozen,'returned diagnostic is copied');
 }
});

test('capture envelope, document and schema failures are distinct and malformed values cannot leak',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});
 const page=parsedInitial(),cases:[unknown,HyattInitialCaptureDiagnostic['outcome']][]=[
  [undefined,'rows-invalid'],[[],'rows-empty'],[[{documentId:'original',result:page},{documentId:'PRIVATE',result:page}],'rows-multiple'],
  [[{result:page}],'document-missing'],[[{documentId:'',result:page}],'document-missing'],[[{documentId:'PRIVATE',result:page}],'document-mismatch'],
  [[{documentId:'original',result:{...page,secret:'PRIVATE'}}],'schema-invalid'],[[{documentId:'original',result:{...page,counters:{...page.counters,scripts:-1}}}],'schema-invalid'],
  [[{documentId:'original',result:null}],'schema-invalid']
 ];
 for(const [rows,outcome] of cases){const f=fixture();f.hooks.page=async()=>rows as any;const value=await drive(t,f);assert.equal(value.result.status,'site-changed');assert.deepEqual(value.result.diagnostic?.initialCapture,{outcome});assert.equal(value.cleanupComplete,true);assert.equal(f.calls.filter(v=>v==='capture').length,1);assert.doesNotMatch(JSON.stringify(value.result),/PRIVATE|secret|hotelSummaries|Synthetic Miami Hotel/);}
});

test('capture diagnostic is closed, contextual and rejected on legacy, successful or normalized results',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});
 const f=fixture(),page=rejectedReader('not-found');f.hooks.page=async()=>[{documentId:'original',result:page}];const failed=(await drive(t,f)).result,d=failed.diagnostic!,c=d.initialCapture!;
 assert.ok(validHyattInitialCaptureDiagnostic(c));assert.ok(validHyattPublicPriceDiagnostic(d));
 const invalid=[null,undefined,{outcome:'PRIVATE'},{outcome:'schema-invalid',props:'PRIVATE'},
  {...c,extra:'PRIVATE'},{...c,status:'captured'},{...c,status:'PRIVATE'},{...c,state:'context-changed'},
  {...c,counters:{...page.counters,raw:'PRIVATE'}},{...c,counters:{...page.counters,candidates:1}},
  ...[-1,0.5,Infinity,NaN,4194305].map(inputBytes=>({...c,counters:{...page.counters,inputBytes}}))];
 for(const candidate of invalid){assert.equal(validHyattInitialCaptureDiagnostic(candidate),false);assert.equal(hyattPublicPricesMatch({...failed,diagnostic:{...d,initialCapture:candidate}},request),false);}
 for(const patch of [{stage:'result-validation'},{stage:'cleanup',read:null},{reason:'deadline'},{read:null},{read:{...d.read,operation:'result-document'}},{read:{...d.read,settlement:'pending'}}])assert.equal(hyattPublicPricesMatch({...failed,diagnostic:{...d,...patch}},request),false);
 const {initialData,...legacy}=failed as any;assert.equal(hyattPublicPricesMatch(legacy,request),false);
 for(const status of ['timeout','cancelled','cleanup-failed','query-unverified','pricing-unavailable'])assert.equal(hyattPublicPricesMatch({...failed,status},request),false);
 const success=await drive(t,fixture());assert.equal(success.result.status,'ready');assert.equal(success.result.diagnostic,null);assert.equal(success.cleanupComplete,true);
 assert.equal(hyattPublicPricesMatch({...success.result,diagnostic:d},request),false);
 assert.equal(hyattPublicPricesMatch({...failed,initialData:('initialData' in success.result?{...success.result.initialData,status:'site-changed',properties:[],scannedCount:0,rejections:[]}:null)},request),false);
});

test('capture evidence is cleared when cleanup fails or cancellation wins after a rejected reader',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});
 for(const cancel of [false,true]){const f=fixture(),controller=new AbortController(),remove=f.hooks.remove;f.hooks.page=async()=>[{documentId:'original',result:rejectedReader('parse-incomplete')}];f.hooks.remove=async id=>{if(cancel){controller.abort();return remove(id);}throw Error('PRIVATE');};const value=await drive(t,f,controller.signal);assert.equal(value.result.status,cancel?'cancelled':'cleanup-failed');assert.equal(value.result.diagnostic?.stage,'cleanup');assert.equal(Object.hasOwn(value.result.diagnostic!,'initialCapture'),false);assert.doesNotMatch(JSON.stringify(value.result),/PRIVATE/);}
});

test('a global deadline crossed during capture validation keeps timeout precedence without incompatible capture evidence',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});const f=fixture();
 f.hooks.page=async()=>[{documentId:'original',get result(){t.mock.timers.setTime(70000);return null;}}];
 const value=await drive(t,f);assert.equal(value.result.status,'timeout');assert.equal(value.result.diagnostic?.reason,'deadline');assert.equal(Object.hasOwn(value.result.diagnostic!,'initialCapture'),false);assert.equal(value.cleanupComplete,true);assert.equal(f.calls.filter(v=>v==='capture').length,1);
});

test('same capture propagates only proved refusal while retaining not-found and zero prices',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});
 const cases:[FlightPublicPage,string][]=[[{navigationStatus:403,headings:'none'},'access-denied'],[{navigationStatus:429,headings:'none'},'rate-limited'],[{navigationStatus:200,headings:'challenge'},'challenge'],[{navigationStatus:403,headings:'challenge'},'site-changed'],[{navigationStatus:200,headings:'none'},'site-changed'],[{navigationStatus:403,headings:'bounded-out'},'site-changed']];
 for(const [publicPage,status] of cases){const f=fixture(),page={...rejectedReader('not-found'),publicPage};f.hooks.page=async()=>[{documentId:'original',result:page}];const value=await drive(t,f);assert.equal(value.result.status,status);assert.equal(value.result.diagnostic?.reason,status==='site-changed'?'page-invalid':'refusal');assert.equal(value.result.diagnostic?.initialCapture?.outcome,'reader-rejected');assert.equal(value.result.page,null);assert.ok('initialData' in value.result);assert.equal(value.result.initialData,null);assert.equal(value.cleanupComplete,true);assert.equal(f.calls.filter(x=>x==='capture').length,1);assert.equal(f.calls.filter(x=>x==='pin').length,3);const evidence=value.result.diagnostic!.initialCapture!;assert.ok(evidence.outcome==='reader-rejected');assert.equal(evidence.status,'not-found');assert.deepEqual(evidence.publicPage,publicPage);
  assert.equal(hyattPublicPricesMatch({...value.result,status:status==='access-denied'?'challenge':'access-denied'},request),false);
  assert.equal(hyattPublicPricesMatch({...value.result,diagnostic:{...value.result.diagnostic,initialCapture:{...evidence,publicPage:{...publicPage,headings:['access-denied']}}}},request),false);
 }
});

test('refusal evidence is discarded if cancellation or cleanup failure wins',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});
 for(const cancel of [false,true]){const f=fixture(),controller=new AbortController(),remove=f.hooks.remove;f.hooks.page=async()=>[{documentId:'original',result:{...rejectedReader('not-found'),publicPage:{navigationStatus:403,headings:'none'}}}];f.hooks.remove=async id=>{if(cancel){controller.abort();return remove(id);}throw Error('PRIVATE');};const value=await drive(t,f,controller.signal);assert.equal(value.result.status,cancel?'cancelled':'cleanup-failed');assert.equal(Object.hasOwn(value.result.diagnostic!,'initialCapture'),false);}
});
