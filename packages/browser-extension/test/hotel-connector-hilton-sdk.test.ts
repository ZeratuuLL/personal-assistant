import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {primitiveFixture, salt} from './fixtures/hotel-primitives.js';

// Source-shaped SDK scenarios: account-page.ts at 27d525f, hotel-page.test.ts
// (73 session variants). Setup executes at the capture boundary, so original
// Promise microtask mutations occur during the read, never before its first call.
const guest="{guest:{hhonors:{hhonorsNumber:'123456789'}}}";
const fact=(r:any,id:string)=>r.facts.find((f:any)=>f.id===id)?.value;
async function inspect(t:TestContext,setup:string,html='') {
    const f=primitiveFixture({provider:'hilton',href:'https://www.hilton.com/en/hilton-honors/login/',html});t.after(f.close);const document=await f.pin();
    const original=f.api.scripting.executeScript;
    f.api.scripting.executeScript=script=>{if(script.func.name==='captureHotelRead')f.win.eval(setup);return original(script)};
    const result=await f.execute('sdk.read',{document,operation:'hilton.session',salt});
    assert.doesNotMatch(JSON.stringify(result),/123456789|987654321|PRIVATE|Unknown title/);
    assert.equal(result.complete,true);return {f,result};
}

test('R2 Hilton SDK structural early exits distinguish absent null noncallable and native promise descriptors',async t=>{
    for(const [value,shape]of [['undefined','absent'],['null','null']]as const){
        const {result}=await inspect(t,`window.authClient=${value}`);assert.equal(fact(result,'sdk.present'),'false');assert.equal(fact(result,'sdk.receiver-before-kind'),shape);assert.equal(fact(result,'sdk.promise-before-descriptor'),undefined);
    }
    for(const [value,shape]of [['undefined','absent'],['null','null'],['false','other'],['1','other'],['{}','other']]as const){
        const {result}=await inspect(t,`window.authClient={getIsLoggedIn:${value},get guestInfoPromise(){throw Error('PRIVATE')}}`);assert.equal(fact(result,'sdk.method-before-kind'),shape);assert.equal(fact(result,'sdk.promise-before-descriptor'),undefined);assert.equal(fact(result,'sdk.error-phase'),'none');
    }
    for(const [property,descriptor,kind]of [["",'absent',undefined],["get guestInfoPromise(){throw Error('PRIVATE')}",'accessor',undefined],["guestInfoPromise:undefined",'data','absent'],["guestInfoPromise:null",'data','null'],["guestInfoPromise:{get then(){throw Error('PRIVATE')}}",'data','other'],["guestInfoPromise:(class Other extends Promise{}).resolve({})",'data','other']]as const){
        const {result}=await inspect(t,`window.authClient={getIsLoggedIn:()=>true,${property}}`);assert.equal(fact(result,'sdk.promise-before-descriptor'),descriptor);assert.equal(fact(result,'sdk.promise-before-kind'),kind);assert.equal(fact(result,'sdk.receiver-same'),undefined);assert.equal(fact(result,'sdk.error-phase'),'none');
    }
});

test('R2 Hilton SDK errors are finite phase facts, never exception messages or bound sentinels',async t=>{
    for(const message of ['PRIVATE','oversized','incomplete'])for(const [setup,phase]of [
        [`Object.defineProperty(window,'authClient',{get(){throw Error('${message}')}})`,'receiver-before'],
        [`window.authClient={get getIsLoggedIn(){throw Error('${message}')}}`,'method-before'],
        [`window.authClient={getIsLoggedIn(){throw Error('${message}')}}`,'call-before'],
        [`window.authClient=new Proxy({getIsLoggedIn:()=>true},{getOwnPropertyDescriptor(){throw Error('${message}')}})`,'descriptor-before'],
        [`window.authClient={getIsLoggedIn:()=>true,guestInfoPromise:Promise.reject(Error('${message}'))}`,'await'],
    ]as const){const {result}=await inspect(t,setup);assert.equal(fact(result,'sdk.error-phase'),phase);assert.equal(result.identities[0].shape,'absent');}
});

