import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {webcrypto} from 'node:crypto';
import {TextEncoder as NodeTextEncoder,TextDecoder as NodeTextDecoder} from 'node:util';
import {fileURLToPath} from 'node:url';
import {buildSync} from 'esbuild';
import {JSDOM} from 'jsdom';
import {validMarriottAccountPageResult} from '../src/hotel/providers/marriott/account-page.js';

const origin='https://www.marriott.com',href=origin+'/',salt='a'.repeat(64),secret='PRIVATE12345';
const built=buildSync({entryPoints:[fileURLToPath(new URL('../src/hotel/providers/marriott/account-page.ts',import.meta.url))],bundle:true,write:false,platform:'browser',format:'iife',globalName:'proofPage',logLevel:'silent'}),compiled=vm.createContext({});
vm.runInContext(built.outputFiles[0]!.text,compiled);const serialized=vm.runInContext('proofPage.marriottAccountPage.toString()',compiled) as string;assert.doesNotMatch(serialized,/__name|proofPage\./);

type Reply={status:number;body:unknown;contentType?:string;url?:string;declaredLength?:string|null;chunks?:Uint8Array[];after?:()=>void;delayMs?:number;hang?:boolean;noBody?:boolean;reject?:boolean};
// `clock` (opt-in) freezes the page's Date.now so a reply or the digest can step
// time past the page budget deterministically; `onDigest` runs before hashing.
function fixture(replies:Reply[],initialHref=href,options:{clock?:{at:number};onDigest?:()=>void;controlledTimers?:boolean}={}){
 const dom=new JSDOM('<body>PRIVATE PAGE TEXT</body>',{url:initialHref,runScripts:'outside-only'}),w=dom.window,calls:{path:string;options:Record<string,unknown>}[]=[];
 const subtle={digest:async(algorithm:string,data:Uint8Array)=>{options.onDigest?.();return webcrypto.subtle.digest(algorithm,data);}};
 Object.defineProperty(w,'crypto',{value:options.onDigest?{subtle}:webcrypto,configurable:true});
 if(options.clock){const clock=options.clock;w.Date.now=()=>clock.at;}else if(options.controlledTimers)w.Date.now=Date.now;
 if(options.controlledTimers){Object.defineProperty(w,'setTimeout',{value:setTimeout,configurable:true});Object.defineProperty(w,'clearTimeout',{value:clearTimeout,configurable:true});}
 Object.defineProperty(w,'TextEncoder',{value:NodeTextEncoder,configurable:true});Object.defineProperty(w,'TextDecoder',{value:NodeTextDecoder,configurable:true});
 Object.defineProperty(w,'fetch',{value:async(path:string,options:Record<string,unknown>)=>{
  calls.push({path,options});const reply=replies.shift();if(!reply)throw Error('unexpected fetch');
  if(reply.delayMs)await new Promise<void>((resolve,reject)=>{const signal=options.signal as AbortSignal,timer=w.setTimeout(resolve,reply.delayMs);signal.addEventListener('abort',()=>{w.clearTimeout(timer);reject(Error('aborted'));},{once:true});});
  // A hanging response settles only when the page aborts its own request.
  if(reply.hang)return new Promise((_resolve,reject)=>{(options.signal as AbortSignal).addEventListener('abort',()=>reject(Error('aborted')),{once:true});});
  if(reply.reject)throw Error('PRIVATE network failure');
  const encoded=new NodeTextEncoder().encode(typeof reply.body==='string'?reply.body:JSON.stringify(reply.body)),chunks=reply.chunks??[encoded];let index=0,cancelled=0;
  const response={status:reply.status,url:reply.url??origin+path,headers:{get:(name:string)=>name==='content-type'?(reply.contentType??'application/json'):name==='content-length'?(reply.declaredLength===undefined?String(encoded.byteLength):reply.declaredLength):null},body:reply.noBody?null:{getReader:()=>({read:async()=>{reply.after?.();return index<chunks.length?{done:false,value:chunks[index++]}:{done:true,value:undefined};},cancel:async()=>{cancelled++;}})}};
  return response;
 },configurable:true});
 const fn=vm.runInContext('('+serialized+')',dom.getInternalVMContext());
 return {w,calls,run:async(expectedHref=initialHref,expectedSalt=salt,...budgets:unknown[])=>{const budgetMs=budgets.length?budgets[0]:24000;const result=JSON.parse(JSON.stringify(await fn(expectedHref,expectedSalt,budgetMs)));assert.equal(validMarriottAccountPageResult(result),true);return result as {state:string;candidate:string|null};},close:()=>w.close()};
}
// v10: a signed-in session carries the site's `cacheData.data.consumerID` (the
// identity); userDetails corroborates with `status` and carries an unrelated
// member number that must never become the identity.
const consumer='PRIVATE_CONSUMER_7',digestOf=async(value:string)=>Buffer.from(await webcrypto.subtle.digest('SHA-256',new TextEncoder().encode(salt+'\0'+value))).toString('hex');
const session=(authenticated:boolean,extra:Record<string,unknown>={cacheData:{data:{consumerID:consumer,AriesCommon:{memState:'PRIVATE_SEGMENT'}}}})=>({status:200,body:{authenticated,...extra}});
const member=(status:unknown='SUCCESS')=>({status:200,body:{status,memberNumber:secret,rememberedUser:true}});

