import test from 'node:test';
import assert from 'node:assert/strict';
import {primitiveFixture,salt,actionId} from './fixtures/hotel-primitives.js';
import {parseObservedUrl,equivalentObservedUrls} from '../src/hotel/connector/url-policy.js';
import {routeAllowed} from '../src/hotel/connector/security-registry.js';

// Reviewed 27d525f account-page.ts native metadata preflight and login shape;
// source-shaped inputs from hotel-native-account.test.ts and hotel-page.test.ts.
const href='https://www.hilton.com/en/hilton-honors/login/';
const form='<form><input type="email" name="email" autocomplete="username" value="PRIVATE"><input type="password" value="PRIVATE"><button type="submit">Sign in</button></form>';
const fact=(r:any,id:string)=>r.facts.find((f:any)=>f.id===id)?.value;
const cookie=(v:unknown)=>'webGuestMetadata='+encodeURIComponent(JSON.stringify(v));

test('R2 Hilton observed opaque login query stays private and grants no comparison or navigation recipe',async()=>{
    // Reviewed 27d525f login shape; original hotel-page.test.ts:165 input.
    const url=href+'?opaque=PRIVATE';const f=primitiveFixture({provider:'hilton',href:url,html:'<script id="__NEXT_DATA__"></script>'+form});
    try {
        const document=await f.pin(),observed=await f.execute('url.observe',{document,source:'current-document'});
        assert.deepEqual(observed.public,[]);assert.doesNotMatch(JSON.stringify(observed),/PRIVATE|opaque|https/);
        const r=await f.execute('document.probe',{document,facts:['login.shape']});assert.equal(fact(r,'login.shape'),'combined');
        assert.equal(routeAllowed('hilton.login',url),false);
        assert.equal(equivalentObservedUrls(url,url+'&x=1','hilton.login'),false);
        for(const invalid of [url+'#',url+'#/0/',url.replace('www.hilton.com','foreign.example'),url+'&bad=%ZZ',url+'x'.repeat(8192),url.replace('/login/','/guest/my-account/')])assert.equal(parseObservedUrl('hilton.login',invalid),null);
    }finally{f.close();}
});

test('R2 exact observed Hilton Miami location page supports the registered search account read only',async()=>{
    const href='https://www.hilton.com/en/locations/usa/florida/miami/';
    const f=primitiveFixture({provider:'hilton',href,html:''});
    try {
        const document=await f.pin();f.win.eval("window.__ENV={APP_NAME:'dx_shop_search_app',DX_GRAPHQL_CLIENT_URI:'/graphql/customer',BROWSER_DX_GQL_URI:'/graphql/customer',DX_AUTH_API_CUSTOMER_APP_ID:'private-app'}");
        f.win.document.cookie=cookie({guestId:'42',webGuestTokenType:'user',userRealm:'guest'});
        f.win.fetch=async()=>new Response('{"data":{"guest":{"guestId":"42","hhonors":{"hhonorsNumber":"12345678"}}}}',{headers:{'content-type':'application/json'}});
        const r=await f.execute('fetch.read',{document,endpoint:'hilton.guest',input:{language:'en'},salt});assert.ok(r.identities.every((v:any)=>v.shape==='valid'));assert.doesNotMatch(JSON.stringify(r),/12345678|private-app/);
        assert.equal(routeAllowed('hilton.search',href),false);
        for(const bad of [href+'?query=Miami',href+'#',href.replace('miami/','orlando/'),href.replace('florida/miami/','new-york/new-york/'),href.replace('www.hilton.com','foreign.example')])assert.equal(parseObservedUrl('hilton.search',bad),null);
    }finally{f.close();}
});

