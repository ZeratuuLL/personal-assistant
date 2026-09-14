import test from 'node:test';
import assert from 'node:assert/strict';
import {performHiltonRecovery,hiltonRecoveryBudget,type HiltonRecoveryDependencies} from '../src/hotel/recovery-flow.js';
import {hotelAccountProof} from '../src/hotel/proof.js';
import {validHiltonRecoveryResult,type HiltonRecoveryRequest} from '../src/hotel/recovery-protocol.js';
import type {HiltonInspection} from '../src/hotel/page.js';
import {HotelFlowError,type HotelBrowserApi,type HotelMessageListener} from '../src/hotel/tabs.js';

const identity='123456789',expected=await hotelAccountProof('a'.repeat(64),identity);
function request():HiltonRecoveryRequest{return {action:'recover',source:'hilton',profile:'synthetic',expected,credential:{username:'synthetic-user',password:'synthetic-password'},automaticTimeoutMs:72000};}
function fixture(options:{initial?:HiltonInspection;final?:HiltonInspection;form?:string;response?:string;cleanup?:boolean;inspectionMs?:number;pinMs?:number;freshSame?:boolean;navigation?:boolean;cancel?:'submit'|'human';humanTimeout?:boolean;badSender?:boolean;deferSubmission?:boolean}={}){
 const req=request(),controller=new AbortController(),calls:string[]=[],injections:{world:string;func:string;args:unknown[]}[]=[],listeners=new Set<HotelMessageListener>();
 let time=100000,doc='initial',fresh=false,shown=false,key='',fills=0,proofs=0;
 let submissionWire:string|undefined,enteredSubmission:()=>void=()=>{},finishSubmission:()=>void=()=>{};
 const submissionEntered=new Promise<void>(resolve=>{enteredSubmission=resolve;});
 const response=options.response??'accepted';
 const tabs:ReturnType<HiltonRecoveryDependencies['tabs']>={
  initialize:async()=>{calls.push('initialize');},open:async()=>{calls.push('open');return 2;},
  recoveryDocument:async(_tab,previous)=>{calls.push('pin');time+=options.pinMs??0;if(previous&&previous!==doc)throw new HotelFlowError('site-changed');return doc;},
  inspect:async(_tab,inspectionOptions)=>{
   calls.push('inspect');proofs++;time+=options.inspectionMs??0;
   if(shown){assert.equal(inspectionOptions?.human,true);return options.humanTimeout?{state:'pending',stage:'native-session-missing'}:options.final??{state:'authenticated',identity};}
   if(fresh)return options.final??{state:'authenticated',identity};
   return options.initial??{state:'pending',stage:'native-session-missing'};
  },
  freshLoginDocument:async(_tab,previous)=>{calls.push('fresh');assert.equal(previous,'initial');fresh=true;doc=options.freshSame?'initial':'fresh';return doc;},
  show:async()=>{calls.push('show');assert.deepEqual(req.credential,{username:'',password:''});assert.deepEqual(notifications,['verification-ready']);shown=true;if(options.cancel==='human')controller.abort();},
  close:async(ms)=>{calls.push('close');assert.equal(ms,8000);assert.deepEqual(req.credential,{username:'',password:''});return options.cleanup!==false;},
 };
 const api={
  runtime:{id:'fixture',onMessage:{addListener:(fn:HotelMessageListener)=>listeners.add(fn),removeListener:(fn:HotelMessageListener)=>listeners.delete(fn)}},
  scripting:{executeScript:async(o:Parameters<HotelBrowserApi['scripting']['executeScript']>[0])=>{
   const args=structuredClone(o.args);injections.push({world:o.world,func:o.func.name,args});calls.push(o.func.name+':'+args[0]);
   const current=o.target.documentIds?.[0];let result:unknown;
   if(o.func.name==='hiltonRecoveryBridge'){key=String(args[1]);result='installed';}
   else if(o.func.name==='hiltonRecoveryObserver'){
    assert.equal(o.world,'MAIN');assert.equal(JSON.stringify(args).includes('synthetic-password'),false);
    result=args[0]==='install'?'installed':response;
   }else if(o.func.name==='hiltonRecoveryPage'){
    assert.equal(o.world,'ISOLATED');result=args[0]==='inspect'?options.form??'ready':args[0]==='clear'?'ready':'submitted';
    if(args[0]==='clear')assert.deepEqual(notifications,['verification-ready']);
    if(args[0]==='fill-submit'){
     submissionWire=JSON.stringify(o.args);enteredSubmission();
     fills++;assert.deepEqual(args[1],{username:'synthetic-user',password:'synthetic-password'});
     if(options.navigation||options.badSender){
      for(const listener of listeners)listener({type:'hotel-hilton-recovery-observation-v1',key,state:response},{id:'fixture',tab:{id:options.badSender?99:2},frameId:0,documentId:current,origin:'https://www.hilton.com',url:'https://www.hilton.com/en/hilton-honors/login/'},()=>{});
      doc='site-navigation';
     }
     if(options.cancel==='submit')controller.abort();
     if(options.deferSubmission)await new Promise<void>(resolve=>{finishSubmission=resolve;});
    }
   }else throw Error('Unexpected function');
   return [{documentId:current,result}];
  }},
 } as unknown as HotelBrowserApi;
 const dependencies:HiltonRecoveryDependencies={now:()=>time,pause:async ms=>{calls.push('pause');time+=options.humanTimeout&&shown?900000:ms;},tabs:()=>tabs};
 const notifications:string[]=[];
 const run=()=>performHiltonRecovery(req,api,controller.signal,event=>{assert.deepEqual(req.credential,{username:'',password:''});assert.equal(shown,false);calls.push('notify');notifications.push(event);},dependencies);
 return {req,run,calls,injections,notifications,listeners,controller,counts:()=>({fills,proofs}),advance:(ms:number)=>{time+=ms;},submissionEntered,submissionWire:()=>submissionWire,finishSubmission:()=>finishSubmission()};
}
test('missing-session recovery submits once, forces a fresh document, checks the binding and cleans up',async()=>{
 const f=fixture(),outcome=await f.run();assert.deepEqual(outcome,{result:{status:'authenticated',proof:expected},cleanupComplete:true});
 assert.equal(f.counts().fills,1);assert.equal(f.counts().proofs,2);assert.ok(f.calls.indexOf('fresh')>f.calls.indexOf('hiltonRecoveryPage:fill-submit'));
 assert.equal(f.calls.at(-1),'close');assert.equal(f.listeners.size,0);assert.deepEqual(f.notifications,[]);
 assert.equal(f.injections.filter(i=>i.world==='MAIN').every(i=>!JSON.stringify(i.args).includes('synthetic')),true);
});
test('submission serializes nonempty credentials at invocation and clears request references before execution settles',async()=>{
 const f=fixture({deferSubmission:true}),operation=f.run();
 await f.submissionEntered;
 try{
  assert.deepEqual(JSON.parse(f.submissionWire()!),['fill-submit',{username:'synthetic-user',password:'synthetic-password'}]);
  assert.deepEqual(f.req.credential,{username:'',password:''});
  assert.equal(f.calls.includes('fresh'),false);assert.equal(f.calls.includes('close'),false);
 }finally{f.finishSubmission();}
 assert.equal((await operation).result.status,'authenticated');assert.equal(f.counts().fills,1);
});
test('matching saved session succeeds without form access; wrong or unknown accounts never fill',async()=>{
 for(const initial of [{state:'authenticated',identity},{state:'authenticated',identity:'999999999'},{state:'access-denied'},{state:'site-changed',stage:'native-metadata-invalid'},{state:'network-error'},{state:'pending',stage:'scripting-failure'}] as HiltonInspection[]){
  const f=fixture({initial}),outcome=await f.run();
  const status=initial.state==='authenticated'?(initial.identity===identity?'authenticated':'identity-mismatch'):initial.state==='pending'?'unknown-page':initial.state;
  assert.equal(outcome.result.status,status);assert.equal(f.counts().fills,0);assert.deepEqual(f.injections,[]);assert.equal(outcome.cleanupComplete,true);assert.equal(validHiltonRecoveryResult(outcome.result),true);
 }
});
test('explicit rejection, refusal and unknown post-submit results are terminal without fresh navigation or progress',async()=>{
 for(const response of ['credential-rejected','access-denied','unknown-page','pending']){
  const f=fixture({response}),outcome=await f.run();assert.equal(outcome.result.status,response==='pending'?'unknown-page':response);
  assert.equal(f.counts().fills,1);assert.equal(f.calls.includes('fresh'),false);assert.deepEqual(f.notifications,[]);assert.equal(outcome.cleanupComplete,true);assert.equal(validHiltonRecoveryResult(outcome.result),true);
 }
});
test('budget gate reserves submission, observation, navigation, 18-second final proof and cleanup before either field',async()=>{
 assert.equal(hiltonRecoveryBudget.proof,18000);assert.equal(Object.values(hiltonRecoveryBudget).reduce((a,b)=>a+b,0),49000);
 for(const opts of [{inspectionMs:24000},{pinMs:5000}]){
  const f=fixture(opts),outcome=await f.run();assert.equal(outcome.result.status,'budget-insufficient');assert.equal(f.counts().fills,0);assert.deepEqual(f.notifications,[]);assert.equal(outcome.cleanupComplete,true);
 }
 const f=fixture();f.req.automaticTimeoutMs=1000;assert.equal((await f.run()).result.status,'budget-insufficient');assert.equal(f.calls.includes('open'),false);
});
test('known accepted response crossing site navigation survives, while a wrong sender cannot authorize it',async()=>{
 const accepted=fixture({navigation:true});assert.equal((await accepted.run()).result.status,'authenticated');assert.equal(accepted.counts().fills,1);
 const forged=fixture({badSender:true});assert.equal((await forged.run()).result.status,'site-changed');assert.equal(forged.calls.includes('fresh'),false);assert.deepEqual(forged.notifications,[]);
});
test('an unchanged fresh-document ID or mismatched final account refuses success',async()=>{
 for(const [options,status] of [[{freshSame:true},'site-changed'],[{final:{state:'authenticated',identity:'999999999'}},'identity-mismatch'],[{final:{state:'signed-out'}},'signed-out']] as const){
  const f=fixture(options),outcome=await f.run();assert.equal(outcome.result.status,status);assert.equal(f.counts().fills,1);assert.equal(outcome.cleanupComplete,true);assert.equal(validHiltonRecoveryResult(outcome.result),true);
 }
});
test('genuine challenge clears credentials and notifies once before awaited clear/show, then verifies the bound account',async()=>{
 for(const options of [{response:'challenge'},{form:'challenge'}]){
  const f=fixture(options),outcome=await f.run();assert.equal(outcome.result.status,'authenticated');assert.deepEqual(f.notifications,['verification-ready']);assert.equal(f.calls.filter(c=>c==='show').length,1);assert.equal(f.counts().fills,'form' in options?0:1);
  assert.equal(f.calls.filter(c=>c==='hiltonRecoveryPage:clear').length,'form' in options?0:1);assert.equal(outcome.cleanupComplete,true);
  assert.ok(f.calls.indexOf('notify')<f.calls.indexOf('show'));
  if(!('form' in options))assert.ok(f.calls.indexOf('notify')<f.calls.indexOf('hiltonRecoveryPage:clear'));
 }
});
test('human window expires, cancellation closes the owned tab and cleanup failure overrides success',async()=>{
 for(const options of [{response:'challenge',humanTimeout:true},{cancel:'submit' as const},{response:'challenge',cancel:'human' as const},{cleanup:false}]){
  const f=fixture(options),outcome=await f.run();assert.equal(outcome.result.status,'humanTimeout' in options?'timeout':'cancel' in options?'cancelled':'cleanup-failed');
  assert.equal(f.calls.at(-1),'close');assert.equal(f.listeners.size,0);assert.equal(validHiltonRecoveryResult(outcome.result),true);
 }
});