test('R2 Hilton ordinary lookup accessors and legacy descriptor Proxy retain receiver two-read limits and native then',async t=>{
    const {f,result}=await inspect(t,`window.globalReads=0;window.methodReads=0;window.calls=0;window.descriptors=0;
        const promise=Promise.resolve(${guest});Object.defineProperty(promise,'then',{get(){throw Error('PRIVATE')}});
        const client=new Proxy({guestInfoPromise:promise,get getIsLoggedIn(){methodReads++;return function(){if(this!==client)throw Error('PRIVATE');calls++;return true}},refreshGuestInfo(){throw Error('PRIVATE')}},{getOwnPropertyDescriptor(target,key){if(key!=='guestInfoPromise')throw Error('PRIVATE');descriptors++;return Reflect.getOwnPropertyDescriptor(target,key)}});
        Object.defineProperty(window,'authClient',{get(){globalReads++;return client}});`);
    assert.deepEqual(['globalReads','methodReads','calls','descriptors'].map(k=>(f.win as any)[k]),[2,2,2,2]);
    assert.equal(fact(result,'sdk.method-same'),'false');assert.equal(fact(result,'sdk.receiver-same'),'true');assert.equal(fact(result,'sdk.promise-same'),'true');assert.equal(result.identities[0].shape,'valid');
    const second=await inspect(t,`window.descriptors=0;window.authClient=new Proxy({getIsLoggedIn:()=>true,guestInfoPromise:Promise.resolve(${guest})},{getOwnPropertyDescriptor(target,key){if(key!=='guestInfoPromise'||++descriptors===2)throw Error('PRIVATE');return Reflect.getOwnPropertyDescriptor(target,key)}})`);
    assert.equal(fact(second.result,'sdk.error-phase'),'descriptor-after');assert.equal((second.f.win as any).descriptors,2);
});

test('R2 Hilton post-await source mutations preserve original early exits and negative observation timing',async t=>{
    const scenarios:Record<string,[string,string,string|undefined]>={
        receiver:["window.authClient={}",'sdk.receiver-same','false'],
        receiverError:["Object.defineProperty(window,'authClient',{get(){throw Error('PRIVATE')}})",'sdk.error-phase','receiver-after'],
        methodMissing:["delete client.getIsLoggedIn",'sdk.method-after-kind','absent'],
        methodNull:["client.getIsLoggedIn=null",'sdk.method-after-kind','null'],
        methodOther:["client.getIsLoggedIn=1",'sdk.method-after-kind','other'],
        methodError:["Object.defineProperty(client,'getIsLoggedIn',{get(){throw Error('PRIVATE')}})",'sdk.error-phase','method-after'],
        callError:["client.getIsLoggedIn=()=>{throw Error('PRIVATE')}",'sdk.error-phase','call-after'],
        promiseMissing:["delete client.guestInfoPromise",'sdk.promise-after-descriptor','absent'],
        promiseAccessor:["Object.defineProperty(client,'guestInfoPromise',{get(){throw Error('PRIVATE')}})",'sdk.promise-after-descriptor','accessor'],
        promiseChanged:[`client.guestInfoPromise=Promise.resolve(${guest})`,'sdk.promise-same','false'],
        promiseProxy:["client.guestInfoPromise=new Proxy({},{getPrototypeOf(){throw Error('PRIVATE')}})",'sdk.promise-same','false'],
    };
    for(const [name,[mutation,id,expected]]of Object.entries(scenarios)){
        const {result}=await inspect(t,`const client={getIsLoggedIn:()=>true};window.authClient=client;client.guestInfoPromise=Promise.resolve().then(()=>{${mutation};return ${guest}})`);
        assert.equal(fact(result,id),expected,name);assert.equal(result.identities[0].shape,'absent',name);
        if(name==='promiseChanged'||name==='promiseProxy')assert.equal(fact(result,'sdk.promise-after-kind'),undefined);
    }
    for(const truth of ['undefined','null',"'true'",'Promise.resolve(true)','false']){
        const {result}=await inspect(t,`const client={getIsLoggedIn:()=>true};window.authClient=client;client.guestInfoPromise=Promise.resolve().then(()=>{client.getIsLoggedIn=()=>${truth};return ${guest}})`,'<button>Sign in</button>');
        assert.equal(fact(result,'page.signin-visible'),truth==='false'?'true':undefined);assert.equal(fact(result,'sdk.promise-after-descriptor'),undefined);
    }
    const removed=await inspect(t,"window.authClient={getIsLoggedIn(){document.querySelector('button').remove();return false}}",'<button>Sign in</button>');
    assert.equal(fact(removed.result,'page.signin-visible'),'false');
    const after=await inspect(t,`const raw=${guest};let calls=0;window.authClient={guestInfoPromise:Promise.resolve(raw),getIsLoggedIn(){if(++calls===2)raw.guest.hhonors.hhonorsNumber='987654321';return true}}`);
    const stable=await inspect(t,"window.authClient={guestInfoPromise:Promise.resolve({guest:{hhonors:{hhonorsNumber:'987654321'}}}),getIsLoggedIn:()=>true}");
    assert.deepEqual(after.result.identities,stable.result.identities);
});

