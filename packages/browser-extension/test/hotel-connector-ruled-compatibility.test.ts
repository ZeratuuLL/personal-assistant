import test from 'node:test';
import assert from 'node:assert/strict';
import {primitiveFixture, nodeFrom, actionId, salt} from './fixtures/hotel-primitives.js';
import {fixtureDeclarations} from './fixtures/hotel-provider-compatibility.js';
import {endpoints} from '../src/hotel/connector/security-registry.js';
import {projectCapture} from '../src/hotel/connector/primitives/projection.js';
import {marriottManagedValues, buildMarriottDirectResultsUrl} from '../src/hotel/providers/marriott/query.js';

const rejects = (p:Promise<unknown>,code:string) => assert.rejects(p,(e:any)=>e.code===code);
const fact = (r:any,id:string)=>r.facts.find((v:any)=>v.id===id)?.value;
const config = (w:any)=>w.eval("window.APIGEE_ENDPOINT='https://apis.ihg.com/';window.APIGEE_APIKEY_VALUE='private-key';window.IHG_Page={Data:{brand:'6c',country:'us',language:'en',locale:'us/en'}};");

test('R2 Hilton malformed pricing scalars retain structural distinctions without exporting arbitrary values', async () => {
    // Source-shaped rooms/payment guarantees and currency in hilton-native-pricing
    // fixtures; local validation still receives absent/null/malformed kinds.
    for (const endpoint of ['hilton.rooms', 'hilton.payment'] as const) {
        const branch = endpoint === 'hilton.rooms' ? 'shopAvail' : 'shopPaymentOptions';
        const currencyPath = ['data','hotel',branch,...(endpoint === 'hilton.rooms' ? [] : ['totals']),'currencyCode'];
        const flagPath = ['data','hotel',branch,...(endpoint === 'hilton.rooms' ? ['roomTypes',0,'roomOnlyRates',0,'guarantee'] : ['bookGuarantee']),'nonRefundable'];
        for (const [flag, currency, accepted] of [[true,'CLF',true],[false,'USD',true],[null,null,true],[undefined,undefined,true],['arbitrary-canary','arbitrary-canary',false],[1,'usd',false],[{},123,false]] as const) {
            const value = {data:{hotel:{[branch]:endpoint === 'hilton.rooms' ? {currencyCode:currency,roomTypes:[{roomOnlyRates:[{guarantee:{nonRefundable:flag}}]}]} : {totals:{currencyCode:currency},bookGuarantee:{nonRefundable:flag}}}}};
            const rule = endpoints[endpoint];
            const {observation:r} = await projectCapture({value,facts:[],complete:true,limit:null,capturedAt:Date.now(),bytes:200}, {source:endpoint,projection:rule.projection,identities:rule.identities,facts:rule.facts}, salt, {kind:'private-result',id:actionId()});
            const cell = (path:unknown[]) => r.public.find(v => JSON.stringify(v.path) === JSON.stringify(path));
            const kind = (path:unknown[]) => r.structure.find(v => JSON.stringify(v.path) === JSON.stringify(path))?.kind;
            for (const [path,raw] of [[flagPath,flag],[currencyPath,currency]] as const) {
                assert.equal(kind(path),raw === undefined ? 'absent' : raw === null ? 'null' : typeof raw);
                assert.equal(cell(path)?.value,accepted ? raw : undefined);
            }
            assert.equal(r.complete,accepted); assert.doesNotMatch(JSON.stringify(r),/arbitrary-canary/);
        }
    }
});

test('R2 generic control identification never reads unregistered input values', async t => {
    const f=primitiveFixture({html:'<main><input name="other"><input class="room-guest-header" name="other"><input class="rooms_and_guests_section" name="other"><input type="password"><input readonly role="textbox" aria-label="Other"><button>Unrelated</button></main>'});t.after(f.close);const document=await f.pin();
    let reads=0;const descriptor=Object.getOwnPropertyDescriptor(f.win.HTMLInputElement.prototype,'value')!;
    Object.defineProperty(f.win.HTMLInputElement.prototype,'value',{...descriptor,get(){reads++;throw Error('private input must not be read')}});
    const result=await f.execute('document.extract',{document,authority:'marriott.query-echo',selectors:['input','button'],fields:['echo']});
    assert.equal(result.rows.length,0);assert.equal(reads,0);
});

