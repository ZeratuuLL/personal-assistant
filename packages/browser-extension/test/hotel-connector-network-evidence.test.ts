import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {JSDOM} from 'jsdom';
import {serializeHotelPage} from './fixtures/hotel-page.js';
import {fixtureDeclarations} from './fixtures/hotel-provider-compatibility.js';
import {primitiveFixture,salt,actionId} from './fixtures/hotel-primitives.js';
import {endpoints} from '../src/hotel/connector/security-registry.js';
import {projectCapture} from '../src/hotel/connector/primitives/projection.js';

const native=fixtureDeclarations(new URL('./ihg-public-contract-page.test.ts',import.meta.url),['query','keyCanary','offersPayload','catalogPayload']);
const fact=(r:any,id:string)=>r.facts.find((f:any)=>f.id===id)?.value;
async function project(value:unknown,source:'ihg.offers'|'ihg.catalog'|'ihg.destinations'='ihg.offers') {
    const rule=endpoints[source];return (await projectCapture({value,facts:[],complete:true,limit:null,capturedAt:Date.now(),bytes:JSON.stringify(value).length},{source,projection:rule.projection,identities:[],facts:rule.facts},salt,{kind:'private-result',id:actionId()})).observation;
}

test('R2 GraphQL envelope shape and ordered HTTP-equivalent codes retain local rejection evidence',async()=>{
    // Hilton account-page:429, search-page:487–504, d30a7c4. Real fetch.read,
    // with a valid identity alongside malformed/errors evidence, not a verdict.
    const f=primitiveFixture({provider:'hilton',href:'https://www.hilton.com/en/hilton-honors/login/',html:''});
    try {
        f.win.eval("window.__ENV={DX_GRAPHQL_CLIENT_URI:'/graphql/customer',DX_AUTH_APP_ID_OHW:'fixture-app'}");
        f.win.document.cookie='webGuestMetadata='+encodeURIComponent(JSON.stringify({guestId:'42',webGuestTokenType:'user',userRealm:'guest'}));
        const document=await f.pin();
        for(const errors of [undefined,null,{},'PRIVATE',12,false,[],[{extensions:{code:401}}],[{extensions:{code:'403'}},{extensions:{code:429}}],[{extensions:{code:'429'}},{extensions:{code:'401'}}],...['0401','401 ','401.0','PRIVATE',400].map(code=>[{extensions:{code}}])]) {
            f.win.fetch=async()=>new Response(JSON.stringify({data:{guest:{guestId:'42',hhonors:{hhonorsNumber:'12345678'}}},errors}),{headers:{'content-type':'application/json'}});
            const r=await f.execute('fetch.read',{document,endpoint:'hilton.guest',input:{language:'en'},salt});
            assert.equal(fact(r,'graphql.errors-shape'),errors===undefined?'absent':errors===null?'null':Array.isArray(errors)?'array':typeof errors);
            assert.equal(fact(r,'graphql.errors'),Array.isArray(errors)&&errors.length?'true':'false');
            const codes=Array.isArray(errors)?errors.map(e=>e.extensions.code):[];
            const first=codes.find(c=>[401,403,429,'401','403','429'].includes(c));
            assert.equal(fact(r,'graphql.error-status'),first===undefined?'none':Number(first));
            assert.equal(r.identities.find((v:any)=>v.id==='hilton.member-native').shape,'valid');
            assert.doesNotMatch(JSON.stringify(r),/PRIVATE|12345678/);
        }
    }finally{f.close();}
});

