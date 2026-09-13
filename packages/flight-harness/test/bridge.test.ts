import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';
import { createBridgeHost } from '../src/bridge/server.js';
import { pageSummary } from '../src/bridge/protocol.js';
import { parseArgs } from '../src/args.js';
import { withBrowser } from '../src/browser.js';
import { ProfileStore } from '../src/profile.js';
import { projectRoot } from '../src/config.js';

const token='a'.repeat(64);
const origin='chrome-extension://'+'a'.repeat(32);
const summary={page:'booking',session:'signed-out',loginForm:false,searchForm:true,errorShown:false} as const;
test('bridge requires explicit United source and sanitizes summary fields',()=>{
  assert.equal(parseArgs(['browser','start','--source','united','--profile','one']).kind,'browser-start');
  assert.throws(()=>parseArgs(['browser','start','--source','alaska','--profile','one']),{code:'INVALID_INPUT'});
  assert.throws(()=>parseArgs(['browser','start','--profile','one']),{code:'SOURCE_REQUIRED'});
  assert.deepEqual(pageSummary({...summary,account:'SECRET',cookie:'SECRET'}),summary);
  assert.throws(()=>pageSummary({...summary,session:'trusted-forever'}),{code:'UNEXPECTED_RESPONSE'});
});
test('bridge authenticates local clients, scopes origins, and handles disconnects',async()=>{
  const host=await createBridgeHost(token);
  let client:WebSocket|undefined;
  try {
    const base='http://127.0.0.1:'+host.port;
    assert.equal((await fetch(base+'/status')).status,403);
    const headers={Authorization:'Bearer '+token};
    assert.equal((await fetch(base+'/status',{headers:{...headers,Origin:'https://www.united.com'}})).status,403);
    assert.deepEqual(await (await fetch(base+'/status',{headers})).json(),{connected:false});
    await assert.rejects(host.command('inspect'),{code:'BROWSER_CONNECTION_REQUIRED'});
    const bad=new WebSocket('ws://127.0.0.1:'+host.port+'/browser',{origin});
    await once(bad,'open');
    const closed=once(bad,'close');bad.send(JSON.stringify({type:'hello',token:'é'.repeat(64)}));await closed;
    assert.equal(host.connected(),false);
    client=new WebSocket('ws://127.0.0.1:'+host.port+'/browser',{origin});
    await once(client,'open');
    const ready=once(client,'message');client.send(JSON.stringify({type:'hello',token}));await ready;
    assert.equal(host.connected(),true);
    const incoming=once(client,'message');
    const result=host.command('inspect');
    await assert.rejects(host.command('inspect'),{code:'PROFILE_BUSY'});
    const [raw]=await incoming;const command=JSON.parse(raw.toString());
    client.send(JSON.stringify({type:'result',id:command.id,ok:true,result:{...summary,account:'SECRET'}}));
    assert.deepEqual(await result,summary);
    const outstanding=host.command('inspect');
    client.terminate();
    await assert.rejects(outstanding,{code:'BROWSER_CONNECTION_REQUIRED'});
    assert.equal(host.connected(),false);
  } finally {client?.terminate();await host.close();}
});
test('extension page operation avoids input values and unrelated account text',
  {skip:process.env.FLIGHT_BROWSER_TEST!=='1'},async()=>{
    const root=fs.mkdtempSync(path.join(os.tmpdir(),'flight-extension-'));
    const store=new ProfileStore(root);store.create('united','one');
    const script=fs.readFileSync(path.join(projectRoot,'packages/flight-harness/extension/page.js'),'utf8');
    try {
      await withBrowser('united','one',true,async page=>{
        await page.route('**/*',route=>route.fulfill({contentType:'text/html',body:
          '<button>Hi SECRET</button><button>Sign out</button><input id="originInput3"><label>Email or MileagePlus® number<input type="text" value="SECRET"></label>'}));
        await page.goto('https://www.united.com/en/us/book-flight/united');
        await page.addScriptTag({content:script});
        await page.evaluate(()=>Object.defineProperty(HTMLInputElement.prototype,'value',{get(){throw Error('Input values must not be read');}}));
        const result=await page.evaluate(async()=>{
          return (globalThis as any).unitedPageCommand('inspect');
        });
        assert.deepEqual(result,{page:'login',session:'signed-out',loginForm:true,searchForm:true,errorShown:false});
        assert.doesNotMatch(JSON.stringify(result),/SECRET/);
        await page.goto('https://example.com');
        await page.addScriptTag({content:script});
        await assert.rejects(page.evaluate(()=>(globalThis as any).unitedPageCommand('inspect')));
      },store);
    } finally {fs.rmSync(root,{recursive:true,force:true});}
  });
