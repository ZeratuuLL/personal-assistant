import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {transform} from 'esbuild';
import {armIhgDocumentCapture,consumeIhgDocumentCaptureMarker,correlateIhgDocumentCapture,ihgDocumentCaptureMarker,ihgDocumentCaptureScript,registerIhgDocumentCapture,unregisterIhgDocumentCapture,type IhgDocumentCaptureApi} from '../src/hotel/ihg-document-capture.js';
import type {IhgCaptureSnapshot} from '../src/hotel/ihg-capture-observer.js';

const nonce='0123456789abcdef0123456789abcdef';
const current='https://www.ihg.com/hotels/us/en/reservation';
const target='https://www.ihg.com/hotels/us/en/find-hotels/hotel-search?qDest=Miami&qCiD=23';

test('dynamic registration is temporary, MAIN document-start, fixed-path and not persistent',async()=>{
 const calls:unknown[]=[];
 const api={scripting:{registerContentScripts:async(value:unknown)=>{calls.push(['register',value]);},unregisterContentScripts:async(value:unknown)=>{calls.push(['unregister',value]);},executeScript:async()=>[]}} as unknown as IhgDocumentCaptureApi;
 const lease=await registerIhgDocumentCapture(api,nonce);
 assert.deepEqual(calls[0],['register',[{id:`pa-ihg-document-${nonce}`,js:[ihgDocumentCaptureScript],matches:['https://www.ihg.com/hotels/us/en/find-hotels/*'],runAt:'document_start',world:'MAIN',allFrames:false,persistAcrossSessions:false}]]);
 await unregisterIhgDocumentCapture(api,lease);
 assert.deepEqual(calls[1],['unregister',{ids:[`pa-ihg-document-${nonce}`]}]);
 await assert.rejects(()=>registerIhgDocumentCapture(api,'bad'));
 await assert.rejects(()=>unregisterIhgDocumentCapture(api,{id:'other',nonce}));
 const failed={scripting:{...api.scripting,unregisterContentScripts:async()=>{throw Error('cleanup-failed');}}} as unknown as IhgDocumentCaptureApi;
 await assert.rejects(()=>unregisterIhgDocumentCapture(failed,lease),/cleanup-failed/);
});

test('arming is pinned to the owned current document and accepts only exact fixed IHG targets',async()=>{
 const calls:any[]=[];
 const api={scripting:{registerContentScripts:async()=>{},unregisterContentScripts:async()=>{},executeScript:async(options:any)=>{calls.push(options);return [{documentId:'doc-1',result:true}];}}} as IhgDocumentCaptureApi;
 assert.equal(await armIhgDocumentCapture(api,{tabId:7,documentId:'doc-1',href:current},target,nonce,Date.now()+30000),true);
 assert.deepEqual(calls[0].target,{tabId:7,documentIds:['doc-1']});assert.equal(calls[0].world,'ISOLATED');assert.equal(calls[0].injectImmediately,true);
 assert.deepEqual(calls[0].args.slice(0,3),[current,target,nonce]);
 const wrong={...api,scripting:{...api.scripting,executeScript:async()=>[{documentId:'other',result:true}]}} as unknown as IhgDocumentCaptureApi;
 assert.equal(await armIhgDocumentCapture(wrong,{tabId:7,documentId:'doc-1',href:current},target,nonce,Date.now()+30000),false);
});

test('serialized armer stores one exact expiring tab-local marker and rejects URL drift',async()=>{
 const source=fs.readFileSync(new URL('../src/hotel/ihg-document-capture.ts',import.meta.url),'utf8');
 const compiled=await transform(source,{loader:'ts',format:'cjs',target:'chrome120'}),store=new Map<string,string>(),now=2_000_000;
 const window:any={};window.top=window;
 const context=vm.createContext({exports:{},module:{exports:{}},require:()=>({}),window,location:{href:current,origin:'https://www.ihg.com'},sessionStorage:{setItem:(k:string,v:string)=>store.set(k,v),getItem:(k:string)=>store.get(k)??null},URL,Date:{now:()=>now}});
 vm.runInContext(compiled.code,context);context.args=[current,target,nonce,now+30000];
 assert.equal(vm.runInContext('module.exports.ihgArmDocumentCapture(...args)',context),true);
 assert.deepEqual(JSON.parse(store.values().next().value!),{version:1,nonce,target,expiresAt:now+30000});
 for(const next of [target+'#marker','https://evil.test/hotels/us/en/find-hotels/hotel-search','https://www.ihg.com/account']){context.args=[current,next,nonce,now+30000];assert.equal(vm.runInContext('module.exports.ihgArmDocumentCapture(...args)',context),false);}
});

test('document-start marker is single-use, exact-target and expiry bound',()=>{
 const now=2_000_000,record={version:1,nonce,target,expiresAt:now+30000},values=new Map([[ihgDocumentCaptureMarker,JSON.stringify(record)]]),storage={getItem:(key:string)=>values.get(key)??null,removeItem:(key:string)=>{values.delete(key);}};
 assert.deepEqual(consumeIhgDocumentCaptureMarker(storage,target,'https://www.ihg.com',now),{nonce,target});assert.equal(values.size,0);
 for(const changed of [{...record,target:target+'#marker'},{...record,expiresAt:now-1},{...record,expiresAt:now+120001},{...record,nonce:'bad'},{...record,extra:true}]){
  values.set(ihgDocumentCaptureMarker,JSON.stringify(changed));assert.equal(consumeIhgDocumentCaptureMarker(storage,String(changed.target),'https://www.ihg.com',now),null);assert.equal(values.size,0);
 }
 assert.equal(consumeIhgDocumentCaptureMarker(storage,target,'https://www.ihg.com',now),null);
});

const snapshot=(changes:Partial<IhgCaptureSnapshot>={}):IhgCaptureSnapshot=>({state:'watching',installedMs:10,truncated:false,observations:[
 {id:1,transport:'fetch',endpoint:'hotel-info',origin:'https://api.ihg.com',method:'POST',state:'projected',status:200,startedMs:20,durationMs:2,startDate:null,endDate:null,hotelCount:2,hotelCodes:['MIAMM','TEST1'],productCount:null},
 {id:2,transport:'fetch',endpoint:'offers',origin:'https://api.ihg.com',method:'POST',state:'projected',status:200,startedMs:21,durationMs:3,startDate:'2099-11-23',endDate:'2099-11-26',hotelCount:2,hotelCodes:['TEST1','TEST2'],productCount:5},
 ],...changes});

test('correlation requires one exact-date catalog/offers pair with a shared property code',()=>{
 assert.deepEqual(correlateIhgDocumentCapture(snapshot(),'2099-11-23','2099-11-26'),{catalogHotelCodes:['MIAMM','TEST1'],offersHotelCodes:['TEST1','TEST2'],pairedHotelCodes:['TEST1'],startDate:'2099-11-23',endDate:'2099-11-26'});
 for(const value of [snapshot({truncated:true}),snapshot({observations:snapshot().observations.slice(0,1)}),snapshot({observations:snapshot().observations.map((row,index)=>index===1?{...row,startDate:'2099-11-24'}:row)}),snapshot({observations:snapshot().observations.map((row,index)=>index===1?{...row,hotelCodes:['OTHER']}:row)}),snapshot({observations:[...snapshot().observations,snapshot().observations[0]!]})])assert.equal(correlateIhgDocumentCapture(value,'2099-11-23','2099-11-26'),null);
});
