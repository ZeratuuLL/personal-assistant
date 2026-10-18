import test from 'node:test';
import assert from 'node:assert/strict';
import {primitiveFixture, nodeFrom, actionId, salt} from './fixtures/hotel-primitives.js';
import {fixtureDeclarations} from './fixtures/hotel-provider-compatibility.js';
import {marriottManagedValues, buildMarriottDirectResultsUrl} from '../src/hotel/providers/marriott/query.js';

const rejects = (p:Promise<unknown>,code:string) => assert.rejects(p,(e:any)=>e.code===code);
const fact = (r:any,id:string)=>r.facts.find((v:any)=>v.id===id)?.value;
const config = (w:any)=>w.eval("window.APIGEE_ENDPOINT='https://apis.ihg.com/';window.APIGEE_APIKEY_VALUE='private-key';window.IHG_Page={Data:{brand:'6c',country:'us',language:'en',locale:'us/en'}};");

test('R2 generic control identification never reads unregistered input values', async t => {
    const f=primitiveFixture({html:'<main><input name="other"><input class="room-guest-header" name="other"><input class="rooms_and_guests_section" name="other"><input type="password"><input readonly role="textbox" aria-label="Other"><button>Unrelated</button></main>'});t.after(f.close);const document=await f.pin();
    let reads=0;const descriptor=Object.getOwnPropertyDescriptor(f.win.HTMLInputElement.prototype,'value')!;
    Object.defineProperty(f.win.HTMLInputElement.prototype,'value',{...descriptor,get(){reads++;throw Error('private input must not be read')}});
    const result=await f.execute('document.extract',{document,authority:'marriott.query-echo',selectors:['input','button'],fields:['echo']});
    assert.equal(result.rows.length,0);assert.equal(reads,0);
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

test('R1 selected-link history controls fail closed while a private sibling cannot erase a public amount-matched anchor',async t=>{
    const linked=fixtureDeclarations(new URL('./fixtures/provider-page-declarations/marriott-rate-link.ts',import.meta.url),['query','cashHref','rateHref','card'],{buildMarriottDirectResultsUrl});
    for(const [content,expected]of [[`<a href="${linked.rateHref}" data-testid="recent-stays">237 USD / Night</a>`,0],[`<a href="${linked.rateHref}">237 USD / Night</a><span class="account"><a href="${linked.rateHref}&x=2">View Rates</a></span>`,1]]as const){
        const f=primitiveFixture({href:linked.cashHref,html:linked.card('JW Marriott Miami',content)});t.after(f.close);const document=await f.pin();
        const r=await f.execute('document.extract',{document,authority:'marriott.rate-link',selectors:['a'],fields:['text','node'],context:{kind:'marriott-rate',hotel:'JW Marriott Miami',amount:237}});assert.equal(r.rows.length,expected);assert.doesNotMatch(JSON.stringify(r),/View Rates|recent-stays|account/);
    }
});


