import test,{type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {originalProviderCases} from './fixtures/hotel-provider-replay.js';

test('N3b response observation joins real nonwritable Marriott fetch with its VM JSON consumer',async t=>{
 const [first]=await originalProviderCases(new URL('./marriott-account-page.test.ts',import.meta.url));assert.ok(first);
 await t.test('unchanged original assertions',async ctx=>{await first.run(ctx)});
 const requests=first.traces.flatMap(v=>v.requests);assert.equal(requests.length,3);
 assert.deepEqual(requests.map(r=>r.parseOutcome),['valid','valid','valid']);
 assert.deepEqual(requests.map(r=>(r.reads??[]).filter(v=>v.kind==='scalar').map(v=>v.path.join('.')).filter((v,i,a)=>a.indexOf(v)===i).sort()),[
  ['authenticated','cacheData.data.AriesCommon.memState','cacheData.data.consumerID'],['status'],['authenticated','cacheData.data.AriesCommon.memState','cacheData.data.consumerID']
 ]);
 for(const request of requests)assert.ok(request.reads!.some(v=>v.path.length===0&&v.kind==='container'));
});

async function synthetic(t:TestContext,body:string){
 const dir=mkdtempSync(join(tmpdir(),'hotel-replay-observer-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));const file=join(dir,'fixture.ts');
 writeFileSync(file,`import test,{type TestContext} from 'node:test';import assert from 'node:assert/strict';import vm from 'node:vm';test('observer input',async()=>{const context=vm.createContext({assert,fetch:async()=>({text:async()=>'{"data":{"value":1},"rows":[null,2]}'})});const fn=vm.runInContext(\`(async function hiltonNativeAccount(){${body}})\`,context);await fn();});`);
 const [fixture]=await originalProviderCases(pathToFileURL(file));assert.ok(fixture);await t.test('original assertions',async ctx=>{await fixture.run(ctx)});return fixture.traces.flatMap(v=>v.requests);
}
test('N3b response witnesses preserve object identity and record missing containers lengths and membership',async t=>{
 const [r]=await synthetic(t,`const raw=await (await fetch('/fixture')).text(),v=JSON.parse(raw);assert.equal(v.data,v.data);assert.equal(v.absent,undefined);assert.equal(Object.getOwnPropertyDescriptor(v,'missing'),undefined);assert.equal(v.rows.length,2);assert.equal(0 in v.rows,true);assert.equal(v.rows[1],2);assert.equal(v.data.value,1);`);assert.ok(r);
 const has=(path:(string|number)[],kind:string)=>r.reads?.some(v=>JSON.stringify(v.path)===JSON.stringify(path)&&v.kind===kind);
 for(const [path,kind]of [[[],'container'],[['data'],'container'],[['rows'],'container'],[['rows'],'length'],[['rows',0],'presence'],[['rows',1],'scalar'],[['absent'],'absent'],[['missing'],'absent']] as const)assert.ok(has([...path],kind),JSON.stringify([path,kind]));
 assert.equal(r.parseOutcome,'valid');assert.equal(r.reads?.find(v=>v.kind==='length')?.value,2);
});
test('N3b response attribution refuses ambiguous identical completed bodies instead of silently losing one witness',async t=>{
 const requests=await synthetic(t,`const first=await (await fetch('/one')).text();await (await fetch('/two')).text();assert.throws(()=>JSON.parse(first),/Ambiguous original JSON response attribution/);`);
 assert.equal(requests.length,2);assert.ok(requests.every(r=>!r.reads&&r.finished));
});
