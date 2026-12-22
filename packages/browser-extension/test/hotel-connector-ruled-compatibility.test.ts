import test from 'node:test';
import assert from 'node:assert/strict';
import {primitiveFixture, salt} from './fixtures/hotel-primitives.js';
import {fixtureDeclarations} from './fixtures/hotel-provider-compatibility.js';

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
