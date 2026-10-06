import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {transform} from 'esbuild';
import type {IhgCaptureSnapshot,IhgResourceSummary} from '../src/hotel/ihg-capture-observer.js';

const compiled=await transform(fs.readFileSync(new URL('../src/hotel/ihg-capture-observer.ts',import.meta.url),'utf8'),{loader:'ts',format:'cjs',target:'chrome120'});
const href='https://www.ihg.com/hotels/us/en/reservation';
const offers='https://api.ihg.com/availability/v3/hotels/offers';
const info='https://api.ihg.com/graphql/v1/hotels';
const nonce='0123456789abcdef0123456789abcdef';
const privateValue='PRIVATE_SENTINEL';
const body=JSON.stringify({startDate:'2026-11-23',endDate:'2026-11-26',hotels:[{hotelMnemonic:'MIAMM',productDefinitions:[{privateValue},{}],guest:{privateValue}}],account:privateValue});
const flush=async()=>{for(let i=0;i<12;i++)await new Promise(resolve=>setImmediate(resolve));};
type Options={body?:string;status?:number;type?:string;responseURL?:string;redirected?:boolean;holdBody?:boolean;reject?:boolean;throwFetch?:boolean;resources?:Record<string,unknown>[];resourceError?:boolean};
function environment(options:Options={}){
 const target=new EventTarget(),events:{nonce:string;snapshot:IhgCaptureSnapshot}[]=[],timers=new Map<number,{at:number;callback:()=>void}>();
 let clock=100,nextTimer=0,fetches=0,cancelled=0,xhrSends=0,xhrOpens=0,pagehide=0,lastPromise:Promise<Response>|undefined,lastResponse:Response|undefined;
 class Custom extends Event {detail:unknown;constructor(name:string,options:{detail:unknown}){super(name);this.detail=options.detail;}}
 class Xhr extends EventTarget {
  status=200;responseURL=offers;responseType:XMLHttpRequestResponseType='';responseText=body;response:unknown;headers='application/json';loadends=new Set<EventListenerOrEventListenerObject>();sent:unknown[]=[];
  open(..._args:unknown[]){xhrOpens++;}
  send(...args:unknown[]){xhrSends++;this.sent=args;}
  getResponseHeader(_key:string){return this.headers;}
  override addEventListener(type:string,listener:EventListenerOrEventListenerObject|null,options?:AddEventListenerOptions|boolean){if(type==='loadend'&&listener)this.loadends.add(listener);super.addEventListener(type,listener,options);}
  override removeEventListener(type:string,listener:EventListenerOrEventListenerObject|null,options?:EventListenerOptions|boolean){if(type==='loadend'&&listener)this.loadends.delete(listener);super.removeEventListener(type,listener,options);}
  complete(){this.dispatchEvent(new Event('loadend'));}
 }
 const originalFetch=function(..._args:unknown[]){
  fetches++;if(options.throwFetch)throw Error(privateValue);
  if(options.reject){lastPromise=Promise.reject(Error(privateValue));return lastPromise;}
  const text=options.body??body;
  const stream=options.holdBody?new ReadableStream<Uint8Array>({pull(){},cancel(){cancelled++;}}):text;
  const response=new Response(stream,{status:options.status??200,headers:{'content-type':options.type??'application/json'}});
  Object.defineProperty(response,'url',{value:options.responseURL??offers});Object.defineProperty(response,'redirected',{value:options.redirected??false});
  lastResponse=response;lastPromise=Promise.resolve(response);return lastPromise;
 };
 const window={fetch:originalFetch as typeof fetch,top:null as unknown,
  addEventListener:(type:string,listener:EventListener,options?:AddEventListenerOptions)=>{if(type==='pagehide')pagehide++;target.addEventListener(type,listener,options);},
  removeEventListener:(type:string,listener:EventListener)=>{if(type==='pagehide')pagehide--;target.removeEventListener(type,listener);},dispatchEvent:target.dispatchEvent.bind(target)};
 window.top=window;
 target.addEventListener('hotel-ihg-capture-observation-v1',event=>{const text=(event as Custom).detail;assert.equal(typeof text,'string');assert.ok((text as string).length<=32768);events.push(JSON.parse(text as string));});
 const location={href,origin:'https://www.ihg.com'};
 const performance={now:()=>clock,getEntriesByType:(name:string)=>{assert.equal(name,'resource');if(options.resourceError)throw Error(privateValue);return options.resources??[];}};
 const context=vm.createContext({window,location,XMLHttpRequest:Xhr,performance,CustomEvent:Custom,URL,Request,Response,ReadableStream,TextDecoder,TextEncoder,queueMicrotask,exports:{},module:{exports:{}},
  setTimeout:(callback:()=>void,ms:number)=>{const id=++nextTimer;timers.set(id,{at:clock+ms,callback});return id;},clearTimeout:(id:number)=>timers.delete(id)});
 vm.runInContext(compiled.code,context);
 const call=(name:string,args:unknown[])=>{context.args=args;return vm.runInContext(`module.exports.${name}(...args)`,context);};
 const invoke=(action:'begin'|'read'|'stop',key=nonce,pinned=location.href):IhgCaptureSnapshot|null=>JSON.parse(JSON.stringify(call('ihgCaptureObserver',[action,key,pinned])));
 const resources=():IhgResourceSummary|null=>JSON.parse(JSON.stringify(call('ihgCaptureResources',[location.href])));
 const valid=(value:unknown)=>call('validIhgCaptureSnapshot',[value]) as boolean;
 const validResources=(value:unknown)=>call('validIhgResourceSummary',[value]) as boolean;
 const advance=(ms:number)=>{clock+=ms;for(const [id,timer] of [...timers])if(timer.at<=clock){timers.delete(id);timer.callback();}};
 const originalOpen=Xhr.prototype.open,originalSend=Xhr.prototype.send;
 return {invoke,resources,valid,validResources,window,location,Xhr,events,advance,fetches:()=>fetches,cancelled:()=>cancelled,xhrSends:()=>xhrSends,xhrOpens:()=>xhrOpens,pagehide:()=>pagehide,timers:()=>timers.size,lastPromise:()=>lastPromise,lastResponse:()=>lastResponse,
  originals:{fetch:originalFetch,open:originalOpen,send:originalSend},hide:()=>target.dispatchEvent(new Event('pagehide')),cleanup:()=>{invoke('stop');timers.clear();}};
}

