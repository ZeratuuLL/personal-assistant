import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {build} from 'esbuild';
import {validIhgAutocompleteResult,type IhgAutocompleteResult} from './ihg-autocomplete-protocol.js';
import {performIhgNativeProbe,validIhgNativeProbeRequest,validIhgNativeProbeResult,parseIhgNativeProbeRun,type IhgNativeProbeRequest} from './ihg-native-probe-flow.js';
import {ihgSearchPage} from '../../packages/browser-extension/src/hotel/ihg-search-page.js';
import {ihgAccountDocument} from '../../packages/browser-extension/src/hotel/ihg-account-page.js';
import {ihgAutocompletePage} from './ihg-autocomplete-page.js';
import type {HotelBrowserApi} from '../../packages/browser-extension/src/hotel/tabs.js';
const compiled=await build({entryPoints:[new URL('./ihg-autocomplete-page.ts',import.meta.url).pathname],bundle:true,write:false,format:'iife',globalName:'Autocomplete',platform:'browser',target:'chrome120'});
const secret='SECRET_CANARY_password_token_email_query',href='https://www.ihg.com/hotels/us/en/reservation?private='+secret,operationId='a'.repeat(32);
const query={destination:'Miami',checkIn:'2026-11-23',checkOut:'2026-11-26',adults:2,rooms:1 as const,children:0 as const,currency:'USD' as const};
type Options={markup?:string;tick?:(window:any,now:number)=>void;prepare?:(window:any,state:any)=>void;deadline?:boolean};
async function page(options:Options={}):Promise<IhgAutocompleteResult>{
 const dom=new JSDOM(options.markup??'<form><div id="near"><input id="dest-input" role="combobox" aria-expanded="false" aria-controls="suggestions"></div></form><div id="suggestions" role="listbox"><div role="option">'+secret+'</div></div>',{url:href,runScripts:'outside-only'}),w=dom.window as any,d=w.document;
 let clock=0;w.Date.now=()=>clock;
 w.setTimeout=(fn:()=>void,ms:number)=>setImmediate(()=>{clock+=options.deadline?16000:ms;options.tick?.(w,clock);fn();});
 w.HTMLElement.prototype.getClientRects=function(){return [{}];};
 const input=d.querySelector('#dest-input');input.focus();
 const NativeObserver=w.MutationObserver;let disconnects=0,late:((rows:unknown[])=>void)|undefined;w.MutationObserver=class extends NativeObserver{constructor(callback:any){super(callback);late=rows=>callback(rows,this);}disconnect(){disconnects++;super.disconnect();}};
 const state={operationId,href,root:d.documentElement,filled:true,destinationInput:input};
 for(const key of ['queryKey','selected','value','labels'])Object.defineProperty(state,key,{get(){throw Error('forbidden own state '+key);}});
 Object.defineProperty(w,'__personalAssistantIhgSearchFormV1',{value:state,configurable:true});
 options.prepare?.(w,state);
 const htmlDescriptor=Object.getOwnPropertyDescriptor(w.Element.prototype,'innerHTML')!;
 for(const name of ['textContent','innerText','innerHTML','outerHTML'])Object.defineProperty(w.Element.prototype,name,{get(){throw Error('forbidden '+name);},set(){throw Error('forbidden '+name);},configurable:true});
 for(const name of ['value','labels'])Object.defineProperty(w.HTMLInputElement.prototype,name,{get(){throw Error('forbidden '+name);},set(){throw Error('forbidden '+name);},configurable:true});
 for(const name of ['click','focus','blur'])w.HTMLElement.prototype[name]=()=>{throw Error('forbidden mutation '+name);};
 w.EventTarget.prototype.dispatchEvent=()=>{throw Error('forbidden event');};
 const serialized=w.eval(compiled.outputFiles[0]!.text+'\nAutocomplete.ihgAutocompletePage.toString()');const observe=w.eval('('+serialized+')');
 try{const result=await observe(href,operationId);assert.ok(validIhgAutocompleteResult(result),JSON.stringify(result));assert.equal(JSON.stringify(result).includes(secret),false);assert.ok(Object.isFrozen(result));const sealed=JSON.stringify(result);late?.([{target:input,type:'attributes',attributeName:'aria-expanded',oldValue:'true',addedNodes:[],removedNodes:[]}]);assert.equal(JSON.stringify(result),sealed);if(late)assert.equal(disconnects,1);return result;}
 finally{Object.defineProperty(w.Element.prototype,'innerHTML',htmlDescriptor);w.close();}
}
test('serialized observer reads only bounded structure, never text/value/forbidden state or interaction',async()=>{
 const out=await page();assert.equal(out.status,'observed');assert.deepEqual(Array.from(out.samples,s=>s.elapsedMs),[0,1000,5000,14000]);assert.equal(out.samples[0]!.counts.options.visible,1);assert.equal(out.samples[0]!.counts.options.outsideForm,1);assert.equal(out.samples[0]!.counts.options.linked,1);
 for(const patch of [{extra:secret},{samples:[{...out.samples[0],extra:secret}]},{reason:secret},{transitions:[{elapsedMs:1,attribute:'expanded',value:secret}]},{mutations:{...out.mutations,records:257}},{samples:Array(5).fill(out.samples[0])}])assert.equal(validIhgAutocompleteResult({...out,...patch}),false);
});
test('brief expanded open/close transitions and busy changes survive sparse sampling',async()=>{
 let changed=false;const out=await page({tick(w,now){if(changed||now<250)return;changed=true;const input=w.document.querySelector('#dest-input');input.setAttribute('aria-expanded','true');input.setAttribute('aria-expanded','false');input.setAttribute('aria-busy','true');}});
 assert.deepEqual(Array.from(out.transitions,t=>[t.attribute,t.value]),[['expanded','true'],['expanded','false'],['busy','true']]);assert.equal(out.mutations.attribute,3);assert.equal(out.mutations.nearInput,3);
});
test('hidden, native, unowned and delayed structures remain distinct',async()=>{
 let added=false;const out=await page({markup:'<form><div><input id="dest-input" list="native"></div><div role="option" hidden></div></form><datalist id="native"><option>'+secret+'</option></datalist><div role="listbox"><div role="option"></div></div>',tick(w,n){if(added||n<1000)return;added=true;const option=w.document.createElement('div');option.setAttribute('role','option');w.document.querySelector('form').append(option);}});
 assert.equal(out.samples[0]!.counts.options.hidden,1);assert.equal(out.samples[0]!.counts.options.unowned,1);assert.equal(out.samples[0]!.counts.nativeOptions.linked,1);assert.equal(out.samples[1]!.counts.options.total,3);
});
test('missing and duplicate references are finite and IDs never escape',async()=>{
 const out=await page({markup:'<div><input id="dest-input" aria-controls="'+secret+' missing" aria-owns="duplicate"></div><div id="duplicate"></div><div id="duplicate"></div>'});assert.equal(out.samples[0]!.references!.controls.state,'missing');assert.equal(out.samples[0]!.references!.owns.state,'ambiguous');
});
test('focus loss retains its stop sample and replacement never establishes a new baseline',async()=>{
 let acted=false;const focus=await page({tick(w){if(acted)return;acted=true;w.document.querySelector('#dest-input').remove();}});assert.equal(focus.status,'stopped');assert.equal(focus.reason,'input-changed');
 const lost=await page({prepare(w){const blur=w.HTMLElement.prototype.blur;w.testBlur=()=>blur.call(w.document.querySelector('#dest-input'));},tick(w,n){if(n===250)w.testBlur();}});assert.equal(lost.reason,'focus-lost');assert.equal(lost.samples.at(-1)!.input.focused,false);
 let moved=false;const reparented=await page({tick(w){if(moved)return;moved=true;w.document.body.append(w.document.querySelector('#dest-input'));}});assert.equal(reparented.reason,'input-changed');
 const before=await page({prepare(w,state){state.destinationInput=w.document.createElement('input');}});assert.equal(before.reason,'input-changed');
});
test('deadline, unsafe form, reference, DOM and mutation bounds fail closed',async()=>{
 assert.equal((await page({deadline:true})).reason,'deadline');
 assert.equal((await page({markup:'<form><input id="dest-input"><input type="password"></form>'})).reason,'unsafe-context');
 assert.equal((await page({markup:'<div><input id="dest-input" aria-controls="a b c d e"></div>'})).reason,'reference-limit');
 assert.equal((await page({markup:'<div><input id="dest-input">'+'<i></i>'.repeat(4097)+'</div>'})).reason,'dom-limit');
 let changed=false;const cap=await page({tick(w){if(changed)return;changed=true;const i=w.document.querySelector('#dest-input');for(let n=0;n<257;n++)i.setAttribute('aria-disabled',String(n%2===0));}});assert.equal(cap.reason,'mutation-limit');assert.equal(cap.mutations.records,256);assert.equal(cap.mutations.overflow,true);
});
test('continuity reads own data descriptors only and never unrelated proxy fields',async()=>{
 const out=await page({prepare(w,state){Object.defineProperty(w,'__personalAssistantIhgSearchFormV1',{value:new Proxy(state,{get(){throw Error('no property gets');},ownKeys(){throw Error('no enumeration');}}),configurable:true});}});assert.equal(out.status,'observed');
 const hostile=await page({prepare(_w,state){Object.defineProperty(state,'filled',{get(){throw Error('must not invoke');}});}});assert.equal(hostile.reason,'invalid-state');
});
const autoRequest:IhgNativeProbeRequest={source:'ihg',profile:'fixture',nonce:operationId,mode:'autocomplete-diagnostic',query};
test('autocomplete request is exact and requires the validated query',()=>{
 assert.ok(validIhgNativeProbeRequest(autoRequest));assert.equal(validIhgNativeProbeRequest({...autoRequest,query:undefined}),false);assert.equal(validIhgNativeProbeRequest({...autoRequest,extra:secret}),false);const {nonce,...wire}=autoRequest;assert.deepEqual(parseIhgNativeProbeRun({...wire,id:nonce,type:'probe-run'}),autoRequest);
});
test('whole flow executes exactly one fill as the last mutation, then only passive observation and guards',async()=>{
 const result=await page(),actions:string[]=[],removed:number[]=[];
 const forbidden=()=>{throw Error('forbidden');};
 const api={permissions:{contains:async()=>true},windows:{getAll:async()=>[{id:1,type:'normal'}],update:forbidden},tabs:{onCreated:{addListener(){},removeListener(){}},create:async()=>({id:2}),update:async()=>({id:2}),query:forbidden,get:async()=>({id:2,url:href,status:'loading'}),remove:async(id:number)=>{removed.push(id);}},runtime:{id:'extension',getURL:forbidden,onMessage:{addListener:forbidden,removeListener(){}}},scripting:{executeScript:async(o:any)=>{
  if(o.func===ihgAccountDocument){actions.push('guard');return[{result:'ready',documentId:'doc'}];}
  if(o.func===ihgSearchPage){assert.equal(o.args[1].action,'fill-destination');actions.push('fill');assert.equal(actions.filter(a=>a==='fill').length,1);return[{documentId:'doc',result:{status:'acted',reason:'none',resolvedDestination:null,readiness:{destination:false,checkIn:false,checkOut:false,guests:false,bestAvailable:true,submit:false},calendarAdvances:{checkIn:0,checkOut:0}}}];}
  assert.equal(o.func,ihgAutocompletePage);assert.deepEqual(o.args,[href,operationId]);actions.push('observe');return[{result,documentId:'doc'}];
 }}} as unknown as HotelBrowserApi;
 const out=await performIhgNativeProbe(autoRequest,api,new AbortController().signal);assert.equal(out.outcome,'autocomplete-observed');assert.deepEqual(actions.filter(a=>a!=='guard'),['fill','observe']);assert.deepEqual(removed,[2]);assert.equal(out.lastForm,null);assert.equal(out.entryState,null);assert.deepEqual(out.captures,[]);assert.equal(out.queryVerified,false);assert.ok(validIhgNativeProbeResult(out,autoRequest));
 const original=api.scripting.executeScript,controller=new AbortController();actions.length=0;api.scripting.executeScript=async(o:any)=>{const rows=await original(o);if(o.func===ihgAutocompletePage)controller.abort();return rows;};const cancelled=await performIhgNativeProbe(autoRequest,api,controller.signal);assert.equal(cancelled.outcome,'cancelled');assert.equal(cancelled.cleanupComplete,true);
 api.scripting.executeScript=original;actions.length=0;api.tabs.remove=async()=>{throw Error(secret);};const failed=await performIhgNativeProbe(autoRequest,api,new AbortController().signal);assert.equal(failed.outcome,'cleanup-failed');assert.equal(failed.autocomplete?.status,'observed');assert.ok(validIhgNativeProbeResult(failed,autoRequest));
 for(const patch of [{lastForm:{}},{entryState:{}},{queryVerified:true},{mode:'native-query'},{captures:[{}]}])assert.equal(validIhgNativeProbeResult({...out,...patch},autoRequest),false);
});


test('ARIA transition and changed-node overflow stop incomplete without expanding output',async()=>{
 let changed=false;const transitions=await page({tick(w){if(changed)return;changed=true;const i=w.document.querySelector('#dest-input');for(let n=0;n<6;n++)i.setAttribute('aria-expanded',String(n%2===0));}});assert.equal(transitions.reason,'mutation-limit');assert.equal(transitions.transitions.length,4);assert.equal(transitions.transitionsTruncated,true);assert.equal(transitions.incomplete,true);
 changed=false;const nodes=await page({tick(w){if(changed)return;changed=true;const fragment=w.document.createDocumentFragment();for(let n=0;n<513;n++)fragment.append(w.document.createElement('i'));w.document.querySelector('#dest-input').parentElement.append(fragment);}});assert.equal(nodes.reason,'mutation-limit');assert.equal(nodes.mutations.nodes,512);assert.equal(nodes.mutations.overflow,true);
});