test('R2 IHG whole-identical duplicate plans retain cash totals and conflicting duplicates exclude them',async()=>{
    // Actual offersPayload and duplicate fixture at ihg-public-contract-page:371,
    // 8ba609c. Expected cash total is independent of the connector projection.
    const baseline=native.offersPayload();
    const expected=baseline.hotels[0].rateDetails.offers[0].totalRate;
    assert.ok(Object.keys(expected).length>0);
    for(const kind of ['identical','confidential','reward','name','optional','nested'] as const) {
        const value=native.offersPayload(),plans=value.hotels[0].ratePlanDefinitions,duplicate=structuredClone(plans[0]);
        if(kind==='confidential')duplicate.areAmountsConfidential=true;
        if(kind==='reward')duplicate.isRewardNight=true;
        if(kind==='name')duplicate.name='Conflicting plan';
        if(kind==='optional')duplicate.unreviewed=null;
        if(kind==='nested')duplicate.additionalDescriptions={longRateName:'Conflicting long name'};
        plans.push(duplicate,{});
        const r=await project(value),totals=r.public.filter(c=>c.path.includes('totalRate'));
        assert.equal(totals.length>0,kind==='identical',kind);
        if(kind==='identical')for(const [path,v] of Object.entries({'average.baseAmount':'100','average.basePlusExcludedFeesAmount':'110','average.amountAfterTax':'120','amountAfterTax':'360','feeTaxSubTotals.0.amount':'30','feeTaxSubTotals.0.feeTaxGroups.0.amount':'30'}))assert.equal(totals.find(c=>c.path.slice(6).join('.')===path)?.value,v,path);
    }
});

test('R2 IHG canonicalizes only reviewed prose paths and never repairs correlation values',async()=>{
    // Exact clean() sites in de7e97e search-page; source-shaped reward prose also
    // has CRLF fixtures. Other fields must remain raw or privacy-incomplete.
    const value=native.offersPayload(),hotel=value.hotels[0],offer=hotel.rateDetails.offers[0];
    hotel.productDefinitions[0].description='  Ｒoom\r\n description  ';
    hotel.ratePlanDefinitions[0].name='  Flexible  Rate  ';
    hotel.ratePlanDefinitions[0].providerDescription='  Raw package  ';
    offer.policies.cancellationNoShow.description=' Cancel\r\n before arrival ';
    const r=await project(value);
    const leaf=(suffix:string)=>r.public.find(c=>c.path.join('.').endsWith(suffix))?.value;
    assert.equal(leaf('productDefinitions.0.description'),'Room description');
    assert.equal(leaf('ratePlanDefinitions.0.name'),'  Flexible  Rate  ');
    assert.equal(leaf('ratePlanDefinitions.0.providerDescription'),'  Raw package  ');
    assert.equal(leaf('policies.cancellationNoShow.description'),'Cancel before arrival');
    offer.productUses[0].period.start='2099-11-23\r\n';
    const invalid=await project(value);assert.equal(invalid.complete,false);assert.ok(!invalid.public.some(c=>c.path.join('.').endsWith('period.start')));
    const destination=await project([{clarifiedLocation:'  Miami  '}],'ihg.destinations');assert.equal(destination.public[0]?.value,'  Miami  ');
    const catalog=native.catalogPayload();catalog.data.getHotels.hotelInfo[0].profile.name='  Ｈoliday\r\n Inn  ';
    assert.equal((await project(catalog,'ihg.catalog')).public.find(c=>c.path.at(-1)==='name'&&c.path.includes('profile'))?.value,'Holiday Inn');
});