test('session, identity and session are read in order and release only a salted digest',async()=>{
 const f=fixture([session(true),member(),session(true)]);
 try{
  const result=await f.run();assert.equal(result.state,'ready');assert.match(result.candidate!,/^[a-f0-9]{64}$/);assert.doesNotMatch(JSON.stringify(result),/PRIVATE/);
  // The real salted hash of the session consumerID, never of the member number.
  assert.equal(result.candidate,await digestOf(consumer));assert.notEqual(result.candidate,await digestOf(secret));
  assert.deepEqual(f.calls.map(call=>call.path),['/mi/phoenix-gateway/session','/mi/phoenix-account-auth/v2/userDetails','/mi/phoenix-gateway/session']);
  for(const call of f.calls){assert.equal(call.options.credentials,'include');assert.equal(call.options.redirect,'error');assert.equal(call.options.cache,'no-store');assert.ok(call.options.signal);}
 }finally{f.close();}
});

test('remembered member data cannot prove an unauthenticated or changed session',async()=>{
 for(const [replies,reason] of [[[session(false)],'session-1-false'],[[session(true),member(),session(false)],'session-2-false']] as [Reply[],string][]){const f=fixture(replies);try{assert.deepEqual(await f.run(),{state:'signed-out',candidate:null,reason});}finally{f.close();}}
});

// Diagnostic only: each signed-out names its fixed read; every one stays signed-out.
test('each signed-out branch names its fixed read, and other states carry no reason',async()=>{
 const unauthorized={status:401,body:'unauthorized',contentType:'text/html'};
 for(const [replies,reason,calls] of [
  [[session(false)],'session-1-false',1],[[unauthorized],'session-1-401',1],[[session(true),unauthorized],'identity-401',2],
  [[session(true),member(),session(false)],'session-2-false',3],[[session(true),member(),unauthorized],'session-2-401',3],
 ] as [Reply[],string,number][]){
  const f=fixture(replies);
  try{const result=await f.run();assert.deepEqual(result,{state:'signed-out',candidate:null,reason},reason);assert.equal(f.calls.length,calls,reason);assert.doesNotMatch(JSON.stringify(result),/PRIVATE|unauthorized/);}finally{f.close();}
 }
 for(const replies of [[session(true),member(),session(true)],[{status:403,body:'denied',contentType:'text/html'}],[{status:200,body:'not-json'}]] as Reply[][]){
  const f=fixture(replies);try{assert.equal(Object.hasOwn(await f.run(),'reason'),false);}finally{f.close();}
 }
 for(const bad of [{state:'signed-out',candidate:null,reason:'PRIVATE'},{state:'unavailable',candidate:null,reason:'session-1-401'},{state:'ready',candidate:'a'.repeat(64),reason:'session-1-false'},{state:'signed-out',candidate:null,reason:'session-1-401',extra:true}])
  assert.equal(validMarriottAccountPageResult(bad),false,JSON.stringify(bad));
});

