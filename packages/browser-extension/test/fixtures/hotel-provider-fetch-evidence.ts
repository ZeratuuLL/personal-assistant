import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {primitiveFixture,salt} from './hotel-primitives.js';
import {endpointFor,publicInput,rawText,expectedPublicValue} from './hotel-provider-evidence.js';
import {endpoints} from '../../src/hotel/connector/security-registry.js';
import {validateReadDocument} from '../../src/hotel/connector/graphql-policy.js';
import {readDocumentPolicies,readDocuments} from '../../src/hotel/connector/graphql-registry.js';
import {assertPublicProjection,assertRequestEnvelope,expectedIhgRedirect,excludedOfferTotal,fixturePublicLeaf} from './hotel-provider-network-checks.js';
import type {PageTrace,RequestTrace} from './hotel-provider-replay.js';

const get=(v:any,path:(string|number)[])=>path.reduce((v,k)=>v?.[k],v);
const fact=(r:any,id:string)=>r.facts.find((f:any)=>f.id===id)?.value;
const canonicalPath=(p:(string|number)[])=>p.map(v=>typeof v==='number'?'*':v).join('.');
const metadata=(raw:unknown)=>{try{const item=String(raw).split(';').find(s=>s.trim().startsWith('webGuestMetadata='));return item?JSON.parse(decodeURIComponent(item.trim().slice(17))):undefined}catch{return undefined}};
const shape=(v:unknown)=>v===undefined?'absent':v===null?'null':Array.isArray(v)?'array':typeof v;
const unsafe=(v:unknown)=>typeof v==='string'&&(v.length>8192||/[\x00-\x1f\x7f<>]|\bbearer\s|(?:api[_-]?key|access[_-]?token|refresh[_-]?token|secret|authorization|password|passcode|credential|username)\s*[:=]|https?:\/\/|\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+|\b(?:token|secret|password|passcode|credential)\b|\b(?:member|account|consumer|guest|loyalty)[\s_-]*(?:id|number|no\.?)[\s:=#]+\S+|\b[A-Za-z0-9_-]{40,}\b|[A-Za-z0-9.+_-]@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/i.test(v));

/** An independent consumed-path inventory: these malformed containers are local
 * rejection evidence, not newly authorized scalar text. All other consumed
 * scalars must have their exact public cell or a named private/fact disposition. */
const structural = new Set([
    '', 'data.hotel.shopAvail','data.hotel.shopAvail.roomTypes','data.hotel.shopAvail.roomTypes.*',
    'data.hotel.shopAvail.roomTypes.*.roomOnlyRates','data.hotel.shopAvail.roomTypes.*.redemptionRoomRates',
    'hotels.*.productDefinitions','hotels.*.ratePlanDefinitions','hotels.*.rateDetails','hotels.*.rateDetails.offers',
    'hotels.*.rateDetails.offers.*.rewardNights.pointsCash.options',
]);
function assertIdentity(observation:any,id:string,values:unknown[],kind:'member'|'guest'|'consumer') {
    const present=values.filter(v=>v!==undefined),normalize=(v:unknown)=>{
        if(kind!=='consumer')return (typeof v==='string'||typeof v==='number'&&Number.isSafeInteger(v)&&v>0)&&(kind==='guest'?/^[1-9][0-9]{0,31}$/:/^[0-9]{4,32}$/).test(String(v))?String(v):null;
        return typeof v==='string'&&v.length>0&&v.length<=64&&!/[\x00-\x1f\x7f]/.test(v)?v:null;
    };
    const normalized=present.map(normalize),expected=!present.length?'absent':normalized.some(v=>v===null)?'invalid':new Set(normalized).size!==1?'conflict':'valid';
    const actual=observation.identities.find((v:any)=>v.id===id);assert.ok(actual,id+' identity evidence');assert.equal(actual.shape,expected,id);
    if(expected==='valid')assert.equal(actual.digest,createHash('sha256').update(salt+'\0'+normalized[0]).digest('hex'),id+' exact salted digest');
    else assert.equal(actual.digest,null,id+' no invalid digest');
}

export function consumedEvidence(id:string,request:RequestTrace,value:any,r:any) {
    let checked=0,excluded=false;
    assertPublicProjection(id,request,r,value);
    for(const cell of r.public){assert.ok(!unsafe(cell.value),id+' forbidden public value');assert.ok(!['hilton.guest','marriott.session','marriott.identity'].includes(id),id+' account paths are private');assert.ok(!cell.path.includes('searchContext'),id+' search context is private');}
    for(const originalRead of request.reads??[]) {
        const read=originalRead.kind==='presence'?{...originalRead,value:get(value,originalRead.path),kind:get(value,originalRead.path)!==null&&typeof get(value,originalRead.path)==='object'?'container' as const:'scalar' as const}:originalRead;
        if(originalRead.kind==='presence'){const parent=get(value,read.path.slice(0,-1));assert.equal(originalRead.value,!!parent&&Object.hasOwn(parent,read.path.at(-1)!));}
        const key=JSON.stringify(read.path),path=canonicalPath(read.path),cell=r.public.find((c:any)=>JSON.stringify(c.responsePath??c.path)===key);
        const state=r.structure.find((c:any)=>JSON.stringify(c.responsePath??c.path)===key);
        const expected=expectedPublicValue(id,read.path,read.value);
        if(id==='hilton.guest'&&['data.guest.guestId','data.guest.hhonors.hhonorsNumber'].includes(path)){assert.ok(r.identities.length);checked++;continue;}
        if(id==='marriott.session'&&['data.consumerID','cacheData.data.consumerID'].includes(path)){assert.ok(r.identities.length);const v=read.value,expected=v===undefined?'absent':v===null?'null':typeof v==='string'?v===''?'empty':v.length<=64&&!/[\x00-\x1f\x7f]/.test(v)?'string':'other':typeof v==='number'?'number':'other';assert.equal(fact(r,path.startsWith('cache')?'session.cache-consumer-class':'session.data-consumer-class'),expected);checked++;continue;}
        if(path==='errors'||path.startsWith('errors.*')){assert.equal(fact(r,'graphql.errors-shape'),shape(value.errors));assert.equal(fact(r,'graphql.errors'),Array.isArray(value.errors)&&value.errors.length>0?'true':'false');const code=Array.isArray(value.errors)?value.errors.map((error:any)=>error?.extensions?.code).find((code:unknown)=>[401,403,429,'401','403','429'].includes(code as any)):undefined;assert.equal(fact(r,'graphql.error-status'),code===undefined?'none':Number(code));checked++;continue;}
        if(id==='marriott.session'&&['authenticated','data.AriesCommon.memState','cacheData.data.AriesCommon.memState'].includes(path)){assert.equal(fact(r,path==='authenticated'?'session.authenticated':path.startsWith('cache')?'session.cache-mem-state':'session.data-mem-state'),path==='authenticated'?(read.value===true?'true':read.value===false?'false':read.value===undefined?'absent':'other'):read.value===undefined?'absent':read.value==='authenticated'?'authenticated':['remembered','REMEMBERED_STATE'].includes(read.value as any)?'remembered':['unauthenticated','UNAUTHENTICATED'].includes(read.value as any)?'unauthenticated':'other');checked++;continue;}
        if(id==='marriott.session'&&/^(?:data|cacheData\.data)\.AriesCommon$/.test(path)){const raw=read.value&&typeof read.value==='object'&&!Array.isArray(read.value)?(read.value as any).memState:undefined;assert.equal(fact(r,path.startsWith('cache')?'session.cache-mem-state':'session.data-mem-state'),raw===undefined?'absent':raw==='authenticated'?'authenticated':['remembered','REMEMBERED_STATE'].includes(raw)?'remembered':['unauthenticated','UNAUTHENTICATED'].includes(raw)?'unauthenticated':'other');checked++;continue;}
        if(id==='marriott.identity'&&path==='status'){assert.equal(fact(r,'identity.status'),read.value===undefined?'absent':typeof read.value==='string'&&read.value.toLowerCase()==='success'?'success':'other');checked++;continue;}
        if(id==='ihg.redirect'&&path==='redirectURL'){assert.equal(state?.kind,shape(read.value));checked++;continue;}
        if(id==='ihg.destinations'&&/^\*\.searchContext(?:\.|$)/.test(path)){assert.ok(!r.public.some((c:any)=>c.path.includes('searchContext')));checked++;continue;}
        if(read.kind==='length'&&state){assert.equal(state.kind,'array');assert.equal(state.length,read.value);checked++;continue;}
        // The reviewed original rooms query selects only cxl/guar codes on
        // the Honors child. Source refundable() still tests these absent flags.
        if(id==='hilton.rooms'&&read.value===undefined&&/^data\.hotel\.shopAvail\.roomTypes\.\*\.roomOnlyRates\.\*\.hhonorsDiscountRate\.guarantee\.(nonRefundable|isAfterCxlDeadline|depositRequired)$/.test(path)){const graph=validateReadDocument(JSON.parse(request.init.body).query,readDocumentPolicies('hilton.rooms'));assert.ok(graph);assert.ok(!graph.fields.some(field=>field.path===path.replace(/^data\./,'').replace(/\.\*/g,'')),'absence comes from the exact validated query');assert.equal(cell,undefined);checked++;continue;}
        if(read.kind==='absent'&&['toJSON','then'].includes(String(read.path.at(-1)))){assert.equal(read.value,undefined);checked++;continue;}
        if(state&&(read.kind==='container'||read.value===null||read.value===undefined||structural.has(path))){assert.equal(state.kind,shape(read.value));checked++;continue;}
        if(state&&(unsafe(expected)||typeof expected==='string'&&id.startsWith('hilton.')&&(/(?:^|\.)(?:ratePlanCode|roomTypeCode)$/.test(path)?/[0-9]{8,}/.test(expected):/\b[0-9]{8,}\b/.test(expected)&&/(?:Name|Desc|description|redemptionType)$/.test(path)))){assert.equal(cell,undefined,id+' forbidden public leaf '+path);assert.equal(r.complete,false,id+' privacy exclusion '+path);excluded=true;checked++;continue;}
        if(id.startsWith('hilton.')&&state&&/(?:^|\.)(?:ratePlanCode|roomTypeCode)$/.test(path)&&read.value!==null&&read.value!==undefined&&!(typeof read.value==='string'&&/^[A-Za-z0-9_-]{1,32}$/.test(read.value)&&!/[0-9]{8,}/.test(read.value))){assert.equal(cell,undefined);assert.equal(r.complete,false);excluded=true;checked++;continue;}
        if(id.startsWith('hilton.')&&state&&(/(?:nonRefundable|isAfterCxlDeadline|confidentialRates)$/.test(path)&&![null,true,false].includes(read.value as any)||/currencyCode$/.test(path)&&read.value!==null&&!/^[A-Z]{3}$/.test(String(read.value)))){assert.equal(cell,undefined);assert.equal(r.complete,false);excluded=true;checked++;continue;}
        if(cell){assert.deepEqual(cell.value,expected,id+' required consumed public leaf '+path);checked++;continue;}
        // Reward/confidential offer totals are intentionally excluded. Their
        // flags and exact structural kinds remain available to local readers.
        if(id==='ihg.offers'&&path.includes('.totalRate.')) {
            assert.ok(excludedOfferTotal(value,read.path),'missing ordinary cash total '+path);checked++;continue;
        }
        assert.fail(id+' has no explicit consumed-evidence disposition: '+path+' ('+shape(read.value)+')');
    }
    // The native reader can stop on an earlier local guard before consuming a
    // later policy leaf. Privacy still excludes that source-shaped leaf. Its
    // raw value and independently classified exclusion, not complete itself,
    // establish why this otherwise fully captured response is incomplete.
    for(const state of r.structure){
        const raw=get(value,state.responsePath??state.path),path=canonicalPath(state.path),expected=expectedPublicValue(id,state.path,raw);
        if(['object','array'].includes(state.kind)&&fixturePublicLeaf(id,request,state.responsePath??state.path)){
            assert.ok(!r.public.some((cell:any)=>JSON.stringify(cell.responsePath??cell.path)===JSON.stringify(state.responsePath??state.path)));excluded=true;
        }
        if(!['string','number','boolean'].includes(state.kind))continue;
        const rejected=unsafe(expected)||id.startsWith('hilton.')&&typeof expected==='string'&&(/(?:^|\.)(?:ratePlanCode|roomTypeCode)$/.test(path)?/[0-9]{8,}/.test(expected):/\b[0-9]{8,}\b/.test(expected)&&/(?:Name|Desc|description|redemptionType)$/.test(path));
        if(rejected&&!['hilton.guest','marriott.session','marriott.identity','ihg.redirect'].includes(id)&&!path.includes('searchContext')&&!path.endsWith('rateCategoryToken')){
            assert.ok(!r.public.some((cell:any)=>JSON.stringify(cell.responsePath??cell.path)===JSON.stringify(state.responsePath??state.path)),id+' excluded unconsumed leaf '+path);excluded=true;
        }
    }
    assert.equal(r.complete,!excluded,id+' independently classified completeness; absent scalar paths: '+JSON.stringify(r.structure.filter((v:any)=>['string','number','boolean'].includes(v.kind)&&!r.public.some((c:any)=>JSON.stringify(c.responsePath??c.path)===JSON.stringify(v.responsePath??v.path))).map((v:any)=>[v.responsePath??v.path,v.kind])));
    assert.equal(r.limit,excluded?'bytes':null,id+' independently classified bound');
    return checked;
}

/** Replay the issued request and actually consumed bytes through fetch.read.
 * Source IDs bind private pairs to this one legacy context. No response-derived
 * identity, synthetic EOF, or accepted result is used to manufacture inputs. */
export async function assertFetchTrace(trace:PageTrace) {
    if(!trace.requests.length)return {requests:0,consumed:0};
    const provider=trace.name.startsWith('hilton')?'hilton':trace.name.startsWith('ihg')?'ihg':'marriott';
    const href=trace.href??trace.origin!+trace.pathname!;
    const f=primitiveFixture({provider,href,html:'',extended:true});let consumed=0,requests=0;
    try {
        const document=await f.pin();let destinations:{value:any,result:any}|undefined;
        for(const original of trace.requests) {
            const request={...original,response:original.response,url:new URL(original.url,href).href},id=endpointFor(request),rule=endpoints[id];
            const body=request.init.body?JSON.parse(request.init.body):undefined,variables=body?.variables;
            const input=publicInput(id,request);assert.equal(rule.input.check(input),true,id+' original input');
            let cookie=request.source?.cookie;
            if(provider==='hilton') {
                assert.equal(typeof cookie,'string','original cookie getter/data must be captured');
                const application=trace.args[0];
                assert.ok(request.source?.env||trace.name==='hiltonNativeAccount','only native account has an independently validated application prerequisite');
                const env=request.source?.env??(application==='auth'?{DX_GRAPHQL_CLIENT_URI:'/graphql/customer',DX_AUTH_APP_ID_OHW:'fixture-app'}:application==='guests'?{APP_NAME:'dx_guests_app',DX_GRAPHQL_CLIENT_URI:'/graphql/customer',DX_AUTH_API_CUSTOMER_APP_ID:'fixture-app'}:{APP_NAME:'dx_shop_search_app',DX_GRAPHQL_CLIENT_URI:'/graphql/customer',BROWSER_DX_GQL_URI:'/graphql/customer',DX_AUTH_API_CUSTOMER_APP_ID:'fixture-app'});
                f.win.eval('window.__ENV='+JSON.stringify(env));Object.defineProperty(f.win.document,'cookie',{configurable:true,get:()=>cookie});
                if(variables?.cacheId){
                    assert.ok(request.source&&Object.hasOwn(request.source,'cache'),'original cache source');
                    const cache=request.source.cache;assert.ok(cache===null||typeof cache==='string');
                    if(cache!==null)f.win.sessionStorage.setItem('ohwCacheId',cache);
                    else{assert.equal(typeof request.source.uuid,'string');Object.defineProperty(f.win.crypto,'randomUUID',{configurable:true,value:()=>request.source!.uuid});}
                }
            }else if(provider==='ihg')f.win.eval('window.IHG_Page='+JSON.stringify(request.source?.ihg)+';window.APIGEE_ENDPOINT='+JSON.stringify(request.source?.apigee)+';window.APIGEE_APIKEY_VALUE='+JSON.stringify(request.source?.key));
            const privateInputs:any[]=[];
            if(id==='ihg.catalog'&&variables.detailsInput.destinationsSearchContext!==undefined) {
                assert.ok(destinations,'same-context destination capture');
                const index=destinations.value.findIndex((row:any)=>JSON.stringify(row.searchContext)===JSON.stringify(variables.detailsInput.destinationsSearchContext));assert.ok(index>=0);
                privateInputs.push({pair:'ihg.search-context',result:destinations.result,indices:[index]});
            }
            const query=id==='hilton.guest'?readDocuments['hilton.guest']:body?.query;
            let calls=0, callbackError:unknown,replayStatus:number|undefined,replayRedirected:boolean|undefined,replayType:string|undefined,replayUrl:string|undefined;
            f.win.fetch=async(url,init)=>{
                calls++;try{if(provider==='hilton')assert.equal(String(url),request.url,id+' exact request URL');else{const actualUrl=new URL(String(url)),expectedUrl=new URL(request.url);assert.equal(actualUrl.origin+actualUrl.pathname,expectedUrl.origin+expectedUrl.pathname);assert.deepEqual([...actualUrl.searchParams].sort(),[...expectedUrl.searchParams].sort(),id+' exact query pairs');}assert.equal(init?.method,request.init.method??'GET',id+' exact original method');assert.equal(init?.credentials,request.init.credentials);assert.equal(init?.redirect,'error');assert.equal(init?.cache,'no-store');
                assertRequestEnvelope(id,request,init!,query);
                if(Object.hasOwn(request,'afterCookie'))cookie=request.afterCookie;
                if(request.afterHref&&request.afterHref!==f.win.location.href)f.dom.reconfigure({url:request.afterHref});
                if(request.afterOrigin&&request.afterOrigin!==f.win.location.origin)f.dom.reconfigure({url:request.afterOrigin+f.win.location.pathname+f.win.location.search});
                if(request.error)throw Error('fixture transport error');
                const chunks=request.text===undefined?request.chunks:[new TextEncoder().encode(request.text)];let next=0;
                // Unread bytes are unavailable evidence. Only captured bytes
                // enter the stream; a missing EOF is a read error, never success.
                const stream=request.bodyState==='unread'&&request.response?request.response.body:request.bodyState==='absent'?null:new ReadableStream<Uint8Array>({pull(controller){if(next<chunks.length)controller.enqueue(chunks[next++]!);else if(request.finished)controller.close();else controller.error(Error('fixture body not completely consumed'));}});
                return {get status(){replayStatus=request.response?.status??request.status;return replayStatus},get redirected(){return replayRedirected=request.response?.redirected??request.redirected},get url(){return replayUrl=request.response?.url??request.responseUrl},get type(){return replayType=request.response?.type??request.responseType},get headers(){return request.response?.headers??new Headers(request.headers)},body:stream} as Response;}catch(e){callbackError=e;throw e;}
            };
            let r:any,error:any;
            try{r=await f.execute('fetch.read',{document,endpoint:id,input,salt,...(query?{query}:{}),...(privateInputs.length?{privateInputs}:{}),...(trace.name==='ihgCatalogPage'&&id==='ihg.destinations'?{continuation:'ihg.destinations-catalog' as const}:{}),...(trace.name==='ihgCatalogPage'&&id==='ihg.catalog'&&destinations?{configurationSource:destinations.result}:{}),maxBodyBytes:rule.maxBodyBytes})}catch(e){error=e}
            if(callbackError instanceof assert.AssertionError)throw callbackError;
            assert.equal(calls,1,id+' one actual fetch');requests++;
            if(error) {
                const length=request.headers?.['content-length'],badLength=rule.contentLength!=='streamed-only'&&length!==undefined&&(!/^\d+$/.test(length)||Number(length)>rule.maxBodyBytes);
                let malformedUTF8=false;try{if(request.text===undefined)new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(request.chunks))}catch{malformedUTF8=true;}
                const bytes=request.chunks.reduce((n,c)=>n+c.byteLength,0)+(request.text===undefined?0:new TextEncoder().encode(request.text).length);
                let malformedMetadata=false;if(typeof request.afterCookie==='string'){const parts=request.afterCookie.split(';').map(v=>v.trim()).filter(v=>v.startsWith('webGuestMetadata='));if(parts.length===1)try{JSON.parse(decodeURIComponent(parts[0]!.slice(17)))}catch{malformedMetadata=true;}}
                const changed=request.afterHref&&request.afterHref!==href||request.afterOrigin&&request.afterOrigin!==new URL(href).origin;
                const expected=changed?'document-changed':replayRedirected||replayType==='opaqueredirect'||replayStatus!>=300&&replayStatus!<400||replayUrl&&replayUrl!==request.url?'redirect-refused':badLength||bytes>rule.maxBodyBytes?'oversized':request.error||!request.finished||malformedUTF8||malformedMetadata?'network-error':undefined;
                assert.equal(error.code,expected,id+' explicit transport disposition');continue;
            }
            if(provider==='hilton'&&request.status===undefined){
                // The original reader stopped at its post-request metadata
                // guard before status/body. The connector may observe the real
                // fixture response, but must retain contradictory identity.
                assert.equal(provider,'hilton');assert.ok(Object.hasOwn(request,'afterCookie'));
                assert.equal(fact(r,'http.status'),request.response!.status);
                assert.equal(fact(r,'metadata.before-after-equal'),'different');
                assert.ok(r.identities.every((i:any)=>i.shape!=='valid'&&i.digest===null));
                // A pricing response may retain public cells despite a failed
                // account-continuity fact. The source consumed no response body
                // here; it establishes no additional consumed-leaf obligation.
                // Identity remains contradictory, so no local candidate exists.
                assertPublicProjection(id,request,r);for(const cell of r.public)assert.ok(!unsafe(cell.value));assert.equal(r.complete,true);assert.equal(r.limit,null);continue;
            }
            assert.equal(fact(r,'http.status'),request.status??replayStatus,id+' status');
            const observedStatus=request.status??replayStatus;
            const statusOnly=(provider==='ihg'?observedStatus!<200||observedStatus!>=300:observedStatus!==200)||provider==='hilton'&&request.headers?.['dx-completeness']==='0';
            if(statusOnly){assert.equal(r.complete,true);assert.equal(r.limit,null);assert.equal(fact(r,'response.json'),'absent');assert.deepEqual(r.public,[]);assert.ok(r.identities.every((i:any)=>i.shape==='absent'&&i.digest===null));assert.ok(!r.facts.some((f:any)=>/^(graphql\.|session\.|identity\.|metadata\.)/.test(f.id)));continue;}
            if('response.complete'in Object.fromEntries(rule.facts.map(k=>[k,true])))assert.equal(fact(r,'response.complete'),request.headers?.['dx-completeness']==='0'?'false':'true');
            let value:any;try{value=JSON.parse(rawText(request))}catch{/* invalid JSON is observed mechanically */}
            if(request.finished&&value!==undefined) {
                assert.equal(fact(r,'response.json'),'true',id+' complete original JSON');
                consumed+=consumedEvidence(id,request,value,r);
                for(const c of r.public)assert.deepEqual(c.value,expectedPublicValue(id,c.path,get(value,c.responsePath??c.path)),id+' non-fabricated projection');
                if(id==='ihg.destinations')destinations={value,result:r.result};
                if(id==='hilton.guest'){assertIdentity(r,'hilton.member-native',[value?.data?.guest?.hhonors?.hhonorsNumber],'member');assertIdentity(r,'hilton.guest',[value?.data?.guest?.guestId,metadata(request.source?.cookie)?.guestId,metadata(cookie)?.guestId],'guest');}
                else if(provider==='hilton')assertIdentity(r,'hilton.metadata',[metadata(request.source?.cookie)?.guestId,metadata(cookie)?.guestId],'guest');
                if(id==='marriott.session')assertIdentity(r,'marriott.consumer',[value?.data?.consumerID,value?.cacheData?.data?.consumerID],'consumer');
                if(id==='ihg.redirect') {
                    const expected=expectedIhgRedirect(value.redirectURL);
                    if(expected){const url=await f.execute('url.observe',{document,source:'ihg.redirect',result:r.result});assert.deepEqual(url.public,expected);assert.doesNotMatch(JSON.stringify(url),/opaque|PRIVATE/);}
                    else await assert.rejects(f.execute('url.observe',{document,source:'ihg.redirect',result:r.result}),(e:any)=>e.code==='guard-failed');
                }
                if(r.identities.length) {
                    const proof=await f.execute('private.prove',{result:r.result});assert.deepEqual(proof.identities,r.identities);assert.equal(calls,1,'proof does not refetch');
                }
            }else {
                assert.equal(fact(r,'response.json'),'false');assert.deepEqual(r.public,[],'unparsed response has no public evidence');assert.equal(r.complete,true);assert.equal(r.limit,null);
                if(id==='hilton.guest'){assertIdentity(r,'hilton.member-native',[],'member');assertIdentity(r,'hilton.guest',[metadata(request.source?.cookie)?.guestId,metadata(cookie)?.guestId],'guest');}
                else if(provider==='hilton')assertIdentity(r,'hilton.metadata',[metadata(request.source?.cookie)?.guestId,metadata(cookie)?.guestId],'guest');
                if(id==='marriott.session')assertIdentity(r,'marriott.consumer',[],'consumer');
            }
        }
        return {requests,consumed};
    }finally{f.close();}
}
