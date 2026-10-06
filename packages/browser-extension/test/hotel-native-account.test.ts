import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {createHash} from 'node:crypto';
import {transformSync} from 'esbuild';
import type {HiltonNativeApplication,HiltonNativeResult} from '../src/hotel/native-account.js';

// Compile the source, then serialize each function into a fresh VM just as
// executeScript does. Do not serialize a tsx-imported function: tsx may inject
// lexical __name helpers that are unavailable in the destination world.
const compiled=transformSync(fs.readFileSync(new URL('../src/hotel/native-account.ts',import.meta.url),'utf8'),{
 loader:'ts',format:'cjs',target:'chrome120',keepNames:false,
});
const compiledContext=vm.createContext({module:{exports:{}},exports:{}});
vm.runInContext(compiled.code,compiledContext);
const configSource=vm.runInContext('module.exports.hiltonNativeConfig.toString()',compiledContext) as string;
const accountSource=vm.runInContext('module.exports.hiltonNativeAccount.toString()',compiledContext) as string;

const origin='https://www.hilton.com';
const endpoint=origin+'/graphql/customer?appName=dx_auth2_app&operationName=guest';
const guestsEndpoint=origin+'/graphql/customer?appName=dx_guests_app&operationName=guest';
const searchEndpoint=origin+'/graphql/customer?appName=dx_shop_search_app&operationName=guest';
const searchConfig="__ENV={APP_NAME:'dx_shop_search_app',DX_AUTH_API_CUSTOMER_APP_ID:'PUBLIC_SYNTHETIC_APP_ID',DX_GRAPHQL_CLIENT_URI:'https://www.hilton.com/graphql/customer',BROWSER_DX_GQL_URI:'https://www.hilton.com/graphql/customer'};";
const guestId='123456789';
const memberId='987654321';
const privateSentinel='PRIVATE_SYNTHETIC_VALUE';
const user={webGuestTokenType:'user',guestId,userRealm:'guest',privateField:privateSentinel};
const cookie=(value:unknown)=>'webGuestMetadata='+encodeURIComponent(JSON.stringify(value));
const payload=(id:unknown=guestId,member:unknown=memberId)=>({data:{guest:{guestId:id,hhonors:{hhonorsNumber:member},privateField:privateSentinel}}});
const copy=<T>(value:T):T=>JSON.parse(JSON.stringify(value));

function config(setup='',configuredOrigin=origin){
 const context=vm.createContext({URL});
 vm.runInContext(`location={origin:${JSON.stringify(configuredOrigin)}};getterCalls=0;
 __ENV={DX_GRAPHQL_CLIENT_URI:'/graphql/customer',APP_NAME:'dx_auth2_app',DX_AUTH_APP_ID_OHW:'PUBLIC_SYNTHETIC_APP_ID'};${setup}`,context);
 const result=vm.runInContext('('+configSource+')()',context);
 assert.equal(vm.runInContext('getterCalls',context),0,'configuration accessors must never run');
 return result;
}

type ElementFixture={textContent:string;shown:boolean;visibility:string;submit:boolean;getClientRects:()=>unknown[];matches:(selector:string)=>boolean;closest:(selector:string)=>unknown;querySelectorAll:(selector:string)=>ElementFixture[]};
const element=(textContent='',options:Partial<Pick<ElementFixture,'shown'|'visibility'|'submit'>>={}):ElementFixture=>{
 const value:ElementFixture={textContent,shown:true,visibility:'visible',submit:false,...options,
  getClientRects:()=>value.shown?[{}]:[],matches:selector=>selector==='input[type="submit"]'&&value.submit,
  closest:()=>null,querySelectorAll:()=>[],
 };return value;
};
type FormOptions={password?:boolean;passwordShown?:boolean;passwordHidden?:boolean;form?:boolean;identifier?:boolean;identifierShown?:boolean;identifierHidden?:boolean;button?:boolean;buttonShown?:boolean;buttonHidden?:boolean;buttonText?:string;submit?:boolean};
function passwordFields(options:FormOptions={}){
 if(options.password===false)return [];
 const password=element('',{shown:options.passwordShown!==false,visibility:options.passwordHidden?'hidden':'visible'});
 const identifier=element('',{shown:options.identifierShown!==false,visibility:options.identifierHidden?'hidden':'visible'});
 const button=element(options.buttonText??'Sign in',{shown:options.buttonShown!==false,visibility:options.buttonHidden?'hidden':'visible',submit:options.submit===true});
 const form=element();form.querySelectorAll=selector=>{
  if(selector==='input[type="text"],input[type="email"]')return options.identifier===false?[]:[identifier];
  assert.equal(selector,'button,input[type="submit"]');return options.button===false?[]:[button];
 };
 password.closest=selector=>{assert.equal(selector,'form');return options.form===false?null:form;};
 return [password];
}