test('R1 Hilton registered login accessor retains receiver, native promise and two-read bounds with early exits',async t=>{
    for(const truth of [true,false,undefined]) {
        const f=primitiveFixture({provider:'hilton',href:'https://www.hilton.com/en/hilton-honors/guest/my-account/',html:'<button>Sign in</button>'});t.after(f.close);const document=await f.pin();
        f.win.eval(`window.reads=0;window.calls=0;window.authClient={get getIsLoggedIn(){reads++;return function(){if(this!==authClient)throw Error('receiver');calls++;return ${String(truth)};};},guestInfoPromise:Promise.resolve({guest:{hhonors:{hhonorsNumber:'123456789'}}}),refreshGuestInfo(){throw Error('must not refresh')}}`);
        const r=await f.execute('sdk.read',{document,operation:'hilton.session',salt});
        assert.equal((f.win as any).reads,truth===true?2:1);assert.equal((f.win as any).calls,truth===true?2:1);
        assert.equal(fact(r,'page.signin-visible'),truth===true?undefined:'true');assert.equal(fact(r,'sdk.login-before'),String(truth===undefined?'absent':truth));
        if(truth===true){assert.equal(fact(r,'sdk.method-same'),'false');assert.equal(r.identities[0].shape,'valid');}
        assert.doesNotMatch(JSON.stringify(r),/123456789/);
    }
    for(const html of ['<button hidden>Sign in</button>','<button>Sign in to account</button>','<main>Sign in</main>']) {
        const f=primitiveFixture({provider:'hilton',href:'https://www.hilton.com/en/hilton-honors/login/',html});t.after(f.close);const document=await f.pin();
        f.win.eval("window.authClient={getIsLoggedIn:()=>false,get guestInfoPromise(){throw Error('early exit')}}");
        assert.equal(fact(await f.execute('sdk.read',{document,operation:'hilton.session',salt}),'page.signin-visible'),'false');
    }
});

test('R1 Hilton own-data profiles preserve distinct auth guests search catalog and minimal pricing configurations',async t=>{
    const cases:[string,string,string[]][]=[
        ["{DX_GRAPHQL_CLIENT_URI:'/graphql/customer',DX_AUTH_APP_ID_OHW:'private-app'}",'auth',['auth','pricing']],
        ["{APP_NAME:'',DX_GRAPHQL_CLIENT_URI:'/graphql/customer',DX_AUTH_APP_ID_OHW:'private-app',BROWSER_DX_GQL_URI:'https://evil.example'}",'auth',['auth','pricing']],
        ["{APP_NAME:'dx_guests_app',DX_GRAPHQL_CLIENT_URI:'/graphql/customer',DX_AUTH_API_CUSTOMER_APP_ID:'private-app'}",'guests',['guests','pricing']],
        ["{APP_NAME:'dx_shop_search_app',DX_GRAPHQL_CLIENT_URI:'/graphql/customer',BROWSER_DX_GQL_URI:'/graphql/customer',DX_AUTH_API_CUSTOMER_APP_ID:'private-app'}",'search',['search','catalog','pricing']],
        ["{APP_NAME:'dx_shop_search_app',DX_GRAPHQL_CLIENT_URI:'/graphql/customer',DX_AUTH_APP_ID_OHW:'private-app'}",'unsupported',['pricing']],
        ["{DX_GRAPHQL_CLIENT_URI:'/graphql/customer'}",'unsupported',['pricing']],
        ["{DX_GRAPHQL_CLIENT_URI:'https://evil.example/graphql/customer'}",'unsupported',[]],
    ];
    for(const [env,kind,profiles] of cases){
        const f=primitiveFixture({provider:'hilton',href:'https://www.hilton.com/en/hilton-honors/login/',html:''});t.after(f.close);const document=await f.pin();f.win.eval('window.__ENV='+env);
        const r=await f.execute('sdk.read',{document,operation:'hilton.configuration',salt});assert.equal(fact(r,'native-config.kind'),kind,env);
        for(const profile of ['auth','guests','search','catalog','pricing'])assert.equal(fact(r,'config.profile-'+profile),profiles.includes(profile)?'true':'false',env+' '+profile);
        assert.doesNotMatch(JSON.stringify(r),/private-app|evil.example/);
    }
});