test('fixed response origin, JSON media type and bounded body are mandatory',async()=>{
 const oversized=[new Uint8Array(40000),new Uint8Array(30000)];
 const cases:Reply[][]=[
  [{status:403,body:'denied',contentType:'text/html'}],
  [{status:200,body:'not-json'}],
  [{status:200,body:{authenticated:true},url:'https://example.invalid/mi/phoenix-gateway/session'}],
  [{status:200,body:{authenticated:true},declaredLength:'65537'}],
  [{status:200,body:{},declaredLength:null,chunks:oversized}],
  [session(true),member('FAILURE')],
  [session(true,{})],
 ];
 for(const replies of cases){const f=fixture(replies);try{const result=await f.run();assert.ok(['access-denied','unavailable'].includes(result.state));assert.equal(result.candidate,null);}finally{f.close();}}
});

// v8: an unavailable answer names the fixed read and one fixed failure class;
// every case stays unavailable with no candidate, value, URL or body.
test('each unavailable answer names its fixed read and failure class without values',async()=>{
 const html=(status:number)=>({status,body:'PRIVATE BODY',contentType:'text/html'});
 const cases:[Reply[],string,string,{onDigest?:()=>void}?][]=[
  [[html(500)],'session-1','http-5xx'],[[html(404)],'session-1','http-4xx'],[[html(204)],'session-1','http-other'],
  [[{status:200,body:{authenticated:true},contentType:'text/html'}],'session-1','mime'],
  [[{status:200,body:{authenticated:true},noBody:true}],'session-1','body-absent'],
  [[{status:200,body:{authenticated:true},url:'https://example.invalid/PRIVATE'}],'session-1','response-url'],
  [[{status:200,body:{authenticated:true},declaredLength:'65537'}],'session-1','declared-length'],
  [[{status:200,body:{},declaredLength:null,chunks:[new Uint8Array(40000),new Uint8Array(30000)]}],'session-1','oversize'],
  [[{status:200,body:{},declaredLength:null,chunks:[]}],'session-1','body-empty'],
  [[{status:200,body:'PRIVATE not json'}],'session-1','json'],
  [[{status:200,body:'[1]'}],'session-1','shape'],
  [[{status:200,body:{},reject:true}],'session-1','fetch-failed'],
  [[{status:200,body:{authenticated:'PRIVATE'}}],'session-1','authenticated-field'],
  [[session(true),html(503)],'identity','http-5xx'],
  [[session(true),member('PRIVATE_FAILURE')],'identity','identity-status'],
  [[session(true),{status:200,body:{memberNumber:secret}}],'identity','identity-status'],
  [[session(true),member(),{status:200,body:'PRIVATE not json'}],'session-2','json'],
  [[session(true),member(),{status:200,body:{authenticated:null}}],'session-2','authenticated-field'],
  [[session(true),member(),session(true)],'digest','exception',{onDigest:()=>{throw Error('PRIVATE digest failure');}}],
 ];
 for(const [replies,read,failure,options] of cases){
  const f=fixture(replies,href,options??{});
  try{
   const result=await f.run() as {state:string;candidate:string|null;failure?:{read:string;failure:string;shape:unknown}};
   assert.deepEqual({state:result.state,candidate:result.candidate,read:result.failure?.read,failure:result.failure?.failure},{state:'unavailable',candidate:null,read,failure},read+'/'+failure);
   assert.doesNotMatch(JSON.stringify(result),/PRIVATE|example|12345/);
  }finally{f.close();}
 }
 // The detail is closed and belongs only to an unavailable result.
 for(const bad of [{state:'unavailable',candidate:null,failure:{read:'session-1',failure:'PRIVATE'}},{state:'unavailable',candidate:null,failure:{read:'other',failure:'json'}},{state:'unavailable',candidate:null,failure:{read:'session-1',failure:'json',extra:1}},{state:'signed-out',candidate:null,failure:{read:'session-1',failure:'json'}},{state:'context-changed',candidate:null,failure:{read:'session-1',failure:'json'}}])
  assert.equal(validMarriottAccountPageResult(bad),false,JSON.stringify(bad));
 assert.equal(validMarriottAccountPageResult({state:'unavailable',candidate:null}),true,'older results without a detail stay valid');
});