type Options={
 application?:HiltonNativeApplication;
 meta?:unknown;rawCookie?:unknown;origin?:string;pathname?:string;title?:string;heading?:string;headingShown?:boolean;headingHidden?:boolean;form?:FormOptions;
 status?:number;headers?:Record<string,string>;body?:unknown;text?:string;chunks?:Uint8Array[];noBody?:boolean;fetchError?:boolean;streamError?:boolean;waitForAbort?:boolean;
 cookieErrorAt?:number;after?:(state:{rawCookie:unknown;location:{origin:string;pathname:string}})=>void;
};
function environment(options:Options={}){
 const state={rawCookie:options.rawCookie!==undefined?options.rawCookie:cookie(options.meta===undefined?user:options.meta),location:{origin:options.origin??origin,pathname:options.pathname??'/en/hilton-honors/login/'}};
 const requests:{url:string;options:RequestInit}[]=[];
 const timers=new Map<number,{fn:()=>void;ms:number}>(),cleared:number[]=[];
 let nextTimer=0,cookieReads=0,cookieWrites=0,sdkReads=0,storageReads=0,readerReads=0,readerCancels=0,readerOpens=0;
 const headers=new Map(Object.entries({'content-type':'application/json',...options.headers}).map(([key,value])=>[key.toLowerCase(),value]));
 const chunks=options.chunks??[new TextEncoder().encode(options.text??JSON.stringify(options.body===undefined?payload():options.body))];
 let chunkIndex=0;
 const response={status:options.status??200,headers:{get:(key:string)=>headers.get(key.toLowerCase())??null},body:options.noBody?null:{getReader(){
  readerOpens++;return {async read(){readerReads++;if(options.streamError)throw Error(privateSentinel);return chunkIndex<chunks.length?{done:false,value:chunks[chunkIndex++]}:{done:true};},async cancel(){readerCancels++;}};
 }}};
 const fetch=async(url:string,request:RequestInit)=>{
  requests.push({url,options:request});assert.equal(requests.length,1,'one invocation must never retry its native request');
  if(options.fetchError)throw Error(privateSentinel);
  if(options.waitForAbort)return new Promise((_,reject)=>request.signal!.addEventListener('abort',()=>reject(Error(privateSentinel)),{once:true}));
  options.after?.(state);return response;
 };
 const document={title:options.title??'Synthetic Hilton Login',visibilityState:'hidden',
  get cookie(){cookieReads++;if(options.cookieErrorAt===cookieReads)throw Error(privateSentinel);return state.rawCookie;},
  set cookie(_value:unknown){cookieWrites++;throw Error('No manual cookie writes');},
  querySelectorAll(selector:string){
   if(selector==='h1,h2,[role="alert"]')return options.heading?[element(options.heading,{shown:options.headingShown!==false,visibility:options.headingHidden?'hidden':'visible'})]:[];
   assert.equal(selector,'input[type="password"]');return options.form?passwordFields(options.form):[];
  },
 };
 const window={};
 Object.defineProperty(window,'authClient',{get(){sdkReads++;throw Error('No SDK reads, refresh, or logout');},set(){sdkReads++;throw Error('No SDK mutation');}});
 const context=vm.createContext({window,document,location:state.location,fetch,AbortController,TextDecoder,Uint8Array,
  getComputedStyle:(value:ElementFixture)=>({visibility:value.visibility}),
  setTimeout:(fn:()=>void,ms:number)=>{const id=++nextTimer;timers.set(id,{fn,ms});return id;},
  clearTimeout:(id:number)=>{cleared.push(id);timers.delete(id);},
 });
 for(const name of ['authClient','localStorage','sessionStorage'])Object.defineProperty(context,name,{get(){if(name==='authClient')sdkReads++;else storageReads++;throw Error('No SDK or storage access');},set(){if(name==='authClient')sdkReads++;else storageReads++;throw Error('No SDK or storage writes');}});
 const invoke=(...args:unknown[])=>{
  context.application=args.length?args[0]:options.application??'auth';
  return vm.runInContext('('+accountSource+')(application)',context) as Promise<HiltonNativeResult>;
 };
 const invokeMissing=()=>vm.runInContext('('+accountSource+')()',context) as Promise<HiltonNativeResult>;
 const assertPassive=()=>{assert.equal(cookieWrites,0);assert.equal(sdkReads,0);assert.equal(storageReads,0);assert.equal(timers.size,0,'every request timer is cleared');};
 return {invoke,invokeMissing,requests,timers,cleared,assertPassive,counts:()=>({cookieReads,readerReads,readerCancels,readerOpens})};
}
async function inspect(options:Options={},inspection?:HiltonNativeResult['inspection'],attempted=true){
 const env=environment(options),result=copy(await env.invoke());env.assertPassive();
 assert.equal(result.attempted,attempted);if(result.attempted)assert.notEqual(result.inspection.state,'pending','attempted requests cannot be replayable readiness states');assert.equal(env.requests.length,attempted?1:0);
 assert.equal(env.cleared.length,attempted?1:0);
 if(inspection)assert.deepEqual(result,{inspection,attempted});
 assert.doesNotMatch(JSON.stringify(result),/PRIVATE_SYNTHETIC_VALUE|123456789/,'only member identity may leave the page');
 return {result,...env};
}
const invalidResponse={state:'site-changed',stage:'native-response-invalid'} as const;
const unsupportedSession={state:'site-changed',stage:'native-session-unsupported'} as const;

