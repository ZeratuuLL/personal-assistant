import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {JSDOM} from 'jsdom';
import {fixtureDeclarations} from './fixtures/hotel-provider-compatibility.js';
import {primitiveFixture,actionId} from './fixtures/hotel-primitives.js';
import {marriottManagedValues} from '../src/hotel/providers/marriott/query.js';

// Ruling 2: reuse the actual reviewed fixture constructor, including its nested
// metadata, rewritten rate references, distance and pagination controls. Source:
// marriott-public-price-page.test.ts:17–37, results-page.ts at d30a7c4.
const native=fixtureDeclarations(new URL('./fixtures/provider-page-declarations/marriott-public-price-page.ts',import.meta.url),
    ['q','label','href','destination','header','rate','card','fixture'],
    {JSDOM,vm,TextEncoder,marriottManagedValues,serialized:'()=>({})'});
function fixture(body?:string,header?:string,extended=false) {
    const original=native.fixture(body,header);
    const f=primitiveFixture({href:original.w.location.href,html:original.w.document.documentElement.outerHTML,extended});original.close();
    return f;
}
// Heavy JSDOM scenarios use the contract's maximum per-command timeout so root-suite file parallelism cannot
// trip the 2,500 ms default; the bound under test is still enforced by the executor's node/control/anchor caps.
const heavyTimeoutMs=10000;
async function catalog(f:ReturnType<typeof fixture>,timeoutMs?:number) {
    const document=await f.pin();
    return f.execute('document.extract',{document,authority:'marriott.catalog',selectors:['button','a','.distance-value'],fields:['text']},timeoutMs);
}
const texts=(r:any)=>r.rows.map((row:any)=>row.text);

test('R2 Marriott catalog projects only registered accessible name and rate leaves with untouched formatted amounts',async()=>{
    for(const attrs of ['aria-label="JW Marriott Miami"','aria-label=" " title="JW Marriott Miami"']) {
        const f=fixture(`<article class="bonvoy-card 123456789 ${'x'.repeat(2100)}" id="card-123456789"><button ${attrs}></button><input type="hidden" name="booking-code"><input type="number"><input type="tel">${native.rate('1,234.56 USD / Night')}</article>`);
        try {
            const value=Object.getOwnPropertyDescriptor(f.win.HTMLInputElement.prototype,'value')!;
            Object.defineProperty(f.win.HTMLInputElement.prototype,'value',{...value,get(){if(['hidden','number','tel'].includes(this.type))throw Error('private value read');return value.get!.call(this)}});
            const result=await catalog(f);assert.ok(texts(result).includes('JW Marriott Miami'));assert.ok(texts(result).includes('1,234.56 USD / Night'));
            assert.doesNotMatch(JSON.stringify(result),/booking-code|123456789|bonvoy-card/);
        }finally{f.close();}
    }
    for(const body of [native.card('JW Marriott Miami','401USD / Night','<input type="password">'),native.card('JW Marriott Miami','401USD / Night','<input type="email">'),'<section class="account">'+native.card()+'</section>',native.card().replace('>JW Marriott Miami</button>',' aria-label="Bearer private-canary">JW Marriott Miami</button>')]) {
        const f=fixture(body);try{assert.ok(!texts(await catalog(f)).includes('JW Marriott Miami'));}finally{f.close();}
    }
    for(const tag of ['input','select','textarea','button'])for(const autocomplete of ['username','EMAIL','current-password','new-password','one-time-code','section-billing cc-number','x'.repeat(257)]) {
        const f=fixture(`<article><button aria-label="JW Marriott Miami"></button><${tag} autocomplete="${autocomplete}"></${tag}>${native.rate()}</article>`);
        try{assert.ok(!texts(await catalog(f)).includes('JW Marriott Miami'),tag+' '+autocomplete);}finally{f.close();}
    }
});

