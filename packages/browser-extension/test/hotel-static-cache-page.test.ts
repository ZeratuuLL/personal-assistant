import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {transformSync} from 'esbuild';
import {staticCacheUrls,marriottStaticCacheUrls,staticCacheConfigurations,validStaticCacheFiles} from '../src/hotel/static-cache-protocol.js';
import type {HotelStaticCachePageResult} from '../src/hotel/static-cache-page.js';

const compiled=transformSync(fs.readFileSync(new URL('../src/hotel/static-cache-page.ts',import.meta.url),'utf8'),{loader:'ts',format:'cjs',target:'chrome120',keepNames:false});
const moduleContext=vm.createContext({module:{exports:{}},exports:{}});
vm.runInContext(compiled.code,moduleContext);
const source=vm.runInContext('module.exports.hotelStaticCachePage.toString()',moduleContext) as string;
const copy=<T>(value:T):T=>JSON.parse(JSON.stringify(value));
const encoded=(value:string)=>new TextEncoder().encode(value);
interface FixtureResponse {
 response:Response;reads:number;cancelled:number;released:number;headerReads:string[];
}
function response(url:string,options:{status?:number;mime?:string|null;cacheControl?:string|null;redirected?:boolean;chunks?:Uint8Array[];noBody?:boolean;read?:()=>Promise<ReadableStreamReadResult<Uint8Array>>}={}):FixtureResponse {
 const chunks=options.chunks??[encoded('export const publicFixture=1;')];
 const fixture:FixtureResponse={response:undefined as unknown as Response,reads:0,cancelled:0,released:0,headerReads:[]};
 const cancel=async()=>{fixture.cancelled++;};
 const reader={read:async()=>{fixture.reads++;return options.read?options.read():fixture.reads<=chunks.length?{done:false,value:chunks[fixture.reads-1]!}:{done:true,value:undefined};},cancel,releaseLock:()=>{fixture.released++;}};
 fixture.response={url,status:options.status??200,redirected:options.redirected??false,headers:{get:(name:string)=>{fixture.headerReads.push(name);return name==='content-type'?(options.mime===undefined?'text/javascript':options.mime):name==='cache-control'?(options.cacheControl??'public, max-age=31536000, immutable'):null;}},body:options.noBody?null:{getReader:()=>reader,cancel}} as unknown as Response;
 return fixture;
}
function start(options:{urls?:readonly string[];limits?:unknown;source?:'hyatt'|'marriott';now?:()=>number;location?:string;readyState?:string;fetch?:(url:string,options:RequestInit,fixture:ReturnType<typeof state>)=>Promise<Response>;setup?:(context:vm.Context)=>void}={}) {
 const configuration=staticCacheConfigurations[options.source??'hyatt'];
 const timerDelays:number[]=[];
 function state(){return {calls:[] as {url:string;options:RequestInit}[],responses:[] as FixtureResponse[],timers:new Map<number,()=>void>(),location:new URL(options.location??configuration.origin+'/en-US/home?searchLang=en'),document:{readyState:options.readyState??'complete'}};}
 const fixture=state();let sequence=0;
 const context=vm.createContext({URL,Date:{now:options.now??(()=>1000)},TextDecoder,TextEncoder,Uint8Array,AbortController,btoa,atob,document:fixture.document,location:fixture.location,
  setTimeout:(callback:()=>void,ms:number)=>{if(options.source!=='marriott')assert.equal(ms,options.limits===undefined?8000:20000);timerDelays.push(ms);const id=++sequence;fixture.timers.set(id,callback);return id;},
  clearTimeout:(id:number)=>fixture.timers.delete(id),
  fetch:async(url:string,request:RequestInit)=>{fixture.calls.push({url,options:request});if(options.fetch)return options.fetch(url,request,fixture);const row=response(url);fixture.responses.push(row);return row.response;},
 });
 // Any access to application state, resource timing, service workers or storage
 // is an error. Only the injected native-world fetch and documented fields exist.
 vm.runInContext("for(const key of ['window','performance','navigator','localStorage','sessionStorage'])Object.defineProperty(globalThis,key,{get(){throw Error('Forbidden page-global read');}});",context);
 options.setup?.(context);
 const promise=(vm.runInContext('('+source+')('+JSON.stringify(options.urls??configuration.urls)+','+JSON.stringify(configuration.origin)+','+JSON.stringify(configuration.pageTimeoutMs)+','+(options.limits===undefined?'undefined':JSON.stringify(options.limits))+')',context) as Promise<HotelStaticCachePageResult>).then(copy);
 return {...fixture,context,promise,timerDelays};
}

