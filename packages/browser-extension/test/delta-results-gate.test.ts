import test from 'node:test';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {AccountTab,type TabsApi} from '../src/account-tabs.js';
import {deltaResultsLocation,type DeltaResultsLocation} from '../src/delta-results-location.js';
import {validDeltaDomSearchResult} from '../src/delta-dom-search-protocol.js';

function pageState(path:string,phase:'outbound'|'return'='outbound',readyState='complete',providerError=false):DeltaResultsLocation {
  return runInNewContext(`(${deltaResultsLocation.toString()})(${JSON.stringify(phase)})`,{
    location:new URL(path,'https://www.delta.com'),
    document:{readyState,querySelectorAll:()=>providerError?[{children:[],textContent:'SFAF1234',getClientRects:()=>[{}]}]:[]},
    getComputedStyle:()=>({visibility:'visible'}),
  });
}
test('location predicate uses existing result paths, supports SPA/query changes and exits unknown pages',()=>{
  assert.equal(pageState('/flightsearch/book-a-flight'),'waiting');
  assert.equal(pageState('/flightsearch/search-results?unrelated=value'),'ready');
  assert.equal(pageState('/flightsearch/search-results','return'),'waiting');
  assert.equal(pageState('/flightsearch/search-results/return?x=1','return'),'ready');
  assert.equal(pageState('/flightsearch/search-results/return'),'unrecognized');
  assert.equal(pageState('/unexpected'),'unrecognized');
  assert.equal(pageState('/unexpected','outbound','loading'),'waiting');
  assert.equal(pageState('/flightsearch/book-a-flight','outbound','complete',true),'provider-error');
  assert.equal(pageState('https://example.test/flightsearch/search-results'),'untrusted');
});

function fixture() {
  let url='about:blank',doc='first',removed=0,probes=0,filterEffects=0,permission=true;
  let probe:()=>Promise<DeltaResultsLocation>=async()=>pageState(new URL(url).pathname);
  const controller=new AbortController();
  const api={
    permissions:{contains:async()=>permission},
    windows:{getAll:async()=>[{id:1,type:'normal'}],update:async()=>({})},
    tabs:{create:async()=>({id:2}),update:async(_id:number,o:{url?:string})=>{if(o.url)url=o.url;return{id:2};},get:async()=>({id:2,url}),remove:async()=>{removed++;}},
    scripting:{executeScript:async(o:any)=>{
      if(!o.target.documentIds)return[{documentId:doc,result:'ready'}];
      assert.deepEqual(o.target,{tabId:2,documentIds:[doc]});
      if(o.func.name==='deltaResultsLocation'){probes++;return[{documentId:doc,result:await probe()}];}
      filterEffects++;return[{documentId:doc,result:'acted'}];
    }},
  } as unknown as TabsApi;
  return {api,controller,move:(path:string,documentId=doc)=>{url='https://www.delta.com'+path;doc=documentId;},probe:(fn:typeof probe)=>{probe=fn;},revoke:()=>{permission=false;},counts:()=>({removed,probes,filterEffects})};
}

for(const sameDocument of [true,false])test(`gate prevents filter action on old interactive form; same document=${sameDocument}`,async()=>{
  const f=fixture(),owned=await AccountTab.open(f.api,'delta',f.controller.signal);
  f.move('/flightsearch/book-a-flight');
  let checks=0;
  f.probe(async()=>{if(++checks===1){f.move('/flightsearch/search-results',sameDocument?'first':'replacement');return 'waiting';}return 'ready';});
  await owned.ready(); // The old behavior admits this still-interactive form.
  assert.equal(f.counts().filterEffects,0);
  assert.equal(await owned.waitForDeltaResults('outbound'), 'ready');
  assert.equal(f.counts().probes,2);
  assert.equal(f.counts().filterEffects,0);
  await owned.run('ISOLATED',()=> 'acted');
  assert.equal(f.counts().filterEffects,1);
  await owned.close();assert.equal(f.counts().removed,1);
});