// v9: the detail carries the finite shape of bodies already read; reads not
// reached stay `unobserved`, and no extra request is made for telemetry.
test('an unavailable detail carries the finite shape of the bodies read before the failure',async()=>{
 const none={cacheConsumer:'absent',dataConsumer:'absent',cacheMemState:'absent',dataMemState:'absent'};
 const segment={...none,cacheConsumer:'string',cacheMemState:'other'};
 const cases:[Reply[],string,string,unknown][]=[
  // Session 1 not JSON: nothing observed.
  [[{status:200,body:'PRIVATE not json'}],'session-1','json',{session1:'unobserved',identityStatus:'unobserved',session2:'unobserved'}],
  // Session 1 without either path, unauthenticated field.
  [[{status:200,body:{authenticated:'PRIVATE'}}],'session-1','authenticated-field',{session1:none,identityStatus:'unobserved',session2:'unobserved'}],
  // Each consumer class stops at session 1 (no identity read is made).
  [[session(true,{cacheData:{data:{consumerID:null}},data:{consumerID:''}})],'session-1','consumer-id',{session1:{...none,cacheConsumer:'null',dataConsumer:'empty'},identityStatus:'unobserved',session2:'unobserved'}],
  [[session(true,{cacheData:{data:{consumerID:{}}},data:{consumerID:'x'.repeat(65)}})],'session-1','consumer-id',{session1:{...none,cacheConsumer:'other',dataConsumer:'other'},identityStatus:'unobserved',session2:'unobserved'}],
  [[session(true,{cacheData:{data:{consumerID:12345}}})],'session-1','consumer-id',{session1:{...none,cacheConsumer:'number'},identityStatus:'unobserved',session2:'unobserved'}],
  // The site's memState values are classified by name; other values stay `other`.
  [[session(true,{cacheData:{data:{consumerID:consumer,AriesCommon:{memState:'remembered'}}},data:{AriesCommon:{memState:'authenticated'}}}),member(7)],'identity','identity-status',{session1:{...none,cacheConsumer:'string',cacheMemState:'remembered',dataMemState:'authenticated'},identityStatus:'other',session2:'unobserved'}],
  [[session(true),{status:200,body:{memberNumber:secret}}],'identity','identity-status',{session1:segment,identityStatus:'absent',session2:'unobserved'}],
  // Session 2 observed when the identity read passes.
  [[session(true),member(),{status:200,body:{authenticated:'PRIVATE',data:{consumerID:consumer,AriesCommon:{memState:'unauthenticated'}}}}],'session-2','authenticated-field',{session1:segment,identityStatus:'success',session2:{...none,dataConsumer:'string',dataMemState:'unauthenticated'}}],
 ];
 for(const [replies,read,failure,shape] of cases){
  const f=fixture([...replies]);
  try{const result=await f.run() as any;assert.deepEqual(result.failure,{read,failure,shape},JSON.stringify(shape));assert.doesNotMatch(JSON.stringify(result),/PRIVATE|VALUE|xxxx|12345/);assert.equal(f.calls.length,replies.length,'no telemetry-only request');}finally{f.close();}
 }
 // The shape is closed.
 const valid={state:'unavailable',candidate:null,failure:{read:'identity',failure:'identity-status',shape:{session1:none,identityStatus:'other',session2:'unobserved'}}};
 assert.equal(validMarriottAccountPageResult(valid),true);
 for(const shape of [{session1:{...none,cacheConsumer:'PRIVATE'},identityStatus:'success',session2:'unobserved'},{session1:none,identityStatus:'maybe',session2:'unobserved'},{session1:none,identityStatus:'success',session2:'unobserved',extra:1},{session1:{...none,extra:'x'},identityStatus:'success',session2:'unobserved'}])
  assert.equal(validMarriottAccountPageResult({...valid,failure:{...valid.failure,shape}}),false,JSON.stringify(shape));
 assert.equal(validMarriottAccountPageResult({...valid,failure:{read:'identity',failure:'identity-status'}}),false,'the shape is required');
});