test('R2 Marriott catalog country aliases correlate while mismatched untouched destination fails closed',async()=>{
    for(const [place,allowed] of [['Miami FL United States',true],['Miami, FL, US',true],['MiamiFL, USA',true],['Miami Beach FL USA',false],['MiamiFLUSA'+'!'.repeat(8192),false],['Miami FL USA\t',false],['Miami FL USA Bearer private-canary',false]] as const) {
        const f=fixture(undefined,native.header.replace('value="Miami, FL, USA"',`value="${place}"`));
        try{assert.equal(texts(await catalog(f)).includes('JW Marriott Miami'),allowed);}finally{f.close();}
    }
});

test('R2 Marriott partial depth evidence cannot authorize an effect',async t=>{
    // This exercises the depth cap and effect refusal, not JSDOM wall-clock speed.
    // Keep the executor and serialized page on the same instant under CPU load.
    const now=Date.now();t.mock.method(Date,'now',()=>now);
    const f=primitiveFixture({href:'https://www.marriott.com/',html:'<main><input name="input-text-Destination"><button type="button">Find Hotels</button></main>'+'<section>'.repeat(66)+'<button>Unrelated</button>'+'</section>'.repeat(66)});
    t.mock.method(f.win.Date,'now',()=>now);
    try {
        const document=await f.pin();let clicks=0;f.win.document.querySelector('button')!.addEventListener('click',()=>clicks++);
        const r=await f.execute('document.extract',{document,authority:'marriott.find-hotels',selectors:['button'],fields:['node']});
        assert.equal(r.complete,false);assert.equal(r.limit,'nodes');assert.ok(r.rows[0]?.node);
        await assert.rejects(f.execute('public.click',{document,node:r.rows[0].node,authority:'marriott.find-hotels',actionId:actionId(),guards:[]}),(e:any)=>e.code==='incomplete');
        assert.equal(clicks,0);
    }finally{f.close();}
});

test('R2 Marriott public descendant visibility and 64-level depth remain independently bounded',async t=>{
    // The visibility and 64-level node caps are under test, not JSDOM wall-clock speed. Freeze Date and setTimeout in the
    // executor and page realms so the command deadline cannot fire under CPU load; every cap assertion stays.
    t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.now()});
    const f=fixture(native.card('Visible hotel')+native.card('Zero rectangle hotel'));t.mock.method(f.win.Date,'now',()=>Date.now());
    try {
        Object.defineProperty(f.win.document.querySelectorAll('article')[1]!.querySelector('a')!,'getClientRects',{value:()=>[]});
        const result=await catalog(f);assert.ok(texts(result).includes('Zero rectangle hotel'));assert.equal(texts(result).filter((v:string)=>v==='401USD / Night').length,1);
    }finally{f.close();}
    for(const count of [58,59]) {
        const f=fixture('<h2>Available hotels</h2>'+'<section>'.repeat(count)+native.card()+'</section>'.repeat(count));t.mock.method(f.win.Date,'now',()=>Date.now());
        try{const result=await catalog(f,heavyTimeoutMs);assert.equal(texts(result).includes('JW Marriott Miami'),count===58);assert.equal(result.complete,false);assert.equal(result.limit,'nodes');assert.ok(!texts(result).includes('401USD / Night'));}finally{f.close();}
    }
});