test('R2 Hilton no-request metadata distinguishes bounded envelopes fixed cookies token categories and invalid guest IDs',async t=>{
    const f=primitiveFixture({provider:'hilton',href,html:form});t.after(f.close);const document=await f.pin();let raw:unknown='',requests=0;
    Object.defineProperty(f.win.document,'cookie',{get:()=>raw});f.win.fetch=async()=>{requests++;throw Error('No request authorized')};
    const read=async()=>{const r=await f.execute('sdk.read',{document,operation:'hilton.native-metadata',salt});assert.doesNotMatch(JSON.stringify(r),/PRIVATE|123456789|webGuestMetadata|wso2AuthToken/);return r;};
    for(const [value,envelope]of [['','absent'],['unrelated=PRIVATE','absent'],['authentication=PRIVATE','absent'],['wso2AuthToken=PRIVATE','absent'],['webGuestMetadata=%','invalid'],[cookie([]),'invalid'],[cookie(null),'invalid'],[cookie({})+'; '+cookie({}),'invalid'],['webGuestMetadata='+'a'.repeat(8193),'over-limit'],['x'.repeat(65537),'over-limit'],[null,'invalid']]as const){
        raw=value;const r=await read();assert.equal(fact(r,'metadata.envelope'),envelope);assert.equal(fact(r,'metadata.negative-form'),undefined);
        if(typeof value==='string'&&value.length<=65536){assert.equal(fact(r,'metadata.authentication-present'),String(value.startsWith('authentication=')));assert.equal(fact(r,'metadata.wso2-present'),String(value.startsWith('wso2AuthToken=')));}
    }
    for(const token of ['user','app','tempLogin','USER','unknown',null,2,{}])for(const realm of ['guest','corp']){
        raw=cookie({webGuestTokenType:token,userRealm:realm,guestId:'123456789',private:'PRIVATE'});const r=await read();
        assert.equal(fact(r,'metadata.token-kind'),typeof token==='string'&&['user','app','tempLogin'].includes(token)?token:'other');assert.equal(fact(r,'metadata.corporate'),String(realm==='corp'));assert.equal(fact(r,'metadata.guest-valid'),'true');
        assert.equal(fact(r,'metadata.negative-form'),token==='user'&&realm==='guest'?undefined:'true');
    }
    for(const id of [undefined,null,'','0','01','-1','1.2','1e2','1'.repeat(33),0,-1,1.2,Number.MAX_SAFE_INTEGER+1,true,{},[]]){
        raw=cookie({webGuestTokenType:'user',userRealm:'guest',guestId:id});assert.equal(fact(await read(),'metadata.guest-valid'),'false');
    }
    assert.equal(requests,0);
});

test('R2 Hilton refusal and exact reference title precede any metadata cookie read',async t=>{
    for(const html of ['<title>Hilton Page Reference Code</title>',...['Access Denied','SOMETHING WENT WRONG','Verify you are human','Verify your identity','  access denied  '].map(v=>'<h1>'+v+'</h1>')]){
        const f=primitiveFixture({provider:'hilton',href,html});t.after(f.close);const document=await f.pin();let reads=0;
        Object.defineProperty(f.win.document,'cookie',{get(){reads++;throw Error('PRIVATE')}});
        const r=await f.execute('sdk.read',{document,operation:'hilton.native-metadata',salt});assert.equal(reads,0);assert.equal(fact(r,'metadata.envelope'),undefined);
    }
    for(const html of ['<h1 hidden>Access Denied</h1>','<h1 style="visibility:hidden">Access Denied</h1>','<h1>Learn about Access Denied errors</h1>']){
        const f=primitiveFixture({provider:'hilton',href,html});t.after(f.close);const document=await f.pin();let reads=0;
        Object.defineProperty(f.win.document,'cookie',{get(){reads++;throw Error('PRIVATE')}});
        assert.equal(fact(await f.execute('sdk.read',{document,operation:'hilton.native-metadata',salt}),'metadata.envelope'),'error');assert.equal(reads,1);
    }
});

test('R2 native negative forms require the registered visible password identifier and sign-in control without exporting values',async t=>{
    const cases:[string,boolean][]=[[form,true],[form.replace('type="email"','type="text"'),true],[form.replace('<button type="submit">Sign in</button>','<input type="submit" value="PRIVATE">'),true],
        [form.replace('<form>','').replace('</form>',''),false],[form.replace('type="password"','type="hidden"'),false],[form.replace('type="password"','hidden type="password"'),false],[form.replace('type="email"','hidden type="email"'),false],[form.replace('<button','<button hidden'),false],[form.replace('Sign in','Continue'),false],[form.replace(/<input type="email"[^>]*>/,''),false],[form.replace(/<button.*<\/button>/,''),false]];
    for(const [html,expected]of cases){
        const f=primitiveFixture({provider:'hilton',href,html});t.after(f.close);const document=await f.pin();f.win.document.cookie=cookie({webGuestTokenType:'app',userRealm:'guest'});
        const r=await f.execute('sdk.read',{document,operation:'hilton.native-metadata',salt});assert.equal(fact(r,'metadata.negative-form'),String(expected));assert.doesNotMatch(JSON.stringify(r),/PRIVATE/);
    }
    const search=primitiveFixture({provider:'hilton',href:'https://www.hilton.com/en/search/',html:form});t.after(search.close);const sd=await search.pin();search.win.document.cookie=cookie({webGuestTokenType:'app'});
    assert.equal(fact(await search.execute('sdk.read',{document:sd,operation:'hilton.native-metadata',salt}),'metadata.negative-form'),'false');
});

