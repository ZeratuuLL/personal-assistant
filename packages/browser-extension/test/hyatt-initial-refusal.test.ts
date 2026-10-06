import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';
import {buildSync} from 'esbuild';
import {JSDOM} from 'jsdom';
import {validFlightPropsPage,validFlightPublicPage,flightPublicRefusal,type FlightPropsPageResult} from '../src/hotel/hyatt-initial-data-protocol.js';
import {initialHref as href,initialModel} from './hyatt-initial-price-fixture.js';
const built=buildSync({entryPoints:[fileURLToPath(new URL('../src/hotel/hyatt-initial-data-page.ts',import.meta.url))],bundle:true,write:false,platform:'browser',format:'iife',globalName:'reader',logLevel:'silent'}),context=vm.createContext({});vm.runInContext(built.outputFiles[0]!.text,context);const serialized=vm.runInContext('reader.flightPropsPage.toString()',context) as string;
assert.doesNotMatch(serialized,/__name|reader\./);
function fixture(html='',status:unknown=200){
 const dom=new JSDOM(html,{url:href,runScripts:'outside-only'}),w=dom.window,d=w.document;Object.assign(w,{TextEncoder,TextDecoder});Object.defineProperty(d,'readyState',{value:'complete'});
 Object.defineProperty(w.Element.prototype,'getClientRects',{value(){return [{}];}});
 let entries:unknown[]=[{entryType:'navigation',name:href,responseStatus:status}];Object.defineProperty(w.performance,'getEntriesByType',{value:(kind:string)=>{assert.equal(kind,'navigation');return entries;},configurable:true});
 for(const key of ['fetch','XMLHttpRequest','localStorage','sessionStorage'])Object.defineProperty(w,key,{get(){throw Error('No private/network operation');}});
 for(const key of ['body','cookie','forms'])Object.defineProperty(d,key,{get(){throw Error('No broad/private DOM');},configurable:true});
 Object.defineProperty(w.HTMLInputElement.prototype,'value',{get(){throw Error('No form values');}});
 const fn=vm.runInContext('('+serialized+')',dom.getInternalVMContext());
 return {w,d,setEntries:(v:unknown[])=>{entries=v;},run:():FlightPropsPageResult=>{const result=JSON.parse(JSON.stringify(fn(href)));assert.ok(validFlightPropsPage(result));return result;},close:()=>{for(const key of ['body','cookie','forms'])Reflect.deleteProperty(d,key);w.close();},change:()=>dom.reconfigure({url:href+'&changed=1'})};
}
test('serialized missing-data read classifies exact public headings and matching 403/429 without exporting text',()=>{
 const cases:[string,number,string|null][]=[['',403,'access-denied'],['',429,'rate-limited'],['<h1>Access Denied</h1>',200,'access-denied'],['<h2>Request blocked!</h2>',200,'access-denied'],['<h1>Forbidden</h1>',200,'access-denied'],['<h1>Verify you are human</h1>',200,'challenge'],['<h2>Security check</h2>',200,'challenge'],['<div role="alert">Checking your browser</div>',200,'challenge'],['<h1>Too many requests</h1>',200,'rate-limited'],['<h1>Rate limit</h1>',200,'rate-limited'],['<h1>Access Denied</h1>',403,'access-denied'],['',200,null],['',503,null]];
 for(const [html,status,expected] of cases){const f=fixture(html,status);try{const r=f.run();assert.equal(r.status,'not-found');assert.equal(r.props,null);assert.equal(r.counters.candidates,0);assert.equal(flightPublicRefusal(r.publicPage),expected);assert.equal(r.publicPage?.navigationStatus,status);assert.doesNotMatch(JSON.stringify(r),/https:|Verify you|Too many requests|Access Denied/);}finally{f.close();}}
});
test('hidden, private, form, attribute-only and misleading headings never establish refusal',()=>{
 const bodies=['<h1 hidden>Access Denied</h1>','<div aria-hidden="true"><h1>Access Denied</h1></div>','<div style="display:none"><h1>Access Denied</h1></div>','<div style="opacity:0"><h1>Access Denied</h1></div>','<section class="account"><h1>Access Denied</h1></section>','<section id="member-details"><h1>Access Denied</h1></section>','<form><h1>Access Denied</h1><input type="password" value="PRIVATE"></form>','<div role="form"><h1>Access Denied</h1></div>','<h1><input value="PRIVATE">Access Denied</h1>','<nav><h1>Access Denied</h1></nav>','<h1 aria-label="Access Denied">Welcome</h1>','<h1>Access Denied advice</h1>','<h1>Security check completed</h1>','<h1>Verify your identity</h1>','<h1>Access Denied PRIVATE@example.com</h1>'];
 for(const html of bodies){const f=fixture(html);try{const r=f.run();assert.equal(r.publicPage?.headings,'none');assert.equal(flightPublicRefusal(r.publicPage),null);assert.doesNotMatch(JSON.stringify(r),/PRIVATE|example.com|Welcome/);}finally{f.close();}}
});
test('conflicting headings or navigation and heading categories remain unknown',()=>{
 for(const [html,status] of [['<h1>Access denied</h1><h2>Verify you are human</h2>',200],['<h1>Access denied</h1>',429],['<h1>Verify you are human</h1>',403]] as const){const f=fixture(html,status);try{assert.equal(flightPublicRefusal(f.run().publicPage),null);}finally{f.close();}}
});
test('navigation metadata must match the original full href and be an integer response status',()=>{
 const f=fixture();try{for(const entries of [[],[{entryType:'navigation',name:href+'&other=1',responseStatus:403}],[{entryType:'resource',name:href,responseStatus:403}],[{entryType:'navigation',name:href,responseStatus:'403'}],[{entryType:'navigation',name:href,responseStatus:0}],[{entryType:'navigation',name:href,responseStatus:600}],[{entryType:'navigation',name:href,responseStatus:403},{entryType:'navigation',name:href,responseStatus:403}]]){f.setEntries(entries);const r=f.run();assert.equal(r.publicPage?.navigationStatus,null);assert.equal(flightPublicRefusal(r.publicPage),null);}}finally{f.close();}
});
test('fixed heading, ancestor, node, text and attribute bounds suppress even a navigation refusal',()=>{
 const bodies=['<h1>Access denied</h1>'.repeat(33),'<div>'.repeat(65)+'<h1>Access denied</h1>'+'</div>'.repeat(65),'<h1>'+('<span>x</span>'.repeat(65))+'</h1>','<h1>'+'x'.repeat(513)+'</h1>','<h1>'+'x'.repeat(241)+'</h1>','<div class="'+'x'.repeat(513)+'"><h1>Access denied</h1></div>'];
 for(const html of bodies){const f=fixture(html,403);try{const r=f.run();assert.equal(r.publicPage?.headings,'bounded-out');assert.equal(flightPublicRefusal(r.publicPage),null);}finally{f.close();}}
});
test('same invocation rechecks context and unavailable heading APIs do not imply refusal',()=>{
 const f=fixture('<h1>Access denied</h1>',403);try{const original=f.d.querySelectorAll.bind(f.d);f.d.querySelectorAll=((selector:string)=>{const rows=original(selector);f.change();return rows;}) as typeof f.d.querySelectorAll;const r=f.run();assert.equal(r.state,'context-changed');assert.equal(Object.hasOwn(r,'publicPage'),false);assert.equal(r.props,null);}finally{f.close();}
 const g=fixture('',403);try{g.d.querySelectorAll=()=>{throw Error('PRIVATE');};const r=g.run();assert.equal(r.publicPage?.headings,'unavailable');assert.equal(flightPublicRefusal(r.publicPage),null);assert.doesNotMatch(JSON.stringify(r),/PRIVATE/);}finally{g.close();}
});
test('captured-success shape and parsing stay unchanged without touching refusal metadata or headings',()=>{
 const f=fixture();try{const script=f.d.createElement('script');script.textContent='self.__next_f.push('+JSON.stringify([1,'0:'+JSON.stringify(initialModel())+'\n'])+');';f.d.head.append(script);f.d.querySelectorAll=()=>{throw Error('Success must not scan headings');};Object.defineProperty(f.w.performance,'getEntriesByType',{value:()=>{throw Error('Success must not read metadata');}});const r=f.run();assert.equal(r.status,'captured');assert.equal(Object.hasOwn(r,'publicPage'),false);assert.deepEqual(Object.keys(r).sort(),['counters','props','state','status']);}finally{f.close();}
});
test('public page wire evidence rejects coercions, raw fields and use outside a not-found capture',()=>{
 for(const headings of [['access-denied'],null,{},17,'PRIVATE'])assert.equal(validFlightPublicPage({navigationStatus:403,headings}),false);
 for(const navigationStatus of ['403',NaN,Infinity,403.5,99,600])assert.equal(validFlightPublicPage({navigationStatus,headings:'none'}),false);
 assert.equal(validFlightPublicPage({navigationStatus:403,headings:'none',raw:'PRIVATE'}),false);
 const f=fixture();try{const r=f.run();for(const status of ['captured','parse-incomplete','context-changed'])assert.equal(validFlightPropsPage({...r,status}),false);assert.equal(validFlightPropsPage({...r,publicPage:undefined}),false);}finally{f.close();}
});