test('R1 Hilton all three pricing recipes emit fixed original operation and matching code with native currencies',async t=>{
    const operations={'hilton.availability':'getShopAvail','hilton.rooms':'getRoomRates','hilton.payment':'getShopPaymentOptions'} as const;
    for(const endpoint of Object.keys(operations) as (keyof typeof operations)[])for(const currency of ['USD','JPY','BHD','CLF']){
        const f=primitiveFixture({provider:'hilton',href:'https://www.hilton.com/en/book/reservation/rooms/?ctyhocn=LION-HF',html:''});t.after(f.close);const document=await f.pin();
        f.win.eval("window.__ENV={DX_GRAPHQL_CLIENT_URI:'/graphql/customer'}");f.win.document.cookie='webGuestMetadata='+encodeURIComponent(JSON.stringify({guestId:'123456789123',webGuestTokenType:'user',userRealm:'guest'}));
        let calls=0;f.win.fetch=async(raw,init)=>{calls++;const url=new URL(String(raw)),body=JSON.parse(String(init?.body));assert.deepEqual([...url.searchParams.keys()],['appName','appVersion','operationName','originalOpName','bl','ctyhocn']);assert.equal(url.searchParams.get('originalOpName'),operations[endpoint]);assert.equal(url.searchParams.get('ctyhocn'),body.variables.ctyhocn);assert.equal(url.searchParams.get('appName'),'dx-res-ui');assert.equal(url.searchParams.get('appVersion'),'dx-res-ui:0.0.1');assert.equal(body.variables.displayCurrency,currency);assert.equal(init?.redirect,'error');return new Response('{}',{headers:{'content-type':'application/json'}});};
        await f.execute('fetch.read',{document,endpoint,input:{arrivalDate:'2026-11-23',departureDate:'2026-11-26',ctyhocn:'LION-HF',language:'en',displayCurrency:currency},salt});assert.equal(calls,1);
        for(const bad of ['usd','US','USDX','123'])assert.equal(endpoints[endpoint].input.check({arrivalDate:'2026-11-23',departureDate:'2026-11-26',ctyhocn:'LION-HF',language:'en',displayCurrency:bad}),false);
    }
});

test('R1 IHG rendered hooked headers retain fallback hidden-name exclusion and aria-label signout without click authority',async t=>{
    const data=fixtureDeclarations(new URL('./fixtures/provider-page-declarations/ihg-account-page.ts',import.meta.url),['nativeIn','nativeOut','fallbackIn','header']);
    const cases:[string,string][]=[[data.header(data.fallbackIn),'fallback'],[data.header('<a class="login-signout" aria-label="Log out">Account</a>'),'sign-out'],[data.header(data.fallbackIn+data.nativeOut),'conflict'],[data.header('<a class="login-signin" aria-label="Account Home"><span>Sign in</span><span>PRIVATE Jane</span></a>'),'none'],['<main>'+data.nativeOut+'</main>','none'],[data.header('<a class="login-signin" aria-label="account home">Sign in</a>'),'none']];
    for(const [html,expected]of cases){const f=primitiveFixture({provider:'ihg',href:'https://www.ihg.com/hotels/us/en/reservation',html});t.after(f.close);const document=await f.pin();f.win.eval("window.gigya={accounts:{getAccountInfo({callback}){callback({errorCode:0,isRegistered:true,UID:'private-user'});}}}");const r=await f.execute('sdk.read',{document,operation:'ihg.account',salt});assert.equal(fact(r,'header.before'),expected);assert.equal(fact(r,'header.after'),expected);assert.doesNotMatch(JSON.stringify(r),/PRIVATE|Jane|private-user/);}
});

test('R1 IHG exact public root permits configuration and omit reads but refuses account generic extraction and sign-in',async t=>{
    const f=primitiveFixture({provider:'ihg',href:'https://www.ihg.com/',html:'<header><a class="login-signin">Sign In</a></header>'});t.after(f.close);const document=await f.pin();config(f.win);
    assert.equal((await f.execute('sdk.read',{document,operation:'ihg.configuration',salt})).complete,true);
    f.win.fetch=async(_url,init)=>{assert.equal(init?.credentials,'omit');return new Response('[]',{headers:{'content-type':'application/json'}})};
    await f.execute('fetch.read',{document,endpoint:'ihg.destinations',input:{destination:'Miami',chainCode:'6c'},salt});
    await rejects(f.execute('sdk.read',{document,operation:'ihg.account',salt}),'unauthorized-origin');
    await rejects(f.execute('document.extract',{document,authority:'ihg.sign-in-entry',selectors:['a'],fields:['node']}),'unauthorized-origin');
    await rejects(f.execute('document.probe',{document,facts:['document.ready']}),'unauthorized-origin');
});

