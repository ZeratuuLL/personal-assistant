import test from 'node:test';import {readFileSync} from 'node:fs';import {createHash} from 'node:crypto';import assert from 'node:assert/strict';

import {originalProviderCases} from './fixtures/hotel-provider-replay.js';
import {attachPrimitiveFixture,actionId} from './fixtures/hotel-primitives.js';
const b:any={};const seen:any[]=[];
const result=(outcome:string,diagnostic:any=null,selectionReason:any=null,selectionEvidence:any=null)=>({outcome,diagnostic,selectionReason,selectionEvidence,optionLabel:null,choices:[]});
const unverified=(reason:string,evidence:any=null)=>result('selection-unverified',null,reason,evidence);
const norm=(s:string)=>s.normalize('NFKC').replace(/[^\p{L}\p{N}]/gu,'').toLowerCase();
const place=(s:string)=>norm(s.replace(/(?:,|\s)\s*(?:United States|USA|US)\s*$/i,', USA'));
async function dispatch(name:string,args:any[],context:any,dom:any,original:any){
 if(args[3]==='submit')throw Error('submit requires explicit own-write witness setup, not native prefilled HTML');
 const w=dom.window,old=Date.now;Date.now=()=>w.Date.now();let n=0;let stage='input-readiness';
 try{
  const f=attachPrimitiveFixture(dom,{preserveLayout:true});f.context.deadline=args[2];const document=await f.pin();
  const run=(method:any,p:any,end=args[2])=>{n++;return f.primitive.execute({...f.command(method,{document,...p}),deadline:end},f.context)};
  const read=(authority:string,selector:string,fields=['node'],end=args[2])=>run('document.extract',{authority,selectors:[selector],fields},end);
  const wait=(end:number)=>new Promise<void>(resolve=>w.setTimeout(resolve,Math.min(250,end-Date.now())));
  const refused=async()=>{const r:any=await run('document.probe',{facts:['page.refusal','page.challenge']});return r.facts[0].value==='true'?'access-denied':r.facts[1].value==='true'?'challenge':null};
  const refusal=await refused();if(refusal)return result(refusal);
  const inputs:any=await read('marriott.destination','input');if(inputs.rows.length!==1)return result('site-changed',{stage,reason:'input-missing'});
  stage='fill';const text=args[0].split(',')[0].trim();await run('public.fill',{authority:'marriott.destination',node:inputs.rows[0].node,actionId:actionId(),guards:[],value:text});
  const end=Math.min(args[2],Date.now()+10000);stage='catalog-read';
  while(Date.now()<end){
   const refusal=await refused();if(refusal)return result(refusal);
   const ready:any=await read('marriott.destination','input');if(ready.rows.length!==1)return result('site-changed',{stage,reason:'input-hidden'});const r:any=await read('marriott.suggestions','li',['text'],end);assert.equal(r.complete,true);const matching=r.rows.filter((row:any)=>place(row.text)===place(args[0]));
   if(matching.length>1)return unverified('ambiguous');
   if(matching.length===1){
    if(Date.now()>=end)return unverified('no-option');const exact:any=await read('marriott.suggestions','li',['node','text'],end);const live=exact.rows.filter((row:any)=>place(row.text)===place(args[0]));if(live.length!==1)return unverified('ambiguous');const option=live[0];await run('public.click',{authority:'marriott.suggestions',node:option.node,actionId:actionId(),guards:[{kind:'text-equals',value:option.text}]},end);
    const verification=Math.min(args[2],Date.now()+2000);
    while(true){
     const refusal=await refused();if(refusal)return result(refusal);
     let value:any;try{value=await run('destination.observe',{})}catch(e:any){if(e.code!=='guard-failed')throw e;if(Date.now()>=verification)return unverified('post-click',{reason:'input-unavailable',acceptedDestination:null});await wait(verification);continue;}
     const dismissal=norm(text)===norm(option.text);
     if(dismissal&&value.catalog==='ambiguous')return unverified('post-click',{reason:'catalog-invalid',acceptedDestination:null});
     if(value.normalizedEqual&&(!dismissal||value.catalog==='dismissed'))return result('selection-verified');
     if(Date.now()>=verification)return unverified('post-click',{reason:value.normalizedEqual?'catalog-not-dismissed':'value-mismatch',acceptedDestination:null});
     await wait(verification);
    }
   }
   if(Date.now()>=end)return unverified('no-option');await wait(end);
  }
  return unverified('no-option');
 }catch(e:any){if(e.code==='document-changed')return result('site-changed',{stage,reason:'url-changed'});throw e;}
 finally{seen.push({name,commands:n,elapsed:w.Date.now()-1000});Date.now=old;}
}
const cases=await originalProviderCases(new URL('./marriott-native-search-page.test.ts',import.meta.url),{names:['fixture','input','option','catalog','label'],into:b},{names:['marriottDestinationPage'],dispatch});

test('original Marriott destination selection callbacks preserve live setters, clicks, remounts and source clocks',async t=>{
 const inventory=JSON.parse(readFileSync(new URL('./fixtures/hotel-provider-inventory.json',import.meta.url),'utf8')).browser['marriott-native-search-page.test.ts'];
 assert.equal(createHash('sha256').update(readFileSync(new URL('./marriott-native-search-page.test.ts',import.meta.url))).digest('hex'),inventory.sha256);
 assert.deepEqual(cases.map(c=>c.name),inventory.cases.map((c:any)=>c.name));
 for(const index of [0,1,2,3,4,9,10,12,13,16,18,19]){const c=cases[index]!;await t.test(index+' '+c.name,c.options,async ctx=>{await c.run(ctx)});}
 assert.equal(seen.length,21);assert.ok(seen.every(v=>v.commands>0));
});
