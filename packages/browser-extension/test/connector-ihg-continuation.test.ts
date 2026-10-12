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

test('R2 IHG one destinations-to-catalog continuation retains the original validated private snapshot',async()=>{
    // Original source-shaped mutation at ihg-public-contract-page:169–177,
    // de7e97e: globals change after destinations, catalog uses the first key.
    const f=setup();let calls=0;
    try {
        const document=await f.pin();f.win.fetch=async(url,init)=>{
            calls++;assert.equal(new Headers(init?.headers).get('ihg-language'),'en-US');assert.equal(new Headers(init?.headers).get('content-type'),'application/json; charset=UTF-8');assert.equal(new URL(String(url)).origin,'https://apis.ihg.com');assert.equal((init?.headers as any)['x-ihg-api-key'],'FIRST_PRIVATE_KEY');
            if(calls===1){f.win.eval("window.APIGEE_ENDPOINT='https://other.example/';window.APIGEE_APIKEY_VALUE='LATER_PRIVATE_KEY'");return json([{clarifiedLocation:'Miami',searchContext:{documentId:'public-doc'}}]);}
            assert.deepEqual(JSON.parse(String(init?.body)).variables.detailsInput.destinationsSearchContext,{documentId:'public-doc'});return json({data:{getHotels:{hotelInfo:[]}}});
        };
        const source=await destination(f,document);
        const result=await f.execute('fetch.read',{document,endpoint:'ihg.catalog',input,salt,configurationSource:source.result,privateInputs:[{pair:'ihg.search-context',result:source.result,indices:[0]}]});
        assert.equal(result.complete,true);assert.equal(calls,2);assert.doesNotMatch(JSON.stringify([source,result]),/FIRST_PRIVATE|LATER_PRIVATE|other.example|public-doc/);
        await assert.rejects(catalog(f,document,source.result),(e:any)=>e.code==='unauthorized-endpoint');assert.equal(calls,2);
    }finally{f.close();}
});

test('R2 IHG continuation refuses wrong provenance sink operation document epoch and expired snapshots',async t=>{
    for(const kind of ['unregistered','wrong-source','wrong-sink','other-operation','other-document','epoch','expired'] as const) {
        const f=setup();let calls=0;f.win.fetch=async()=>{calls++;return json([{clarifiedLocation:'Miami'}])};
        try {
            const document=await f.pin();const source=kind==='wrong-source'?await f.execute('sdk.read',{document,operation:'ihg.configuration',salt}):await destination(f,document,kind!=='unregistered');
            let request:Promise<any>;
            if(kind==='wrong-sink')request=f.execute('fetch.read',{document,endpoint:'ihg.destinations',input:{destination:'Miami',chainCode:'6c'},salt,configurationSource:source.result});
            else if(kind==='other-operation'){const other=setup();try{const d=await other.pin();await assert.rejects(catalog(other,d,source.result),(e:any)=>e.code==='unauthorized-endpoint');}finally{other.close();}continue;}
            else if(kind==='other-document'){f.replaceDocument();request=catalog(f,document,source.result);}
            else if(kind==='epoch'){f.setEpoch('9'.repeat(32));request=catalog(f,document,source.result);}
            else if(kind==='expired'){const now=Date.now();t.mock.method(Date,'now',()=>now+30000);request=catalog(f,document,source.result);}
            else request=catalog(f,document,source.result);
            await assert.rejects(request,(e:any)=>['unauthorized-endpoint','ownership-mismatch','document-changed','stale-handle'].includes(e.code),kind);
            assert.equal(calls,kind==='wrong-source'?0:1,kind+' no successor fetch');
        }finally{t.mock.restoreAll();f.close();}
    }
});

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

test('R2 IHG continuation expiry survives a delayed injection and expires during the successor request',async()=>{
    for(const phase of ['injection','response'] as const) {
        const f=setup();let calls=0,expiry=0;
        try {
            const execute=f.api.scripting.executeScript.bind(f.api.scripting);
            f.api.scripting.executeScript=(async(script:any)=>{
                const request=script.args?.[0];if(script.func.name==='captureHotelRead'){
                    if(request.source==='ihg.destinations')expiry=request.deadline;
                    if(request.source==='ihg.catalog'){assert.equal(request.deadline,expiry);if(phase==='injection')Object.defineProperty(f.win.Date,'now',{value:()=>expiry+1});}
                }
                return execute(script);
            }) as typeof f.api.scripting.executeScript;
            f.win.fetch=async()=>{calls++;if(calls===2)Object.defineProperty(f.win.Date,'now',{value:()=>expiry+1});return json([{clarifiedLocation:'Miami'}])};
            const document=await f.pin(),source=await destination(f,document);
            await assert.rejects(catalog(f,document,source.result),(e:any)=>e.code==='timeout');assert.equal(calls,phase==='injection'?1:2);
        }finally{f.close();}
    }
});

test('R2 IHG catalog snapshot enforces its source key length boundary before either request',async()=>{
    for(const key of ['k'.repeat(7),'k'.repeat(8),'k'.repeat(512),'k'.repeat(513),' '.repeat(8),'\u00a0'.repeat(8)]) {
        const f=setup();let calls=0;
        try {
            (f.win as any).APIGEE_APIKEY_VALUE=key;const document=await f.pin();
            f.win.fetch=async()=>{calls++;return json([{clarifiedLocation:'Miami'}])};
            if(key.length===7||key.length===513||!key.trim()){await assert.rejects(destination(f,document),(e:any)=>e.code==='unauthorized-endpoint');assert.equal(calls,0);}
            else{const source=await destination(f,document);await catalog(f,document,source.result);assert.equal(calls,2);}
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
