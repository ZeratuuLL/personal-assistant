import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import type {JSDOM} from 'jsdom';
import {originalProviderCases} from './fixtures/hotel-provider-replay.js';
import {attachPrimitiveFixture,primitiveFixture} from './fixtures/hotel-primitives.js';
const url=new URL('./marriott-public-price-page.test.ts',import.meta.url),b:any={};
const inventory=JSON.parse(readFileSync(new URL('./fixtures/hotel-provider-inventory.json',import.meta.url),'utf8')).browser;
assert.equal(createHash('sha256').update(readFileSync(url)).digest('hex'),inventory['marriott-public-price-page.test.ts'].sha256);
await originalProviderCases(url,{names:['fixture','card','header'],into:b});
test('fixed Marriott results-state preserves every native public denial challenge and rate-limit marker without heading export',async()=>{
 const families={denied:['Access denied','Forbidden','Request blocked','Request was blocked','Request rejected','Request was rejected'],challenge:['Verify you are human','Verify that you are human','Verify you are a human','Verify that you are a human','Security check','Security verification','Checking your browser'],'rate-limited':['Too many requests','Rate limit','Rate limited','Rate limit exceeded']};
 let variants=0;
 for(const [state,labels]of Object.entries(families))for(const label of labels)for(const shape of ['h1','h2','h3','alert','aria','title']){
  const marker=shape==='alert'?'<div role="alert">'+label+'!</div>':shape==='aria'?'<h2 aria-label="  '+label+'  ">Public</h2>':shape==='title'?'<h2 aria-label=" " title="'+label+'.">Public</h2>':'<'+shape+'>'+label+'</'+shape+'>';
  const old=b.fixture(marker+b.card());try{assert.equal((await old.run()).status,state==='denied'?'access-denied':state)}finally{old.close()}
  const page=b.fixture(marker+b.card()),f=attachPrimitiveFixture({window:page.w}as JSDOM,{provider:'marriott'});
  try{let values=0;const d=Object.getOwnPropertyDescriptor(page.w.HTMLInputElement.prototype,'value')!;Object.defineProperty(page.w.HTMLInputElement.prototype,'value',{...d,get(){values++;throw Error('PRIVATE')}});
   const r=await f.execute('document.probe',{document:await f.pin(),facts:['marriott.results-state']});assert.equal(r.complete,true);assert.deepEqual(r.facts,[{id:'marriott.results-state',value:state}]);assert.equal(values,0);assert.ok(!JSON.stringify(r).includes(label));variants++;
   // The local consumer refuses this fixed state. Safe raw catalog evidence
   // remains a separate read authority, as it does for network observations.
  }finally{f.close()}
 }
 assert.equal(variants,102);
});
test('Marriott results-state excludes hidden private unsafe oversized and non-marker text and stays route scoped',async()=>{
 const markers=['<h2 hidden>Verify you are human</h2>','<div data-testid="account"><h2>Verify you are human</h2></div>','<h2 aria-label="token=PRIVATE">Verify you are human</h2>','<h2 aria-label="'+' '.repeat(129)+'">Verify you are human</h2>','<h2>Learn about security checks</h2>','<p>Too many requests</p>','<h2 aria-label="'+'x'.repeat(241)+'">Too many requests</h2>'];
 for(const marker of markers){const old=b.fixture(marker+b.card());try{assert.equal((await old.run()).status,'ready')}finally{old.close()}const page=b.fixture(marker+b.card()),f=attachPrimitiveFixture({window:page.w}as JSDOM,{provider:'marriott'});try{const r=await f.execute('document.probe',{document:await f.pin(),facts:['marriott.results-state']});assert.equal(r.complete,true);assert.deepEqual(r.facts,[{id:'marriott.results-state',value:'none'}]);assert.doesNotMatch(JSON.stringify(r),/PRIVATE/)}finally{f.close()}}
 for(const [provider,href]of [['marriott','https://www.marriott.com/'],['hilton','https://www.hilton.com/en/hilton-honors/login/']]as const){const f=primitiveFixture({provider,href,html:'<h2>Too many requests</h2>'});try{await assert.rejects(f.execute('document.probe',{document:await f.pin(),facts:['marriott.results-state']}),(e:any)=>e.code==='unauthorized-origin')}finally{f.close()}}
});