const native=fixtureDeclarations(new URL('./fixtures/provider-page-declarations/marriott-native-search-page.ts',import.meta.url),['label','input','option','catalog']);
const nativeHTML=()=>native.input+native.catalog()+'<button type="button">Find Hotels</button>';
test('R1 Marriott exact native destination supports one fill and fresh own-write postclick facts through a read-only remount',async t=>{
    for(const scenario of ['changed','unchanged','remount','catalog-remount','dismissed']as const){
        const f=primitiveFixture({href:'https://www.marriott.com/',html:nativeHTML()});t.after(f.close);const document=await f.pin();
        const node=nodeFrom(await f.execute('document.extract',{document,authority:'marriott.destination',selectors:['input'],fields:['node']}));
        const input=f.win.document.querySelector('input')!;let clicks=0,writes=0;input.addEventListener('input',()=>writes++);
        await f.execute('public.fill',{document,node,authority:'marriott.destination',actionId:actionId(),guards:[],value:scenario==='catalog-remount'||scenario==='dismissed'?native.label:'MiamiFL, USA'});
        const option=nodeFrom(await f.execute('document.extract',{document,authority:'marriott.suggestions',selectors:['li'],fields:['node']}));
        f.win.document.querySelector('li')!.addEventListener('click',()=>{clicks++;if(scenario==='changed')input.value='Miami FL USA';if(scenario==='remount'){f.win.document.body.innerHTML=native.input;(f.win.document.querySelector('input')as HTMLInputElement).value=native.label;}if(scenario==='catalog-remount')f.win.document.querySelector('ul')!.outerHTML=native.catalog();if(scenario==='dismissed')f.win.document.querySelector('ul')!.remove();});
        await f.execute('public.click',{document,node:option,authority:'marriott.suggestions',actionId:actionId(),guards:[{kind:'text-equals',value:native.label}]});
        const observed=await f.execute('destination.observe',{document});assert.equal(observed.rawChanged,scenario==='changed'||scenario==='remount');assert.equal(observed.normalizedEqual,true);assert.equal(observed.nodeReplaced,scenario==='remount');assert.equal(observed.catalog,scenario==='dismissed'||scenario==='remount'?'dismissed':'visible');assert.equal(clicks,1);assert.equal(writes,1);assert.doesNotMatch(JSON.stringify(observed),/Miami|fresh-choice/);
        await rejects(f.execute('document.extract',{document,authority:'marriott.query-echo',selectors:['input'],fields:['echo']}),'unauthorized-origin');
    }
});

test('R1 Marriott propertyCode-only rooms require independent hotel stay and guest operation guards',async t=>{
    const room=fixtureDeclarations(new URL('./fixtures/provider-page-declarations/marriott-room-rates.ts',import.meta.url),['href','query','hotel','card','header','rooms']);
    const context={kind:'marriott-stay' as const,hotel:room.hotel,...room.query};
    const f=primitiveFixture({href:room.href,html:'<main>'+room.header()+room.rooms()+'</main>'});t.after(f.close);const document=await f.pin();
    const request={document,authority:'marriott.room-rates' as const,selectors:['.room-card'],fields:['text','node'] as ('text'|'node')[]};
    assert.equal((await f.execute('document.extract',request)).rows.length,0);
    const result=await f.execute('document.extract',{...request,context});assert.equal(result.rows.length,2);
    for(const patch of [{hotel:'Other Hotel'},{checkOut:'2026-11-25'},{adults:1}])assert.equal((await f.execute('document.extract',{...request,context:{...context,...patch}})).rows.length,0);
    const node=nodeFrom(await f.execute('document.extract',{document,authority:'marriott.rate-expand',selectors:['button[data-testid="rate-button"]'],fields:['node'],context}));
    let clicks=0;f.win.document.querySelector('[data-testid="rate-button"]')!.addEventListener('click',()=>clicks++);
    await f.execute('public.click',{document,node,authority:'marriott.rate-expand',context,actionId:actionId(),guards:[{kind:'text-equals',value:'View Rates'}]});assert.equal(clicks,1);
});

