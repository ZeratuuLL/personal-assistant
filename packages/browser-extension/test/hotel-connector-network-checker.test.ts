import test from 'node:test';
import assert from 'node:assert/strict';
import {assertPublicProjection,assertRequestEnvelope,expectedIhgRedirect} from './fixtures/hotel-provider-network-checks.js';
import {consumedEvidence} from './fixtures/hotel-provider-fetch-evidence.js';
import type {RequestTrace} from './fixtures/hotel-provider-replay.js';
const request=(extra:Partial<RequestTrace>={}):RequestTrace=>({id:'fixture',url:'https://apis.ihg.com/locations/v1/destinations',init:{},chunks:[],finished:true,bodyState:'complete',...extra});

test('network checker rejects extra public paths and raw or canonical private-source reflection',()=>{
    const source=request({source:{key:'KEY_CANARY_DO_NOT_EXPORT_7a6d16f9'}});
    assert.throws(()=>assertPublicProjection('ihg.redirect',source,{public:[{path:['redirectURL'],value:'private-looking-location'}]}),assert.AssertionError);
    assert.doesNotThrow(()=>assertPublicProjection('ihg.destinations',source,{public:[{path:[0,'clarifiedLocation'],value:'Miami'}]}));
    for(const cell of [{path:[0,'private'],value:source.source!.key},{path:[0,'clarifiedLocation'],value:source.source!.key},{path:[0,'searchContext','documentId'],value:'public-looking'}])assert.throws(()=>assertPublicProjection('ihg.destinations',source,{public:[cell]}),assert.AssertionError);
    assert.throws(()=>assertPublicProjection('ihg.destinations',request({source:{key:' ＰＲＩＶＡＴＥ '}}),{public:[{path:[0,'clarifiedLocation'],value:'PRIVATE'}]}),assert.AssertionError);
    const graph=request({init:{body:JSON.stringify({query:'query catalog { hotel { label: name } }'})}});
    assert.doesNotThrow(()=>assertPublicProjection('hilton.catalog',graph,{public:[{path:['data','hotel','name'],responsePath:['data','hotel','label'],value:'Public hotel'}]}));
    for(const cell of [{path:['data','hotel','private'],value:'unregistered'},{path:['data','hotel','name'],responsePath:['data','hotel','wrong'],value:'Public hotel'}])assert.throws(()=>assertPublicProjection('hilton.catalog',graph,{public:[cell]}),assert.AssertionError);
});

test('network checker rejects erased nonempty GraphQL errors and privacy cells even when consumed',()=>{
    const source=request({reads:[{path:['errors'],kind:'length',via:'length',value:1}]});
    const facts=[{id:'graphql.errors-shape',value:'array'},{id:'graphql.error-status',value:'none'},{id:'graphql.errors',value:'true'}];
    const result={public:[],structure:[],identities:[],facts,complete:true,limit:null};
    assert.equal(consumedEvidence('hilton.catalog',source,{errors:[{message:'private'}]},result),1);
    assert.throws(()=>consumedEvidence('hilton.catalog',source,{errors:[{message:'private'}]},{...result,complete:false,limit:'bytes'}),assert.AssertionError);
    assert.throws(()=>consumedEvidence('hilton.catalog',source,{errors:[{message:'private'}]},{...result,facts:facts.map(f=>f.id==='graphql.errors'?{...f,value:'false'}:f)}),assert.AssertionError);
    assert.throws(()=>consumedEvidence('hilton.guest',request({reads:[{path:['data','guest','guestId'],kind:'scalar',via:'get',value:12345678}]}),{data:{guest:{guestId:12345678}}},{...result,identities:[{}],public:[{path:['data','guest','guestId'],value:12345678}]}),assert.AssertionError);
});

test('network checker fixes exact request envelope and independently checks redirect observations',()=>{
    const source=request({init:{headers:{'x-ihg-api-key':'synthetic-private'},body:JSON.stringify({query:'query Example { hotel { name } }',operationName:'Example',variables:{}})}});
    const init={headers:{accept:'application/json','content-type':'application/json','x-ihg-api-key':'synthetic-private'},body:source.init.body};
    assertRequestEnvelope('ihg.catalog',source,init,JSON.parse(source.init.body).query);
    for(const changed of [{...init,headers:{...init.headers,authorization:'extra'}},{...init,body:JSON.stringify({...JSON.parse(init.body),operationName:'Other'})},{...init,body:JSON.stringify({...JSON.parse(init.body),extra:true})}])assert.throws(()=>assertRequestEnvelope('ihg.catalog',source,changed,JSON.parse(source.init.body).query),assert.AssertionError);
    const href='https://www.ihg.com/hotels/us/en/find-hotels/hotel-search?qDest=Miami&opaque=PRIVATE&opaque=other&setPMCookies=true';
    assert.deepEqual(expectedIhgRedirect(href),[{key:'qDest',value:'Miami'},{key:'setPMCookies',value:'true'}]);
    for(const bad of [href+'#',href+'&qDest=Other',href+'&setPMCookies=false',href.replace('www.ihg.com','foreign.example'),href+'&opaque=%FF',href+'&qAdlt=bad%00value'])assert.equal(expectedIhgRedirect(bad),null);
});


test('network checker rejects emitted reward and confidential cash totals before consumed-cell acceptance',()=>{
    const path=['hotels',0,'rateDetails','offers',0,'totalRate','amountAfterTax'],cell={path,value:100};
    const source=request({reads:[{path,value:100,kind:'scalar',via:'get'}]});
    const base={hotels:[{ratePlanDefinitions:[{code:'PUBLIC'}],rateDetails:{offers:[{ratePlanCode:'PUBLIC',availableStatus:'AVAILABLE',totalRate:{amountAfterTax:100}}]}}]};
    assertPublicProjection('ihg.offers',source,{public:[cell]},base);
    for(const kind of ['reward','confidential','missing-plan','conflicting-plan','unavailable']){
        const value:any=structuredClone(base),hotel=value.hotels[0];
        if(kind==='reward')hotel.rateDetails.offers[0].rewardNights={};
        if(kind==='confidential')hotel.ratePlanDefinitions[0].areAmountsConfidential=true;
        if(kind==='missing-plan')hotel.ratePlanDefinitions=[];
        if(kind==='conflicting-plan')hotel.ratePlanDefinitions.push({code:'PUBLIC',isRewardNight:true});
        if(kind==='unavailable')hotel.rateDetails.offers[0].availableStatus='UNAVAILABLE';
        assert.throws(()=>consumedEvidence('ihg.offers',source,value,{public:[cell],structure:[],facts:[],identities:[],complete:true,limit:null}),assert.AssertionError,kind);
    }
});
