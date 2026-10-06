import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {build} from 'esbuild';
import {classifyIhgListSurface,ihgListSurfaceParameterKeys,validIhgListSurfaceResult,type IhgListSurfaceResult} from './ihg-list-surface-protocol.js';
import {ihgDirectParameterKeys,ihgDirectResultsUrl} from '../../packages/browser-extension/src/hotel/ihg-direct-results-query.js';
import {inspectIhgDirectUrl} from './ihg-direct-results-protocol.js';

const endpoint=()=>({count:0,firstStartedMs:null,initiators:{fetch:0,xhr:0,other:0}});
const sample=()=>({elapsedMs:30000,sinceNavigationMs:31000,readyState:'complete' as const,documentVisibility:'hidden' as const,documentFocus:false,rootEpoch:0,hrefEpoch:0,elements:10,scanIncomplete:false,jsonScripts:0,links:{property:0,propertyCodes:0,detail:0,total:0},indicators:{progress:0,live:0,alerts:0,passwordInputs:0,challengeFrames:0,forms:0,main:'one' as const},resources:{entries:0,bufferLikelyFull:false,offers:endpoint(),hotelInfo:endpoint()},mutationsSince:{records:0,added:0,removed:0}});
const result=(patch:Partial<IhgListSurfaceResult>={}):IhgListSurfaceResult=>({kind:'ihg-list-surface-v2',status:'observed',reason:'none',samples:[sample(),sample(),sample(),sample()],transitions:{hrefRewrites:0,rootReplacements:0,rootSwapRecords:0,firstMs:null,lastMs:null},mutations:{records:0,added:0,removed:0,lastAtMs:null},incomplete:false,...patch});
test('closed validator and classifier distinguish list, network, activity and quiet states',()=>{
 let v=result();assert.ok(validIhgListSurfaceResult(v));assert.equal(classifyIhgListSurface(v),'quiet');
 v=result();v.samples[3]!.links.property=2;v.samples[3]!.links.propertyCodes=1;assert.equal(classifyIhgListSurface(v),'rendered-list');
 v=result();v.samples[3]!.resources.offers={count:1,firstStartedMs:100,initiators:{fetch:1,xhr:0,other:0}};assert.equal(classifyIhgListSurface(v),'network-observed');
 v=result();v.samples[3]!.mutationsSince.records=1;assert.equal(classifyIhgListSurface(v),'active');
 v=result();v.incomplete=true;v.samples[3]!.scanIncomplete=true;assert.ok(validIhgListSurfaceResult(v));assert.equal(classifyIhgListSurface(v),'inconclusive');
 assert.equal(validIhgListSurfaceResult({...result(),secret:'PRIVATE'}),false);assert.equal(validIhgListSurfaceResult({...result(),samples:[sample()]}),false);
});
const query={destination:'Miami, FL & Beach',checkIn:'2026-12-31',checkOut:'2027-01-02',adults:2,rooms:1 as const,children:0 as const,currency:'USD' as const};
const href=ihgDirectResultsUrl(query)!;
const built=await build({entryPoints:[new URL('./ihg-list-surface-page.ts',import.meta.url).pathname],bundle:true,write:false,format:'iife',globalName:'Surface',target:'chrome120'});
async function runPage(html:string,entries:Record<string,unknown>[]=[],timerHook?:(w:JSDOM['window'],call:number,ms:number)=>number){
 const dom=new JSDOM(html,{url:href,runScripts:'outside-only',pretendToBeVisual:true}),w=dom.window;let now=1000,calls=0;
 Object.defineProperty(w.performance,'now',{value:()=>now});Object.defineProperty(w,'setTimeout',{value:(fn:()=>void,ms:number)=>{calls++;now+=timerHook?.(w,calls,ms)??ms;fn();return 1;}});Object.defineProperty(w.Element.prototype,'getClientRects',{value:()=>[{}]});Object.defineProperty(w.performance,'getEntriesByType',{value:()=>entries});
 const source=w.eval(built.outputFiles[0]!.text+'\nSurface.ihgListSurfacePage.toString()');const value=JSON.parse(JSON.stringify(await w.eval('('+source+')')(href)));w.close();return value;
}
test('serialized observer counts fixed paths, deduplicates codes, classifies initiators and leaks no content',async()=>{
 const value=await runPage('<main><a href="https://www.ihg.com/hotels/us/en/find-hotels/select-roomrate?qSlH=MIABC">SECRET HOTEL</a><a href="https://www.ihg.com/hotels/us/en/find-hotels/select-roomrate?qSlH=MIABC">DUPLICATE</a><a href="https://www.ihg.com/hotels/us/en/miami/hoteldetail">OTHER SECRET</a><script type="application/json">PRIVATE</script></main>',[{name:'https://api.ihg.com/availability/v3/hotels/offers?secret=PRIVATE',startTime:120,initiatorType:'fetch'},{name:'https://api.ihg.com/graphql/v1/hotels',startTime:150,initiatorType:'xmlhttprequest'},{name:'https://api.ihg.com/graphql/v1/hotels?two=1',startTime:160,initiatorType:'script'},{name:'https://private.example/SECRET',startTime:1,initiatorType:'fetch'}]);
 assert.ok(validIhgListSurfaceResult(value),JSON.stringify(value));const last=value.samples[3];assert.deepEqual(last.links,{property:2,propertyCodes:1,detail:1,total:3});assert.equal(last.resources.offers.initiators.fetch,1);assert.deepEqual(last.resources.hotelInfo.initiators,{fetch:0,xhr:1,other:1});assert.doesNotMatch(JSON.stringify(value),/PRIVATE|SECRET|MIABC/);
});
test('visible password, href change and an overdue wake stop with mapped reasons',async()=>{
 let value=await runPage('<input type="password">');assert.equal(value.reason,'unsafe-context');assert.ok(validIhgListSurfaceResult(value));
 value=await runPage('<main></main>',[],(w,call,ms)=>{if(call===1)w.history.replaceState({},'',href+'&changed=1');return ms;});assert.equal(value.reason,'href-changed');assert.ok(validIhgListSurfaceResult(value));
 value=await runPage('<main></main>',[],(_w,call,ms)=>call===1?ms+33000:ms);assert.equal(value.reason,'deadline');assert.ok(validIhgListSurfaceResult(value));
});
test('default resource buffer boundary is inconclusive at 250 but not 249',async()=>{
 const entries=(n:number)=>Array.from({length:n},(_,i)=>({name:'https://static.ihg.com/a/'+i,startTime:i,initiatorType:'img'}));let value=await runPage('<main></main>',entries(249));assert.equal(value.samples[3].resources.bufferLikelyFull,false);assert.equal(classifyIhgListSurface(value),'quiet');value=await runPage('<main></main>',entries(250));assert.equal(value.samples[3].resources.bufferLikelyFull,true);assert.equal(classifyIhgListSurface(value),'inconclusive');
});
test('a saturated DOM remains a valid observed but inconclusive artifact',async()=>{
 const value=await runPage('<main>'+Array.from({length:16384},()=>'<i></i>').join('')+'</main>');assert.equal(value.status,'observed');assert.equal(value.incomplete,true);assert.equal(value.samples[0].scanIncomplete,true);assert.ok(validIhgListSurfaceResult(value),JSON.stringify(value));assert.equal(classifyIhgListSurface(value),'inconclusive');
});
test('reader key inventory matches direct protocol and canonical href rewrites remain bounded',async()=>{
 assert.deepEqual(ihgListSurfaceParameterKeys,ihgDirectParameterKeys);const u=new URL(href),pairs=u.search.slice(1).split('&'),rewritten=u.origin+u.pathname+'?'+[...pairs.slice(1),pairs[0]].join('&')+'#PRIVATE';assert.equal(inspectIhgDirectUrl(rewritten,query).reason,'url-canonicalized');
 const value=await runPage('<main></main>',[],(w,call,ms)=>{if(call===1)w.history.replaceState({},'',rewritten);return ms;});assert.equal(value.status,'observed');assert.equal(value.transitions.hrefRewrites,1);assert.equal(value.samples[3].hrefEpoch,1);assert.ok(validIhgListSurfaceResult(value));
 for(const terminal of [href+'&extra=1',href.replace('qAdlt=2','qAdlt=3'),href+'&qAdlt=2']){assert.notEqual(inspectIhgDirectUrl(terminal,query).reason,'none');const stopped=await runPage('<main></main>',[],(w,call,ms)=>{if(call===1)w.history.replaceState({},'',terminal);return ms;});assert.equal(stopped.reason,'href-changed');}
});
test('same-Document root replacement is observed and adopted without leaking the replacement',async()=>{
 const value=await runPage('<main></main>',[],(w,call,ms)=>{if(call===1){const html=w.document.createElement('html');html.innerHTML='<head></head><body><main><a href="https://www.ihg.com/hotels/us/en/find-hotels/select-roomrate?qSlH=MIABC&private=SECRET">SECRET</a></main></body>';w.document.replaceChild(html,w.document.documentElement);}return ms;});
 assert.equal(value.status,'observed');assert.equal(value.transitions.rootReplacements,1);assert.ok(value.transitions.rootSwapRecords>=1);assert.equal(value.samples[3].rootEpoch,1);assert.equal(value.samples[3].links.property,1);assert.equal(classifyIhgListSurface(value),'rendered-list');assert.doesNotMatch(JSON.stringify(value),/SECRET|MIABC/);assert.ok(validIhgListSurfaceResult(value));
 const unsafe=await runPage('<main></main>',[],(w,call,ms)=>{if(call===1){const html=w.document.createElement('html');html.innerHTML='<body><input type="password"></body>';w.document.replaceChild(html,w.document.documentElement);}return ms;});assert.equal(unsafe.reason,'unsafe-context');
});
test('missing roots and repeated root or href transitions stop at finite limits',async()=>{
 let value=await runPage('<main></main>',[],(w,call,ms)=>{if(call===1)w.document.documentElement.remove();return ms;});assert.equal(value.reason,'root-missing');assert.ok(validIhgListSurfaceResult(value));
 value=await runPage('<main></main>',[],(w,call,ms)=>{if(call<=5){const html=w.document.createElement('html');html.innerHTML='<body><main></main></body>';w.document.replaceChild(html,w.document.documentElement);}return ms;});assert.equal(value.reason,'root-limit');assert.equal(value.transitions.rootReplacements,4);assert.ok(validIhgListSurfaceResult(value));
 value=await runPage('<main></main>',[],(w,call,ms)=>{if(call<=5)w.history.replaceState({},'',href+'#'+call);return ms;});assert.equal(value.reason,'href-limit');assert.equal(value.transitions.hrefRewrites,4);assert.ok(validIhgListSurfaceResult(value));
});
