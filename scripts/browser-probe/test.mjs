import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {runProbe,targets,validResults} from './probe.mjs';
import {createCollector} from './collector.mjs';
const token='a'.repeat(64),origin='chrome-extension://'+'a'.repeat(32);
const values=()=>targets.map(t=>({label:t.label,outcome:'response',status:200,type:'basic',redirected:false,durationMs:3}));
function request(port,{method='POST',headers={},body=JSON.stringify(values())}={}){
 return new Promise((resolve,reject)=>{
  const req=http.request({host:'127.0.0.1',port,path:'/result',method,headers:{Host:`127.0.0.1:${port}`,Origin:origin,Authorization:`Bearer ${token}`,'Content-Type':'application/json','Content-Length':Buffer.byteLength(body),...headers}},res=>{res.resume();res.on('end',()=>resolve({status:res.statusCode,headers:res.headers}));});
  req.on('error',reject);req.end(body);
 });
}
test('only fixed GET resources; no body or header reads; redirects stay inconclusive',async()=>{
 const seen=[];
 const results=await runProbe(async(url,options)=>{
  seen.push({url,options});
  return {status:0,type:'opaqueredirect',redirected:false,get headers(){throw Error('Must not read headers');},get body(){throw Error('Must not read body');},text(){throw Error('Must not read text');}};
 });
 assert.deepEqual(seen.map(s=>s.url),targets.map(t=>t.url));
 for(const {options} of seen){assert.equal(options.credentials,'include');assert.equal(options.redirect,'manual');assert.equal(options.cache,'no-store');assert.ok(options.signal instanceof AbortSignal);assert.equal(options.method,undefined);}
 assert.ok(validResults(results));assert.ok(results.every(r=>r.status===0&&r.type==='opaqueredirect'));assert.equal('authentication' in results[0],false);
});
test('errors use bounded enums and discard raw exception data',async()=>{
 let call=0;
 const results=await runProbe(async()=>{throw Object.assign(Error('secret fixture'),{name:call++?'TypeError':'TimeoutError'});});
 assert.deepEqual(results.map(r=>r.outcome),['timeout','network-error']);assert.ok(validResults(results));assert.ok(!JSON.stringify(results).includes('secret'));
});
test('schema rejects additional fields, wrong order, unbounded values and malformed errors',()=>{
 for(const mutate of [x=>x[0].password='unsafe',x=>x.reverse(),x=>x[0].durationMs=60001,x=>x[0].status=600,x=>x[0].outcome='authenticated',x=>x[0].outcome='timeout',x=>x.push(x[0])]){
  const v=values();mutate(v);assert.equal(validResults(v),false);
 }
});
test('collector rejects bad host/origin/token and bounds CORS, schema, body and result count',async()=>{
 const rejected=[];const c=await createCollector(token,reason=>rejected.push(reason));
 try {
  for(const headers of [{Host:'localhost:'+c.port},{Origin:'https://www.delta.com'},{Origin:''},{Authorization:'Bearer '+'b'.repeat(64)},{Authorization:''}])assert.equal((await request(c.port,{headers})).status,403);
  assert.equal((await request(c.port,{method:'OPTIONS',headers:{'Access-Control-Request-Method':'GET'}})).status,403);
  assert.equal((await request(c.port,{method:'OPTIONS',headers:{'Access-Control-Request-Method':'POST','Access-Control-Request-Headers':'authorization, x-extra'}})).status,403);
  const preflight=await request(c.port,{method:'OPTIONS',headers:{Authorization:'','Access-Control-Request-Method':'POST','Access-Control-Request-Headers':'authorization, content-type'}});
  assert.equal(preflight.status,204);assert.equal(preflight.headers['access-control-allow-origin'],origin);
  assert.equal((await request(c.port,{body:'invalid'})).status,400);
  assert.equal((await request(c.port,{body:JSON.stringify([{...values()[0],secret:'unsafe'},values()[1]])})).status,400);
  assert.equal((await request(c.port,{body:'x'.repeat(2049)})).status,413);
  assert.equal((await request(c.port)).status,204);assert.deepEqual(await c.result,values());
  assert.equal((await request(c.port)).status,409);
  assert.deepEqual(rejected,['host','origin','token','preflight','json','schema','body-size','already-received']);
 }finally{await c.close();}
});
test('collector cancellation resolves without a result and releases the listener',async()=>{
 const c=await createCollector(token);await c.close();assert.equal(await c.result,undefined);await c.close();
 await assert.rejects(request(c.port),{code:'ECONNREFUSED'});
});
