import test from 'node:test';
import assert from 'node:assert/strict';
import {createSearchService} from '../src/core.js';
import {ProfileStore} from '../src/profile.js';
import {adapterFor} from '../src/providers/registry.js';
import type {FlightSearch} from '../src/types.js';

const query:FlightSearch={provider:'delta',profile:'fixture',origin:'SEA',destination:'SFO',depart:'2099-09-15',adults:1,children:0,points:false};
test('unsupported searches fail before profile resolution, cache access or auth',async()=>{
  const store=new class extends ProfileStore {override require():string {throw Error('Profile must not be consulted');}}('/synthetic/not-a-profile-root');
  for(const provider of ['alaska','delta','united'] as const){
    const unsupported={...adapterFor(provider),supportsSearch:false,login:async()=>{throw Error('Must not log in');},search:async()=>{throw Error('Must not fetch');},
      routeAdapters:()=>{throw Error('Must not plan a route');}};
    await assert.rejects(createSearchService(store,()=>unsupported)({...query,provider}),{code:'SEARCH_NOT_IMPLEMENTED'});
  }
});