test('R2 Marriott fixed hint facts observe structural layout without native values text or public names',async()=>{
    for(const kind of ['public','rate-hidden','rate-private','rate-form','field-hidden','field-unlaid','field-private','absent','wrong-shape']) {
        const body=kind==='rate-form'?'<form>'+native.card()+'<input type="password"></form>':kind==='rate-hidden'?'<section hidden>'+native.card()+'</section>':kind==='rate-private'?'<section class="account">'+native.card()+'</section>':native.card();
        const field=kind==='absent'?'':kind==='wrong-shape'?native.destination.replace('destinationAddress.destination','other'):kind==='field-hidden'?'<section hidden>'+native.destination+'</section>':kind==='field-private'?'<section class="account">'+native.destination+'</section>':native.destination;
        const f=fixture(body,field);try {
            const document=await f.pin();let values=0,text=0;
            Object.defineProperty(f.win.HTMLInputElement.prototype,'value',{get(){values++;throw Error('no native values')}});
            Object.defineProperty(f.win.Node.prototype,'textContent',{get(){text++;throw Error('no text')}});
            if(kind==='field-unlaid')Object.defineProperty(f.win.document.getElementById('search-destination')!,'getClientRects',{value:()=>[]});
            const r=await f.execute('document.probe',{document,facts:['marriott.destination-hint','marriott.rate-hint']});
            assert.deepEqual(r.facts,[{id:'marriott.destination-hint',value:String(!['field-hidden','field-unlaid','field-private','absent','wrong-shape'].includes(kind))},{id:'marriott.rate-hint',value:String(!kind.startsWith('rate-'))}]);
            assert.equal(values,0);assert.equal(text,0);assert.doesNotMatch(JSON.stringify(r.facts),/Miami|401|P0001/);
        }finally{f.close();}
    }
});

test('R2 Marriott initial navigation metadata reads only bounded status after exact query guards',async()=>{
    for(const status of [100,200,403,599,99,600,200.5,'200',null,undefined,NaN,Infinity]) {
        const f=fixture();try {
            const document=await f.pin();let reads=0;
            Object.defineProperty(f.win.performance,'getEntriesByType',{value:(kind:string)=>{assert.equal(kind,'navigation');reads++;return [{responseStatus:status,get name(){throw Error('no URL read')}}]}});
            const r=await f.execute('document.probe',{document,facts:['navigation.response-status'],context:{...native.q}});
            assert.deepEqual(r.facts,[{id:'navigation.response-status',value:typeof status==='number'&&Number.isInteger(status)&&status>=100&&status<=599?status:'absent'}]);assert.equal(reads,1);
        }finally{f.close();}
    }
    for(const kind of ['absent','call-error','getter-error','hints','query','no-context']) {
        const f=fixture();try {
            const document=await f.pin();let reads=0;
            Object.defineProperty(f.win.performance,'getEntriesByType',{value:()=>{reads++;if(kind==='call-error')throw Error('PRIVATE');if(kind==='getter-error')return [{get responseStatus(){throw Error('PRIVATE')}}];return []}});
            if(kind==='no-context')await assert.rejects(f.execute('document.probe',{document,facts:['navigation.response-status']}),(e:any)=>e.code==='invalid-input');
            else {
                const r=kind==='hints'?await f.execute('document.probe',{document,facts:['marriott.destination-hint']}):await f.execute('document.probe',{document,facts:['navigation.response-status'],context:kind==='query'?{...native.q,adults:1}:{...native.q}});
                assert.doesNotMatch(JSON.stringify(r),/PRIVATE/);if(kind!=='hints')assert.equal(r.facts[0].value,'absent');
            }
            assert.equal(reads,['hints','query','no-context'].includes(kind)?0:1);
        }finally{f.close();}
    }
});

test('R2 Marriott structural probes reject mid-read root URL and readiness changes without returning stale facts',async()=>{
    for(const kind of ['root','url','loading']) {
        const f=fixture();try {
            const document=await f.pin(),walk=f.win.document.createTreeWalker.bind(f.win.document);let changed=false;
            f.win.document.createTreeWalker=((...args:any[])=>{const walker=(walk as any)(...args),next=walker.nextNode.bind(walker);walker.nextNode=()=>{if(!changed){changed=true;if(kind==='root')f.win.document.documentElement.replaceWith(f.win.document.createElement('html'));if(kind==='url')f.win.history.replaceState(null,'','/account');if(kind==='loading')Object.defineProperty(f.win.document,'readyState',{get:()=> 'loading'});}return next()};return walker}) as typeof walk;
            await assert.rejects(f.execute('document.probe',{document,facts:['marriott.destination-hint','marriott.rate-hint']}),(e:any)=>e.code==='document-changed');
        }finally{f.close();}
    }
});


