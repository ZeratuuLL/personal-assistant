import test from 'node:test';
import assert from 'node:assert/strict';
import {performHiltonRecovery,hiltonRecoveryBudget,type HiltonRecoveryDependencies} from '../src/hotel/providers/hilton/recovery.js';
import {hotelAccountProof} from '../src/hotel/proof.js';
import {validHiltonRecoveryResult,type HiltonRecoveryRequest} from '../src/hotel/recovery-protocol.js';
import type {HiltonInspection} from '../src/hotel/providers/hilton/account-page.js';
import { HotelFlowError, type HotelBrowserApi, type HotelMessageListener } from '../src/hotel/runtime.js';

const identity='123456789',expected=await hotelAccountProof('a'.repeat(64),identity);
const authenticated=(passwordSubmission:boolean|'unknown',human:'none'|'completed')=>({status:'authenticated',proof:expected,passwordSubmission,human});
function request():HiltonRecoveryRequest{return {action:'recover',source:'hilton',profile:'synthetic',expected,credential:{username:'synthetic-user',password:'synthetic-password'},automaticTimeoutMs:72000};}
function fixture(options:{initial?:HiltonInspection;initialSequence?:HiltonInspection[];final?:HiltonInspection;finalSequence?:HiltonInspection[];replaceDuringFinal?:boolean;finalPinSequence?:('pending'|'replacement'|'document-discovery')[];form?:string;response?:string;submitResult?:string;requestObserved?:boolean;cleanup?:boolean;inspectionMs?:number;finalInspectionMs?:number;pinMs?:number;freshMs?:number;freshSame?:boolean;freshNatural?:boolean;navigation?:boolean;cancel?:'submit'|'human';humanTimeout?:boolean;badSender?:boolean;deferSubmission?:boolean;submitThrow?:boolean;ready?:string[];readyDocument?:string;readThrow?:boolean;hangFrom?:number;lateConflict?:boolean}={}){
 let checks=0,reads=0;
 const req=request(),controller=new AbortController(),calls:string[]=[],injections:{world:string;func:string;args:unknown[]}[]=[],listeners=new Set<HotelMessageListener>();
 const freshWindows:{settlementDeadline:number;deadline:number}[]=[];
 let time=100000,doc='initial',fresh=false,shown=false,key='',fills=0,proofs=0,finalProofs=0,finalPins=0;
 let submissionWire:string|undefined,enteredSubmission:()=>void=()=>{},finishSubmission:()=>void=()=>{};
 const submissionEntered=new Promise<void>(resolve=>{enteredSubmission=resolve;});
 const response=options.response??'accepted';
 const tabs:ReturnType<HiltonRecoveryDependencies['tabs']>={
  initialize:async()=>{calls.push('initialize');},open:async()=>{calls.push('open');return 2;},
  recoveryDocument:async(_tab,previous)=>{
   calls.push('pin');time+=options.pinMs??0;
   const action=fresh?options.finalPinSequence?.[Math.min(finalPins++,options.finalPinSequence.length-1)]:undefined;
   if(action==='pending')return null;
   if(action==='document-discovery')throw new HotelFlowError('site-changed','document-discovery');
   if(action==='replacement')doc='fresh-replacement';
   if(previous&&previous!==doc)throw new HotelFlowError('site-changed');return doc;
  },
  inspect:async(_tab,inspectionOptions)=>{
   calls.push('inspect');proofs++;time+=fresh?options.finalInspectionMs??0:options.inspectionMs??0;
   if(shown){assert.equal(inspectionOptions?.human,true);return options.humanTimeout?{state:'pending',stage:'native-session-missing'}:options.final??{state:'authenticated',identity};}
   // A late initial inspection that outlasts its remaining bounded window (real time).
   if(!fresh&&options.hangFrom!==undefined&&proofs>=options.hangFrom)return new Promise<HiltonInspection>(resolve=>setTimeout(()=>resolve({state:'pending',stage:'sdk-false-document-incomplete'}),200));
   if(fresh){const answer=options.finalSequence?.[Math.min(finalProofs,options.finalSequence.length-1)]??options.final??{state:'authenticated',identity};finalProofs++;if(options.replaceDuringFinal&&finalProofs===1)doc='fresh-replacement';return answer;}
   return options.initialSequence?.[Math.min(proofs-1,options.initialSequence.length-1)]??options.initial??{state:'pending',stage:'native-session-missing'};
  },
  freshRecoveryDocument:async(_tab,previous,settlementDeadline,deadline)=>{calls.push('fresh');
   // A later conflicting observation from the same pinned login document.
   if(options.lateConflict)for(const listener of listeners)listener({type:'hotel-hilton-recovery-observation-v1',key,state:'credential-rejected'},{id:'fixture',tab:{id:2},frameId:0,documentId:'initial',origin:'https://www.hilton.com',url:'https://www.hilton.com/en/hilton-honors/login/'},()=>{});assert.equal(previous,'initial');assert.ok(settlementDeadline<=deadline);freshWindows.push({settlementDeadline,deadline});time+=options.freshMs??0;fresh=true;doc=options.freshSame?'initial':'fresh';return {documentId:doc,natural:options.freshNatural===true};},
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
    if(options.readThrow&&args[0]==='read'){reads++;throw Error('synthetic observer read failure');}
    result=args[0]==='install'?'installed':response;
   }else if(o.func.name==='hiltonRecoveryPage'){
    assert.equal(o.world,'ISOLATED');result=args[0]==='inspect'?options.form??'ready':args[0]==='clear'?'ready':'submitted';
    if(args[0]==='clear'&&notifications.length)assert.deepEqual(notifications,['verification-ready']);
    if(args[0]==='fill'){
     submissionWire=JSON.stringify(o.args);enteredSubmission();
     fills++;assert.deepEqual(args[1],{username:'synthetic-user',password:'synthetic-password'});
     result='filled';
     if(options.deferSubmission)await new Promise<void>(resolve=>{finishSubmission=resolve;});
    }
   }else if(o.func.name==='hiltonRecoverySubmit'&&args[0]==='check'){
     assert.equal(o.world,'MAIN');assert.deepEqual(args,['check']);assert.equal(JSON.stringify(o.args).includes('synthetic'),false);
     result=options.ready?.[Math.min(checks++,options.ready.length-1)]??'ready';
     if(options.readyDocument)return [{documentId:options.readyDocument,result}];
   }else if(o.func.name==='hiltonRecoverySubmit'){
     assert.equal(o.world,'MAIN');assert.deepEqual(args,['submit']);assert.equal(JSON.stringify(o.args).includes('synthetic'),false);
     if(options.submitThrow)throw Error('synthetic submit dispatch failure');
     result=options.submitResult??'submit-dispatched';
     if(options.navigation||options.badSender){
      if(options.requestObserved)for(const listener of listeners)listener({type:'hotel-hilton-recovery-observation-v1',key,state:'request-observed'},{id:'fixture',tab:{id:options.badSender?99:2},frameId:0,documentId:current,origin:'https://www.hilton.com',url:'https://www.hilton.com/en/hilton-honors/login/'},()=>{});
      for(const listener of listeners)listener({type:'hotel-hilton-recovery-observation-v1',key,state:response},{id:'fixture',tab:{id:options.badSender?99:2},frameId:0,documentId:current,origin:'https://www.hilton.com',url:'https://www.hilton.com/en/hilton-honors/login/'},()=>{});
      doc='site-navigation';
     }
     if(options.cancel==='submit')controller.abort();
   }else throw Error('Unexpected function');
   return [{documentId:current,result}];
  }},
 } as unknown as HotelBrowserApi;
 const dependencies:HiltonRecoveryDependencies={now:()=>time,pause:async ms=>{calls.push('pause');time+=options.humanTimeout&&shown?900000:ms;},tabs:()=>tabs};
 const notifications:string[]=[];
 const run=()=>performHiltonRecovery(req,api,controller.signal,event=>{assert.deepEqual(req.credential,{username:'',password:''});assert.equal(shown,false);calls.push('notify');notifications.push(event);},dependencies);
 return {req,run,calls,injections,notifications,listeners,controller,freshWindows,reads:()=>reads,counts:()=>({fills,proofs}),advance:(ms:number)=>{time+=ms;},submissionEntered,submissionWire:()=>submissionWire,finishSubmission:()=>finishSubmission()};
}
test('missing-session recovery submits once, forces a fresh document, checks the binding and cleans up',async()=>{
 const f=fixture(),outcome=await f.run();assert.deepEqual(outcome,{result:authenticated(true,'none'),cleanupComplete:true});
 assert.equal(f.counts().fills,1);assert.equal(f.counts().proofs,2);assert.ok(f.calls.indexOf('fresh')>f.calls.indexOf('hiltonRecoverySubmit:submit'));
 assert.ok(f.calls.indexOf('hiltonRecoverySubmit:check')<f.calls.indexOf('hiltonRecoverySubmit:submit'));
 assert.equal(f.calls.at(-1),'close');assert.equal(f.listeners.size,0);assert.deepEqual(f.notifications,[]);
 assert.equal(f.injections.filter(i=>i.world==='MAIN').every(i=>!JSON.stringify(i.args).includes('synthetic')),true);
});
test('recovery waits for the stable login classifier before one credential submission',async()=>{
 const f=fixture({initialSequence:[
  {state:'pending',stage:'sdk-missing-login-app'},
  {state:'signed-out',stage:'sdk-missing-stable-login-form'},
 ]}),outcome=await f.run();
 assert.deepEqual(outcome,{result:authenticated(true,'none'),cleanupComplete:true});
 assert.equal(f.counts().proofs,3);assert.equal(f.counts().fills,1);
 const inspections=f.calls.reduce<number[]>((rows,call,index)=>call==='inspect'?[...rows,index]:rows,[]);
 assert.equal(inspections.length,3);assert.ok(inspections[1]!<f.calls.indexOf('hiltonRecoveryPage:fill'));
});
test('perpetual login-app pending exhausts the initial phase without touching credentials',async()=>{
 const f=fixture({initial:{state:'pending',stage:'sdk-missing-login-app'}}),outcome=await f.run();
 assert.deepEqual(outcome,{result:{status:'unknown-page',phase:'initial-account',stage:'sdk-missing-login-app'},cleanupComplete:true});
 assert.ok(f.counts().proofs>1);assert.ok(f.calls.includes('pause'));assert.equal(f.counts().fills,0);assert.deepEqual(f.injections,[]);
});
test('an SDK-false incomplete document keeps waiting and authenticates with no credential access',async()=>{
 const f=fixture({initialSequence:[{state:'pending',stage:'sdk-false-document-incomplete'},{state:'pending',stage:'sdk-false-document-incomplete'},{state:'authenticated',identity}]}),outcome=await f.run();
 assert.deepEqual(outcome,{result:authenticated(false,'none'),cleanupComplete:true});
 assert.equal(f.counts().proofs,3);assert.equal(f.counts().fills,0);assert.deepEqual(f.injections,[]);
});
test('an incomplete document followed by a stable signed-out reading takes the existing single recovery path',async()=>{
 const f=fixture({initialSequence:[{state:'pending',stage:'sdk-false-document-incomplete'},{state:'signed-out',stage:'sdk-false-stable-password-field'}]}),outcome=await f.run();
 assert.deepEqual(outcome,{result:authenticated(true,'none'),cleanupComplete:true});
 assert.equal(f.counts().fills,1);assert.equal(f.calls.filter(call=>call==='hiltonRecoverySubmit:submit').length,1);
 const inspections=f.calls.reduce<number[]>((rows,call,index)=>call==='inspect'?[...rows,index]:rows,[]);assert.ok(inspections[1]!<f.calls.indexOf('hiltonRecoveryPage:fill'));
});
test('a refusal after an incomplete document stays terminal with no credential access',async()=>{
 for(const state of ['challenge','access-denied','site-changed'] as const){
  const f=fixture({initialSequence:[{state:'pending',stage:'sdk-false-document-incomplete'},{state}]}),outcome=await f.run();
  assert.equal(outcome.result.status,state);assert.equal((outcome.result as {phase?:string}).phase,'initial-account');
  assert.equal(f.counts().proofs,2);assert.equal(f.counts().fills,0);assert.deepEqual(f.injections,[]);
 }
});
test('a perpetually incomplete document finishes inside the existing initial window with its stage and no credential access',async()=>{
 const f=fixture({initial:{state:'pending',stage:'sdk-false-document-incomplete'},inspectionMs:4500}),outcome=await f.run();
 // Unknown-page or a natural late-inspection timeout are both acceptable; the stage and no-effect evidence are kept.
 assert.ok(['unknown-page','timeout'].includes(outcome.result.status),outcome.result.status);
 assert.equal((outcome.result as {phase?:string}).phase,'initial-account');assert.equal((outcome.result as {stage?:string}).stage,'sdk-false-document-incomplete');
 assert.ok(f.counts().proofs>1&&f.counts().proofs<=5,String(f.counts().proofs));assert.equal(f.counts().fills,0);assert.deepEqual(f.injections,[]);assert.equal(outcome.cleanupComplete,true);
});
test('a late incomplete-document inspection that outlasts the window times out naturally with its stage and no fill',async()=>{
 // The first inspection leaves 10 ms of the 18 s window; the second cannot finish inside it.
 const f=fixture({initial:{state:'pending',stage:'sdk-false-document-incomplete'},inspectionMs:17840,hangFrom:2}),outcome=await f.run();
 assert.deepEqual(outcome,{result:{status:'timeout',phase:'initial-account',stage:'sdk-false-document-incomplete'},cleanupComplete:true});
 assert.equal(f.counts().fills,0);assert.deepEqual(f.injections,[]);
});
test('recovery retry stages remain a closed list',async()=>{
 for(const stage of ['sdk-missing-login-page','sdk-missing-app-shell','native-config-unsupported','sdk-false-branch-changed','document-discovery'] as const){
  const f=fixture({initial:{state:'pending',stage}}),outcome=await f.run();
  assert.deepEqual(outcome,{result:{status:'unknown-page',phase:'initial-account',stage},cleanupComplete:true});
  assert.equal(f.counts().proofs,1);assert.equal(f.counts().fills,0);assert.deepEqual(f.injections,[]);
 }
});
test('staged identifier and password pages are defensively refused before form access',async()=>{
 for(const stage of ['sdk-missing-stable-identifier-form','sdk-missing-stable-password-form'] as const){
  const f=fixture({initial:{state:'signed-out',stage}}),outcome=await f.run();
  assert.deepEqual(outcome,{result:{status:'unknown-page',phase:'initial-account',stage},cleanupComplete:true});
  assert.equal(f.counts().fills,0);assert.deepEqual(f.injections,[]);
 }
});
// Contract relied on by the worker's pre-submission marker release: any result
// whose last phase is before `submission` never filled or submitted credentials,
// and any fill implies a phase from `submission` onward.
test('a pre-submission result phase implies no credential fill or submit across recovery outcomes',async()=>{
 const preSubmission=['initialization','initial-account','login-document','form'];
 const scenarios:Parameters<typeof fixture>[0][]=[
  {},{initial:{state:'pending',stage:'sdk-missing-login-app'}},{initial:{state:'pending',stage:'sdk-missing-app-shell'}},
  {initial:{state:'signed-out',stage:'sdk-missing-stable-password-form'}},{initial:{state:'authenticated',identity:'999999999'}},{initial:{state:'access-denied'}},
  {initial:{state:'site-changed',stage:'origin-mismatch'}},{form:'access-denied'},{form:'unknown-page'},{form:'challenge'},{ready:['handler-pending']},
  {submitThrow:true,final:{state:'signed-out'}},{submitResult:'native-invalid'},{submitResult:'submit-not-reached'},{response:'pending',navigation:true,final:{state:'signed-out'}},
  {final:{state:'signed-out'}},{final:{state:'authenticated',identity:'999999999'}},{readThrow:true,final:{state:'signed-out'}},{cleanup:false},{cancel:'submit'},
 ];
 for(const options of scenarios){
  const f=fixture(options),outcome=await f.run(),result=outcome.result as {status:string;phase?:string};
  const submitted=f.calls.includes('hiltonRecoverySubmit:submit');
  if(result.phase&&preSubmission.includes(result.phase)){assert.equal(f.counts().fills,0,JSON.stringify(options));assert.equal(submitted,false,JSON.stringify(options));}
  if(f.counts().fills>0)assert.ok(result.status==='authenticated'||!preSubmission.includes(result.phase??''),JSON.stringify(options));
 }
});