// v10: the identity is the session consumerID, corroborated by userDetails status.
test('the observed live shape authenticates with the real salted hash of the session consumerID',async()=>{
 // cacheData consumerID only, cached memState neither authenticated nor unauthenticated, status success, remembered user.
 const f=fixture([session(true),member(),session(true)]);
 try{
  const result=await f.run();assert.deepEqual(result,{state:'ready',candidate:await digestOf(consumer)});
  assert.equal(f.calls.length,3);assert.doesNotMatch(JSON.stringify(result),/PRIVATE/);
 }finally{f.close();}
 // The primary `data` path is used when present; the fallback is ignored only when absent.
 for(const [extra,id] of [[{data:{consumerID:'PRIVATE_DATA_ID'}},'PRIVATE_DATA_ID'],[{data:{consumerID:'PRIVATE_SAME'},cacheData:{data:{consumerID:'PRIVATE_SAME'}}},'PRIVATE_SAME'],[{cacheData:{data:{consumerID:' PRIVATE_SPACED '}}},' PRIVATE_SPACED ']] as [Record<string,unknown>,string][]){
  const g=fixture([session(true,extra),member('success'),session(true,extra)]);
  try{assert.deepEqual(await g.run(),{state:'ready',candidate:await digestOf(id)},id+': exact, never trimmed');}finally{g.close();}
 }
});

test('remembered-only, failed status, contradictory identifiers and an unauthenticated memState never authenticate',async()=>{
 const cases:[Reply[],{state:string;reason?:string;read?:string;failure?:string},number][]=[
  // Remembered-only: the session says authenticated:false even with a consumerID and remembered memState.
  [[session(false,{cacheData:{data:{consumerID:consumer,AriesCommon:{memState:'remembered'}}}})],{state:'signed-out',reason:'session-1-false'},1],
  [[session(true),member(),session(false)],{state:'signed-out',reason:'session-2-false'},3],
  // The site's signed-in corroboration failed.
  [[session(true),member('FAILURE')],{state:'unavailable',read:'identity',failure:'identity-status'},2],
  // Both present paths disagree, or an identifier changes between the session reads.
  [[session(true,{data:{consumerID:'PRIVATE_A'},cacheData:{data:{consumerID:'PRIVATE_B'}}})],{state:'unavailable',read:'session-1',failure:'consumer-conflict'},1],
  [[session(true),member(),session(true,{cacheData:{data:{consumerID:'PRIVATE_OTHER'}}})],{state:'unavailable',read:'session-2',failure:'consumer-changed'},3],
  [[session(true),member(),session(true,{data:{consumerID:'PRIVATE_X'},cacheData:{data:{consumerID:consumer}}})],{state:'unavailable',read:'session-2',failure:'consumer-conflict'},3],
  // A present but invalid primary is refused even when the fallback is valid (no coercion).
  [[session(true,{data:{consumerID:12345},cacheData:{data:{consumerID:consumer}}})],{state:'unavailable',read:'session-1',failure:'consumer-id'},1],
  [[session(true,{data:{consumerID:null},cacheData:{data:{consumerID:consumer}}})],{state:'unavailable',read:'session-1',failure:'consumer-id'},1],
  [[session(true,{})],{state:'unavailable',read:'session-1',failure:'consumer-id'},1],
  // An explicit unauthenticated memState contradicts authenticated:true on either path or read.
  [[session(true,{cacheData:{data:{consumerID:consumer,AriesCommon:{memState:'unauthenticated'}}}})],{state:'unavailable',read:'session-1',failure:'mem-state-unauthenticated'},1],
  [[session(true),member(),session(true,{cacheData:{data:{consumerID:consumer}},data:{AriesCommon:{memState:'unauthenticated'}}})],{state:'unavailable',read:'session-2',failure:'mem-state-unauthenticated'},3],
 ];
 for(const [replies,expected,calls] of cases){
  const f=fixture([...replies]);
  try{
   const result=await f.run() as any,label=JSON.stringify(expected);
   assert.equal(result.state,expected.state,label);assert.equal(result.candidate,null,label);
   if(expected.reason)assert.equal(result.reason,expected.reason,label);else assert.deepEqual([result.failure.read,result.failure.failure],[expected.read,expected.failure],label);
   assert.equal(f.calls.length,calls,label+': fixed reads only');assert.doesNotMatch(JSON.stringify(result),/PRIVATE|12345/,label);
  }finally{f.close();}
 }
});

test('route, salt and same-document stability are pinned around every asynchronous read',async()=>{
 const invalid=fixture([]);try{assert.equal((await invalid.run(href+'other')).state,'context-changed');assert.equal((await invalid.run(href,'bad')).state,'context-changed');assert.equal(invalid.calls.length,0);}finally{invalid.close();}
 let changed=false;const drift=fixture([{...session(true),after:()=>{if(!changed){changed=true;drift.w.history.replaceState({},'',href+'changed');}}}]);
 try{assert.deepEqual(await drift.run(),{state:'context-changed',candidate:null});assert.equal(drift.calls.length,1);}finally{drift.close();}
});