test('R2 Marriott hints retain source private-context exclusions and exact control and anchor caps',async t=>{
    // The exact 6,000-control/anchor boundaries must not depend on JSDOM finishing
    // within even the maximum command timeout. Freeze both realms, keeping every cap.
    const now=Date.now();t.mock.method(Date,'now',()=>now);
    for(const shell of ['<footer>BODY</footer>','<form action="/account">BODY</form>','<section aria-label="Sign in">BODY</section>']){
        const f=fixture(shell.replace('BODY',native.card()),shell.replace('BODY',native.destination));try{
            t.mock.method(f.win.Date,'now',()=>now);
            const r=await f.execute('document.probe',{document:await f.pin(),facts:['marriott.destination-hint','marriott.rate-hint']});assert.ok(r.facts.every((fact:any)=>fact.value==='false'));
        }finally{f.close();}
    }
    for(const extra of [5996,5997]){ // destination + two card buttons + sort = four controls
        const f=fixture(native.card()+'<button></button>'.repeat(extra),native.destination,true);try{
            t.mock.method(f.win.Date,'now',()=>now);
            const count=f.win.document.querySelectorAll('input,select,textarea,button').length;
            const r=await f.execute('document.probe',{document:await f.pin(),facts:['marriott.destination-hint','marriott.rate-hint'],maxNodes:24000},heavyTimeoutMs);assert.ok(r.facts.every((fact:any)=>fact.value===String(count<=6000)));
        }finally{f.close();}
    }
    for(const extra of [5999,6000]){ // pagination anchors have no href; count only native a[href]
        const f=fixture('<a href="/unrelated"></a>'.repeat(extra)+native.card(),native.destination,true);try{
            t.mock.method(f.win.Date,'now',()=>now);
            const index=[...f.win.document.querySelectorAll('a[href]')].findIndex(el=>el.getAttribute('href')?.startsWith('/search/availabilityCalendar.mi'));
            const r=await f.execute('document.probe',{document:await f.pin(),facts:['marriott.rate-hint'],maxNodes:24000},heavyTimeoutMs);assert.equal(r.facts[0].value,String(index<6000));
        }finally{f.close();}
    }
});

test('R2 Marriott mid-read in-place rewrites on the same route keep the read; malformed or foreign fragments refuse',async()=>{
    for(const suffix of ['&view=list#/0/','&deviceType=desktop-web#/234/','&view=grid','&opaque=changed','#/0','&view=list&view=list','&fromDate=11%2F23%2F2026','&view=%ZZ']){
        const f=fixture();try{
            const document=await f.pin(),walk=f.win.document.createTreeWalker.bind(f.win.document);let changed=false;
            f.win.document.createTreeWalker=((...args:any[])=>{const walker=(walk as any)(...args),next=walker.nextNode.bind(walker);walker.nextNode=()=>{if(!changed){changed=true;f.win.history.replaceState(null,'',f.win.location.href+suffix);}return next()};return walker}) as typeof walk;
            const read=f.execute('document.probe',{document,facts:['marriott.destination-hint','marriott.rate-hint']});
            // An unregistered key's in-place change keeps the read; a duplicated or foreign presentation
            // value, an unregistered fragment or malformed encoding is not the registered route.
            if(['&view=list#/0/','&deviceType=desktop-web#/234/','&opaque=changed'].includes(suffix))assert.ok((await read).facts.every((fact:any)=>fact.value==='true'),suffix);
            else await assert.rejects(read,(e:any)=>e.code==='document-changed',suffix);
        }finally{f.close();}
    }
});


test('R2 Marriott hint ancestor exhaustion cannot become complete negative evidence',async()=>{
    const f=fixture('<section>'.repeat(66)+native.card()+'</section>'.repeat(66),native.destination);try{
        const result=await f.execute('document.probe',{document:await f.pin(),facts:['marriott.destination-hint','marriott.rate-hint']});assert.equal(result.complete,false);assert.equal(result.limit,'nodes');assert.deepEqual(result.facts,[]);
    }finally{f.close();}
});