test('submission serializes nonempty credentials at invocation and clears request references before execution settles',async()=>{
 const f=fixture({deferSubmission:true}),operation=f.run();
 await f.submissionEntered;
 try{
  assert.deepEqual(JSON.parse(f.submissionWire()!),['fill',{username:'synthetic-user',password:'synthetic-password'}]);
  assert.deepEqual(f.req.credential,{username:'',password:''});
  assert.equal(f.calls.includes('fresh'),false);assert.equal(f.calls.includes('close'),false);
 }finally{f.finishSubmission();}
 assert.equal((await operation).result.status,'authenticated');assert.equal(f.counts().fills,1);
});
test('main-world submit dispatch is argument-free and a rejected injection stays one-shot uncertain',async()=>{
 // A rejected injection may follow a click: observe and prove, never retry.
 const f=fixture({submitThrow:true,final:{state:'signed-out'}}),outcome=await f.run();assert.equal(outcome.result.status,'password-effect-unknown');
 const submit=f.injections.find(injection=>injection.func==='hiltonRecoverySubmit'&&injection.args[0]==='submit');assert.deepEqual(submit,{world:'MAIN',func:'hiltonRecoverySubmit',args:['submit']});
 assert.equal(f.injections.filter(injection=>injection.args[0]==='submit').length,1);
 assert.ok(f.calls.includes('hiltonRecoveryObserver:read')&&f.calls.includes('fresh'));
 assert.equal(f.counts().fills,1);assert.equal(f.req.credential.password,'');assert.equal(f.calls.at(-1),'close');
 const proven=fixture({submitThrow:true}),ok=await proven.run();assert.equal(ok.result.status,'authenticated','only the fresh identity proof upgrades it');
});
test('an observer read failure with time remaining becomes a finite observation and the fresh proof still decides',async()=>{
 // Uncertain dispatch plus a rejected observer read: no retry, straight to proof.
 const failed=fixture({submitThrow:true,readThrow:true,final:{state:'signed-out'}}),a=await failed.run();
 assert.equal(a.result.status,'password-effect-unknown');assert.equal(failed.reads(),1,'the read is not retried');
 assert.ok(failed.calls.includes('fresh'));assert.equal(failed.injections.filter(injection=>injection.args[0]==='submit').length,1);assert.equal(failed.calls.at(-1),'close');
 const proven=fixture({submitThrow:true,readThrow:true}),b=await proven.run();
 assert.equal(b.result.status,'authenticated');assert.equal(proven.reads(),1);assert.ok(proven.calls.includes('fresh'));
 // A dispatched submit with an unavailable observation keeps a finite label.
 const dispatched=fixture({readThrow:true,final:{state:'signed-out'}}),c=await dispatched.run();
 assert.equal(c.result.status,'password-response-unrecognized');
});

