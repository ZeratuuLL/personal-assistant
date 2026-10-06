import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {transform} from 'esbuild';
import {validIhgCaptureSnapshot,type IhgCaptureSnapshot,type IhgCaptureObservation} from '../../packages/browser-extension/src/hotel/ihg-capture-observer.js';

const compiled=await transform(fs.readFileSync(new URL('./ihg-capture-bridge.ts',import.meta.url),'utf8'),{loader:'ts',format:'cjs',target:'chrome120'});
const moduleContext=vm.createContext({exports:{},module:{exports:{}}});vm.runInContext(compiled.code,moduleContext);
const source=vm.runInContext('module.exports.ihgCaptureBridge.toString()',moduleContext) as string;
const nonce='0123456789abcdef0123456789abcdef',privateValue='PRIVATE_SENTINEL';
const sample:IhgCaptureObservation={id:1,transport:'fetch',endpoint:'offers',origin:'https://api.ihg.com',method:'POST',state:'projected',status:200,startedMs:100,durationMs:10,startDate:'2026-11-23',endDate:'2026-11-26',hotelCount:1,hotelCodes:['MIAMM'],productCount:2};
const snapshot=():IhgCaptureSnapshot=>({state:'watching',installedMs:80,truncated:false,observations:[structuredClone(sample)]});
function environment(){
 const events=new EventTarget(),sent:unknown[]=[],listeners=new Set<EventListener>();
 class Custom extends Event{detail:unknown;constructor(detail:unknown){super('hotel-ihg-capture-observation-v1');this.detail=detail;}}
 const window={top:null as unknown,addEventListener:(name:string,listener:EventListener)=>{listeners.add(listener);events.addEventListener(name,listener);},removeEventListener:(name:string,listener:EventListener)=>{listeners.delete(listener);events.removeEventListener(name,listener);}};window.top=window;
 const location={origin:'https://www.ihg.com'},chrome={runtime:{sendMessage:(value:unknown)=>{sent.push(value);return Promise.resolve();}}};
 // Execute only the serialized function, without its module helper scope.
 const context=vm.createContext({window,location,chrome,bridge:null});context.bridge=vm.runInContext('('+source+')',context);
 const invoke=(action:string,key:unknown=nonce)=>{context.args=[action,key];return vm.runInContext('bridge(...args)',context) as boolean;};
 const emit=(value:unknown)=>events.dispatchEvent(new Custom(typeof value==='string'?value:JSON.stringify(value)));
 const deliver=(value:unknown,key=nonce)=>emit({nonce:key,snapshot:value});
 return {sent,listeners,window,location,invoke,emit,deliver};
}

test('standalone serialized bridge accepts and reconstructs only the complete reduced snapshot',()=>{
 const e=environment();assert.equal(e.invoke('install'),true);const input=snapshot();e.deliver(input);
 assert.equal(e.sent.length,1);const result=JSON.parse(JSON.stringify(e.sent[0]));assert.deepEqual(result,{type:'hotel-ihg-native-probe-capture',nonce,snapshot:input});assert.ok(validIhgCaptureSnapshot(result.snapshot));
 input.observations[0]!.hotelCodes.push('FAKE1');assert.deepEqual(result.snapshot.observations[0]!.hotelCodes,['MIAMM']);
 assert.doesNotMatch(JSON.stringify(e.sent),/PRIVATE_SENTINEL|headers|account|responseText/);assert.equal(e.invoke('stop'),true);
});

test('correct-nonce forged events never forward private, extra, malformed or oversized snapshots',()=>{
 const e=environment();e.invoke('install');const valid=snapshot();
 const bad:unknown[]=[{privateValue},{...valid,privateValue},{...valid,observations:[{...sample,raw:privateValue}]},{...valid,observations:[{...sample,hotelCodes:[privateValue]}]},{...valid,state:['watching']},{...valid,observations:[{...sample,state:['projected']}]},{...valid,observations:[{...sample,method:privateValue}]},{...valid,observations:[{...sample,origin:'https://api.ihg.com/?'+privateValue}]},{...valid,observations:Array(25).fill(sample)}];
 for(const value of bad)e.deliver(value);
 e.emit({nonce,snapshot:valid,raw:privateValue});e.emit({nonce,raw:privateValue});e.emit(JSON.stringify({nonce,snapshot:{raw:privateValue.repeat(3000)}}));e.emit('{bad JSON');
 e.deliver(valid,'f'.repeat(32));assert.deepEqual(e.sent,[]);
 e.deliver(valid);assert.equal(e.sent.length,1,'Rejected events must not suppress a legitimate reduced event');
});

test('bridge validation remains in parity with the independent snapshot validator',()=>{
 const valid=snapshot();const candidates:unknown[]=[null,[],{},valid,{...valid,state:'stopped'},{...valid,observations:[]},{...valid,truncated:true,observations:Array.from({length:24},(_,i)=>({...sample,id:i+1}))}];
 for(const state of ['pending','projected','unrecognized','http-error','unreadable','oversize','timed-out','stopped'])candidates.push({...valid,observations:[{...sample,state}]});
 for(const delta of [{transport:'xhr'},{endpoint:'hotel-info'},{method:'OTHER'},{status:null},{durationMs:null},{startDate:null,endDate:null,hotelCount:null,hotelCodes:[],productCount:null},{hotelCodes:Array.from({length:12},(_,i)=>'AB'+String(i).padStart(3,'0'))},{origin:'https://a.b.ihg.com'}])candidates.push({...valid,observations:[{...sample,...delta}]});
 for(const delta of [{id:0},{id:2},{transport:[]},{endpoint:['offers']},{origin:'https://api.ihg.com.evil.test'},{origin:'https://ihg.com'},{origin:'https://api.ihg.com:8443'},{method:'PATCH'},{state:{}},{status:600},{status:-1},{status:200.5},{startedMs:600001},{durationMs:-1},{startDate:'2026-02-30'},{endDate:privateValue},{hotelCount:5001},{hotelCodes:['MIAMM','MIAMM']},{hotelCodes:['miamm']},{hotelCodes:Array(13).fill('MIAMM')},{productCount:100001},{raw:privateValue}])candidates.push({...valid,observations:[{...sample,...delta}]});
 for(const value of candidates){const e=environment();e.invoke('install');e.deliver(value);assert.equal(e.sent.length===1,validIhgCaptureSnapshot(value),JSON.stringify(value));e.invoke('stop');}
});

test('bridge forwarding is bounded and stop removes only the matching nonce listener',()=>{
 const e=environment();assert.equal(e.invoke('install','bad'),false);assert.equal(e.invoke('install'),true);assert.equal(e.invoke('install'),false);assert.equal(e.listeners.size,1);
 assert.equal(e.invoke('stop','f'.repeat(32)),false);e.deliver(snapshot());assert.equal(e.sent.length,1);
 for(let i=0;i<100;i++)e.deliver(snapshot());assert.equal(e.sent.length,64);
 assert.equal(e.invoke('stop'),true);assert.equal(e.listeners.size,0);e.deliver(snapshot());assert.equal(e.sent.length,64);assert.equal(e.invoke('stop'),false);
 assert.equal(e.invoke('install'),true);e.deliver(snapshot());assert.equal(e.sent.length,65);
});

test('wrong origin and non-top frame never install a runtime forwarding listener',()=>{
 const e=environment();e.location.origin='https://other.example';assert.equal(e.invoke('install'),false);e.location.origin='https://www.ihg.com';e.window.top={};assert.equal(e.invoke('install'),false);e.deliver(snapshot());assert.equal(e.sent.length,0);assert.equal(e.listeners.size,0);
});