test('serialized native-world function reads exactly the four fixed files sequentially with cache-only options',async()=>{
 let inFlight=0;
 const f=start({fetch:async(url,options,fixture)=>{
  assert.equal(inFlight++,0);await Promise.resolve();inFlight--;
  const row=response(url,{mime:'Text/JavaScript; charset=utf-8',chunks:[encoded('export const x="'),encoded('✓";')]});fixture.responses.push(row);return row.response;
 }});
 const result=await f.promise;
 assert.equal(result.state,'ready');assert.ok(validStaticCacheFiles(result.files));
 assert.deepEqual(f.calls.map(call=>call.url),[...staticCacheUrls]);
 for(const call of f.calls){
  assert.deepEqual(Object.keys(call.options).sort(),['cache','credentials','mode','redirect','signal']);
  assert.equal(call.options.cache,'only-if-cached');assert.equal(call.options.mode,'same-origin');assert.equal(call.options.credentials,'omit');assert.equal(call.options.redirect,'error');assert.ok(call.options.signal instanceof AbortSignal);
 }
 assert.equal(new Set(f.calls.map(call=>call.options.signal)).size,4);
 for(const file of result.files){assert.equal(file.mime,'text/javascript');assert.equal(Buffer.from(file.body!,'base64').toString('utf8'),'export const x="✓";');}
 assert.ok(f.responses.every(row=>row.cancelled===1&&row.released===1));assert.equal(f.timers.size,0);
 assert.ok(f.responses.every(row=>row.headerReads.join(',')==='content-type,cache-control'));
});
test('Hyatt HTTPS origin and settled document readiness are required before fetching',async()=>{
 for(const invalid of [
  {location:'http://www.hyatt.com/en-US/home?searchLang=en'},
  {location:'https://hyatt.com/en-US/home?searchLang=en'},
  {location:'https://evil.example/en-US/home?searchLang=en'},
  {readyState:'loading'},
 ]){const f=start(invalid);assert.deepEqual(await f.promise,{state:'site-changed',files:[]});assert.equal(f.calls.length,0);assert.equal(f.timers.size,0);}
 const ready=start({readyState:'interactive'});assert.equal((await ready.promise).state,'ready');
});
test('a settled same-origin redirect is accepted and its URL never leaves the page',async()=>{
 // Synthetic redirect fixture only; this does not establish a live redirect.
 for(const location of ['https://www.hyatt.com/loyalty/en-US?searchLang=en','https://www.hyatt.com/loyalty/en-US?searchLang=en#search']){
  const f=start({location}),result=await f.promise;
  assert.equal(result.state,'ready');assert.ok(validStaticCacheFiles(result.files));
  assert.deepEqual(f.calls.map(call=>call.url),[...staticCacheUrls]);
  assert.equal(JSON.stringify(result).includes('/loyalty/en-US'),false);
 }
});
test('cache misses are finite unavailable slots and never retry a file or alter options',async()=>{
 const f=start({fetch:async(url,_options,fixture)=>{if(fixture.calls.length%2===1)throw new TypeError('Synthetic cache miss');return response(url).response;}});
 const result=await f.promise;
 assert.equal(result.state,'ready');assert.deepEqual(result.files.map(file=>file.status),['unavailable','cached','unavailable','cached']);assert.equal(f.calls.length,4);assert.ok(validStaticCacheFiles(result.files));assert.equal(f.timers.size,0);
});
test('non-200 status, wrong URL, redirect, private caching and non-JavaScript MIME discard bodies',async()=>{
 const cases=[
  {status:403},{status:404},{status:504},{status:204},{redirected:true},{mime:'application/json'},{mime:'text/html'},{mime:null},{mime:'text/javascriptx'},{mime:'application/x-javascriptx'},{mime:'application/xjavascript'},{mime:'application/x-javascript',cacheControl:'private'},{mime:'application/x-javascript',cacheControl:'no-store'},{mime:'x'.repeat(257)},
  {cacheControl:'private'},{cacheControl:'public, PRIVATE="x,y"'},{cacheControl:'public, no-store'},{cacheControl:'x'.repeat(4097)},
 ];
 for(const options of cases){
  const f=start({fetch:async(url,_options,fixture)=>{const row=response(url,options);fixture.responses.push(row);return row.response;}});const result=await f.promise;
  assert.equal(result.state,'ready');assert.ok(result.files.every(file=>file.status==='rejected'&&file.body===null&&file.mime===null&&file.bytes===0));assert.ok(validStaticCacheFiles(result.files));assert.ok(f.responses.every(row=>row.reads===0&&row.cancelled===1));
 }
 const wrong=start({fetch:async()=>response('https://www.hyatt.com/assets/other.js').response});assert.ok((await wrong.promise).files.every(file=>file.status==='rejected'));
});
test('only normalized JavaScript MIME variants are retained',async()=>{
 for(const mime of ['application/javascript','text/javascript','application/ecmascript','text/ecmascript','application/x-javascript']){
  const f=start({fetch:async url=>response(url,{mime:mime.toUpperCase()+'; charset=UTF-8'}).response});
  const result=await f.promise;assert.ok(validStaticCacheFiles(result.files));assert.ok(result.files.every(file=>file.mime===mime));
 }
});
test('invalid UTF-8 is rejected; empty, missing and interrupted bodies are unavailable',async()=>{
 for(const options of [{chunks:[new Uint8Array([0xff])]}, {chunks:[new Uint8Array([0xe2,0x82])]}]){
  const f=start({fetch:async url=>response(url,options).response});assert.ok((await f.promise).files.every(file=>file.status==='rejected'));
 }
 for(const options of [{chunks:[]},{noBody:true},{read:async()=>{throw Error('Synthetic body unavailable');}}]){
  const f=start({fetch:async url=>response(url,options).response});assert.ok((await f.promise).files.every(file=>file.status==='unavailable'));
 }
});
test('stream byte bounds admit exactly one MiB per file and four MiB total',async()=>{
 const chunk=new Uint8Array(1024*1024).fill(32);
 const f=start({fetch:async url=>response(url,{chunks:[chunk]}).response});const result=await f.promise;
 assert.equal(result.state,'ready');assert.ok(result.files.every(file=>file.status==='cached'&&file.bytes===1024*1024));assert.equal(result.files.reduce((n,file)=>n+file.bytes,0),4*1024*1024);assert.ok(validStaticCacheFiles(result.files));
 for(const chunks of [[new Uint8Array(1024*1024+1)],[chunk,new Uint8Array([32])]]){
  const tooLarge=start({fetch:async(url,_options,fixture)=>{const row=response(url,{chunks});fixture.responses.push(row);return row.response;}});const result=await tooLarge.promise;
  assert.ok(result.files.every(file=>file.status==='too-large'&&file.bytes===0&&file.body===null));assert.ok(tooLarge.responses.every(row=>row.cancelled===1&&row.released===1));assert.ok(validStaticCacheFiles(result.files));
 }
});
test('any later path, query, hash or origin change discards all earlier bodies and cancels the late response',async()=>{
 for(const later of ['https://www.hyatt.com/account','https://www.hyatt.com/loyalty/en-US?searchLang=es','https://www.hyatt.com/loyalty/en-US?searchLang=en#other','https://evil.example/loyalty/en-US?searchLang=en']){
  const f=start({location:'https://www.hyatt.com/loyalty/en-US?searchLang=en',fetch:async(url,_options,fixture)=>{const row=response(url);fixture.responses.push(row);if(fixture.calls.length===2)fixture.location.href=later;return row.response;}});
  assert.deepEqual(await f.promise,{state:'site-changed',files:[]});assert.equal(f.calls.length,2);assert.equal(f.responses[1]!.reads,0);assert.equal(f.responses[1]!.cancelled,1);assert.equal(f.timers.size,0);
 }
});
test('navigation or document replacement during streaming discards all bodies and releases the stream',async()=>{
 for(const replace of [false,true]){
  let f:ReturnType<typeof start>;
  f=start({fetch:async(url,_options,fixture)=>{
   const row=response(url,{read:async()=>{if(replace)vm.runInContext("document={readyState:'complete'}",f.context);else fixture.location.search='?searchLang=es';return {done:false,value:encoded('export const x=1;')};}});fixture.responses.push(row);return row.response;
  }});
  assert.deepEqual(await f.promise,{state:'site-changed',files:[]});assert.equal(f.calls.length,1);assert.equal(f.responses[0]!.released,1);assert.equal(f.responses[0]!.cancelled,1);
 }
});
test('fetch deadline aborts, discards all files, makes no retry and clears its timer',async()=>{
 let resolveLate:((value:Response)=>void)|undefined;
 const f=start({fetch:async(url,_options,fixture)=>{
  if(fixture.calls.length===1)return response(url).response;
  queueMicrotask(()=>{[...fixture.timers.values()][0]!();});
  return new Promise<Response>(resolve=>{resolveLate=resolve;});
 }});
 assert.deepEqual(await f.promise,{state:'timeout',files:[]});assert.equal(f.calls.length,2);assert.ok(f.calls[1]!.options.signal!.aborted);assert.equal(f.timers.size,0);
 const late=response(staticCacheUrls[1]);resolveLate!(late.response);await new Promise(resolve=>setImmediate(resolve));assert.equal(late.reads,0);assert.equal(late.cancelled,1);assert.equal(f.calls.length,2);
});
test('stream deadline aborts and cancels an outstanding read without waiting on its promise',async()=>{
 const f=start({fetch:async(url,_options,fixture)=>{
  const row=response(url,{read:async()=>{queueMicrotask(()=>{[...fixture.timers.values()][0]!();});return new Promise(()=>{});}});fixture.responses.push(row);return row.response;
 }});
 assert.deepEqual(await f.promise,{state:'timeout',files:[]});assert.equal(f.calls.length,1);assert.ok(f.calls[0]!.options.signal!.aborted);assert.ok(f.responses[0]!.cancelled>=1);assert.equal(f.responses[0]!.released,1);assert.equal(f.timers.size,0);
});