test('R1 Marriott bounded property article rate links become private guarded handles including opaque URL tails',async t=>{
    const linked=fixtureDeclarations(new URL('./fixtures/provider-page-declarations/marriott-rate-link.ts',import.meta.url),['query','cashHref','rateHref','card'],{buildMarriottDirectResultsUrl});
    const link=linked.rateHref+'&x=2&opaque=private-canary',html=linked.card('JW Marriott Miami',`<a href="${link}">237 USD / Night</a><a href="${link}">View Rates</a>`);
    const f=primitiveFixture({href:linked.cashHref,html});t.after(f.close);const document=await f.pin();
    const context={kind:'marriott-rate' as const,hotel:'JW Marriott Miami',amount:237};
    const read=()=>f.execute('document.extract',{document,authority:'marriott.rate-link',selectors:['a'],fields:['text','node'],context});
    const rows=await read();assert.equal(rows.rows.length,1);assert.equal(rows.rows[0].text,'View Rates');
    const url=await f.execute('url.observe',{document,source:'marriott.rate-link',node:nodeFrom(rows)});assert.equal(url.route,'marriott.availability-calendar');assert.doesNotMatch(JSON.stringify(url),/private-canary|opaque|https?:/);
    f.win.document.querySelector('article')!.className='member-offer';assert.equal((await read()).rows.length,0);
    await rejects(f.execute('url.observe',{document,source:'marriott.rate-link',node:nodeFrom(rows)}),'unauthorized-action');
});

test('R1 Hilton final promise continuity is measured after the second original login call',async t=>{
    const f=primitiveFixture({provider:'hilton',href:'https://www.hilton.com/en/hilton-honors/login/',html:''});t.after(f.close);const document=await f.pin();
    f.win.eval("window.calls=0;window.authClient={getIsLoggedIn(){if(++calls===2)this.guestInfoPromise=Promise.resolve({guest:{hhonors:{hhonorsNumber:'987654321'}}});return true;},guestInfoPromise:Promise.resolve({guest:{hhonors:{hhonorsNumber:'123456789'}}})}");
    const r=await f.execute('sdk.read',{document,operation:'hilton.session',salt});assert.equal(fact(r,'sdk.login-after'),'true');assert.equal(fact(r,'sdk.promise-same'),'false');assert.equal((f.win as any).calls,2);
});

test('R1 destination observations read once after click and never mistake invalid or multiple catalog declarations for dismissal',async t=>{
    for(const declaration of ['places second','bad ref ?','places places','places'.padEnd(1032,' ')]){
        const f=primitiveFixture({href:'https://www.marriott.com/',html:nativeHTML()});t.after(f.close);const document=await f.pin();let reads=0;
        const descriptor=Object.getOwnPropertyDescriptor(f.win.HTMLInputElement.prototype,'value')!;Object.defineProperty(f.win.HTMLInputElement.prototype,'value',{...descriptor,get(){reads++;return descriptor.get!.call(this)}});
        const node=nodeFrom(await f.execute('document.extract',{document,authority:'marriott.destination',selectors:['input'],fields:['node']}));
        await f.execute('public.fill',{document,node,authority:'marriott.destination',actionId:actionId(),guards:[],value:native.label});
        const option=nodeFrom(await f.execute('document.extract',{document,authority:'marriott.suggestions',selectors:['li'],fields:['node']}));
        f.win.document.querySelector('li')!.addEventListener('click',()=>{assert.equal(reads,0);f.win.document.querySelector('input')!.setAttribute('aria-controls',declaration);f.win.document.body.insertAdjacentHTML('beforeend','<ul id="second" role="listbox"><li role="option">Other place</li></ul>')});
        await f.execute('public.click',{document,node:option,authority:'marriott.suggestions',actionId:actionId(),guards:[{kind:'text-equals',value:native.label}]});assert.equal(reads,0);
        const result=await f.execute('destination.observe',{document});assert.equal(result.rawChanged,false);assert.equal(result.normalizedEqual,true);assert.equal(result.catalog,'ambiguous');assert.equal(reads,1);
    }
});

