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
const native=fixtureDeclarations(new URL('./marriott-public-price-page.test.ts',import.meta.url),
    ['q','label','href','destination','header','rate','card','fixture'],
    {JSDOM,vm,TextEncoder,marriottManagedValues,serialized:'()=>({})'});
function fixture(body?:string,header?:string) {
    const original=native.fixture(body,header);
    const f=primitiveFixture({href:original.w.location.href,html:original.w.document.documentElement.outerHTML});original.close();
    return f;
}
async function catalog(f:ReturnType<typeof fixture>) {
    const document=await f.pin();
    return f.execute('document.extract',{document,authority:'marriott.catalog',selectors:['button','a','.distance-value'],fields:['text']});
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

test('R2 Marriott partial depth evidence cannot authorize an effect',async()=>{
    const f=primitiveFixture({href:'https://www.marriott.com/',html:'<main><input name="input-text-Destination"><button type="button">Find Hotels</button></main>'+'<section>'.repeat(66)+'<button>Unrelated</button>'+'</section>'.repeat(66)});
    try {
        const document=await f.pin();let clicks=0;f.win.document.querySelector('button')!.addEventListener('click',()=>clicks++);
        const r=await f.execute('document.extract',{document,authority:'marriott.find-hotels',selectors:['button'],fields:['node']});
        assert.equal(r.complete,false);assert.equal(r.limit,'nodes');assert.ok(r.rows[0]?.node);
        await assert.rejects(f.execute('public.click',{document,node:r.rows[0].node,authority:'marriott.find-hotels',actionId:actionId(),guards:[]}),(e:any)=>e.code==='incomplete');
        assert.equal(clicks,0);
    }finally{f.close();}
});

test('R2 Marriott public descendant visibility and 64-level depth remain independently bounded',async()=>{
    const f=fixture(native.card('Visible hotel')+native.card('Zero rectangle hotel'));
    try {
        Object.defineProperty(f.win.document.querySelectorAll('article')[1]!.querySelector('a')!,'getClientRects',{value:()=>[]});
        const result=await catalog(f);assert.ok(texts(result).includes('Zero rectangle hotel'));assert.equal(texts(result).filter((v:string)=>v==='401USD / Night').length,1);
    }finally{f.close();}
    for(const count of [58,59]) {
        const f=fixture('<h2>Available hotels</h2>'+'<section>'.repeat(count)+native.card()+'</section>'.repeat(count));
        try{const result=await catalog(f);assert.equal(texts(result).includes('JW Marriott Miami'),count===58);assert.equal(result.complete,false);assert.equal(result.limit,'nodes');assert.ok(!texts(result).includes('401USD / Night'));}finally{f.close();}
    }
});