test('serialized observer preserves the exact fetch promise and native body, observes safe fields only',async()=>{
 const e=environment();try{
  assert.equal(e.invoke('begin')?.state,'watching');assert.equal(e.fetches(),0);
  const request=new Request(offers+'?account='+privateValue+'#'+privateValue,{method:'POST',body:privateValue});
  Object.defineProperty(request,'clone',{value:()=>{throw Error('Request must never be cloned');}});
  const promise=e.window.fetch(request);assert.equal(promise,e.lastPromise());
  const response=await promise;assert.equal(response,e.lastResponse());assert.equal(await response.text(),body);assert.equal(request.bodyUsed,false);
  await flush();const result=e.invoke('read')!;assert.ok(e.valid(result));
  assert.equal(e.fetches(),1);assert.equal(e.cancelled(),0);assert.equal(result.observations.length,1);
  assert.deepEqual(result.observations[0],{id:1,transport:'fetch',endpoint:'offers',origin:'https://api.ihg.com',method:'POST',state:'projected',status:200,startedMs:100,durationMs:0,startDate:'2026-11-23',endDate:'2026-11-26',hotelCount:1,hotelCodes:['MIAMM'],productCount:2});
  assert.doesNotMatch(JSON.stringify([result,e.events]),/PRIVATE_SENTINEL|account|productDefinitions|responseText|headers|\?/);
  const changed=result;changed.observations[0]!.hotelCodes.push('FAKE1');assert.deepEqual(e.invoke('read')!.observations[0]!.hotelCodes,['MIAMM']);
 }finally{e.cleanup();}
});

