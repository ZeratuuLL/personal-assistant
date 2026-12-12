import './isolated-home.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createSearchService} from '../src/core.js';
import {ProfileStore} from '../src/profile.js';
import {adapterFor} from '../src/providers/registry.js';
import {main} from '../src/cli.js';
import {exitCodes} from '../src/errors.js';
// Validation refuses a past date before any filter check, so these searches use dates relative to today.
const day=(ahead:number)=>new Date(Date.now()+ahead*86400000).toISOString().slice(0,10);
const base={profile:'fixture',origin:'SEA',destination:'SFO',depart:day(30),returnDate:day(32),adults:1,children:0,points:false};

test('unsupported operating-airline restrictions refuse before profiles, cache or browser in both modes',async()=>{
 const calls:string[]=[];
 const store=new class extends ProfileStore {override require():string{calls.push('profile');throw Error('Profile access must not occur');}}('/tmp/flight-filter-no-profile');
 for(const source of ['delta','united'] as const){
  const adapter={...adapterFor(source),cacheProvenance:()=>{calls.push('cache');throw Error('Cache access must not occur');},login:async()=>{calls.push('login');throw Error('Login must not occur');},search:async()=>{calls.push('search');throw Error('Search must not occur');}};
  const search=createSearchService(store,()=>adapter);
  for(const refresh of [false,true])await assert.rejects(search({...base,provider:source},{refresh,filters:{airlines:[source==='delta'?'DL':'UA']}}),{code:'OPERATING_AIRLINE_FILTER_UNAVAILABLE'});
 }
 assert.deepEqual(calls,[]);
 assert.equal(new Set(Object.values(exitCodes)).size,Object.values(exitCodes).length);
});

test('Delta and United accept supported filters through the same preflight boundary',async()=>{
 const reached=new Error('Reached profile after valid filters');let calls=0;
 const store=new class extends ProfileStore {override require():string{calls++;throw reached;}}('/tmp/flight-filter-no-profile');
 for(const provider of ['delta','united'] as const){
  const search=createSearchService(store);
  for(const filters of [undefined,{}, {stops:{op:'=' as const,value:0},outboundDeparture:{start:1021,end:1439},product:{op:'>=' as const,value:'Main' as const}}])await assert.rejects(search({...base,provider},{filters}),e=>e===reached);
 }
 assert.equal(calls,6);
});

test('ordinary CLI names the unsupported filter instead of returning an empty list',async()=>{
 const store=new class extends ProfileStore {override require():string{throw Error('Must not touch a profile');}}('/tmp/flight-filter-no-profile');
 const search=createSearchService(store);
 for(const source of ['delta','united']){
  const output:string[]=[],log=console.log,error=console.error;console.log=(...v)=>output.push(v.join(' '));console.error=(...v)=>output.push(v.join(' '));
  let code:number;try{code=await main(['search','--source',source,'--profile','fixture','--origin','SEA','--destination','SFO','--depart',base.depart,'--return',base.returnDate,'--airlines',source==='delta'?'DL':'UA','--refresh'],search);}finally{console.log=log;console.error=error;}
  const text=output.join('\n');assert.equal(code,49);assert.match(text,/cannot verify operating-airline restrictions/);assert.match(text,/No search was performed/);assert.doesNotMatch(text,/0 options|No captured options|sign in|login required/);
  const file=text.match(/Logs saved at (.+)/)?.[1]?.trim();assert.ok(file,text);
  try{const saved=JSON.parse(fs.readFileSync(file,'utf8'));assert.equal(saved.code,'OPERATING_AIRLINE_FILTER_UNAVAILABLE');assert.equal(fs.statSync(file).mode&0o777,0o600);}finally{fs.rmSync(path.dirname(file),{recursive:true,force:true});}
 }
});
