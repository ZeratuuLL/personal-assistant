import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {originalProviderCases,responseWitness} from './fixtures/hotel-provider-replay.js';
import {assertRequestEvidence,assertHiltonConfiguration} from './fixtures/hotel-provider-evidence.js';
import {assertFetchTrace} from './fixtures/hotel-provider-fetch-evidence.js';

const inventory=JSON.parse(readFileSync(new URL('./fixtures/hotel-provider-inventory.json',import.meta.url),'utf8')) as {browser:Record<string,{sha256:string;cases:{name:string;functions:Record<string,number>;requests:number;responseWitnesses:ReturnType<typeof responseWitness>[]}[]}>};
// Original assertions run in a completed sibling subtest before connector work:
// source mock timers, hooks, globals and TestContext cleanup must not leak into
// the actual fetch.read replay. This intentionally repeats the source callbacks.
for(const [family,expected]of Object.entries(inventory.browser))test('N3b original request evidence / '+family,async t=>{
    const file=new URL('./'+family,import.meta.url);
    assert.equal(createHash('sha256').update(readFileSync(file)).digest('hex'),expected.sha256,'changed fixture requires inventory review');
    const cases=await originalProviderCases(file);
    assert.deepEqual(cases.map(c=>c.name),expected.cases.map(c=>c.name),'closed ordered callback inventory');
    let requests=0,consumed=0;const traces=new Set<string>(),ids=new Set<string>();
    for(const c of cases)await t.test(c.name,async entry=>{
        await entry.test('original assertions',c.options,async legacy=>{await c.run(legacy)});
        await entry.test('issued requests and consumed evidence',async()=>{
            const witness=expected.cases[cases.indexOf(c)]!;const counts:Record<string,number>={};for(const trace of c.traces)counts[trace.name]=(counts[trace.name]??0)+1;
            assert.deepEqual(counts,witness.functions,'every original page invocation must be observed');
            assert.equal(c.traces.reduce((n,trace)=>n+trace.requests.length,0),witness.requests,'every original fetch must be observed');
            assert.deepEqual(c.traces.flatMap(trace=>trace.requests.map(responseWitness)),witness.responseWitnesses,'every response must retain its reviewed parse/read-kind witnesses');
            for(const trace of c.traces){
                assert.equal(trace.caseId,c.id);assert.ok(!traces.has(trace.id));traces.add(trace.id);
                for(const request of trace.requests){assert.ok(!ids.has(request.id));ids.add(request.id);await assertRequestEvidence(trace,request);}
                await assertHiltonConfiguration(trace);
                const checked=await assertFetchTrace(trace);assert.equal(checked.requests,trace.requests.length,'every issued request checked exactly once');requests+=checked.requests;consumed+=checked.consumed;
            }
        });
        // Traces include raw synthetic fixture bodies. Do not retain the full
        // 311-case corpus or emit it in ordinary test logs.
        c.traces.length=0;
    });
    assert.equal(requests,ids.size);t.diagnostic(JSON.stringify({requests,consumed}));
});