test('unrelated paths and foreign origins remain unobserved and issue only the site calls',async()=>{
 const e=environment();try{
  e.invoke('begin');const urls=['https://api.ihg.com/account',offers+'/other','https://api.ihg.com.evil.test/availability/v3/hotels/offers','http://api.ihg.com/availability/v3/hotels/offers','https://user:pass@api.ihg.com/availability/v3/hotels/offers','https://api.ihg.com:8443/availability/v3/hotels/offers'];
  for(const url of urls)await e.window.fetch(url);
  const xhr=new e.Xhr();xhr.open('POST','https://api.ihg.com/account');xhr.send(privateValue);xhr.complete();await flush();
  assert.equal(e.fetches(),urls.length);assert.equal(e.xhrSends(),1);assert.equal(e.invoke('read')!.observations.length,0);assert.equal(xhr.loadends.size,0);
 }finally{e.cleanup();}
});

test('XHR text projection preserves calls; reuse cannot leak unrelated requests',async()=>{
 const e=environment();try{
  e.invoke('begin');const xhr=new e.Xhr();xhr.open('POST',offers+'?'+privateValue);xhr.send(privateValue);assert.deepEqual(xhr.sent,[privateValue]);xhr.complete();
  await flush();assert.equal(e.invoke('read')!.observations[0]!.state,'projected');assert.equal(e.invoke('read')!.observations[0]!.transport,'xhr');assert.equal(xhr.loadends.size,0);
  xhr.open('POST','https://api.ihg.com/account');xhr.send(privateValue);xhr.complete();assert.equal(e.invoke('read')!.observations.length,1);assert.equal(e.xhrSends(),2);assert.equal(e.xhrOpens(),2);
  const json=new e.Xhr();json.responseType='json';json.response={privateValue};json.open('POST',offers);json.send();json.complete();assert.equal(e.invoke('read')!.observations[1]!.state,'unreadable');assert.doesNotMatch(JSON.stringify(e.events),/PRIVATE_SENTINEL/);
 }finally{e.cleanup();}
});

test('nonblocking body caps and deadlines are honest without cancelling the original',async()=>{
 for(const [options,state] of [
  [{body:'x'.repeat(2097153)},'oversize'],[{body:'{broken'},'unreadable'],[{body:'{}'},'unrecognized'],[{type:'text/html'},'unreadable'],[{status:403},'http-error'],[{redirected:true},'unreadable'],[{responseURL:'https://evil.test/availability/v3/hotels/offers'},'unreadable'],
 ] as const){
  const e=environment(options);try{e.invoke('begin');const response=await e.window.fetch(offers);assert.equal(await response.text(),options.body??body);await flush();assert.equal(e.invoke('read')!.observations[0]!.state,state);assert.ok(e.valid(e.invoke('read')));assert.equal(e.fetches(),1);}finally{e.cleanup();}
 }
 const e=environment({holdBody:true});try{
  e.invoke('begin');const promise=e.window.fetch(offers);assert.equal(promise,e.lastPromise());const response=await promise;
  await flush();assert.equal(e.invoke('read')!.observations[0]!.state,'pending');assert.equal(response.bodyUsed,false);
  e.advance(3000);await flush();assert.equal(e.invoke('read')!.observations[0]!.state,'timed-out');assert.equal(e.cancelled(),0);assert.equal(response.bodyUsed,false);
 }finally{e.cleanup();}
});