test('R2 IHG dual-use plan labels preserve raw whitespace and NFKC evidence for the local package filter',async()=>{
    const source=serializeHotelPage(new URL('../src/hotel/providers/ihg/search-page.ts',import.meta.url),'ihgOffersPage');
    const fixtures=fixtureDeclarations(new URL('./ihg-public-contract-page.test.ts',import.meta.url),['query','keyCanary','resolved','month','resultsHref','roomHref','property','page','response'],{JSDOM,vm,TextEncoder});
    for(const field of ['name','longRateName'])for(const [raw,quotes] of [['No  breakfast',0],['No breakfast',1],['Ｎo breakfast',0]] as const) {
        const value=native.offersPayload(),plan=value.hotels[0].ratePlanDefinitions[0];
        if(field==='name')plan.name=raw;else plan.additionalDescriptions={longRateName:raw};
        const f=fixtures.page('<main></main>',fixtures.resultsHref());
        try {
            Object.defineProperty(f.w,'fetch',{value:async()=>fixtures.response(200,value)});
            const legacy=await f.fn(source)(f.w.location.href,f.w.location.href,fixtures.query,fixtures.resolved,fixtures.property);
            assert.equal(legacy.hotel?.quotes.length??0,quotes,field+' '+raw);
            const projected=await project(value);assert.equal(projected.public.find(c=>c.path.includes('ratePlanDefinitions')&&c.path.at(-1)===field)?.value,raw);
        }finally{f.w.close();}
    }
});

test('R2 IHG duplicate-definition comparison exhaustion cannot masquerade as complete evidence',async()=>{
    for(const [kind,size,complete] of [['depth',30,true],['depth',33,false],['nodes',23994,true],['nodes',24001,false]] as const) {
        const value=native.offersPayload(),plans=value.hotels[0].ratePlanDefinitions;
        let extra:any='public';if(kind==='depth')for(let i=0;i<size;i++)extra={next:extra};else extra=Array(size).fill('public');
        plans[0].extra=extra;plans.push(structuredClone(plans[0]));
        const result=project(value);if(complete)assert.equal((await result).complete,true);else await assert.rejects(result,(e:any)=>e.code==='incomplete');
    }
});

test('R2 IHG private context accepts only bounded source-shaped objects and fails before the catalog request',async()=>{
    for(const context of [{destinationsIndexVersion:'v2',documentId:'public-doc'},{},'invented-string',null,[],{cursor:'Bearer private-canary'},{cursor:'https://private.example/'},{cursor:'a'.repeat(16384)}]) {
        const f=primitiveFixture({provider:'ihg',href:'https://www.ihg.com/hotels/us/en/reservation',html:''});
        try {
            f.win.eval("window.APIGEE_ENDPOINT='https://apis.ihg.com/';window.APIGEE_APIKEY_VALUE='private-key';window.IHG_Page={Data:{brand:'6c',country:'us',language:'en',locale:'us/en'}}");
            const document=await f.pin();let calls=0;
            f.win.fetch=async(_url,init)=>{calls++;if(calls===1)return new Response(JSON.stringify([{clarifiedLocation:'Miami',searchContext:context}]),{headers:{'content-type':'application/json'}});assert.deepEqual(JSON.parse(String(init?.body)).variables.detailsInput.destinationsSearchContext,context);return new Response('{}',{headers:{'content-type':'application/json'}})};
            const source=await f.execute('fetch.read',{document,endpoint:'ihg.destinations',input:{destination:'Miami',chainCode:'6c'},salt});
            const request=f.execute('fetch.read',{document,endpoint:'ihg.catalog',input:{detailsInput:{rebrandStartDate:'2099-11-23',geoLocationDistance:{distanceType:'STRAIGHT_LINE',distanceUnit:'MI'},size:120,sortBy:'DISTANCE'}},privateInputs:[{pair:'ihg.search-context',result:source.result,indices:[0]}],salt});
            const valid=!!context&&typeof context==='object'&&!Array.isArray(context)&&(!('cursor'in context));
            if(valid)await request;else await assert.rejects(request,(e:any)=>e.code==='unauthorized-endpoint');
            assert.equal(calls,valid?2:1);assert.doesNotMatch(JSON.stringify(source),/public-doc|private-canary|invented-string|private-key/);
        }finally{f.close();}
    }
});

