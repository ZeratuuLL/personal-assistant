import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import type {JSDOM} from 'jsdom';
import {originalProviderCases} from './fixtures/hotel-provider-replay.js';
import {attachPrimitiveFixture,actionId,nodeFrom} from './fixtures/hotel-primitives.js';
const inventory=JSON.parse(readFileSync(new URL('./fixtures/hotel-provider-inventory.json',import.meta.url),'utf8'));
async function bindings(file:string,names:string[]){const url=new URL('./'+file,import.meta.url),into:any={};assert.equal(createHash('sha256').update(readFileSync(url)).digest('hex'),inventory.browser[file].sha256);await originalProviderCases(url,{names,into});return into}

test('original Marriott native results echoes require exact shape and label before any native value read',async()=>{
 const b=await bindings('marriott-public-price-page.test.ts',['fixture','card','currentHeader','currentDestination','header','destination']);
 for(const change of ['legacy','current','autocomplete','role','id','label','label-private','label-absent','legacy-id','legacy-name','duplicate','hidden-current','hidden-legacy','hidden-invalid','non-input','date','guest']){
  let header=change==='legacy'?b.header:b.currentHeader();
  if(change==='legacy-id')header=b.header.replaceAll('search-destination','homepage-field');
  if(change==='legacy-name')header=b.header.replace('name="destinationAddress.destination"','name="other"');
  if(change==='label')header=header.replace('Destination</label>','Other</label>');
  if(change==='label-private')header=header.replace('Destination</label>','Password</label>');
  if(change==='label-absent')header=header.replace(/<label[^>]*>Destination<\/label>/,'');
  if(change==='autocomplete')header=header.replace('autocomplete="off"','autocomplete="on"');
  if(change==='role')header=header.replace('role="textbox"','role="searchbox"');
  if(change==='id')header=header.replaceAll('destination-search-:R1laj6:-input','other');
  if(change==='duplicate')header+=b.currentDestination();
  if(change==='hidden-current')header+=b.currentDestination().replace(/<label[^>]*>.*?<\/label>/,'').replace('<input','<input hidden');
  if(change==='hidden-legacy')header+=b.destination.replace(/<label[^>]*>.*?<\/label>/,'').replace('<input','<input hidden');
  if(change==='hidden-invalid')header+='<input hidden name="input-text-Destination" id="wrong">';
  if(change==='non-input')header+='<div name="input-text-Destination"></div>'; 
  if(change==='date')header=header.replace('Nov 23 - 26','Nov 24 - 26');
  if(change==='guest')header=header.replace('1 Room, 2 Guests','1 Room, 1 Guest');
  const valid=['legacy','current'].includes(change),baseline=b.fixture(b.card(),header);try{assert.equal((await baseline.run()).status,valid?'ready':'query-unverified',change)}finally{baseline.close()}
  const p=b.fixture(b.card(),header),f=attachPrimitiveFixture({window:p.w}as JSDOM,{provider:'marriott'});
  try{
   const observed=p.w.document.querySelector('input'),descriptor=Object.getOwnPropertyDescriptor(p.w.HTMLInputElement.prototype,'value')!;let reads=0;
   Object.defineProperty(p.w.HTMLInputElement.prototype,'value',{...descriptor,get(){if(this===observed)reads++;return descriptor.get!.call(this)}});
   const document=await f.pin(),r=await f.execute('document.extract',{document,authority:'marriott.catalog',selectors:['button','a'],fields:['text']});
   assert.equal(r.complete,true);if(valid){assert.ok(r.rows.length>0);assert.equal(reads,1)}else{assert.deepEqual(r.rows,[]);assert.equal(reads,0,change)}
   if(!['date','guest'].includes(change)&&!valid){const echo=await f.execute('document.extract',{document,authority:'marriott.query-echo',selectors:['input'],fields:['echo']});assert.ok(!echo.rows.some((v:any)=>v.echo?.id==='marriott.destination'));assert.equal(reads,0,change+' echo');}
  }finally{f.close()}
 }
});

test('original r9 Find Hotels shape admits only bounded blank fallback and implicit native buttons after own selection',async()=>{
 const b=await bindings('marriott-native-search-page.test.ts',['fixture','input','option','catalog','label']);
 const cases:[string,boolean][]=[
  ['<button aria-label="" placeholder=" " title="  ">Find Hotels</button>',true],
  ['<button aria-label="   Find    Hotels   ">Other public text</button>',true],
  ['<button aria-label="'+' '.repeat(128)+'">Find Hotels</button>',true],
  ...['Bonvoy','person@example.com','token=private',' '.repeat(129),' '.repeat(161)].map(value=>['<button aria-label="'+value+'">Find Hotels</button>',false]as [string,boolean]),
  ['<button formaction="https://foreign.example/">Find Hotels</button>',false],
  ['<button formtarget="_blank">Find Hotels</button>',false],
  ['<button disabled>Find Hotels</button>',false],
  ['<button>Find Hotels</button><button disabled>Find Hotels</button>',false],
 ];
 for(const [button,valid]of cases){
  const p=b.fixture(b.input+b.catalog()+button),f=attachPrimitiveFixture({window:p.w}as JSDOM,{provider:'marriott'});
  try{
   const field=p.w.document.querySelector('input');Object.defineProperty(field,'value',{get(){throw Error('no custom or preexisting value read')}});
   p.w.document.querySelector('li').addEventListener('click',()=>{p.nativeSet(field,'Miami FL USA');p.w.document.querySelector('ul').remove()});
   const document=await f.pin();const destination=nodeFrom(await f.execute('document.extract',{document,authority:'marriott.destination',selectors:['input'],fields:['node']}));
   await f.execute('public.fill',{document,node:destination,authority:'marriott.destination',actionId:actionId(),guards:[],value:'MiamiFL, USA'});
   const suggestion=nodeFrom(await f.execute('document.extract',{document,authority:'marriott.suggestions',selectors:['li'],fields:['node']}));
   await f.execute('public.click',{document,node:suggestion,authority:'marriott.suggestions',actionId:actionId(),guards:[{kind:'text-equals',value:b.label}]});
   const proof=await f.execute('destination.observe',{document});assert.equal(proof.normalizedEqual,true);assert.doesNotMatch(JSON.stringify(proof),/Miami|fresh-choice/);
   const before={...p.calls},buttons=await f.execute('document.extract',{document,authority:'marriott.find-hotels',selectors:['button'],fields:['node']});
   if(valid){assert.equal(buttons.rows.length,1);await f.execute('public.click',{document,node:nodeFrom(buttons),authority:'marriott.find-hotels',actionId:actionId(),guards:[]});assert.equal(p.calls.click,before.click+1)}
   else{if(button.includes(' disabled')&&!button.includes('</button><button')){assert.equal(buttons.rows.length,1);await assert.rejects(f.execute('public.click',{document,node:nodeFrom(buttons),authority:'marriott.find-hotels',actionId:actionId(),guards:[]}))}else assert.deepEqual(buttons.rows,[]);assert.equal(p.calls.click,before.click)}
   assert.equal(p.calls.input,before.input);assert.equal(p.calls.set,before.set);assert.equal(before.input,1);assert.equal(before.set,1);
  }finally{f.close()}
 }
});