test('R2 missing Hilton SDK title and app facts are exact and lazy, and ready probes never read titles',async t=>{
    for(const title of ['Hilton Page Reference Code','Hilton Honors Login','Hilton Honors Login PRIVATE','PRIVATE unknown document'])for(const app of [true,false]){
        const {result}=await inspect(t,'window.authClient=null',`<title>${title}</title>${app?'<script id="__NEXT_DATA__"></script>':''}<button>Sign in</button>`);
        assert.equal(fact(result,'reference-page.present'),title==='Hilton Page Reference Code'?'true':'false');assert.equal(fact(result,'login-title.present'),title==='Hilton Honors Login'?'true':'false');assert.equal(fact(result,'app-shell.present'),title==='Hilton Page Reference Code'?undefined:String(app));
    }
    for(const client of ['{}','{getIsLoggedIn:()=>false}','{getIsLoggedIn:()=>undefined}',`{getIsLoggedIn:()=>true,guestInfoPromise:Promise.resolve(${guest})}`]){
        const {f}=await inspect(t,`Object.defineProperty(document,'title',{get(){throw Error('PRIVATE')}});window.authClient=${client}`);
        assert.equal((await f.execute('document.probe',{document:await f.pin(),facts:['document.ready']})).complete,true);
    }
    const refused=await inspect(t,"Object.defineProperty(window,'authClient',{get(){throw Error('PRIVATE')}})",'<h1>Access Denied</h1>');
    assert.equal(fact(refused.result,'page.refusal'),'true');assert.equal(fact(refused.result,'sdk.present'),undefined);
});

test('R2 Hilton identity missing and malformed source leaves never gain a digest',async t=>{
    for(const raw of ['undefined','null',"''",'true','{}',"'•••• 6789'","'123'","'123456789@example.com'"]){
        const {result}=await inspect(t,`window.authClient={getIsLoggedIn:()=>true,guestInfoPromise:Promise.resolve({guest:{hhonors:{hhonorsNumber:${raw}}}})}`);
        assert.equal(result.facts.find((v:any)=>v.id==='sdk.member-nullish')?.value,['undefined','null'].includes(raw)?'true':'false');
        assert.equal(result.identities[0].digest,null);assert.notEqual(result.identities[0].shape,'valid',raw);
        assert.equal(fact(result,'sdk.promise-same'),'true');
    }
});

test('R2 SDK origin changes after await stop before the second ordinary lookup',async t=>{
    const f=primitiveFixture({provider:'hilton',href:'https://www.hilton.com/en/hilton-honors/login/',html:''});t.after(f.close);const document=await f.pin();
    (f.win as any).changeOrigin=()=>f.dom.reconfigure({url:'https://other.example/'});
    const original=f.api.scripting.executeScript;
    f.api.scripting.executeScript=script=>{if(script.func.name==='captureHotelRead')f.win.eval(`window.reads=0;const client={getIsLoggedIn:()=>true,guestInfoPromise:Promise.resolve().then(()=>{changeOrigin();return ${guest}})};Object.defineProperty(window,'authClient',{get(){reads++;return client}})`);return original(script)};
    await assert.rejects(f.execute('sdk.read',{document,operation:'hilton.session',salt}),(e:any)=>e.code==='document-changed');assert.equal((f.win as any).reads,1);
});

test('R2 own-data configuration observations do not scan unrelated page controls',async t=>{
    for(const provider of ['hilton','ihg']as const){
        const f=primitiveFixture({provider,href:provider==='hilton'?'https://www.hilton.com/en/hilton-honors/login/':'https://www.ihg.com/hotels/us/en/reservation',html:''});t.after(f.close);const document=await f.pin();
        f.win.document.createTreeWalker=()=>{throw Error('Unrelated page scan')};
        const result=await f.execute('sdk.read',{document,operation:provider==='hilton'?'hilton.configuration':'ihg.configuration',salt});assert.equal(result.complete,true);
    }
});

test('R2 readiness and non-echo probes never inspect foreign or Marriott input values',async t=>{
    for(const provider of ['hilton','ihg','marriott']as const){
        const href=provider==='hilton'?'https://www.hilton.com/en/hilton-honors/login/':provider==='ihg'?'https://www.ihg.com/hotels/us/en/reservation':'https://www.marriott.com/search/findHotels.mi';
        const f=primitiveFixture({provider,href,html:'<input type="text" readonly role="textbox" aria-label="Dates"><input type="text" readonly role="textbox" aria-label="Rooms &amp; Guests">'});t.after(f.close);const document=await f.pin();
        let reads=0;const descriptor=Object.getOwnPropertyDescriptor(f.win.HTMLInputElement.prototype,'value')!;
        Object.defineProperty(f.win.HTMLInputElement.prototype,'value',{...descriptor,get(){reads++;throw Error('PRIVATE')}});
        for(const facts of [['document.ready'],['document.same','page.refusal','page.challenge','page.password-visible']]as const)assert.equal((await f.execute('document.probe',{document,facts:[...facts]})).complete,true);
        assert.equal(reads,0);
    }
});
