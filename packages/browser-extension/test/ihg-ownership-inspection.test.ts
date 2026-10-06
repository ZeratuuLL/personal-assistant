import test from 'node:test';
import assert from 'node:assert/strict';
import {inspectIhgOwnership,ihgHumanOwnershipKey,ihgOwnershipSessionKey} from '../src/hotel/providers/ihg/ownership.js';
import {validIhgOwnershipRequest,validIhgOwnershipResult,ihgOwnershipClasses,type IhgOwnershipRequest} from '../src/hotel/providers/ihg/protocol.js';
import {validHotelRequest,validHotelResult,resultMatchesRequest,type HotelAccountRequest} from '../src/hotel/protocol.js';
import { type HotelBrowserApi } from '../src/hotel/runtime.js';

// Synthetic storage and tab IDs only. Every write or tab mutation fails the test.
const expected={salt:'a'.repeat(64),identityDigest:'b'.repeat(64)},generation='c'.repeat(64),stale='d'.repeat(64);
const request:IhgOwnershipRequest={source:'ihg',profile:'personal',action:'inspect-ownership',expected};
const record=(patch:Record<string,unknown>={})=>({version:2,kind:'session-anchor',source:'ihg',profile:'personal',expected,generation,nonce:'e'.repeat(64),root:20,documentId:'PRIVATE-document',owned:[20,21],overflow:false,...patch});
const v1=(patch:Record<string,unknown>={})=>{const {kind:_kind,...rest}=record({version:1,...patch});return rest;};
function fixture(options:{local?:unknown;session?:unknown;live?:number[];probeError?:boolean;storage?:false;onGet?:(id:number,state:{local:Record<string,unknown>;session:Record<string,unknown>})=>void}={}){
 const state={local:{} as Record<string,unknown>,session:{} as Record<string,unknown>},effects={writes:0,tabWrites:0,gets:0};
 if(options.local!==undefined)state.local[ihgHumanOwnershipKey]=options.local;
 if(options.session!==undefined)state.session[ihgOwnershipSessionKey]=options.session;
 const area=(data:Record<string,unknown>)=>({get:async(key:string)=>structuredClone({[key]:data[key]}),set:async()=>{effects.writes++;throw Error('no writes');},remove:async()=>{effects.writes++;throw Error('no writes');}});
 const forbid=async()=>{effects.tabWrites++;throw Error('no tab writes');};
 const api={
  ...(options.storage===false?{}:{storage:{local:area(state.local),session:area(state.session)}}),
  tabs:{get:async(id:number)=>{effects.gets++;options.onGet?.(id,state);if(options.probeError)throw Error('PRIVATE transport');if(options.live?.includes(id))return {id};throw Error(`No tab with id: ${id}.`);},create:forbid,remove:forbid,update:forbid,query:forbid},
 } as unknown as HotelBrowserApi;
 return {api,state,effects,run:()=>inspectIhgOwnership(api,request)};
}

test('IHG ownership classification covers every recovery branch without writes or tab mutations',async()=>{
 const cases:[string,Parameters<typeof fixture>[0],string][]=[
  ['no record',{},'none'],
  ['invalid record',{local:{personal:{garbage:true}}},'record-invalid'],
  ['different bound account',{local:{personal:record({expected:{...expected,identityDigest:'f'.repeat(64)}})},session:generation},'context-mismatch'],
  ['attach-scoped v1 record',{local:{personal:v1({expected:null})},session:generation},'context-mismatch'],
  ['invalid generation',{local:{personal:record()},session:'PRIVATE'},'generation-invalid'],
  ['current v1',{local:{personal:v1()},session:generation},'current-v1'],
  ['current v2, root live',{local:{personal:record()},session:generation,live:[20]},'current-v2-root-live'],
  ['current v2, root absent',{local:{personal:record()},session:generation},'current-v2-root-absent'],
  ['current v2, root lookup error',{local:{personal:record()},session:generation,probeError:true},'probe-error'],
  ['overflow, current',{local:{personal:record({overflow:true})},session:generation},'overflow-current'],
  ['overflow, stale',{local:{personal:record({overflow:true})},session:stale},'overflow-stale'],
  ['stale v2 with a live ID',{local:{personal:record()},session:stale,live:[21]},'stale-v2-live'],
  ['stale v2 after reload (no generation), live',{local:{personal:record()},live:[20]},'stale-v2-live'],
  ['stale v2, all absent',{local:{personal:record()},session:stale},'stale-v2-absent'],
  ['stale v1 with a live ID',{local:{personal:v1()},session:stale,live:[20]},'stale-v1-live'],
  ['stale v1, all absent',{local:{personal:v1()},session:stale},'stale-v1-absent'],
  ['stale lookup error is never absent',{local:{personal:record()},session:stale,probeError:true},'probe-error'],
  ['no storage',{storage:false},'storage-unavailable'],
 ];
 for(const [name,options,expectedClass] of cases){
  const f=fixture(options),before=JSON.stringify(f.state),value=await f.run();
  assert.equal(value,expectedClass,name);assert.ok((ihgOwnershipClasses as readonly string[]).includes(value));
  assert.deepEqual(f.effects.writes,0,name);assert.equal(f.effects.tabWrites,0,name);assert.equal(JSON.stringify(f.state),before,name);
 }
});

test('IHG ownership inspection reports a change during its read and never echoes values',async()=>{
 for(const change of [
  (state:{local:Record<string,unknown>})=>{(state.local[ihgHumanOwnershipKey] as any).personal.nonce='0'.repeat(64);},
  (state:{session:Record<string,unknown>})=>{state.session[ihgOwnershipSessionKey]='1'.repeat(64);},
 ] as ((state:any)=>void)[]){
  const f=fixture({local:{personal:record()},session:stale,live:[20],onGet:(_id,state)=>change(state)});
  assert.equal(await f.run(),'changed-during-read');assert.equal(f.effects.writes,0);assert.equal(f.effects.tabWrites,0);
 }
 const f=fixture({local:{personal:record()},session:stale,live:[20]});
 const result={status:'ownership' as const,ownership:await f.run()};assert.doesNotMatch(JSON.stringify(result),/PRIVATE|aaaa|bbbb|cccc|dddd|eeee|"20"|21/);
});

test('IHG ownership protocol is credential-free, strict and separate from ordinary account results',()=>{
 assert.equal(validIhgOwnershipRequest(request),true);
 for(const value of [{...request,credential:{username:'x',password:'y'}},{...request,action:'check'},{...request,source:'hilton'},{...request,expected:{salt:'bad',identityDigest:'b'.repeat(64)}},{...request,tabId:1}])assert.equal(validIhgOwnershipRequest(value),false,JSON.stringify(value));
 assert.equal(validIhgOwnershipResult({status:'ownership',ownership:'stale-v2-live'},request),true);
 assert.equal(validIhgOwnershipResult({status:'site-changed'},request),true);
 for(const value of [{status:'ownership',ownership:'guess'},{status:'ownership',ownership:'stale-v2-live',root:20},{status:'authenticated',proof:expected,confirmation:null},{status:'site-changed',stage:'ihg-anchor-stale-live'}])assert.equal(validIhgOwnershipResult(value,request),false,JSON.stringify(value));
 // The ordinary account protocol refuses the diagnostic request and result.
 assert.equal(validHotelRequest(request),false);assert.equal(validHotelResult({status:'ownership',ownership:'none'}),false);
 const check:HotelAccountRequest={source:'ihg',profile:'personal',action:'check',expected};
 assert.equal(resultMatchesRequest({status:'ownership',ownership:'none'} as never,check),false);
});
