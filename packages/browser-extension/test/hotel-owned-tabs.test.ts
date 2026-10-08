import test from 'node:test';
import assert from 'node:assert/strict';
import type { HotelScript } from '../src/hotel/runtime.js';
import { OwnedHotelTabs } from '../src/hotel/owned-tabs.js';
import { createHotelTabs, hotelTabFixture } from './fixtures/hotel-tabs.js';

function owner() {
    const f = hotelTabFixture();
    const controller = new AbortController();
    const tabs = new OwnedHotelTabs(f.api, controller.signal, 'https://www.hilton.com/*');
    return {...f, tabs, browserTabs: f.tabs, controller};
}

test('owned cleanup preserves unrelated tabs added to the same existing window', async () => {
    const f = owner();
    await f.tabs.initialize();
    const id = await f.tabs.openBlank();
    f.browserTabs.set(50, {id: 50, windowId: 1, url: 'https://unrelated.example/new'});
    const descendant = {id: 51, windowId: 1, openerTabId: id};
    f.browserTabs.set(51, descendant);
    for (const created of f.created) created(descendant);
    assert.equal(await f.tabs.close(), true);
    assert.deepEqual([...f.browserTabs.keys()], [1, 50]);
});

test('ownership snapshots cannot adopt an unrelated tab or remove ownership', async () => {
    const f = owner();
    await f.tabs.initialize();
    const id = await f.tabs.openBlank();
    const snapshot = f.tabs.ownedIds as Set<number>;
    snapshot.clear();
    snapshot.add(1);
    assert.equal(f.tabs.owns(id), true);
    assert.equal(f.tabs.owns(1), false);
    assert.equal(await f.tabs.closeOwned(1), 'failed');
    assert.equal(await f.tabs.close(), true);
    assert.deepEqual([...f.browserTabs.keys()], [1]);
});

test('common injection refuses unowned targets and discards a cancelled late result', async () => {
    const f = owner();
    await f.tabs.initialize();
    const id = await f.tabs.openBlank();
    const options = (tabId:number) => ({target: {tabId, documentIds: ['document-a']}, injectImmediately: true as const, world: 'ISOLATED' as const, func: () => 'ready', args: []});
    await assert.rejects(f.tabs.inject(options(1), 1000), {reason: 'site-changed'});
    assert.equal(f.injections.length, 0);
    const execute = f.api.scripting.executeScript;
    f.api.scripting.executeScript = async options => {
        const result = await execute(options);
        f.controller.abort();
        return result;
    };
    await assert.rejects(f.tabs.inject(options(id), 1000), {reason: 'cancelled'});
    assert.equal(await f.tabs.close(), true);
    assert.deepEqual([...f.browserTabs.keys()], [1]);
});

function providerOwner(source: 'hilton' | 'ihg') {
 const f=hotelTabFixture(),signal=new AbortController().signal,get=f.api.tabs.get;
 f.api.tabs.get=async id=>{if(!f.tabs.has(id))throw Error(`No tab with id: ${id}.`);return get(id);};
 const tabs=source==='hilton'?createHotelTabs(f.api,signal,'hilton'):createHotelTabs(f.api,signal,'ihg');
 return {...f, browserTabs:f.tabs, tabs};
}

test('provider confirmation creates only owned blanks, validates before navigation and focuses the same tab', async () => {
 for(const source of ['hilton','ihg'] as const){
  const f=providerOwner(source),tabs=f.tabs,nonce='a'.repeat(64);
  await assert.rejects(tabs.open('confirmation',nonce),{reason:'browser-required'});
  await tabs.initialize();
  await assert.rejects(tabs.open('confirmation','bad'),{reason:'site-changed'});
  assert.deepEqual([...f.browserTabs.keys()],[1]);
  const id=await tabs.open('confirmation',nonce);
  assert.equal(f.browserTabs.get(id)?.url,'about:blank');assert.equal(f.browserTabs.get(id)?.active,false);
  await assert.rejects(tabs.confirmation(1,nonce),{reason:'site-changed'});
  await assert.rejects(tabs.confirmation(id,'bad'),{reason:'site-changed'});
  assert.equal(f.browserTabs.get(id)?.url,'about:blank');
  await tabs.confirmation(id,nonce);
  assert.equal(f.browserTabs.get(id)?.url,'chrome-extension://extension/connect.html?nonce='+nonce);
  assert.equal(f.browserTabs.get(id)?.active,true);
  assert.equal(await tabs.close(),true);assert.deepEqual([...f.browserTabs.keys()],[1]);
 }
});

test('shared document observations retain Hilton and IHG loading, replacement and post-read policies', async () => {
 for(const source of ['hilton','ihg'] as const)for(const scenario of ['loading','replacement','navigation','error','empty-pin'] as const){
  const f=providerOwner(source),tabs=f.tabs;
  await tabs.initialize();const id=await tabs.open('home');
  const href=source==='hilton'?'https://www.hilton.com/en/hilton-honors/login/':'https://www.ihg.com/hotels/us/en/myaccount';
  f.browserTabs.get(id)!.url=href;
  const expected=scenario==='empty-pin'?'':'document-a';
  f.api.scripting.executeScript=async<T>(options:HotelScript<T>)=>{
   assert.deepEqual(options.target,{tabId:id,...(source==='hilton'&&!expected?{}:{documentIds:[expected]})});
   if(scenario==='error')throw Error('synthetic document replacement');
   if(scenario==='navigation')f.browserTabs.get(id)!.pendingUrl=href;
   return [{documentId:scenario==='replacement'?'document-b':'document-a',result:(scenario==='loading'?'loading':'ready') as T}];
  };
  const pin=tabs.entrySource==='hilton'?tabs.recoveryDocument(id,expected):tabs.ihgRecoveryPin(id,{documentId:expected,href});
  if(scenario==='error')await assert.rejects(pin,source==='hilton'?{reason:'site-changed',stage:'document-discovery'}:{message:'synthetic document replacement'});
  else if(scenario==='replacement'&&source==='hilton')await assert.rejects(pin,{reason:'site-changed',stage:'document-discovery'});
  else if(scenario==='empty-pin')assert.deepEqual(await pin,source==='hilton'?'document-a':null);
  else assert.deepEqual(await pin,scenario==='loading'&&source==='ihg'?{documentId:'document-a',href}:null);
  assert.equal(await tabs.close(),true);assert.deepEqual([...f.browserTabs.keys()],[1]);
 }
});