test('Marriott reads its manifest first and exactly 21 app URLs using native cache-only options without miss fallback',async()=>{
 const f=start({source:'marriott',fetch:async(url,_options,fixture)=>{if(fixture.calls.length===1)throw new TypeError('Synthetic cache miss');return response(url).response;}}),result=await f.promise;
 assert.equal(result.state,'ready');assert.ok(validStaticCacheFiles(result.files,'marriott'));assert.equal(result.files[0]!.status,'unavailable');assert.ok(result.files.slice(1).every(file=>file.status==='cached'));
 assert.equal(f.calls.length,22);assert.deepEqual(f.calls.map(call=>call.url),marriottStaticCacheUrls);assert.match(f.calls[0]!.url,/_buildManifest\.js$/);
 for(const {options} of f.calls){assert.deepEqual(Object.keys(options).sort(),['cache','credentials','mode','redirect','signal']);assert.equal(options.cache,'only-if-cached');assert.equal(options.mode,'same-origin');assert.equal(options.credentials,'omit');assert.equal(options.redirect,'error');}
 assert.equal(f.timers.size,0);
});
test('Marriott aggregate overflow preserves earlier files and a full aggregate never reads later bodies',async()=>{
 const mib=1024*1024;
 const f=start({source:'marriott',fetch:async(url,_options,fixture)=>{const n=fixture.calls.length;const row=response(url,{chunks:[new Uint8Array(n<=3?mib:n===4?mib/2:n===5?mib:n===6?mib/2:1).fill(32)]});fixture.responses.push(row);return row.response;}}),result=await f.promise;
 assert.equal(result.state,'ready');assert.ok(validStaticCacheFiles(result.files,'marriott'));
 assert.deepEqual(result.files.slice(0,6).map(file=>file.status),['cached','cached','cached','cached','too-large','cached']);assert.ok(result.files.slice(6).every(file=>file.status==='too-large'&&file.body===null));
 assert.equal(result.files.reduce((total,file)=>total+file.bytes,0),4*mib);assert.equal(f.calls.length,6);assert.equal(f.responses[4]!.reads,1);assert.equal(f.responses[4]!.released,1);assert.equal(f.timers.size,0);
});
test('Marriott whole-page deadline bounds each file by remaining time and discards earlier bodies',async()=>{
 let now=1000;
 const f=start({source:'marriott',now:()=>now,fetch:async(url,_options,fixture)=>{now+=7000;return response(url).response;}});
 assert.deepEqual(await f.promise,{state:'timeout',files:[]});assert.equal(f.calls.length,5);assert.deepEqual(f.timerDelays,[8000,8000,8000,8000,2000]);assert.ok(f.calls[4]!.options.signal!.aborted);assert.equal(f.timers.size,0);
});
test('Marriott deadline aborts an outstanding stream even when fetch ignores abort',async()=>{
 const f=start({source:'marriott',fetch:async(url,_options,fixture)=>{const row=response(url,{read:async()=>{queueMicrotask(()=>[...fixture.timers.values()][0]!());return new Promise(()=>{});}});fixture.responses.push(row);return row.response;}});
 assert.deepEqual(await f.promise,{state:'timeout',files:[]});assert.equal(f.calls.length,1);assert.ok(f.calls[0]!.options.signal!.aborted);assert.ok(f.responses[0]!.cancelled>=1);assert.equal(f.responses[0]!.released,1);assert.equal(f.timers.size,0);
});
test('Marriott refuses wrong final response URLs and document changes without keeping bodies',async()=>{
 const wrong=start({source:'marriott',fetch:async()=>response('https://www.marriott.com/other.js').response});assert.ok((await wrong.promise).files.every(file=>file.status==='rejected'));
 const changed=start({source:'marriott',fetch:async(url,_options,fixture)=>{if(fixture.calls.length===2)fixture.location.hash='#changed';return response(url).response;}});assert.deepEqual(await changed.promise,{state:'site-changed',files:[]});assert.equal(changed.calls.length,2);
});

