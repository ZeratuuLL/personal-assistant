import test from 'node:test';
import assert from 'node:assert/strict';
import {originalProviderCases} from './fixtures/hotel-provider-replay.js';
import {attachPrimitiveFixture,salt} from './fixtures/hotel-primitives.js';
import {projectCapture} from '../src/hotel/connector/primitives/projection.js';

// de7e97e: ihg-public-contract-page.test.ts list-cap acceptance uses empty
// objects after one valid row. No increased response, traversal or export bound.
test('original IHG definition and offer caps retain complete evidence without invented absent descendants',async()=>{
    const b:any={};await originalProviderCases(new URL('./ihg-public-contract-page.test.ts',import.meta.url),{names:['page','offersPayload','resultsHref','query'],into:b});
    let baseline:unknown;
    for(const [list,cap]of [['baseline',0],['productDefinitions',100],['ratePlanDefinitions',100],['offers',1000]]as const){
        const payload=b.offersPayload(),hotel=payload.hotels[0],rows=list==='offers'?hotel.rateDetails.offers:hotel[list];
        if(list!=='baseline')rows.push(...Array.from({length:cap-1},()=>({})));
        const p=b.page('<main></main>',b.resultsHref()),f=attachPrimitiveFixture(p.dom,{provider:'ihg'});let count=0;
        try{
            f.win.fetch=async()=>{count++;return new Response(JSON.stringify(payload),{headers:{'content-type':'application/json'}})};
            const q=b.query,r=await f.execute('fetch.read',{document:await f.pin(),endpoint:'ihg.offers',input:{products:[{productCode:'SR',guestCounts:[{otaCode:'AQC10',count:q.adults},{otaCode:'AQC8',count:0}],startDate:q.checkIn,endDate:q.checkOut,quantity:1}],startDate:q.checkIn,endDate:q.checkOut,hotelMnemonics:['MIABC'],rates:{ratePlanCodes:[{internal:'IVANI'}]},options:{disabilityMode:'ACCESSIBLE_AND_NON_ACCESSIBLE',returnAdditionalRatePlanDescriptions:true,includePackageDetails:true,includeTaxDetails:true}},salt});
            assert.equal(count,1);assert.equal(r.complete,true,list);assert.equal(r.limit,null,list);
            if(list==='baseline')baseline=r.public;else{
                assert.deepEqual(r.public,baseline,list+' preserves all ordinary cash leaves');
                const path=list==='offers'?['hotels',0,'rateDetails','offers']:['hotels',0,list];
                assert.equal(r.structure.find((v:any)=>JSON.stringify(v.path)===JSON.stringify(path))?.length,cap);
                assert.ok(r.structure.length<12000,'no synthetic descendant expansion');
            }
        }finally{f.close()}
    }
});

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