test('XHR UTF-8 byte cap rejects multibyte oversize and malformed response while leaving site data intact',async()=>{
 const e=environment();try{
  e.invoke('begin');const xhr=new e.Xhr();xhr.responseText='é'.repeat(1048577);xhr.open('POST',offers);xhr.send();xhr.complete();assert.equal(e.invoke('read')!.observations[0]!.state,'oversize');assert.equal(xhr.responseText.length,1048577);
  const bad=new e.Xhr();bad.responseText='{bad';bad.open('POST',offers);bad.send();bad.complete();await flush();assert.equal(e.invoke('read')!.observations[1]!.state,'unreadable');
 }finally{e.cleanup();}
});

test('hotel-info fields and bounded public hotel code samples contain no arbitrary response fields',async()=>{
 const details=JSON.stringify({data:{getHotels:{hotelInfo:Array.from({length:20},(_,i)=>({hotelCode:'AB'+String(i).padStart(3,'0'),profile:{privateValue}})),privateValue}},privateValue});
 const e=environment({body:details,responseURL:info});try{
  e.invoke('begin');await e.window.fetch(info,{method:'GET'});await flush();const item=e.invoke('read')!.observations[0]!;
  assert.equal(item.endpoint,'hotel-info');assert.equal(item.hotelCount,20);assert.equal(item.hotelCodes.length,12);assert.equal(item.productCount,null);assert.equal(item.startDate,null);assert.equal(item.method,'GET');assert.equal(item.state,'projected');assert.doesNotMatch(JSON.stringify(e.events),/PRIVATE_SENTINEL|profile|getHotels/);
 }finally{e.cleanup();}
});

test('stop/pagehide flush retained projections and pending states, remove listeners, restore wrappers',async()=>{
 const e=environment();try{
  e.invoke('begin');await e.window.fetch(offers);await flush();const pending=new e.Xhr();pending.open('POST',offers);pending.send();assert.equal(pending.loadends.size,1);
  assert.equal(e.pagehide(),1);e.location.href='https://www.ihg.com/hotels/us/en/find-hotels/hotel-search?qDest='+privateValue;
  assert.equal(e.invoke('read',nonce,href),null,'Stale invocation pin is refused');
  const stopped=e.invoke('stop')!;assert.equal(stopped.state,'stopped');assert.equal(stopped.observations[0]!.state,'projected');assert.equal(stopped.observations[1]!.state,'stopped');assert.equal(pending.loadends.size,0);
  assert.equal(e.window.fetch,e.originals.fetch);assert.equal(e.Xhr.prototype.open,e.originals.open);assert.equal(e.Xhr.prototype.send,e.originals.send);assert.equal(e.pagehide(),0);assert.equal(e.timers(),0);assert.deepEqual(e.invoke('stop'),stopped);assert.deepEqual(e.events.at(-1)!.snapshot,stopped);
  assert.equal(e.invoke('begin','f'.repeat(32))!.state,'watching');e.hide();assert.equal(e.invoke('read','f'.repeat(32))!.state,'stopped');assert.equal(e.window.fetch,e.originals.fetch);assert.equal(e.events.at(-1)!.snapshot.state,'stopped');
 }finally{e.cleanup();}
});

test('repeated begin is idempotent, refuses different active nonce, and lifetime restores without overwriting later wrappers',()=>{
 const e=environment();try{
  assert.equal(e.invoke('begin','bad'),null);assert.equal(e.invoke('begin',nonce,href+'/wrong'),null);assert.equal(e.fetches(),0);
  const first=e.invoke('begin');const wrapped=e.window.fetch;assert.deepEqual(e.invoke('begin'),first);assert.equal(e.window.fetch,wrapped);assert.equal(e.invoke('begin','f'.repeat(32)),null);assert.equal(e.invoke('stop','f'.repeat(32)),null);
  const other=async()=>new Response();e.window.fetch=other;e.advance(60000);assert.equal(e.window.fetch,other);assert.equal(e.invoke('read')!.state,'stopped');assert.equal(e.pagehide(),0);
 }finally{e.cleanup();}
});

