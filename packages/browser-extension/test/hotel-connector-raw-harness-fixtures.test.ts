import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import type {JSDOM} from 'jsdom';
import {originalProviderCases} from './fixtures/hotel-provider-replay.js';
import {attachPrimitiveFixture,salt,nodeFrom} from './fixtures/hotel-primitives.js';
import * as rows from '../../hotel-harness/test/marriott-room-rows.fixture.js';

const inventory=JSON.parse(readFileSync(new URL('./fixtures/hotel-provider-inventory.json',import.meta.url),'utf8'));
async function bindings(name:string,names:string[]){
    const file=new URL('./'+name,import.meta.url),into:any={};
    assert.equal(createHash('sha256').update(readFileSync(file)).digest('hex'),inventory.browser[name].sha256);
    await originalProviderCases(file,{names,into});return into;
}
const get=(value:any,path:(string|number)[])=>path.reduce((v,key)=>v?.[key],value);

test('raw harness IHG reward fixture preserves every public split leaf and excludes confidential totals',async()=>{
    const b=await bindings('ihg-public-contract-page.test.ts',['rewardPayload','rewardQuery','resultsHref','page','observed']);
    const p=b.page('<main></main>',b.resultsHref(undefined,b.rewardQuery)),f=attachPrimitiveFixture(p.dom,{provider:'ihg'});
    try{
        const payload=b.rewardPayload(),q=b.rewardQuery;let requests=0;
        f.win.fetch=async(raw,init)=>{requests++;const url=new URL(String(raw));assert.equal(url.origin+url.pathname,'https://apis.ihg.com/availability/v3/hotels/offers');assert.deepEqual([...url.searchParams],[['fieldset','rateDetails,rateDetails.policies,rateDetails.bonusRates,rateDetails.upsells,alternatePayments']]);assert.equal(init?.method,'POST');assert.equal(init?.credentials,'include');assert.equal(init?.redirect,'error');assert.equal(new Headers(init?.headers).get('x-ihg-api-key'),'KEY_CANARY_DO_NOT_EXPORT_7a6d16f9');return new Response(JSON.stringify(payload),{headers:{'content-type':'application/json'}})};
        const r=await f.execute('fetch.read',{document:await f.pin(),endpoint:'ihg.offers',input:{products:[{productCode:'SR',guestCounts:[{otaCode:'AQC10',count:q.adults},{otaCode:'AQC8',count:0}],startDate:q.checkIn,endDate:q.checkOut,quantity:1}],startDate:q.checkIn,endDate:q.checkOut,hotelMnemonics:['MIABC'],rates:{ratePlanCodes:[{internal:'IVANI'}]},options:{disabilityMode:'ACCESSIBLE_AND_NON_ACCESSIBLE',returnAdditionalRatePlanDescriptions:true,includePackageDetails:true,includeTaxDetails:true}},salt});
        assert.equal(requests,1);assert.equal(r.complete,true);assert.equal(r.limit,null);
        const prefix=['hotels',0,'rateDetails','offers',1],cell=(path:(string|number)[])=>r.public.find((v:any)=>JSON.stringify(v.path)===JSON.stringify([...prefix,...path]));
        const expectedPaths:(string|number)[][]=[['ratePlanCode'],['policies','isRefundable'],['policies','cancellationNoShow','description'],['policies','cancellationNoShow','deadline','dateTime'],['rewardNights','pointsOnly','totalPoints'],['rewardNights','pointsOnly','averageDailyPoints'],['rewardNights','pointsCash','nonRefundable']];
        for(let day=0;day<2;day++)for(const key of ['stayDate','points'])expectedPaths.push(['rewardNights','pointsOnly','daily',day,key]);
        for(let split=0;split<6;split++){
            for(const key of ['depositId','currency','totalPoints','totalCash','averageDailyCash','averageDailyPoints','totalPointsPurchased','totalPointsRedeemed','consent'])expectedPaths.push(['rewardNights','pointsCash','options',split,key]);
            for(let day=0;day<2;day++)for(const key of ['stayDate','points'])expectedPaths.push(['rewardNights','pointsCash','options',split,'daily',day,key]);
        }
        for(const path of expectedPaths){const raw=get(payload,[...prefix,...path]),expected=typeof raw==='string'&&['description','consent','nonRefundable','dateTime'].includes(String(path.at(-1)))?raw.normalize('NFKC').replace(/\s+/g,' ').trim():raw;assert.notEqual(expected,undefined);assert.deepEqual(cell(path)?.value,expected,path.join('.'));}
        assert.equal(expectedPaths.length,89);
        assert.deepEqual(b.observed.rewardNights.pointsCash.options.map((v:any)=>[v.totalPoints,v.totalCash]),[[37000,38],[33000,66],[29000,90],[25000,110],[21000,130],[11000,176]]);
        assert.ok(!r.public.some((v:any)=>v.path.some((p:unknown)=>typeof p==='string'&&p.startsWith('original'))));
        assert.ok(!r.public.some((v:any)=>v.path.slice(0,6).join('.')==='hotels.0.rateDetails.offers.1.totalRate'));
        assert.doesNotMatch(JSON.stringify(r),/KEY_CANARY|KEY_CANARY_DO_NOT_EXPORT_7a6d16f9/);
    }finally{f.close()}
});