test('unknown-page or not-reached submit results take the same bounded observation and proof',async()=>{
 for(const [submitResult,status] of [['unknown-page','password-effect-unknown'],['submit-not-reached','password-submit-not-reached']] as const){
  const f=fixture({submitResult,final:{state:'signed-out'}}),outcome=await f.run();assert.equal(outcome.result.status,status);
  const submit=f.calls.indexOf('hiltonRecoverySubmit:submit'),read=f.calls.indexOf('hiltonRecoveryObserver:read',submit),clear=f.calls.indexOf('hiltonRecoveryPage:clear',submit);
  assert.ok(read>submit&&clear>read,'fields kept until observation ends');assert.ok(f.calls.includes('fresh'));
  const proven=fixture({submitResult});assert.equal((await proven.run()).result.status,'authenticated');
 }
});
test('submit diagnostics distinguish native validation, missing submit events, and a neutral dispatch',async()=>{
 for(const [submitResult,status] of [['native-invalid','password-native-invalid'],['submit-not-reached','password-submit-not-reached'],['submit-dispatched','password-effect-unknown']] as const){
  const f=fixture({submitResult,...(submitResult==='native-invalid'?{}:{final:{state:'signed-out'} as const})}),outcome=await f.run();assert.equal(outcome.result.status,status);assert.equal(f.calls.includes('fresh'),submitResult!=='native-invalid');assert.equal(f.counts().fills,1);assert.equal(f.calls.at(-1),'close');
 }
});
test('a dispatched submit is never success by itself; independent fresh account proof decides',async()=>{
 const f=fixture({submitResult:'submit-dispatched'}),outcome=await f.run();assert.equal(outcome.result.status,'authenticated');assert.equal(f.calls.includes('fresh'),true);
 assert.ok(f.calls.indexOf('inspect',f.calls.indexOf('fresh'))>f.calls.indexOf('fresh'),'authentication comes from the final proof');
});
test('v12 readiness polls before the single click and never clicks when the handler never attaches',async()=>{
 const ready=fixture({ready:['handler-pending','handler-pending','ready']}),outcome=await ready.run();assert.equal(outcome.result.status,'authenticated');
 assert.equal(ready.calls.filter(call=>call==='hiltonRecoverySubmit:check').length,3);assert.equal(ready.calls.filter(call=>call==='hiltonRecoverySubmit:submit').length,1);
 const never=fixture({ready:['handler-pending']}),failed=await never.run();
 assert.equal(failed.result.status,'password-submit-not-ready');assert.equal(never.calls.includes('hiltonRecoverySubmit:submit'),false);
 assert.ok(never.calls.includes('hiltonRecoveryPage:clear'));assert.equal(never.calls.includes('fresh'),false);assert.equal(never.counts().fills,1);assert.equal(never.calls.at(-1),'close');
 assert.deepEqual(failed.result,{status:'password-submit-not-ready',readiness:{first:'handler-pending',last:'deadline',checks:'10+'},phase:'submission'});
 assert.equal('readiness' in outcome.result,false,'a ready submit carries no readiness evidence');
});
test('v16 readiness evidence names the first and last finite reasons and a bucketed count without changing decisions',async()=>{
 const cases:[string[],{first:string;last:string;checks:string},number][]=[
  [['handler-pending','handler-pending','handler-pending','native-invalid'],{first:'handler-pending',last:'native-invalid',checks:'2-4'},4],
  [['empty-value'],{first:'empty-value',last:'empty-value',checks:'1'},1],
  [['handler-pending','control-disabled'],{first:'handler-pending',last:'control-disabled',checks:'2-4'},2],
  [['PRIVATE unexpected value'],{first:'exception',last:'exception',checks:'1'},1],
 ];
 for(const [ready,readiness,checks] of cases){
  const f=fixture({ready}),outcome=await f.run();
  assert.deepEqual(outcome.result,{status:'password-submit-not-ready',readiness,phase:'submission'},ready.join());
  assert.equal(f.calls.filter(call=>call==='hiltonRecoverySubmit:check').length,checks,'only handler-pending keeps polling');
  assert.equal(f.calls.includes('hiltonRecoverySubmit:submit'),false);assert.ok(f.calls.includes('hiltonRecoveryPage:clear'));assert.equal(f.counts().fills,1);
  assert.equal(validHiltonRecoveryResult(outcome.result,'hilton'),true);assert.doesNotMatch(JSON.stringify(outcome),/PRIVATE|synthetic/);
 }
 const mismatch=fixture({ready:['ready'],readyDocument:'other-document'}),m=await mismatch.run();
 assert.deepEqual(m.result,{status:'password-submit-not-ready',readiness:{first:'document-mismatch',last:'document-mismatch',checks:'1'},phase:'submission'});
});
test('v12 field lifetime: dispatched fields survive observation; known no-dispatch clears immediately',async()=>{
 const f=fixture(),outcome=await f.run();assert.equal(outcome.result.status,'authenticated');
 const submit=f.calls.indexOf('hiltonRecoverySubmit:submit'),read=f.calls.indexOf('hiltonRecoveryObserver:read',submit),clear=f.calls.indexOf('hiltonRecoveryPage:clear',submit);
 assert.ok(read>submit&&clear>read,'cleared only after the response observation');
 // Only a pre-click validity refusal is known no-dispatch and clears at once.
 const g=fixture({submitResult:'native-invalid'});await g.run();
 assert.equal(g.calls[g.calls.indexOf('hiltonRecoverySubmit:submit')+1],'pin','clear starts immediately after a known no-dispatch');
 assert.ok(g.calls.indexOf('hiltonRecoveryPage:clear')>g.calls.indexOf('hiltonRecoverySubmit:submit'));assert.equal(g.calls.includes('hiltonRecoveryObserver:read'),false);
});
test('v12 handler errors are evidence only: a seen request outranks them and only the proof authenticates',async()=>{
 const error=fixture({submitResult:'submit-dispatched-error',response:'no-request-observed',final:{state:'signed-out'}}),failed=await error.run();
 assert.equal(failed.result.status,'password-submit-handler-error');
 const requested=fixture({submitResult:'submit-dispatched-error',navigation:true,requestObserved:true,response:'no-request-observed',final:{state:'signed-out'}}),seen=await requested.run();
 assert.equal(seen.result.status,'password-request-unobserved','request-observed outranks the handler error');
 const proven=fixture({submitResult:'submit-dispatched-error',response:'no-request-observed'}),ok=await proven.run();
 assert.equal(ok.result.status,'authenticated');assert.equal(proven.calls.includes('fresh'),true);
});
test('matching saved session succeeds without form access; wrong or unknown accounts never fill',async()=>{
 for(const initial of [{state:'authenticated',identity},{state:'authenticated',identity:'999999999'},{state:'access-denied'},{state:'site-changed',stage:'native-metadata-invalid'},{state:'network-error'},{state:'pending',stage:'scripting-failure'}] as HiltonInspection[]){
  const f=fixture({initial}),outcome=await f.run();
  const status=initial.state==='authenticated'?(initial.identity===identity?'authenticated':'identity-mismatch'):initial.state==='pending'?'unknown-page':initial.state;
  assert.equal(outcome.result.status,status);assert.equal(f.counts().fills,0);assert.deepEqual(f.injections,[]);assert.equal(outcome.cleanupComplete,true);assert.equal(validHiltonRecoveryResult(outcome.result,'hilton'),true);
 }
});
test('explicit rejection and refusal are terminal; unmatched responses require independent account proof',async()=>{
 for(const response of ['credential-rejected','access-denied']){
  const f=fixture({response}),outcome=await f.run();assert.equal(outcome.result.status,response);
  assert.equal(f.counts().fills,1);assert.equal(f.calls.includes('fresh'),false);assert.deepEqual(f.notifications,[]);assert.equal(outcome.cleanupComplete,true);assert.equal(validHiltonRecoveryResult(outcome.result,'hilton'),true);
 }
 for(const response of ['unknown-page','pending']){
  const f=fixture({response}),outcome=await f.run();assert.equal(outcome.result.status,'authenticated');
  assert.equal(f.counts().fills,1);assert.equal(f.calls.includes('fresh'),true);assert.equal(validHiltonRecoveryResult(outcome.result,'hilton'),true);
 }
});
test('only an accepted response receives the bounded settlement slice before fresh proof',async()=>{
 const accepted=fixture({response:'accepted'}),acceptedStart=100000;assert.equal((await accepted.run()).result.status,'authenticated');
 assert.equal(accepted.freshWindows.length,1);assert.equal(accepted.freshWindows[0]!.settlementDeadline-acceptedStart,2000);assert.equal(accepted.freshWindows[0]!.deadline-acceptedStart,8000);
 const unknown=fixture({response:'unknown-page',requestObserved:true});assert.equal((await unknown.run()).result.status,'authenticated');
 assert.equal(unknown.freshWindows.length,1);assert.equal(unknown.freshWindows[0]!.settlementDeadline,100000);assert.equal(unknown.freshWindows[0]!.deadline,108000);
});
test('an adopted natural document without identity suppresses the one attempt without another navigation',async()=>{
 const f=fixture({response:'accepted',freshNatural:true,final:{state:'signed-out'}}),outcome=await f.run();
 assert.deepEqual(outcome.result,{status:'password-effect-unknown',phase:'final-account'});assert.equal(f.calls.filter(call=>call==='fresh').length,1);assert.equal(f.counts().fills,1);assert.equal(outcome.cleanupComplete,true);
});
test('final account proof re-arms on a later same-origin document without extending its deadline',async()=>{
 const f=fixture({response:'accepted',freshNatural:true,replaceDuringFinal:true,finalSequence:[{state:'pending',stage:'document-changing'},{state:'authenticated',identity}]}),outcome=await f.run();
 assert.equal(outcome.result.status,'authenticated');assert.equal(f.counts().proofs,3);assert.equal(f.calls.filter(call=>call==='fresh').length,1);assert.equal(outcome.cleanupComplete,true);
});
test('final account proof waits through an in-flight same-origin replacement',async()=>{
 const f=fixture({response:'accepted',freshNatural:true,finalPinSequence:['pending','pending','replacement','replacement'],finalSequence:[{state:'pending',stage:'document-changing'},{state:'pending',stage:'document-changing'},{state:'authenticated',identity}]}),outcome=await f.run();
 assert.equal(outcome.result.status,'authenticated');assert.ok(f.calls.filter(call=>call==='pause').length>=1);assert.equal(f.counts().fills,1);assert.equal(outcome.cleanupComplete,true);
});
test('final account proof cannot accept identity after its fixed deadline',async()=>{
 const f=fixture({response:'accepted',freshNatural:true,finalInspectionMs:18100}),outcome=await f.run();
 assert.deepEqual(outcome.result,{status:'password-effect-unknown',phase:'final-account'});assert.equal(f.counts().fills,1);assert.equal(outcome.cleanupComplete,true);
});
test('a forced document near the navigation deadline still receives the independent full proof budget',async()=>{
 const f=fixture({response:'accepted',freshMs:7900,finalInspectionMs:17900}),outcome=await f.run();
 assert.equal(outcome.result.status,'authenticated');assert.equal(f.freshWindows[0]!.deadline-f.freshWindows[0]!.settlementDeadline,6000);assert.equal(outcome.cleanupComplete,true);
});
test('budget gate reserves submission, observation, navigation, 18-second final proof and cleanup before either field',async()=>{
 assert.equal(hiltonRecoveryBudget.proof,18000);assert.equal(Object.values(hiltonRecoveryBudget).reduce((a,b)=>a+b,0),49000);
 for(const opts of [{inspectionMs:24000},{pinMs:5000}]){
  const f=fixture(opts),outcome=await f.run();assert.equal(outcome.result.status,'budget-insufficient');assert.equal(f.counts().fills,0);assert.deepEqual(f.notifications,[]);assert.equal(outcome.cleanupComplete,true);
 }
 const f=fixture();f.req.automaticTimeoutMs=1000;assert.equal((await f.run()).result.status,'budget-insufficient');assert.equal(f.calls.includes('open'),false);
});
test('known accepted response crossing site navigation survives, while a wrong sender cannot authorize it',async()=>{
 const accepted=fixture({navigation:true,requestObserved:true});assert.equal((await accepted.run()).result.status,'authenticated');assert.equal(accepted.counts().fills,1);
 const forged=fixture({badSender:true});assert.equal((await forged.run()).result.status,'authenticated');assert.equal(forged.calls.includes('fresh'),true);assert.deepEqual(forged.notifications,[]);
});
test('post-submit diagnostics distinguish no request, unfinished response and unrecognized response',async()=>{
 for(const [options,status] of [
  [{navigation:true,response:'pending',final:{state:'signed-out'}},'password-request-unobserved'],
  [{navigation:true,response:'akamai-replay',final:{state:'signed-out'}},'password-akamai-replay'],
  [{navigation:true,response:'rhf-invalid',final:{state:'signed-out'}},'password-rhf-invalid'],
  [{navigation:true,response:'rhf-reset',final:{state:'signed-out'}},'password-rhf-reset'],
  [{navigation:true,response:'submit-no-request',final:{state:'signed-out'}},'password-submit-no-request'],
  [{navigation:true,response:'pending',requestObserved:true,final:{state:'signed-out'}},'password-response-unfinished'],
  [{navigation:true,response:'unknown-page',requestObserved:true,final:{state:'signed-out'}},'password-response-unrecognized'],
 ] as const){const f=fixture(options);assert.equal((await f.run()).result.status,status);assert.equal(f.counts().fills,1);}
});
test('an unchanged fresh-document ID or mismatched final account refuses success',async()=>{
 for(const [options,status] of [[{freshSame:true},'password-effect-unknown'],[{final:{state:'authenticated',identity:'999999999'}},'identity-mismatch'],[{final:{state:'signed-out'}},'password-effect-unknown']] as const){
  const f=fixture(options),outcome=await f.run();assert.equal(outcome.result.status,status);assert.equal(f.counts().fills,1);assert.equal(outcome.cleanupComplete,true);assert.equal(validHiltonRecoveryResult(outcome.result,'hilton'),true);
 }
});
test('an unchanged document cannot erase a value-free post-submit diagnosis',async()=>{
 const f=fixture({response:'submit-no-request',freshSame:true}),outcome=await f.run();
 assert.equal(outcome.result.status,'password-submit-no-request');assert.equal(f.counts().fills,1);assert.equal(outcome.cleanupComplete,true);
});
test('genuine challenge clears credentials and notifies once before awaited clear/show, then verifies the bound account',async()=>{
 for(const options of [{response:'challenge'},{form:'challenge'}]){
  const f=fixture(options),outcome=await f.run();assert.equal(outcome.result.status,'authenticated');assert.deepEqual(f.notifications,['verification-ready']);assert.equal(f.calls.filter(c=>c==='show').length,1);assert.equal(f.counts().fills,'form' in options?0:1);
  assert.equal(f.calls.filter(c=>c==='hiltonRecoveryPage:clear').length,'form' in options?0:1);assert.equal(outcome.cleanupComplete,true);
  assert.ok(f.calls.indexOf('notify')<f.calls.indexOf('show'));
  if(!('form' in options))assert.ok(f.calls.indexOf('notify')<f.calls.indexOf('hiltonRecoveryPage:clear'));
 }
});
// v17 evidence: `true` only for the observer's single accepted login response;
// a click without it is `'unknown'`; no click is `false`; human completion is marked.
test('authenticated evidence distinguishes reuse, an accepted login response, an unknown click and human completion',async()=>{
 for(const [options,submission,human] of [
  [{initial:{state:'authenticated',identity}},false,'none'],
  [{form:'challenge'},false,'completed'],
  [{},true,'none'],
  [{submitThrow:true},true,'none'],
  [{submitResult:'submit-not-reached'},true,'none'],
  [{response:'unknown-page'},'unknown','none'],
  [{response:'pending'},'unknown','none'],
  [{response:'unknown-page',requestObserved:true,navigation:true},'unknown','none'],
  [{readThrow:true},'unknown','none'],
  [{submitThrow:true,readThrow:true},'unknown','none'],
  [{response:'challenge'},'unknown','completed'],
  [{lateConflict:true},'unknown','none'],
 ] as [Parameters<typeof fixture>[0],boolean|'unknown','none'|'completed'][]){
  const f=fixture(options),outcome=await f.run();
  assert.deepEqual(outcome,{result:authenticated(submission,human),cleanupComplete:true},JSON.stringify(options));
  assert.equal(validHiltonRecoveryResult(outcome.result,'hilton'),true);assert.equal(validHiltonRecoveryResult(outcome.result),false,'unscoped keeps the plain shape');
  assert.ok(f.calls.filter(call=>call==='hiltonRecoverySubmit:submit').length<=1,'never more than one click');assert.ok(f.counts().fills<=1);
 }
});

test('human window expires, cancellation closes the owned tab and cleanup failure overrides success',async()=>{
 for(const options of [{response:'challenge',humanTimeout:true},{cancel:'submit' as const},{response:'challenge',cancel:'human' as const},{cleanup:false}]){
  const f=fixture(options),outcome=await f.run();assert.equal(outcome.result.status,'humanTimeout' in options?'timeout':options.cancel==='submit'?'password-effect-unknown':'cancel' in options?'cancelled':'cleanup-failed');
  assert.equal(f.calls.at(-1),'close');assert.equal(f.listeners.size,0);assert.equal(validHiltonRecoveryResult(outcome.result,'hilton'),true);
 }
});