test('native functions compile to independently serializable functions',()=>{
 assert.doesNotMatch(configSource+accountSource,/__name/);
 assert.equal(config(),'auth');
});

test('config accepts only the observed same-origin customer endpoint and supported auth app',()=>{
 for(const uri of ['/graphql/customer',origin+'/graphql/customer'])for(const app of [undefined,'','dx_auth2_app']){
  assert.equal(config(`__ENV.DX_GRAPHQL_CLIENT_URI=${JSON.stringify(uri)};__ENV.APP_NAME=${JSON.stringify(app)};`),'auth');
 }
 for(const uri of ['https://other.example/graphql/customer','http://www.hilton.com/graphql/customer','https://name:PRIVATE@www.hilton.com/graphql/customer','/graphql/customer?x=PRIVATE','/graphql/customer#PRIVATE','/graphql/customer/','/graphql/other','x'.repeat(513),null,1]){
  assert.equal(config(`__ENV.DX_GRAPHQL_CLIENT_URI=${JSON.stringify(uri)};`),'unsupported',String(uri));
 }
 for(const app of ['dx_other_app','DX_AUTH2_APP',null,1,{}])assert.equal(config(`__ENV.APP_NAME=${JSON.stringify(app)};`),'unsupported');
 assert.equal(config("__ENV.APP_NAME='dx_guests_app';"),'guests');
 assert.equal(config("__ENV.APP_NAME='dx_guests_app';delete __ENV.DX_AUTH_APP_ID_OHW;__ENV.DX_AUTH_API_CUSTOMER_APP_ID='PUBLIC_GUESTS_APP_ID';"),'guests');
 for(const setup of ["delete __ENV.DX_AUTH_APP_ID_OHW;","__ENV.DX_AUTH_APP_ID_OHW='';","__ENV.DX_GRAPHQL_CLIENT_URI='https://other.example/graphql/customer';"])
  assert.equal(config("__ENV.APP_NAME='dx_guests_app';delete __ENV.DX_AUTH_API_CUSTOMER_APP_ID;"+setup),'unsupported');
 for(const appId of [undefined,null,'',0,false])assert.equal(config(`__ENV.DX_AUTH_APP_ID_OHW=${JSON.stringify(appId)};`),'unsupported');
 assert.equal(config('', 'https://unrelated.example'),'unsupported');
});

