import test from 'node:test';import assert from 'node:assert/strict';import {createHash} from 'node:crypto';import {createRequire} from 'node:module';import {readFileSync} from 'node:fs';import vm from 'node:vm';
import ts from 'typescript';
const inventory:Record<string,{sha256:string;registrations:number;cases:{name:string}[]}>= {
  "hotel-recovery-page.test.ts": {
    "sha256": "db7e9b73d080bc996f8c21fd76bc9ea61d934251f5f9af530654386c3242b10a",
    "registrations": 22,
    "cases": [
      {
        "name": "serialized Hilton form fills in ISOLATED and submits once through native button click in MAIN"
      },
      {
        "name": "untrusted origins, paths, frames, actions, targets and disabled/ambiguous forms cannot receive credentials"
      },
      {
        "name": "synchronous input handlers replacing elements or changing actions stop before the next field/submit"
      },
      {
        "name": "only explicit visible challenge markers hand over; refusals are terminal and neither fills"
      },
      {
        "name": "main-world submit refuses changed context, empty values and own method overrides"
      },
      {
        "name": "main-world submit reports native validation and a missing submit event without claiming a request"
      },
      {
        "name": "v12 readiness requires the attached page handler and never clicks"
      },
      {
        "name": "v16 check mode names each failed click precondition while submit mode keeps its former results"
      },
      {
        "name": "v12 guard cancels native submission even when page handlers stop propagation"
      },
      {
        "name": "v12 guard ignores unrelated forms and is removed after an exception"
      },
      {
        "name": "v12 counts a handler error without its message and keeps it neutral"
      },
      {
        "name": "v12 residual: an earlier window-capture listener stopping immediate propagation bypasses the guard"
      }
    ]
  },
  "ihg-recovery-page.test.ts": {
    "sha256": "f25e045dfb9e3c7598dc57208b186cd33f4a1e2ee27a361aa3b6623543949575",
    "registrations": 6,
    "cases": [
      {
        "name": "IHG fixed Gigya form fills the two saved fields and submits once"
      },
      {
        "name": "IHG recovery fails closed on untrusted, ambiguous, changed or SDK-less forms"
      },
      {
        "name": "IHG explicit challenge, denial and rejection are classified before fill"
      },
      {
        "name": "IHG SDK-only background document performs one bounded login call without a rendered form"
      },
      {
        "name": "IHG SDK login without an acknowledgment is submission-unknown, never a no-dispatch state"
      },
      {
        "name": "IHG native submit click that throws after its effect is submission-unknown"
      }
    ]
  }
};
import {serializeHotelPage} from './fixtures/hotel-page.js';
import {ihgCredentialPage} from '../src/hotel/connector/credentials/ihg-page.js';
const sealedPage=serializeHotelPage(new URL('../src/hotel/connector/credentials/hilton-page.ts',import.meta.url),'hiltonCredentialPage');
const sealedSubmit=serializeHotelPage(new URL('../src/hotel/connector/credentials/hilton-page.ts',import.meta.url),'hiltonCredentialSubmit');
const records:any[]=[];let active:any;const report=(kind:string,action:string,outcome:string)=>active.calls.push({kind,action,outcome});const ihgExpiry=new WeakMap<object,number>();
async function load(file:string){const url=new URL('./'+file,import.meta.url),require=createRequire(url),cases:any[]=[];
 const loaded=(id:string)=>{
  if(id==='node:test')return(...args:any[])=>{const callback=[...args].reverse().find(v=>typeof v==='function');cases.push({name:String(args[0]),run:callback})};
  if(id==='node:vm')return {...vm,createContext:(sandbox:any,options?:vm.CreateContextOptions)=>vm.createContext({...sandbox,__N3bExpiry:Date.now()+60000,__N3bReport:report},options)};
  const value=require(id);
  if(id.endsWith('/fixtures/hotel-page.js'))return{...value,serializeHotelPage:(url:URL,name:string)=>name==='hiltonRecoveryPage'?`function hiltonRecoveryPage(action,credential){const result=(${sealedPage})(action,credential,__N3bExpiry);__N3bReport('hilton.page',action,result);return result}`:name==='hiltonRecoverySubmit'?`function hiltonRecoverySubmit(mode){const result=(${sealedSubmit})(mode===undefined?'submit':mode,__N3bExpiry);__N3bReport('hilton.submit',mode===undefined?'submit':mode,result);return result}`:value.serializeHotelPage(url,name)};
  if(id.endsWith('/providers/ihg/account-page.js'))return{...value,ihgRecoveryPage:async(href:string,action:any,credential:any)=>{const w=(globalThis as any).window;let expiry=ihgExpiry.get(w);if(!expiry){expiry=Date.now()+60000;ihgExpiry.set(w,expiry)}const result=await ihgCredentialPage(href,action,credential,expiry);report('ihg.page',action,result);return result;}};
  return value;
 };
 const source=readFileSync(url,'utf8').replaceAll('import.meta.url',JSON.stringify(url.href));const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText;
 const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor;await new AsyncFunction('require','module','exports',code)(loaded,{exports:{}},{});return cases;
}

// Original assertions execute unchanged. Only the three fixed kernel bindings
// are substituted; no synthetic credential arguments enter the witness.
test('all original Hilton and IHG recovery callbacks run unchanged against sealed expiry-aware kernels',async t=>{
 const counts:Record<string,number[]>={
  'hotel-recovery-page.test.ts':[5,16,10,5,18,6,5,39,10,4,4,2],
  'ihg-recovery-page.test.ts':[2,5,3,2,4,1],
 };
 for(const [file,expected]of Object.entries(counts)){
  const url=new URL('./'+file,import.meta.url),cases=await load(file),witness=inventory[file];
  assert.equal(createHash('sha256').update(readFileSync(url)).digest('hex'),witness!.sha256);
  assert.equal(cases.length,witness!.registrations);assert.deepEqual(cases.slice(0,expected.length).map(c=>c.name),witness!.cases.map(c=>c.name));
  for(let i=0;i<expected.length;i++){
   active={file,ordinal:i,calls:[]};
   await t.test(file+' #'+i+' '+cases[i].name,async context=>{
    await cases[i].run(context);assert.equal(active.calls.length,expected[i]);
    for(const call of active.calls){assert.ok(['hilton.page','hilton.submit','ihg.page'].includes(call.kind));assert.ok(['inspect','fill','clear','submit','check','fill-submit'].includes(call.action));assert.equal(typeof call.outcome,'string');assert.ok(call.outcome.length<=64);assert.match(call.outcome,/^[a-z-]+$/);}
   });
   records.push(active);
  }
 }
 assert.equal(records.length,18);assert.equal(records.reduce((sum,r)=>sum+r.calls.length,0),141);
});