const largeLimits={fileLimit:8*1024*1024,totalLimit:8*1024*1024,fileTimeoutMs:20000};
const roomScript='https://www.hyatt.com/shop/abs_assets/main.a1a2f590.js';
test('closed large-file mode accepts eight MiB and rejects an extra streamed byte without network fallback',async()=>{
 for(const excess of [false,true]){
  const data=new Uint8Array(8*1024*1024).fill(32),chunks=excess?[data,new Uint8Array([32])]:[data];
  const f=start({urls:[roomScript],limits:largeLimits,fetch:async url=>response(url,{chunks}).response});const result=await f.promise;
  assert.equal(result.state,'ready');assert.equal(result.files.length,1);assert.equal(result.files[0]!.status,excess?'too-large':'cached');
  assert.equal(result.files[0]!.bytes,excess?0:data.byteLength);if(!excess)assert.equal(Buffer.from(result.files[0]!.body!,'base64').length,data.byteLength);
  assert.equal(f.calls.length,1);assert.equal(f.calls[0]!.options.cache,'only-if-cached');assert.equal(f.calls[0]!.options.credentials,'omit');assert.equal(f.calls[0]!.options.mode,'same-origin');assert.equal(f.calls[0]!.options.redirect,'error');
 }
});
test('large-file policy rejects unknown shapes, limits and multiple URLs before fetch',async()=>{
 for(const limits of [null,[],{}, {...largeLimits,extra:true},{...largeLimits,fileLimit:1024*1024},{...largeLimits,totalLimit:16*1024*1024},{...largeLimits,fileTimeoutMs:8000},{...largeLimits,fileTimeoutMs:'20000'}, {fileLimit:largeLimits.fileLimit,totalLimit:largeLimits.totalLimit}]){
  const f=start({urls:[roomScript],limits});assert.deepEqual(await f.promise,{state:'site-changed',files:[]});assert.equal(f.calls.length,0);assert.equal(f.timers.size,0);
 }
 const f=start({urls:[roomScript,roomScript],limits:largeLimits});assert.deepEqual(await f.promise,{state:'site-changed',files:[]});assert.equal(f.calls.length,0);
});
test('absolute file ceilings reject late fetch before body reads even before the timer callback runs',async()=>{
 for(const large of [false,true]){
  let now=1000;const f=start({urls:[roomScript],limits:large?largeLimits:undefined,now:()=>now,fetch:async(url,_options,fixture)=>{const row=response(url);fixture.responses.push(row);now+=large?20000:8000;return row.response;}});
  assert.deepEqual(await f.promise,{state:'timeout',files:[]});assert.equal(f.calls.length,1);assert.equal(f.responses[0]!.reads,0);assert.equal(f.responses[0]!.cancelled,1);
 }
});
test('base64 conversion must finish inside the per-file deadline in both modes',async()=>{
 for(const large of [false,true]){
  let now=1000;const f=start({urls:[roomScript],limits:large?largeLimits:undefined,now:()=>now,setup:context=>{context.btoa=(value:string)=>{now+=large?20000:8000;return btoa(value);};}});
  assert.deepEqual(await f.promise,{state:'timeout',files:[]});assert.equal(f.calls.length,1);assert.equal(f.timers.size,0);assert.ok(f.responses.every(row=>row.cancelled===1&&row.released===1));
 }
});