test('missing or non-plain configuration stays pending and own-property getters never run',()=>{
 for(const setup of ['delete globalThis.__ENV;','__ENV=null;','__ENV=[];','__ENV=Object.create(null);','__ENV=Object.create({DX_GRAPHQL_CLIENT_URI:"/graphql/customer"});',
  'Object.defineProperty(globalThis,"__ENV",{get(){getterCalls++;throw Error("PRIVATE");}});'])assert.equal(config(setup),'pending');
 for(const key of ['DX_GRAPHQL_CLIENT_URI','DX_AUTH_APP_ID_OHW']){
  assert.equal(config(`Object.defineProperty(__ENV,${JSON.stringify(key)},{get(){getterCalls++;throw Error('PRIVATE');}});`),'unsupported');
 }
 // APP_NAME may be absent; an accessor supplies no own data value and is not invoked.
 assert.equal(config('Object.defineProperty(__ENV,"APP_NAME",{get(){getterCalls++;throw Error("PRIVATE");}});'),'auth');
 assert.equal(config('delete __ENV.DX_AUTH_APP_ID_OHW;'),'unsupported');
});

test('search config requires its observed app name, bounded app ID and both customer endpoints',()=>{
 for(const graphql of ['/graphql/customer',origin+'/graphql/customer'])for(const browser of ['/graphql/customer',origin+'/graphql/customer']){
  assert.equal(config(searchConfig+`__ENV.DX_GRAPHQL_CLIENT_URI=${JSON.stringify(graphql)};__ENV.BROWSER_DX_GQL_URI=${JSON.stringify(browser)};`),'search');
 }
 assert.equal(config(searchConfig+`__ENV.DX_AUTH_API_CUSTOMER_APP_ID=${JSON.stringify('x'.repeat(512))};`),'search');
 for(const appId of [undefined,null,'',0,1,false,true,{},[],'x'.repeat(513)]){
  assert.equal(config(searchConfig+`__ENV.DX_AUTH_API_CUSTOMER_APP_ID=${JSON.stringify(appId)};`),'unsupported');
 }
 for(const app of [undefined,'','dx_auth2_app','dx_other_app','DX_SHOP_SEARCH_APP',null,1,{}]){
  assert.equal(config(searchConfig+`__ENV.APP_NAME=${JSON.stringify(app)};`),'unsupported');
 }
 for(const key of ['DX_GRAPHQL_CLIENT_URI','BROWSER_DX_GQL_URI'])for(const value of [undefined,'',null,1,'https://other.example/graphql/customer','http://www.hilton.com/graphql/customer','https://name:PRIVATE@www.hilton.com/graphql/customer','/graphql/customer?appName=dx_shop_search_app','/graphql/customer#PRIVATE','/graphql/customer/','/graphql/other','x'.repeat(513)]){
  assert.equal(config(searchConfig+`__ENV[${JSON.stringify(key)}]=${JSON.stringify(value)};`),'unsupported',key+' '+String(value));
 }
});

test('mixed app fields cannot substitute for search requirements or change legacy auth rules',()=>{
 assert.equal(config("__ENV.BROWSER_DX_GQL_URI='https://other.example/graphql/customer';__ENV.DX_AUTH_API_CUSTOMER_APP_ID=1;"),'auth');
 assert.equal(config("delete __ENV.DX_AUTH_APP_ID_OHW;__ENV.DX_AUTH_API_CUSTOMER_APP_ID='PUBLIC_SYNTHETIC_APP_ID';"),'unsupported');
 for(const key of ['DX_AUTH_API_CUSTOMER_APP_ID','DX_GRAPHQL_CLIENT_URI','BROWSER_DX_GQL_URI']){
  assert.equal(config(searchConfig+`__ENV.DX_AUTH_APP_ID_OHW='PUBLIC_AUTH_ID';delete __ENV[${JSON.stringify(key)}];`),'unsupported');
 }
 assert.equal(config(searchConfig+"__ENV.DX_AUTH_APP_ID_OHW='PUBLIC_AUTH_ID';"),'search');
 assert.equal(config(searchConfig+"__ENV.APP_NAME='dx_unknown_app';__ENV.DX_AUTH_APP_ID_OHW='PUBLIC_AUTH_ID';"),'unsupported');
});