test('R2 privacy-constrained synthetic prose remains incomplete while equally long ordinary prose is intact',async()=>{
    for(const length of [5013,8192])for(const privateRun of [false,true]) {
        const value=native.offersPayload();const prose=privateRun?'x'.repeat(length):'Refund terms apply. '.repeat(Math.ceil(length/20)).slice(0,length);
        value.hotels[0].rateDetails.offers[0].policies.cancellationNoShow.description=prose;
        const r=await project(value),cell=r.public.find(c=>c.path.join('.').endsWith('policies.cancellationNoShow.description'));
        assert.equal(r.complete,!privateRun);assert.equal(cell?.value,privateRun?undefined:prose.trim());
    }
});

test('R2 exact IHG endpoint JSON readers accept absent MIME while advertised non-JSON stays closed',async()=>{
    // de7e97e search-page source readers and existing missing-MIME body/href
    // fixtures. Source-shaped positives below preserve missing headers exactly.
    const fixtures=fixtureDeclarations(new URL('./ihg-public-contract-page.test.ts',import.meta.url),['query','keyCanary','resolved','month','resultsHref','roomHref','property','page'],{JSDOM,vm,TextEncoder});
    const requests:{url:string;init:any;value:unknown}[]=[];
    for(const name of ['ihgDestinationRedirectPage','ihgCatalogPage','ihgOffersPage']) {
        const source=serializeHotelPage(new URL('../src/hotel/providers/ihg/search-page.ts',import.meta.url),name);
        const page=fixtures.page('<main></main>',name==='ihgDestinationRedirectPage'?'https://www.ihg.com/':fixtures.resultsHref());
        try {
            Object.defineProperty(page.w,'fetch',{value:async(url:string,init:any)=>{
                const path=new URL(url).pathname,value=path.includes('destinations')?[{clarifiedLocation:fixtures.resolved,latitude:25.76,longitude:-80.19}]:path.includes('getRedirect')?{redirectURL:fixtures.resultsHref()}:path.includes('graphql')?native.catalogPayload():native.offersPayload();
                requests.push({url,init,value});const response=new Response(JSON.stringify(value));response.headers.delete('content-type');return response;
            }});
            const args=name==='ihgDestinationRedirectPage'?[page.w.location.href,fixtures.query]:name==='ihgCatalogPage'?[page.w.location.href,fixtures.query,fixtures.resolved,'Holiday Inn',null,0]:[page.w.location.href,page.w.location.href,fixtures.query,fixtures.resolved,fixtures.property];
            assert.equal((await page.fn(source)(...args)).status,'ready',name+' original absent-MIME JSON');
        }finally{page.w.close();}
    }
    const seen=new Set<string>();
    for(const request of requests) {
        const url=new URL(request.url),entry=Object.entries(endpoints).find(([,r])=>r.origin===url.origin&&r.path===url.pathname)!;
        const id=entry[0] as keyof typeof endpoints;if(seen.has(id))continue;seen.add(id);
        const body=request.init.body?JSON.parse(request.init.body):undefined,input=body?.variables??body??Object.fromEntries(url.searchParams);
        const f=primitiveFixture({provider:'ihg',href:'https://www.ihg.com/hotels/us/en/reservation',html:''});
        try {
            f.win.eval("window.APIGEE_ENDPOINT='https://apis.ihg.com/';window.APIGEE_APIKEY_VALUE='private-key';window.IHG_Page={Data:{brand:'6c',country:'us',language:'en',locale:'us/en'}}");const document=await f.pin();
            for(const mime of [null,'','application/json','text/html','text/plain','application/xhtml+xml']) {
                f.win.fetch=async()=>{const response=new Response(JSON.stringify(request.value));if(mime===null)response.headers.delete('content-type');else response.headers.set('content-type',mime);return response};
                const result=await f.execute('fetch.read',{document,endpoint:id,input,salt,...(body?.query?{query:body.query}:{})});
                assert.equal(fact(result,'response.json'),mime===null||mime===''||mime==='application/json'?'true':'false',id+' '+mime);
            }
        }finally{f.close();}
    }
    assert.deepEqual([...seen].sort(),['ihg.catalog','ihg.destinations','ihg.offers','ihg.redirect']);
});