for(const [array,name,points,count]of [['observedRoomRows','observedRoomName',false,59],['observedRewardRoomRows','observedRewardRoomName',true,37],['observedAloftRoomRows','observedAloftRoomName',false,60]]as const)test('raw harness Marriott rows / '+array,async t=>{
    // This asserts the complete row export, not JSDOM wall-clock speed. Freeze Date and setTimeout in the executor and
    // page realms so the command-budget deadline cannot fire under CPU load; every row, count and guard assertion stays.
    t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.now()});
    const b=await bindings('marriott-room-'+(points?'points':'rates')+'.test.ts',['page','header','card','query','hotel']);
    for(const variant of ['valid','wrong-stay','hidden','private']){
        // These modern header dates are deliberately synthetic. No omitted
        // historical Aloft rows or dates are reconstructed from parser outputs.
        const p=b.page(b.header(points?{points:true}:{taxes:true})+'<h2>Select a Room and Rate</h2><ul>'+b.card(rows[name])+'</ul>');
        const f=attachPrimitiveFixture({window:p.w}as JSDOM,{provider:'marriott'});
        t.mock.method(f.win.Date,'now',()=>Date.now());
        try{
            const card=p.d.querySelector('.room-card')!;card.replaceChildren();
            for(const [index,text]of rows[array].entries()){const el=p.d.createElement(index===0?'h3':text==='Hide Rates'?'button':'span');if(text==='Hide Rates'){el.setAttribute('type','button');el.setAttribute('data-testid','rate-button')}el.append(p.d.createTextNode(text));card.append(el)}
            if(variant==='hidden')card.hidden=true;if(variant==='private')card.classList.add('member-offer');
            let effects=0;p.d.addEventListener('click',()=>effects++);p.d.addEventListener('submit',()=>effects++);
            const document=await f.pin(),context={kind:'marriott-stay' as const,hotel:b.hotel,...b.query,...(variant==='wrong-stay'?{adults:3}:{})};
            const selected=await f.execute('document.extract',{document,authority:'marriott.room-rates',selectors:['.room-card'],fields:['node'],context});
            if(variant==='valid'){
                const r=await f.execute('document.extract',{document,authority:'marriott.room-rates',root:nodeFrom(selected),selectors:['h3','span','button'],fields:['text'],context});
                assert.equal(r.complete,true);assert.equal(r.rows.length,count);assert.deepEqual(r.rows.map((v:any)=>v.text),rows[array]);
            }else assert.deepEqual(selected.rows,[],variant);
            assert.equal(effects,0);
        }finally{f.close()}
    }
});