test('search required fields reject accessors and inherited values without invoking them',()=>{
 for(const key of ['APP_NAME','DX_AUTH_API_CUSTOMER_APP_ID','DX_GRAPHQL_CLIENT_URI','BROWSER_DX_GQL_URI']){
  assert.equal(config(searchConfig+`Object.defineProperty(__ENV,${JSON.stringify(key)},{get(){getterCalls++;throw Error('PRIVATE');}});`),'unsupported');
  assert.equal(config(searchConfig+`Object.defineProperty(Object.prototype,${JSON.stringify(key)},{value:__ENV[${JSON.stringify(key)}]});delete __ENV[${JSON.stringify(key)}];`),'unsupported');
 }
 assert.equal(config(searchConfig+"Object.defineProperty(__ENV,'DX_AUTH_APP_ID_OHW',{get(){getterCalls++;throw Error('PRIVATE');}});"),'search');
});

test('missing and unknown native app selectors reject before cookie access, network or timers',async()=>{
 for(const application of [undefined,null,'','ready','pending','unsupported','dx_auth2_app','dx_shop_search_app',origin+'/graphql/customer',1,true,{},[]]){
  const env=environment({cookieErrorAt:1});
  assert.deepEqual(copy(await env.invoke(application)),{inspection:{state:'site-changed',stage:'native-config-unsupported'},attempted:false});
  assert.equal(env.counts().cookieReads,0);assert.equal(env.requests.length,0);assert.equal(env.cleared.length,0);env.assertPassive();
 }
 const missing=environment({cookieErrorAt:1});
 assert.deepEqual(copy(await missing.invokeMissing()),{inspection:{state:'site-changed',stage:'native-config-unsupported'},attempted:false});
 assert.equal(missing.counts().cookieReads,0);assert.equal(missing.requests.length,0);missing.assertPassive();
});

test('origin, reference page and visible denial stop before metadata and before any request',async()=>{
 for(const options of [{origin:'https://unrelated.example',expected:{state:'site-changed',stage:'origin-mismatch'}},{title:'Hilton Page Reference Code',expected:{state:'access-denied'}},
  ...['Access Denied','SOMETHING WENT WRONG','Verify you are human','Verify your identity','  access denied  '].map(heading=>({heading,expected:{state:'access-denied'}}))]){
  const {expected,...fixture}=options;
  const env=await inspect({...fixture,cookieErrorAt:1},expected as HiltonNativeResult['inspection'],false);
  assert.equal(env.counts().cookieReads,0);
 }
});

test('hidden headings and ordinary surrounding text are not access-refusal evidence',async()=>{
 for(const options of [{heading:'Access Denied',headingShown:false},{heading:'Verify your identity',headingHidden:true},{heading:'Learn about Access Denied errors'}]){
  await inspect(options,{state:'authenticated',identity:memberId});
 }
});

test('missing, malformed, duplicate, oversized and legacy metadata never become signed out from a form alone',async()=>{
 for(const [rawCookie,expected] of [
  ['',{state:'pending',stage:'native-session-missing'}],['anotherCookie=PRIVATE_SYNTHETIC_VALUE',{state:'pending',stage:'native-session-missing'}],
  ['authentication=PRIVATE_SYNTHETIC_VALUE',{state:'site-changed',stage:'native-legacy-unsupported'}],['wso2AuthToken=PRIVATE_SYNTHETIC_VALUE',{state:'site-changed',stage:'native-legacy-unsupported'}],
  ['webGuestMetadata=%xx',{state:'site-changed',stage:'native-metadata-invalid'}],[cookie([]),{state:'site-changed',stage:'native-metadata-invalid'}],
  [cookie(null),{state:'site-changed',stage:'native-metadata-invalid'}],[cookie(user)+'; '+cookie(user),{state:'site-changed',stage:'native-metadata-invalid'}],
  ['webGuestMetadata='+'x'.repeat(8193),{state:'site-changed',stage:'native-metadata-invalid'}],['x'.repeat(65537),{state:'site-changed',stage:'native-metadata-invalid'}],
  [null,{state:'site-changed',stage:'native-metadata-invalid'}],
 ] as const)await inspect({rawCookie,form:{}},expected,false);
 await inspect({cookieErrorAt:1,form:{}},{state:'site-changed',stage:'native-metadata-invalid'},false);
});

