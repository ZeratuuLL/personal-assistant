import test from 'node:test';
import assert from 'node:assert/strict';
import {primitiveFixture,salt} from './fixtures/hotel-primitives.js';

const setup=()=>{
    const f=primitiveFixture({provider:'ihg',href:'https://www.ihg.com/hotels/us/en/reservation',html:''});
    f.win.eval("window.APIGEE_ENDPOINT='https://apis.ihg.com/';window.APIGEE_APIKEY_VALUE='FIRST_PRIVATE_KEY';window.IHG_Page={Data:{brand:'6c',country:'us',language:'en',locale:'us/en'}}");return f;
};
const input={detailsInput:{rebrandStartDate:'2099-11-23',geoLocationDistance:{distanceType:'STRAIGHT_LINE',distanceUnit:'MI'},size:120,sortBy:'DISTANCE'}};
const json=(v:unknown)=>new Response(JSON.stringify(v),{headers:{'content-type':'application/json'}});
const destination=(f:ReturnType<typeof setup>,document:any,continuation=true)=>f.execute('fetch.read',{document,endpoint:'ihg.destinations',input:{destination:'Miami',chainCode:'6c'},salt,...(continuation?{continuation:'ihg.destinations-catalog' as const}:{})});
const catalog=(f:ReturnType<typeof setup>,document:any,result:any)=>f.execute('fetch.read',{document,endpoint:'ihg.catalog',input,salt,configurationSource:result});

test('R2 IHG continuation never retains invalid or oversized initial configuration or falls back after an uncertain successor',async()=>{
    for(const kind of ['endpoint','oversized-key','getter','lost-successor'] as const) {
        const f=setup();let calls=0;
        try {
            if(kind==='endpoint')f.win.eval("window.APIGEE_ENDPOINT='https://other.example/'");
            if(kind==='oversized-key')f.win.eval("window.APIGEE_APIKEY_VALUE='x'.repeat(4097)");
            if(kind==='getter')Object.defineProperty(f.win,'APIGEE_APIKEY_VALUE',{get(){throw Error('private getter must not run')}});
            f.win.fetch=async()=>{calls++;if(calls===2)throw Error('private lost reply');return json([{clarifiedLocation:'Miami'}])};
            const document=await f.pin();
            if(kind!=='lost-successor'){await assert.rejects(destination(f,document),(e:any)=>e.code==='unauthorized-endpoint');assert.equal(calls,0);}
            else {const source=await destination(f,document);await assert.rejects(catalog(f,document,source.result),(e:any)=>e.code==='network-error');await assert.rejects(catalog(f,document,source.result),(e:any)=>e.code==='unauthorized-endpoint');assert.equal(calls,2);}
        }finally{f.close();}
    }
});

test('R2 IHG request keys cannot be reflected through source or successor public text',async()=>{
    for(const continuation of [false,true])for(const label of ['k9q7v2m4','Hotel k9q7v2m4 Miami','Miami']) {
        const f=setup();try {
            (f.win as any).APIGEE_APIKEY_VALUE='k9q7v2m4';const document=await f.pin();
            f.win.fetch=async()=>json([{clarifiedLocation:label}]);
            const source=await destination(f,document,continuation);assert.equal(source.complete,label==='Miami');assert.doesNotMatch(JSON.stringify(source),/k9q7v2m4/);
            // A fresh valid source provides the successor provenance. A rejected
            // reflected source never gains continuation authority.
            f.win.fetch=async()=>json([{clarifiedLocation:'Miami'}]);const valid=await destination(f,document,continuation);
            f.win.fetch=async()=>json({data:{getHotels:{hotelInfo:[{profile:{name:label}}]}}});
            const next=continuation?await catalog(f,document,valid.result):await f.execute('fetch.read',{document,endpoint:'ihg.catalog',input,salt});
            assert.equal(next.complete,label==='Miami');assert.doesNotMatch(JSON.stringify(next),/k9q7v2m4/);
        }finally{f.close();}
    }
});


test('R2 IHG private request keys remain excluded through display normalization and header trimming',async()=>{
    for(const key of ['k9q7v2m4 ','k9q7\u00a0v2m4'])for(const embedded of [false,true]) {
        const f=setup();try {
            (f.win as any).APIGEE_APIKEY_VALUE=key;const document=await f.pin();
            const normalized=key.normalize('NFKC').replace(/\s+/g,' ').trim();
            for(const reflected of [key,normalized]){
                f.win.fetch=async()=>json([{clarifiedLocation:'Miami'}]);const source=await destination(f,document);
                f.win.fetch=async()=>json({data:{getHotels:{hotelInfo:[{profile:{name:embedded?'Hotel '+reflected+' Miami':reflected}}]}}});
                const result=await catalog(f,document,source.result);
                assert.equal(result.complete,false);assert.ok(!result.public.some((cell:any)=>typeof cell.value==='string'&&cell.value.includes(normalized)));
            }
        }finally{f.close();}
    }
});


test('R2 IHG exact effective HTTP header value stays private without display normalization',async()=>{
    for(const key of [' k9q7  v2m4 ',' \u00a0k9q7  v2m4\u00a0 '])for(const embedded of [false,true]) {
        const f=setup();try {
            (f.win as any).APIGEE_APIKEY_VALUE=key;const document=await f.pin();let actual='';
            f.win.fetch=async(_url,init)=>{actual=new Headers(init?.headers).get('x-ihg-api-key')!;return json([{clarifiedLocation:embedded?'Hotel '+actual+' Miami':actual}])};
            const result=await destination(f,document);assert.equal(result.complete,false);assert.ok(!result.public.some((cell:any)=>typeof cell.value==='string'&&cell.value.includes(actual)));
        }finally{f.close();}
    }
});