test('at most 24 selected observations and bounded change events, even during pending requests',async()=>{
 const e=environment();try{
  e.invoke('begin');for(let i=0;i<30;i++)await e.window.fetch(offers);await flush();const value=e.invoke('read')!;assert.equal(value.observations.length,24);assert.equal(value.truncated,true);assert.equal(e.fetches(),30);assert.ok(e.events.length<=50);assert.ok(e.valid(value));assert.ok(e.events.every(event=>e.valid(event.snapshot)));
 }finally{e.cleanup();}
});

test('provider rejections preserve the original thrown/rejected error without exporting it',async()=>{
 for(const mode of ['reject','throwFetch'] as const){const e=environment({[mode]:true});try{e.invoke('begin');await assert.rejects(async()=>e.window.fetch(offers),/PRIVATE_SENTINEL/);await flush();assert.equal(e.invoke('read')!.observations[0]!.state,'unreadable');assert.doesNotMatch(JSON.stringify(e.events),/PRIVATE_SENTINEL/);}finally{e.cleanup();}}
});

test('read-only resource summary exports only selected paths, safe origin and finite timing',()=>{
 const resources=[{name:'https://api.ihg.com/account?'+privateValue,startTime:1,duration:1,initiatorType:'fetch'},
  {name:offers+'?'+privateValue+'#'+privateValue,startTime:10.9,duration:40.2,initiatorType:'fetch'},
  {name:info,startTime:20,duration:10,initiatorType:'xmlhttprequest'},
  {name:'https://api.ihg.com.evil.test/graphql/v1/hotels',startTime:1,duration:1}];
 const e=environment({resources});try{const value=e.resources()!;assert.ok(e.validResources(value));assert.equal(value.resources.length,2);assert.equal(value.resources[0]!.startedMs,10);assert.equal(value.observedAtMs,100);assert.equal(e.fetches(),0);assert.equal(e.events.length,0);assert.doesNotMatch(JSON.stringify(value),/PRIVATE_SENTINEL|account|\?/);assert.ok(value.resources.every(entry=>entry.startedMs<value.observedAtMs));}finally{e.cleanup();}
 const huge=environment({resources:Array(25).fill(resources[1]!)});try{assert.equal(huge.resources()!.resources.length,24);assert.equal(huge.resources()!.truncated,true);}finally{huge.cleanup();}
 const failed=environment({resourceError:true});try{assert.deepEqual(failed.resources(),{state:'unavailable',observedAtMs:100,truncated:false,resources:[]});}finally{failed.cleanup();}
});

test('receiver schemas reject extra fields, invalid enums/dates/origins and malformed counts',async()=>{
 const e=environment();try{
  e.invoke('begin');await e.window.fetch(offers);await flush();const valid=e.invoke('read')!;
  for(const changed of [null,{...valid,raw:privateValue},{...valid,state:['watching']},{...valid,installedMs:Infinity},{...valid,observations:Array(25).fill(valid.observations[0])}])assert.equal(e.valid(changed),false);
  for(const delta of [{raw:privateValue},{origin:'https://api.ihg.com.evil.test'},{state:privateValue},{state:['pending']},{transport:['fetch']},{startDate:'2026-02-30'},{hotelCount:5001},{hotelCodes:[privateValue]},{hotelCodes:['MIAMM','MIAMM']},{productCount:100001},{id:0}]){
   const changed=structuredClone(valid);Object.assign(changed.observations[0]!,delta);assert.equal(e.valid(changed),false,JSON.stringify(delta));
  }
  const resources=e.resources()!;assert.equal(e.validResources({...resources,privateValue}),false);assert.equal(e.validResources({...resources,resources:[{endpoint:'offers',origin:'https://api.ihg.com?'+privateValue,initiator:'fetch',startedMs:0,durationMs:0}]}),false);
 }finally{e.cleanup();}
});