test('only supported app/tempLogin metadata plus a complete visible sign-in form establishes signed out',async()=>{
 for(const token of ['app','tempLogin']){
  const meta={...user,webGuestTokenType:token};
  for(const form of [{},{buttonText:'  SIGN IN  '},{buttonText:'',submit:true}])await inspect({meta,form},{state:'signed-out'},false);
  await inspect({meta},unsupportedSession,false);
  for(const form of [{password:false},{passwordShown:false},{passwordHidden:true},{form:false},{identifier:false},{identifierShown:false},{identifierHidden:true},{button:false},{buttonShown:false},{buttonHidden:true},{buttonText:'Continue'}]){
   await inspect({meta,form},unsupportedSession,false);
  }
  for(const pathname of ['/en/hilton-honors/login','/en/account/','/other/login/'])await inspect({meta,form:{},pathname},unsupportedSession,false);
  for(const legacy of ['authentication','wso2AuthToken'])await inspect({rawCookie:cookie(meta)+'; '+legacy+'=PRIVATE_SYNTHETIC_VALUE',form:{}},unsupportedSession,false);
  await inspect({meta:{...meta,userRealm:'corp'},form:{}},unsupportedSession,false);
 }
 for(const token of ['unknown','USER',null,1,{}])await inspect({meta:{...user,webGuestTokenType:token},form:{}},unsupportedSession,false);
});

test('user metadata with invalid guest ID or corporate realm is unsupported before a request',async()=>{
 for(const id of [undefined,null,'','0','01234','-1','1.5','1e6','1'.repeat(33),0,-1,1.5,Number.MAX_SAFE_INTEGER+1,true,{},[]]){
  await inspect({meta:{...user,guestId:id},form:{}},unsupportedSession,false);
 }
 await inspect({meta:{...user,userRealm:'corp'},form:{}},unsupportedSession,false);
});