for(const nativeMessage of ['Missing host permission for the tab','Invalid documentId: discarded'])test(`only read-only location re-observes navigation rejection: ${nativeMessage}`,async()=>{
  const f=fixture(),owned=await AccountTab.open(f.api,'delta',f.controller.signal);
  f.move('/flightsearch/book-a-flight');let checks=0;
  f.probe(async()=>{if(++checks===1){f.move('/flightsearch/search-results','replacement');throw Error(nativeMessage);}return 'ready';});
  assert.equal(await owned.waitForDeltaResults('outbound'), 'ready');
  assert.deepEqual(f.counts(),{removed:0,probes:2,filterEffects:0});
  await owned.close();
});

for(const failure of ['permission','cancelled','unknown'] as const)test(`gate stops ${failure} without another injection or action`,async()=>{
  const f=fixture(),owned=await AccountTab.open(f.api,'delta',f.controller.signal);
  f.move('/flightsearch/book-a-flight');
  f.probe(async()=>{if(failure==='permission')f.revoke();if(failure==='cancelled')f.controller.abort();throw Error(failure==='unknown'?'unclassified':'Missing host permission for the tab');});
  await assert.rejects(owned.waitForDeltaResults('outbound'),{reason:failure==='permission'?'permission-required':failure==='cancelled'?'cancelled':'injection-failed'});
  assert.deepEqual(f.counts(),{removed:1,probes:1,filterEffects:0});
});

test('bounded gate ends, unbounded observation remains cancellable, and return gate uses its own phase',async()=>{
  const f=fixture(),owned=await AccountTab.open(f.api,'delta',f.controller.signal);
  f.move('/flightsearch/book-a-flight');
  await assert.rejects(owned.waitForDeltaResults('outbound',1),{reason:'ready-timeout'});
  assert.equal(f.counts().filterEffects,0);
  const g=fixture(),next=await AccountTab.open(g.api,'delta',g.controller.signal);
  next.observeSearchTiming(true);g.move('/flightsearch/search-results');
  g.probe(async()=>{g.controller.abort();return 'waiting';});
  await assert.rejects(next.waitForDeltaResults('return',1),{reason:'cancelled'});
  assert.equal(g.counts().filterEffects,0);
});

for(const boundary of ['readiness','initializer'] as const)test(`permission loss during gate ${boundary} stops before the location predicate`,async()=>{
  const f=fixture();
  const owned=await AccountTab.open(f.api,'delta',f.controller.signal,boundary==='initializer'?()=>true:undefined);
  owned.observeSearchTiming(true);f.move('/flightsearch/search-results','replacement');f.revoke();
  const execute=f.api.scripting.executeScript;let attempts=0;
  f.api.scripting.executeScript=async options=>{
    if(boundary==='readiness'?!options.target.documentIds:options.world==='MAIN'){
      attempts++;if(attempts>2)f.controller.abort(); // Fails promptly if a future regression loops.
      throw Error('Missing host permission for the tab');
    }
    return execute(options);
  };
  await assert.rejects(owned.waitForDeltaResults('outbound'),{reason:'permission-required'});
  assert.equal(attempts,1);assert.equal(f.counts().probes,0);assert.equal(f.counts().removed,1);
});

test('unclassified readiness rejection is terminal within the Delta gate',async()=>{
  const f=fixture(),owned=await AccountTab.open(f.api,'delta',f.controller.signal);
  owned.observeSearchTiming(true);let attempts=0;
  f.api.scripting.executeScript=async()=>{attempts++;if(attempts>2)f.controller.abort();throw Error('unclassified');};
  await assert.rejects(owned.waitForDeltaResults('outbound'),{reason:'injection-failed'});
  assert.equal(attempts,1);assert.equal(f.counts().removed,1);
});

test('gate diagnostics cannot claim an action effect or wrong phase',()=>{
  const injection={phase:'outbound',action:'results-gate',substep:'ready',point:'readiness',kind:'native-rejected',native:'native-other',actionEffect:'not-attempted'};
  const result={status:'search-error',reason:'execution-results-gate-injection-failed',injection};
  assert.equal(validDeltaDomSearchResult(result),true);
  for(const change of [{phase:'return'},{substep:'page-action',point:'run',actionEffect:'unknown'},{actionEffect:'confirmed'}])assert.equal(validDeltaDomSearchResult({...result,injection:{...injection,...change}}),false);
  assert.equal(validDeltaDomSearchResult({status:'search-error',reason:'results-gate-unrecognized'}),true);
});