test('R2 Hilton login form diagnostics preserve source shape readiness target and required-control distinctions without action authority',async t=>{
    const identifier='<form><input type="email" name="email"><button type="submit">Continue</button></form>';
    const cases:[string,string,string,boolean,string?,boolean?][]=[
        [identifier,'identifier-only','continue',true],[form,'combined','sign-in',true],['<form><input type="password"><button type="submit">Sign in</button></form>','password-only','sign-in',true],
        [identifier+'<input autocomplete="one-time-code">','challenge','none',true],['<h1>Access Denied</h1>'+form,'denied','none',true],[form,'none','none',false,'loading'],[form,'combined','sign-in',false,'complete',false],
        // 2.10.1b: interactive is usable; the hydrated-form (React onSubmit) check remains the settle signal.
        [form,'combined','sign-in',true,'interactive'],[identifier,'identifier-only','continue',true,'interactive'],[form,'combined','sign-in',false,'interactive',false],[identifier,'none','none',false,'loading',false],
        [identifier.replace('<button','<button disabled'),'ambiguous','disabled',true],[identifier+form,'ambiguous','multiple',true],[identifier.replace('</form>','<input type="submit" value="Next"></form>'),'ambiguous','multiple',true],
        [identifier.replace('<form>','<form action="https://other.example/">'),'ambiguous','continue',true],[identifier.replace('<button','<button formaction="https://other.example/"'),'ambiguous','continue',true],
        [identifier.replace('<form>','<form target="_blank">'),'ambiguous','continue',true],[identifier.replace('<button','<button formtarget="_blank"'),'ambiguous','continue',true],
        [identifier.replace('</form>','<input type="password" data-hidden></form>'),'ambiguous','continue',true],[identifier.replace('</form>','<input type="tel" required></form>'),'ambiguous','continue',true],
    ];
    for(const [html,shape,submit,settled,ready='complete',react=true]of cases){
        const f=primitiveFixture({provider:'hilton',href,html:'<script id="__NEXT_DATA__"></script>'+html});t.after(f.close);const document=await f.pin();
        Object.defineProperty(f.win.document,'readyState',{value:ready});
        for(const el of f.win.document.querySelectorAll('[data-hidden]'))(el as HTMLElement).style.display='none';
        if(react)for(const form of f.win.document.forms)Object.defineProperty(form,'__reactProps$fixture',{value:{onSubmit(){assert.fail('Do not invoke React')}}});
        const r=await f.execute('document.probe',{document,facts:['login.shape','login.submit','login.settled']});
        if(ready==='interactive'){const c=primitiveFixture({provider:'hilton',href,html:'<script id="__NEXT_DATA__"></script>'+html});t.after(c.close);const cd=await c.pin();
            if(react)for(const form of c.win.document.forms)Object.defineProperty(form,'__reactProps$fixture',{value:{onSubmit(){assert.fail('Do not invoke React')}}});
            Object.defineProperty(c.win.document,'readyState',{value:'complete'});assert.deepEqual(r.facts,(await c.execute('document.probe',{document:cd,facts:['login.shape','login.submit','login.settled']})).facts,'interactive equals complete');}
        assert.equal(fact(r,'login.shape'),shape,html);assert.equal(fact(r,'login.submit'),submit,html);assert.equal(fact(r,'login.settled'),String(settled),html);assert.doesNotMatch(JSON.stringify(r),/PRIVATE|other.example/);
        await assert.rejects(f.execute('public.click',{document,authority:'marriott.find-hotels',node:{kind:'node',id:actionId()},actionId:actionId(),guards:[]}),(e:any)=>e.code==='unauthorized-action');
    }
});

test('R2 login diagnostics never invoke credential values React accessors or handlers',async t=>{
    for(const accessor of ['container','handler']){
        const f=primitiveFixture({provider:'hilton',href,html:'<script id="__NEXT_DATA__"></script>'+form});t.after(f.close);const document=await f.pin();
        const native=Object.getOwnPropertyDescriptor(f.win.HTMLInputElement.prototype,'value')!;Object.defineProperty(f.win.HTMLInputElement.prototype,'value',{...native,get(){assert.fail('Do not read a credential value')}});
        const props={};Object.defineProperty(props,'onSubmit',{get(){assert.fail('Do not invoke React accessor')}});
        Object.defineProperty(f.win.document.forms[0],'__reactProps$fixture',accessor==='container'?{get(){assert.fail('Do not invoke React container accessor')}}:{value:props});
        const r=await f.execute('document.probe',{document,facts:['login.shape','login.submit','login.settled']});assert.equal(fact(r,'login.shape'),'combined');assert.equal(fact(r,'login.settled'),'false');
    }
});