test('the page budget is validated and bounds every fixed read as a finite timeout',async()=>{
 const invalid=fixture([]);
 try{for(const budget of [999,60001,1500.5,undefined,'24000'])assert.equal((await invalid.run(href,salt,budget)).state,'context-changed');assert.equal(invalid.calls.length,0);}finally{invalid.close();}
 // A hanging second read is aborted at the remaining page budget, not after 20s.
 const hung=fixture([session(true),{status:200,body:{},hang:true}]),started=Date.now();
 try{assert.deepEqual(await hung.run(href,salt,1500),{state:'timeout',candidate:null});assert.ok(Date.now()-started<4000);assert.equal(hung.calls.length,2);}finally{hung.close();}
});

test('the fixed read allowance accepts a response after 8s but before 20s',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.parse('2026-09-24T00:00:00Z')});
 const f=fixture([{...session(true),delayMs:9000},member(),session(true)],href,{controlledTimers:true}),pending=f.run(href,salt,30000);
 try{await Promise.resolve();t.mock.timers.tick(9000);assert.deepEqual(await pending,{state:'ready',candidate:await digestOf(consumer)});assert.equal(f.calls.length,3);}finally{f.close();}
});

test('the fixed 20s read allowance still aborts a stalled endpoint as unavailable',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.parse('2026-09-24T00:00:00Z')});
 const f=fixture([{status:200,body:{},hang:true}],href,{controlledTimers:true}),pending=f.run(href,salt,30000);
 try{await Promise.resolve();t.mock.timers.tick(20000);const result=await pending as any;assert.equal(result.state,'unavailable');assert.deepEqual({read:result.failure.read,failure:result.failure.failure},{read:'session-1',failure:'fetch-timeout'});assert.equal(Date.now(),Date.parse('2026-09-24T00:00:20Z'));}finally{f.close();}
});

test('the overall page deadline always wins over the fixed read allowance',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.parse('2026-09-24T00:00:00Z')});
 const f=fixture([{status:200,body:{},hang:true}],href,{controlledTimers:true}),pending=f.run(href,salt,9000);
 try{await Promise.resolve();t.mock.timers.tick(9000);assert.deepEqual(await pending,{state:'timeout',candidate:null});assert.equal(Date.now(),Date.parse('2026-09-24T00:00:09Z'));}finally{f.close();}
});

test('a response or digest finishing past the page budget is timeout with no candidate',async()=>{
 // Each reply's processing crosses the 2s budget: the final session, the identity
 // and the first session read. Terminal states are not consumed after expiry.
 for(const index of [0,1,2]){
  const clock={at:1_000_000},replies:Reply[]=[session(true),member(),session(true)];replies[index]={...replies[index]!,after:()=>{clock.at+=2500;}};
  const f=fixture(replies,href,{clock});try{assert.deepEqual(await f.run(href,salt,2000),{state:'timeout',candidate:null},String(index));}finally{f.close();}
 }
 {const clock={at:1_000_000},f=fixture([{...session(false),after:()=>{clock.at+=2500;}}],href,{clock});try{assert.deepEqual(await f.run(href,salt,2000),{state:'timeout',candidate:null},'late signed-out');}finally{f.close();}}
 // All three reads finish in time but the digest crosses the deadline.
 {const clock={at:1_000_000},f=fixture([session(true),member(),session(true)],href,{clock,onDigest:()=>{clock.at+=2500;}});
  try{const result=await f.run(href,salt,2000);assert.deepEqual(result,{state:'timeout',candidate:null});assert.doesNotMatch(JSON.stringify(result),/PRIVATE/);}finally{f.close();}}
 // Control: the same frozen clock without crossing still yields the digest.
 {const clock={at:1_000_000},f=fixture([session(true),member(),session(true)],href,{clock,onDigest:()=>{clock.at+=500;}});try{assert.equal((await f.run(href,salt,2000)).state,'ready');}finally{f.close();}}
});

test('localized fixed home redirect remains eligible without broadening to sign-in or query routes',async()=>{
 const localized=origin+'/en-us/default.mi',f=fixture([session(true),member(),session(true)],localized);
 try{assert.equal((await f.run()).state,'ready');}finally{f.close();}
});
