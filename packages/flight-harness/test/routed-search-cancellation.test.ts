import test from 'node:test';
import assert from 'node:assert/strict';
import {searchDeltaDom} from '../src/providers/delta-dom-search.js';
import {searchUnited} from '../src/providers/united-search.js';
import type {ProfileStore} from '../src/profile.js';
import type {FlightSearch} from '../src/types.js';
for(const source of ['delta','united']as const)test(`${source} cancellation while acquiring profile lock never opens a browser`,async()=>{
 let acquired!:()=>void,entered!:()=>void,connectionReads=0;
 const gate=new Promise<void>(resolve=>{acquired=resolve;}),started=new Promise<void>(resolve=>{entered=resolve;});
 const store={withLock:async(_s:string,_p:string,work:(directory:string)=>Promise<unknown>)=>{entered();await gate;return work('/synthetic');}}as ProfileStore;
 const q:FlightSearch={provider:source,profile:'fixture',origin:'SEA',destination:'SFO',depart:'2099-02-02',adults:1,children:0,points:false};
 const controller=new AbortController();
 const pending=(source==='delta'?searchDeltaDom:searchUnited)(q,store,{browser:source==='delta'?'firefox':'chrome',routed:true,signal:controller.signal,connection:()=>{connectionReads++;throw Error('Must not inspect browser');}});
 await started;controller.abort();acquired();
 await assert.rejects(pending,{code:'LOGIN_CANCELLED'});assert.equal(connectionReads,0);
});
