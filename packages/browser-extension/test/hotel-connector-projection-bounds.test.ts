import test from 'node:test';
import assert from 'node:assert/strict';
import {salt} from './fixtures/hotel-primitives.js';
import {projectCapture} from '../src/hotel/connector/primitives/projection.js';

test('projection preserves absent/null/malformed ancestors and still stops at the frozen node cap',async()=>{
    const result={kind:'private-result' as const,id:'1'.repeat(32)},policy={source:'ihg.offers' as const,projection:{publicPaths:['a.*.b.c','a.*.d.e'],privatePaths:[],maxEntries:24000,maxTextLength:8192},identities:[],facts:[]};
    const capture=(value:unknown)=>({value,facts:[],complete:true,limit:null,capturedAt:1,bytes:1});
    const small=await projectCapture(capture({a:[{},null,7,{b:{c:'public'},d:[] }]}),policy,salt,result);
    assert.deepEqual(small.observation.structure.filter(v=>v.path.length===2).map(v=>v.kind),['object','null','number','object']);
    assert.ok(small.observation.structure.some(v=>v.path.join('.')==='a.0.b'&&v.kind==='absent'));
    assert.ok(!small.observation.structure.some(v=>v.path.join('.')==='a.0.b.c'),'first absence is retained without fabricated descendants');
    const large=await projectCapture(capture({a:Array.from({length:24001},()=>({}))}),policy,salt,result);
    assert.equal(large.observation.complete,false);assert.equal(large.observation.limit,'nodes');assert.ok(large.observation.structure.length<=24000);
});
