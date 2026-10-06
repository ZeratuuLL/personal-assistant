import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {transform} from 'esbuild';
import type {IhgCaptureSnapshot} from '../src/hotel/ihg-capture-observer.js';

const nonce='0123456789abcdef0123456789abcdef';
const current='https://www.ihg.com/hotels/us/en/reservation';
const target='https://www.ihg.com/hotels/us/en/find-hotels/hotel-search?qDest=Miami&qCiD=23';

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

const snapshot=(changes:Partial<IhgCaptureSnapshot>={}):IhgCaptureSnapshot=>({state:'watching',installedMs:10,truncated:false,observations:[
 {id:1,transport:'fetch',endpoint:'hotel-info',origin:'https://api.ihg.com',method:'POST',state:'projected',status:200,startedMs:20,durationMs:2,startDate:null,endDate:null,hotelCount:2,hotelCodes:['MIAMM','TEST1'],productCount:null},
 {id:2,transport:'fetch',endpoint:'offers',origin:'https://api.ihg.com',method:'POST',state:'projected',status:200,startedMs:21,durationMs:3,startDate:'2099-11-23',endDate:'2099-11-26',hotelCount:2,hotelCodes:['TEST1','TEST2'],productCount:5},
 ],...changes});