test('hidden successful account read has one exact native request and exports only the member identity',async()=>{
 const env=await inspect({}, {state:'authenticated',identity:memberId});
 const request=env.requests[0]!;
 assert.equal(request.url,endpoint);
 assert.deepEqual(Object.keys(request.options).sort(),['body','cache','credentials','headers','method','redirect','signal']);
 assert.equal(request.options.method,'POST');assert.equal(request.options.credentials,'same-origin');
 assert.equal(request.options.cache,'no-store');assert.equal(request.options.redirect,'error');
 assert.deepEqual(copy(request.options.headers),{'Content-Type':'application/json; charset=utf-8','Accept':'application/json; charset=utf-8','dx-platform':'web'});
 assert.ok(request.options.signal instanceof AbortSignal);assert.equal(request.options.signal.aborted,false);
 const body=JSON.parse(request.options.body as string);
 assert.deepEqual(Object.keys(body).sort(),['operationName','query','variables']);
 assert.deepEqual(body.variables,{guestId,language:'en'});assert.equal(body.operationName,'guest');
 assert.match(body.query,/^query guest\(\$guestId: BigInt!, \$language: String!\) \{/);
 assert.match(body.query,/guest\(guestId: \$guestId, language: \$language\)/);
 assert.match(body.query,/hhonorsNumber/);assert.match(body.query,/programAccountSummary\(filter: \{accountStatus: "active"\}\)/);
 assert.doesNotMatch(body.query,/\bmutation\b|refresh|logout/i);
 assert.equal(env.counts().cookieReads,2);assert.equal(env.counts().readerOpens,1);
});

test('search selects its exact compiled URL and sends the byte-identical observed auth guest body',async()=>{
 const auth=await inspect({application:'auth'},{state:'authenticated',identity:memberId});
 const guests=await inspect({application:'guests',pathname:'/en/hilton-honors/guest/my-account/'},{state:'authenticated',identity:memberId});
 const search=await inspect({application:'search',pathname:'/en/locations/usa/florida/miami/'},{state:'authenticated',identity:memberId});
 const authRequest=auth.requests[0]!,guestsRequest=guests.requests[0]!,searchRequest=search.requests[0]!;
 assert.equal(authRequest.url,endpoint);assert.equal(guestsRequest.url,guestsEndpoint);assert.equal(searchRequest.url,searchEndpoint);
 assert.deepEqual(copy({...guestsRequest.options,signal:undefined}),copy({...authRequest.options,signal:undefined}));
 assert.deepEqual(copy({...searchRequest.options,signal:undefined}),copy({...authRequest.options,signal:undefined}));
 assert.equal(guestsRequest.options.body,authRequest.options.body);
 assert.equal(searchRequest.options.body,authRequest.options.body);
 const body=JSON.parse(searchRequest.options.body as string);
 assert.equal(Buffer.byteLength(body.query),1141);
 assert.equal(createHash('sha256').update(body.query).digest('hex'),'7af7ee96d8e08daefbd6e4d2e55c83074bb50ebd428b599ceaf1a3134704e288');
 assert.equal(search.counts().cookieReads,2);assert.equal(search.counts().readerOpens,1);
 assert.equal(guests.counts().cookieReads,2);assert.equal(guests.counts().readerOpens,1);
});

test('search preserves missing-session, identity, account-change and refusal boundaries',async()=>{
 const search={application:'search',pathname:'/en/search/'} as const;
 const missing=await inspect({...search,rawCookie:''},{state:'pending',stage:'native-session-missing'},false);
 assert.equal(missing.requests.length,0);
 await inspect({...search,meta:{...user,webGuestTokenType:'app'},form:{}},unsupportedSession,false);
 const denied=await inspect({...search,heading:'Access Denied',cookieErrorAt:1},{state:'access-denied'},false);
 assert.equal(denied.counts().cookieReads,0);
 await inspect({...search,status:401},{state:'signed-out'});
 const refused=await inspect({...search,status:403},{state:'access-denied'});
 assert.equal(refused.counts().readerOpens,0);
 await inspect({...search,body:payload('555555555')},invalidResponse);
 await inspect({...search,body:payload(guestId,'masked')},{state:'site-changed',stage:'member-identity-invalid'});
 await inspect({...search,after:state=>{state.rawCookie=cookie({...user,guestId:'555555555'});}},{state:'site-changed',stage:'native-session-changed'});
});

test('native guest-ID string/number type is preserved, including long strings and safe numeric maximum',async()=>{
 for(const id of [guestId,123456789,'9'.repeat(32),Number.MAX_SAFE_INTEGER]){
  const env=await inspect({meta:{...user,guestId:id},body:payload(id)},{state:'authenticated',identity:memberId});
  const forwarded=JSON.parse(env.requests[0]!.options.body as string).variables.guestId;
  assert.equal(typeof forwarded,typeof id);assert.equal(forwarded,id);
 }
 await inspect({meta:{...user,guestId:123456789},body:payload(guestId)},{state:'authenticated',identity:memberId});
 await inspect({body:payload(123456789)},{state:'authenticated',identity:memberId});
});

test('401, 403 and other HTTP failures each terminate one request without reading its body or retrying',async()=>{
 for(const [status,expected] of [[401,{state:'signed-out'}],[403,{state:'access-denied'}],[204,{state:'network-error',stage:'native-request-failed'}],[302,{state:'network-error',stage:'native-request-failed'}],[500,{state:'network-error',stage:'native-request-failed'}]] as const){
  const env=await inspect({status},expected);assert.equal(env.counts().readerOpens,0);assert.equal(env.requests[0]!.options.signal!.aborted,true);
 }
});

test('fetch and stream failures return a fixed terminal error without exporting exception text',async()=>{
 for(const options of [{fetchError:true},{streamError:true}])await inspect(options,{state:'network-error',stage:'native-request-failed'});
});

test('native timeout is 15 seconds, aborts once, clears its timer and never retries',async()=>{
 const env=environment({waitForAbort:true}),pending=env.invoke();
 assert.equal(env.requests.length,1);assert.equal(env.timers.size,1);
 const timer=[...env.timers.values()][0]!;assert.equal(timer.ms,15000);timer.fn();
 assert.deepEqual(copy(await pending),{inspection:{state:'network-error',stage:'native-request-failed'},attempted:true});
 assert.equal(env.requests[0]!.options.signal!.aborted,true);assert.equal(env.requests.length,1);assert.deepEqual(env.cleared,[1]);env.assertPassive();
});

test('missing body, non-JSON media and incomplete response are rejected before streaming',async()=>{
 const invalid:Options[]=[{noBody:true},{headers:{'content-type':'text/html'}},{headers:{'content-type':''}},{headers:{'dx-completeness':'0'}}];
 for(const options of invalid){
  const env=await inspect(options,invalidResponse);assert.equal(env.counts().readerOpens,0);assert.equal(env.requests[0]!.options.signal!.aborted,true);
 }
 for(const type of ['application/json; charset=utf-8','Application/JSON','application/problem+json'])await inspect({headers:{'content-type':type}},{state:'authenticated',identity:memberId});
});

test('malformed JSON, malformed UTF-8 and invalid GraphQL envelopes cannot authenticate',async()=>{
 for(const options of [{text:'not JSON'},{text:''},{chunks:[Uint8Array.from([0xc3,0x28])]},{body:null},{body:[]},{body:1},{body:{}},{body:{data:{guest:null}}},
  {body:{...payload(),errors:[{message:privateSentinel}]}},{body:{...payload(),errors:{message:privateSentinel}}},{body:{...payload(),errors:null}}])await inspect(options,invalidResponse);
 await inspect({body:{...payload(),errors:[]}},{state:'authenticated',identity:memberId});
});

test('256 KiB limit is enforced on streamed bytes, cancels overflow and allows exact-boundary valid JSON',async()=>{
 const minimal=JSON.stringify(payload());
 const exact=minimal+' '.repeat(262144-new TextEncoder().encode(minimal).byteLength);
 await inspect({text:exact,headers:{'content-length':'9999999'}},{state:'authenticated',identity:memberId});
 for(const chunks of [[new TextEncoder().encode(exact+' ')],[new TextEncoder().encode(exact),Uint8Array.of(32)]]){
  const env=await inspect({chunks,headers:{'content-length':'1'}},invalidResponse);
  assert.equal(env.counts().readerCancels,1);assert.equal(env.counts().readerReads,chunks.length);
  assert.equal(env.requests[0]!.options.signal!.aborted,true);
 }
});

test('fragmented UTF-8 JSON is assembled before decoding and does not export private fields',async()=>{
 const bytes=new TextEncoder().encode(JSON.stringify({...payload(),privateText:'Synthetic café'}));
 const position=bytes.indexOf(0xc3);
 assert.ok(position>=0);
 await inspect({chunks:[bytes.slice(0,17),bytes.slice(17,position+1),bytes.slice(position+1)]},{state:'authenticated',identity:memberId});
});

test('guest mismatch and invalid guest proof are distinct from invalid member identity',async()=>{
 for(const id of ['777777777',undefined,null,'0','0123456789',Number.MAX_SAFE_INTEGER+1,true,{}]){
  await inspect({body:{data:{guest:{guestId:id,hhonors:{hhonorsNumber:memberId}}}}},invalidResponse);
 }
 for(const member of [undefined,null,'','123','1'.repeat(33),'•••• 4321','name@example.test',true,{},0,-1,123,1234.5,Number.MAX_SAFE_INTEGER+1]){
  await inspect({body:{data:{guest:{guestId,hhonors:{hhonorsNumber:member}}}}},{state:'site-changed',stage:'member-identity-invalid'});
 }
 for(const member of ['00001234',1234,'1'.repeat(32)])await inspect({body:payload(guestId,member)},{state:'authenticated',identity:String(member)});
});

test('post-response origin, account, token, realm and invalid metadata changes reject the identity',async()=>{
 const changed={state:'site-changed',stage:'native-session-changed'} as const;
 for(const after of [
  (state:{rawCookie:unknown;location:{origin:string;pathname:string}})=>{state.location.origin='https://unrelated.example';},
  ...['',cookie({...user,guestId:'555555555'}),cookie({...user,webGuestTokenType:'app'}),cookie({...user,userRealm:'corp'}),cookie({...user,userRealm:'other'}),cookie({...user,guestId:'0'}),'webGuestMetadata=%xx',cookie(user)+'; '+cookie(user)].map(raw=>(state:{rawCookie:unknown})=>{state.rawCookie=raw;}),
 ])await inspect({after},changed);
});

test('unchanged validated account metadata may retain its identity despite unrelated cookie-field changes',async()=>{
 await inspect({after:state=>{state.rawCookie=cookie({...user,guestId:123456789,privateField:'CHANGED_SYNTHETIC_VALUE'})+'; unrelated=PRIVATE_SYNTHETIC_VALUE';}},
  {state:'authenticated',identity:memberId});
});