test('R1 native room observation carries stay guards across a click and reads the original card after its rate button disappears',async t=>{
    // The click observation must not depend on JSDOM wall-clock speed. Date (executor and page realms) and setTimeout are mocked and time advances only
    // when the executor schedules its 250ms observation pause, by exactly that pause. The waitMs/command deadlines still
    // apply in logical time; every assertion stays.
    t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.now()});
    const schedule=setTimeout;
    t.mock.method(globalThis,'setTimeout',(callback:(...args:any[])=>void,ms?:number,...args:any[])=>{
        const timer=schedule(callback,ms,...args);
        if(ms===250)queueMicrotask(()=>t.mock.timers.tick(250));
        return timer;
    });
    const room=fixtureDeclarations(new URL('./fixtures/provider-page-declarations/marriott-room-rates.ts',import.meta.url),['href','query','hotel','card','header','rooms']);
    const context={kind:'marriott-stay' as const,hotel:room.hotel,...room.query};
    const f=primitiveFixture({href:room.href,html:'<main>'+room.header()+room.rooms()+'</main>'});t.after(f.close);t.mock.method(f.win.Date,'now',()=>Date.now());const document=await f.pin();
    const root=nodeFrom(await f.execute('document.extract',{document,authority:'marriott.room-rates',selectors:['.room-card'],fields:['node'],context}));
    const node=nodeFrom(await f.execute('document.extract',{document,authority:'marriott.rate-expand',selectors:['button'],fields:['node'],context}));let clicks=0;
    f.win.document.querySelector('[data-testid="rate-button"]')!.addEventListener('click',event=>{clicks++;const button=event.target as Element;button.closest('.room-card')!.querySelector('p')!.textContent='USD 100 total';button.remove()});
    const result=await f.execute('public.click',{document,node,authority:'marriott.rate-expand',context,actionId:actionId(),guards:[],observe:{root,authority:'marriott.room-rates',selectors:['.room-card'],waitMs:1000}});
    assert.equal(clicks,1);assert.match(JSON.stringify(result.observation.after),/USD 100 total/);assert.equal(result.observation.after.complete,true);
    const padded=primitiveFixture({href:room.href,html:('<main>'+room.header()+room.rooms()+'</main>').replace('Mon, Nov 23Thu, Nov 26','Mon, Nov 02Thu, Nov 05')});t.after(padded.close);t.mock.method(padded.win.Date,'now',()=>Date.now());const pd=await padded.pin();
    assert.equal((await padded.execute('document.extract',{document:pd,authority:'marriott.room-rates',selectors:['.room-card'],fields:['text'],context:{...context,checkIn:'2026-11-02',checkOut:'2026-11-05'}})).rows.length,2);
});

test('R1 selected-link history controls fail closed while a private sibling cannot erase a public amount-matched anchor',async t=>{
    const linked=fixtureDeclarations(new URL('./fixtures/provider-page-declarations/marriott-rate-link.ts',import.meta.url),['query','cashHref','rateHref','card'],{buildMarriottDirectResultsUrl});
    for(const [content,expected]of [[`<a href="${linked.rateHref}" data-testid="recent-stays">237 USD / Night</a>`,0],[`<a href="${linked.rateHref}">237 USD / Night</a><span class="account"><a href="${linked.rateHref}&x=2">View Rates</a></span>`,1]]as const){
        const f=primitiveFixture({href:linked.cashHref,html:linked.card('JW Marriott Miami',content)});t.after(f.close);const document=await f.pin();
        const r=await f.execute('document.extract',{document,authority:'marriott.rate-link',selectors:['a'],fields:['text','node'],context:{kind:'marriott-rate',hotel:'JW Marriott Miami',amount:237}});assert.equal(r.rows.length,expected);assert.doesNotMatch(JSON.stringify(r),/View Rates|recent-stays|account/);
    }
});


test('R1 post-click catalog role mismatches cannot verify an unchanged matching destination',async t=>{
    const f=primitiveFixture({href:'https://www.marriott.com/',html:nativeHTML()});t.after(f.close);const document=await f.pin();
    const node=nodeFrom(await f.execute('document.extract',{document,authority:'marriott.destination',selectors:['input'],fields:['node']}));
    await f.execute('public.fill',{document,node,authority:'marriott.destination',actionId:actionId(),guards:[],value:native.label});
    const option=nodeFrom(await f.execute('document.extract',{document,authority:'marriott.suggestions',selectors:['li'],fields:['node']}));
    f.win.document.querySelector('li')!.addEventListener('click',()=>f.win.document.querySelector('ul')!.removeAttribute('role'));
    await f.execute('public.click',{document,node:option,authority:'marriott.suggestions',actionId:actionId(),guards:[{kind:'text-equals',value:native.label}]});
    const result=await f.execute('destination.observe',{document});assert.equal(result.rawChanged,false);assert.equal(result.normalizedEqual,true);assert.equal(result.catalog,'ambiguous');
});


test('R1 bounded destination observation returns incomplete instead of an unrelated extraction result',async t=>{
    const f=primitiveFixture({href:'https://www.marriott.com/',html:nativeHTML()});t.after(f.close);const document=await f.pin();
    f.win.document.body.insertAdjacentHTML('beforeend','<span></span>'.repeat(12001));
    await rejects(f.execute('destination.observe',{document}),'incomplete');
});
