import test from 'node:test';
import assert from 'node:assert/strict';
import {checkResources} from '../src/operations.js';
import {resourceSummary,resources} from '../src/protocol.js';

test('fixed GETs summarize only format/markers/count, never config values or account state',async()=>{
  const calls: {url:string;options:RequestInit|undefined}[]=[];
  const result=await checkResources((async(url,options)=>{
    calls.push({url:String(url),options});
    return calls.length===1 ? new Response('<input id="userId-input"><input id="password-input">PRIVATE',{headers:{'Content-Type':'text/html; charset=utf-8'}}) :
      new Response('{"private":"PRIVATE","other":1}',{headers:{'Content-Type':'application/json'}});
  }) as typeof fetch);
  assert.deepEqual(calls.map(c=>c.url),resources.map(r=>r.url));
  for(const {options} of calls){assert.equal(options?.credentials,'include');assert.equal(options?.redirect,'manual');assert.equal(options?.cache,'no-store');assert.ok(options?.signal);}
  assert.equal(result.resources[0]!.formMarkers,true);assert.equal(result.resources[1]!.keyCount,2);
  assert.equal(result.authentication,'unverified');assert.ok(!JSON.stringify(result).includes('PRIVATE'));
  assert.throws(()=>resourceSummary({...result,account:'PRIVATE'}),{code:'UNEXPECTED_RESPONSE'});
  assert.throws(()=>resourceSummary({...result,resources:[{...result.resources[0],body:'PRIVATE'},result.resources[1]]}),{code:'UNEXPECTED_RESPONSE'});
});
test('opaque redirects are unavailable; invalid JSON and HTML shells establish no authentication',async()=>{
  const response={status:0,type:'opaqueredirect',redirected:false,get body(){throw Error('must not read');},get headers(){throw Error('must not read');}};
  const result=await checkResources((async()=>response) as unknown as typeof fetch);
  assert.ok(result.resources.every(r=>r.content==='unavailable'));
  const wrong=await checkResources((async()=>new Response('not json',{headers:{'content-type':'application/json'}})) as typeof fetch);
  assert.ok(wrong.resources.every(r=>r.content==='unexpected'));
  const shell=await checkResources((async()=>new Response('<script>Sign out</script>',{headers:{'content-type':'text/html'}})) as typeof fetch);
  assert.equal(shell.authentication,'unverified');assert.equal(shell.resources[0]!.formMarkers,false);
});
test('stream caps cancel bodies without trusting Content-Length and discard raw errors',async()=>{
  let cancelled=0,calls=0;
  const result=await checkResources((async()=>{
    const limit=resources[calls++]!.limit;
    return new Response(new ReadableStream<Uint8Array>({pull(controller){controller.enqueue(new Uint8Array(limit+1));},cancel(){cancelled++;}}),{headers:{'content-type':'application/json'}});
  }) as typeof fetch);
  assert.equal(cancelled,2);assert.ok(result.resources.every(r=>r.content==='too-large'));
  const failed=await checkResources((async()=>{throw Error('PRIVATE TOKEN');}) as typeof fetch);
  assert.ok(failed.resources.every(r=>r.content==='network-error'));assert.ok(!JSON.stringify(failed).includes('PRIVATE'));
  const abort=new AbortController();abort.abort();let requested=false;
  await assert.rejects(checkResources((async()=>{requested=true;return new Response();}) as typeof fetch,abort.signal));
  assert.equal(requested,false);
});
