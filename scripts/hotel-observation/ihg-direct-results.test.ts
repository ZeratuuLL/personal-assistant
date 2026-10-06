import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {build} from 'esbuild';
import {ihgDirectResultsUrl,ihgDirectParameterKeys} from '../../packages/browser-extension/src/hotel/ihg-direct-results-query.js';
import {inspectIhgDirectUrl,validIhgDirectResult} from './ihg-direct-results-protocol.js';
import {ihgDirectRefusalPage} from './ihg-direct-refusal-page.js';
import {ihgEmbeddedState} from './ihg-state-page.js';
import {ihgListSurfacePage} from './ihg-list-surface-page.js';
import {classifyIhgListSurface,type IhgListSurfaceResult} from './ihg-list-surface-protocol.js';
import {ihgAccountDocument} from '../../packages/browser-extension/src/hotel/ihg-account-page.js';
import {performIhgNativeProbe,validIhgNativeProbeResult,validIhgNativeProbeRequest,parseIhgNativeProbeRun,type IhgNativeProbeRequest} from './ihg-native-probe-flow.js';
import type {HotelBrowserApi} from '../../packages/browser-extension/src/hotel/tabs.js';
const query={destination:'Miami, FL & Beach',checkIn:'2026-12-31',checkOut:'2027-01-02',adults:2,rooms:1 as const,children:0 as const,currency:'USD' as const};
const request:IhgNativeProbeRequest={source:'ihg',profile:'fixture',nonce:'a'.repeat(32),mode:'direct-results-diagnostic',query};
const shape={state:'ready' as const,candidates:0,parsed:0,oversize:0,malformed:0,truncated:false,offerShapes:0,infoShapes:0,roomShapes:0};
const surface:IhgListSurfaceResult={kind:'ihg-list-surface-v2',status:'observed',reason:'none',samples:[0,5000,15000,30000].map(elapsedMs=>({elapsedMs,sinceNavigationMs:elapsedMs+100,readyState:'complete',documentVisibility:'hidden',documentFocus:false,rootEpoch:0,hrefEpoch:0,elements:10,scanIncomplete:false,jsonScripts:0,links:{property:1,propertyCodes:1,detail:0,total:1},indicators:{progress:0,live:0,alerts:0,passwordInputs:0,challengeFrames:0,forms:0,main:'one'},resources:{entries:1,bufferLikelyFull:false,offers:{count:1,firstStartedMs:10,initiators:{fetch:1,xhr:0,other:0}},hotelInfo:{count:0,firstStartedMs:null,initiators:{fetch:0,xhr:0,other:0}}},mutationsSince:{records:0,added:0,removed:0}})),transitions:{hrefRewrites:0,rootReplacements:0,rootSwapRecords:0,firstMs:null,lastMs:null},mutations:{records:0,added:0,removed:0,lastAtMs:null},incomplete:false};
const secret='SECRET_CANARY_credential_query';
test('closed URL encoding preserves original destination and month/year/day boundaries',()=>{
 const href=ihgDirectResultsUrl(query)!;assert.equal(href,'https://www.ihg.com/hotels/us/en/find-hotels/hotel-search?qDest=Miami%2C+FL+%26+Beach&qCiD=31&qCoD=2&qCiMy=112026&qCoMy=002027&qAdlt=2&qRms=1&qChld=0&qRtP=6CBARC');assert.deepEqual([...new URL(href).searchParams.keys()],ihgDirectParameterKeys);
 for(let adults=1;adults<=4;adults++)assert.equal(new URL(ihgDirectResultsUrl({...query,adults})!).searchParams.get('qAdlt'),String(adults));
 assert.equal(new URL(ihgDirectResultsUrl({...query,checkIn:'2028-02-29',checkOut:'2028-03-01'})!).searchParams.get('qCiMy'),'012028');
 for(const patch of [{rooms:2},{children:1},{adults:0},{adults:5},{currency:'EUR'},{destination:'https://private.example'},{checkIn:'2026-02-30'},{extra:secret}])assert.equal(ihgDirectResultsUrl({...query,...patch} as never),null);
});
test('parameter observations are tri-state, exact-once and never export values',()=>{
 const href=ihgDirectResultsUrl(query)!;let out=inspectIhgDirectUrl(href,query);assert.equal(out.reason,'none');assert.ok(validIhgDirectResult(out));assert.equal(JSON.stringify(out).includes(query.destination),false);
 for(const key of ihgDirectParameterKeys){const absent=new URL(href);absent.searchParams.delete(key);out=inspectIhgDirectUrl(absent.href,query);assert.equal(out.parameters![key],'absent');assert.equal(out.reason,'parameter-mismatch');const changed=new URL(href);changed.searchParams.set(key,secret);out=inspectIhgDirectUrl(changed.href,query);assert.equal(out.parameters![key],'changed');assert.equal(JSON.stringify(out).includes(secret),false);const duplicate=new URL(href);duplicate.searchParams.append(key,new URL(href).searchParams.get(key)!);assert.equal(inspectIhgDirectUrl(duplicate.href,query).reason,'duplicate-parameter');}
 assert.equal(inspectIhgDirectUrl(href+'&unexpected=1',query).reason,'url-extra-parameters');assert.equal(inspectIhgDirectUrl('https://www.ihg.com/hotels/us/en/reservation',query).reason,'route-mismatch');assert.equal(inspectIhgDirectUrl('https://other.example/'+secret,query).route,'other-origin');
 assert.equal(validIhgDirectResult({...inspectIhgDirectUrl(href,query),extra:secret}),false);assert.equal(validIhgDirectResult({...inspectIhgDirectUrl(href,query),parameters:{qDest:secret}}),false);
});
test('URL delta separates canonicalization from bounded private extras',()=>{
 const href=ihgDirectResultsUrl(query)!,url=new URL(href),pairs=url.search.slice(1).split('&');
 const reordered=url.origin+url.pathname+'?'+[...pairs.slice(1),pairs[0]].join('&');let out=inspectIhgDirectUrl(reordered,query);assert.equal(out.reason,'url-canonicalized');assert.deepEqual(out.urlDelta,{parameterOrder:'reordered',parameterEncoding:'identical',fragment:'none',extraParameterCount:0,extraParameterLengthClass:'none',documentContinuity:null});
 const encoded=href.replaceAll('+','%20')+'#'+secret;out=inspectIhgDirectUrl(encoded,query);assert.equal(out.reason,'url-canonicalized');assert.equal(out.urlDelta?.parameterEncoding,'re-encoded');assert.equal(out.urlDelta?.fragment,'present');assert.equal(JSON.stringify(out).includes(secret),false);
 const extras=new URL(href);for(let i=0;i<20;i++)extras.searchParams.append(secret+i,i===0?secret:'x');out=inspectIhgDirectUrl(extras.href,query);assert.equal(out.reason,'url-extra-parameters');assert.equal(out.urlDelta?.extraParameterCount,16);assert.equal(out.urlDelta?.extraParameterLengthClass,'long');assert.equal(JSON.stringify(out).includes(secret),false);
 for(const patch of [{urlDelta:null},{urlDelta:{...inspectIhgDirectUrl(href,query).urlDelta!,extraParameterCount:17}},{urlDelta:{...inspectIhgDirectUrl(href,query).urlDelta!,extraParameterLengthClass:'short'}},{urlDelta:{...inspectIhgDirectUrl(href,query).urlDelta!,fragment:'present'}},{reason:'url-extra-parameters',urlDelta:{...inspectIhgDirectUrl(href,query).urlDelta!,extraParameterCount:1,extraParameterLengthClass:'short'},embeddedState:shape}])assert.equal(validIhgDirectResult({...inspectIhgDirectUrl(href,query),...patch} as never),false);
});
test('direct request is disjoint and requires a complete validated query',()=>{
 assert.ok(validIhgNativeProbeRequest(request));assert.equal(validIhgNativeProbeRequest({...request,query:undefined}),false);const{nonce,...wire}=request;assert.deepEqual(parseIhgNativeProbeRun({...wire,id:nonce,type:'probe-run'}),request);assert.equal(parseIhgNativeProbeRun({...wire,id:nonce,type:'probe-run',href:'https://other.example'}),null);
});
async function run(options:{surface?:boolean;invalidSurface?:boolean;href?:string;postHref?:string;rewriteHref?:string;afterSurfaceHref?:string;replacementDocument?:boolean;replacementDocumentAfterSurface?:boolean;refusal?:string|string[];cleanupFail?:boolean;cancel?:boolean}={}){
 const removed:number[]=[],navigations:string[]=[],calls:string[]=[];let gets=0,guards=0,refusals=0,surfaceRead=false,currentDocument='document';const controller=new AbortController(),expected=ihgDirectResultsUrl(query)!;
 const activeRequest:IhgNativeProbeRequest=options.surface?{...request,mode:'list-surface-diagnostic'}:request;
 const forbidden=()=>{throw Error('forbidden operation');};
 const api={permissions:{contains:async()=>true},windows:{getAll:async()=>[{id:7,type:'normal'}],update:forbidden},tabs:{onCreated:{addListener(){},removeListener(){}},create:async(o:unknown)=>{assert.deepEqual(o,{windowId:7,url:'about:blank',active:false});return{id:8};},update:async(id:number,o:{url:string})=>{assert.equal(id,8);assert.deepEqual(Object.keys(o),['url']);navigations.push(o.url);return{id:8};},query:forbidden,get:async()=>{gets++;return{id:8,url:surfaceRead&&options.afterSurfaceHref?options.afterSurfaceHref:gets===2&&options.postHref?options.postHref:options.rewriteHref&&gets>=3?options.rewriteHref:options.href??expected,status:'loading'};},remove:async(id:number)=>{removed.push(id);if(options.cleanupFail)throw Error(secret);}},runtime:{id:'extension',getURL:forbidden,onMessage:{addListener:forbidden,removeListener(){}}},scripting:{executeScript:async(o:any)=>{
  assert.equal(o.world,'ISOLATED');if(o.func===ihgAccountDocument){calls.push('guard');guards++;currentDocument=options.replacementDocumentAfterSurface&&surfaceRead?'replacement-after':options.replacementDocument&&guards>=2?'replacement':'document';return[{documentId:currentDocument,result:'ready'}];}
  if(o.func===ihgDirectRefusalPage){calls.push('refusal');const values=Array.isArray(options.refusal)?options.refusal:[options.refusal??'none'];return[{documentId:currentDocument,result:values[Math.min(refusals++,values.length-1)]}];}
  if(o.func===ihgListSurfacePage){calls.push('surface');surfaceRead=true;return[{documentId:currentDocument,result:options.invalidSurface?{...surface,privateKey:secret}:surface}];}
  assert.equal(o.func,ihgEmbeddedState);calls.push('shapes');if(options.cancel)controller.abort();return[{documentId:currentDocument,result:shape}];
 }}} as unknown as HotelBrowserApi;
 const out=await performIhgNativeProbe(activeRequest,api,controller.signal);assert.equal(navigations.length,1);assert.equal(navigations[0],expected);assert.deepEqual(removed,[8]);assert.equal(out.queryVerified,false);assert.equal(out.lastForm,null);assert.equal(out.autocomplete,null);assert.equal(out.entryState,null);assert.equal(out.resultState,null);assert.deepEqual(out.captures,[]);assert.ok(validIhgNativeProbeResult(out,activeRequest),JSON.stringify(out));assert.equal(JSON.stringify(out).includes(secret),false);assert.equal(JSON.stringify(out).includes(query.destination),false);return{out,calls};
}
test('one inactive navigation reaches only guards, refusal markers and reduced shape observation',async()=>{
 const{out,calls}=await run();assert.equal(out.outcome,'route-observed');assert.equal(out.directResults?.reason,'none');assert.deepEqual(out.directResults?.embeddedState,shape);assert.deepEqual(calls.filter(c=>c!=='guard'),['refusal','shapes','refusal']);assert.ok(Object.isFrozen(out.directResults));
 for(const patch of [{queryVerified:true},{lastForm:{}},{entryState:shape},{captures:[{}]},{mode:'native-query'}])assert.equal(validIhgNativeProbeResult({...out,...patch},request),false);
});
test('list-surface mode alone reaches the passive reader and retains the direct guards',async()=>{
 const{out,calls}=await run({surface:true});assert.equal(out.outcome,'surface-observed');assert.equal(out.listSurfaceStep,'complete');assert.deepEqual(out.listSurface,surface);assert.equal(classifyIhgListSurface(out.listSurface!),'rendered-list');assert.deepEqual(calls.filter(c=>c!=='guard'),['refusal','shapes','refusal','surface','refusal']);
 const direct=await run();assert.equal(direct.calls.includes('surface'),false);
});
test('invalid surface output is discarded while a late refusal retains valid bounded evidence',async()=>{
 let runResult=await run({surface:true,invalidSurface:true});assert.equal(runResult.out.outcome,'invalid-response');assert.equal(runResult.out.listSurfaceStep,'reader');assert.equal(runResult.out.listSurface,null);assert.equal(runResult.out.directResults?.embeddedState,null);
 runResult=await run({surface:true,refusal:['none','none','login-context']});assert.equal(runResult.out.outcome,'context-changed');assert.equal(runResult.out.listSurfaceStep,'refusal');assert.equal(runResult.out.directResults?.reason,'login-context');assert.equal(runResult.out.directResults?.embeddedState,null);assert.deepEqual(runResult.out.listSurface,surface);
});
test('post-reader resettle records canonical and terminal URL changes and rejects a new document',async()=>{
 const canonical=ihgDirectResultsUrl(query)!.replaceAll('+','%20')+'#PRIVATE';let runResult=await run({surface:true,afterSurfaceHref:canonical});assert.equal(runResult.out.outcome,'surface-observed');assert.equal(runResult.out.directResults?.reason,'url-canonicalized');assert.equal(runResult.out.directResults?.urlDelta?.documentContinuity,'same-document');
 runResult=await run({surface:true,afterSurfaceHref:ihgDirectResultsUrl(query)!+'&extra=1'});assert.equal(runResult.out.outcome,'context-changed');assert.equal(runResult.out.listSurfaceStep,'resettle');assert.equal(runResult.out.directResults?.reason,'url-extra-parameters');assert.equal(runResult.out.directResults?.embeddedState,null);assert.deepEqual(runResult.out.listSurface,surface);
 const changed=new URL(ihgDirectResultsUrl(query)!);changed.searchParams.set('qDest','PRIVATE');runResult=await run({surface:true,afterSurfaceHref:changed.href});assert.equal(runResult.out.outcome,'context-changed');assert.equal(runResult.out.listSurfaceStep,'resettle');assert.equal(runResult.out.directResults?.reason,'parameter-mismatch');
 runResult=await run({surface:true,replacementDocumentAfterSurface:true});assert.equal(runResult.out.outcome,'context-changed');assert.equal(runResult.out.listSurfaceStep,'resettle');assert.equal(runResult.out.observedDocumentChanges,1);
});
test('same and replacement documents settle through harmless URL canonicalization',async()=>{
 const expected=ihgDirectResultsUrl(query)!,rewritten=expected.replaceAll('+','%20')+'#'+secret;
 for(const replacementDocument of [false,true]){const{out,calls}=await run({rewriteHref:rewritten,replacementDocument});assert.equal(out.outcome,'route-observed',JSON.stringify({replacementDocument,out,calls}));assert.equal(out.directResults?.reason,'url-canonicalized');assert.equal(out.directResults?.urlDelta?.parameterEncoding,'re-encoded');assert.equal(out.directResults?.urlDelta?.fragment,'present');assert.equal(out.directResults?.urlDelta?.documentContinuity,replacementDocument?'new-document':'same-document');assert.equal(out.observedDocumentChanges,replacementDocument?1:0);assert.ok(calls.includes('shapes'));assert.equal(JSON.stringify(out).includes(secret),false);}
});
test('extra URL parameters stop with mapped bounded evidence before page inspection',async()=>{
 const expected=ihgDirectResultsUrl(query)!;
 for(const value of ['x',secret]){const{out,calls}=await run({rewriteHref:expected+'&'+secret+'='+encodeURIComponent(value)});assert.equal(out.outcome,'context-changed');assert.equal(out.directResults?.reason,'url-extra-parameters');assert.equal(out.directResults?.urlDelta?.extraParameterCount,1);assert.equal(out.directResults?.urlDelta?.extraParameterLengthClass,value.length>16?'long':'short');assert.equal(out.directResults?.urlDelta?.documentContinuity,'same-document');assert.equal(out.entryDiagnostic?.reason,'direct-url-extra-parameters');assert.equal(out.entryDiagnostic?.stage,'direct-url-check');assert.equal(calls.includes('refusal'),false);assert.equal(calls.includes('shapes'),false);assert.equal(JSON.stringify(out).includes(secret),false);}
});
test('redirect or parameter mismatch stops before inspection, including post-injection navigation',async()=>{
 const changed=new URL(ihgDirectResultsUrl(query)!);changed.searchParams.set('qDest',secret);
 for(const [href,reason] of [['https://www.ihg.com/hotels/us/en/reservation','origin-or-path-rejected'],[ihgDirectResultsUrl(query)+'&qDest='+secret,'direct-duplicate-parameter'],[changed.href,'direct-parameter-mismatch'],['https://other.example/'+secret,'origin-or-path-rejected']] as const){const{out,calls}=await run({href});assert.equal(out.outcome,'context-changed');assert.equal(out.entryDiagnostic?.reason,reason);assert.equal(out.entryDiagnostic?.stage,'direct-url-check');assert.equal(calls.length,0);}
 const{out,calls}=await run({postHref:'https://www.ihg.com/hotels/us/en/reservation'});assert.equal(out.outcome,'context-changed');assert.equal(out.directResults?.route,'reservation');assert.equal(out.entryDiagnostic?.reason,'origin-or-path-rejected');assert.equal(out.entryDiagnostic?.stage,'direct-url-check');assert.deepEqual(calls,['guard']);
});
test('refusal, cancellation and cleanup failure stay terminal without another navigation',async()=>{
 for(const refusal of ['access-denied','rate-limited','challenge','login-context','limit']){const{out,calls}=await run({refusal});assert.equal(out.outcome,'context-changed');assert.equal(out.directResults?.reason,refusal);assert.equal(calls.includes('shapes'),false);}
 assert.equal((await run({cancel:true})).out.outcome,'cancelled');const{out}=await run({cleanupFail:true});assert.equal(out.outcome,'cleanup-failed');assert.equal(out.directResults?.reason,'none');
});
test('serialized refusal detector exports only finite source-known classes',async()=>{
 const compiled=await build({entryPoints:[new URL('./ihg-direct-refusal-page.ts',import.meta.url).pathname],bundle:true,write:false,format:'iife',globalName:'Refusal',target:'chrome120'});
 for(const [markup,reason] of [['<h1>Access denied '+secret+'</h1>','access-denied'],['<h2>429 '+secret+'</h2>','rate-limited'],['<h1>Verify you are human</h1>','challenge'],['<input type="password">','login-context'],['<p>'+secret+'</p>','none'],['<h1 hidden>Access denied</h1>','none']]){
  const dom=new JSDOM(markup,{url:ihgDirectResultsUrl(query)!,runScripts:'outside-only'}),w=dom.window;w.HTMLElement.prototype.getClientRects=function(){return [{}] as never;};const source=w.eval(compiled.outputFiles[0]!.text+'\nRefusal.ihgDirectRefusalPage.toString()');const result=w.eval('('+source+')')(w.location.href);assert.equal(result,reason);dom.window.close();
 }
});
