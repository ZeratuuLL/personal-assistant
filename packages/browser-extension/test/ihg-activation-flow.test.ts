import test from 'node:test';
import assert from 'node:assert/strict';
import {ihgHumanOwnershipKey} from '../src/hotel/ihg-human-ownership.js';
import {ihgAccountPage,ihgAccountDocument,ihgHomeURL,type IhgAccountInspection,type IhgAccountPageResult} from '../src/hotel/ihg-account-page.js';
import {ihgActivationHeader,validIhgActivationPageResult} from '../src/hotel/ihg-activation-page.js';
import {performIhgSignInActivation} from '../src/hotel/ihg-activation-flow.js';
import {ihgActivationVersion,validIhgActivationRequest,validIhgActivationResult,emptyIhgActivationResult,type IhgActivationRequest} from '../src/hotel/ihg-activation-protocol.js';
import {hotelAccountProof} from '../src/hotel/proof.js';
import type {HotelBrowserApi,HotelTab} from '../src/hotel/tabs.js';

type Header={signIn:boolean;signOut:boolean;password:boolean;challenge:boolean;refusal:boolean};
type Context={document:string;clicked:boolean;home:boolean;count:number};
const plain:Header={signIn:false,signOut:false,password:false,challenge:false,refusal:false};
// Before the click the header shows Sign In; on a fresh home after it, a site session.
const sessionAfter=(context:Context):Partial<Header>=>context.home?{signOut:true}:{signIn:true};
const stillSignIn=():Partial<Header>=>({signIn:true});

// Synthetic browser: one unrelated user tab, one live anchor tab with its stored
// record, and the owned tab this flow opens (its first navigation is the opening
// home load; a later one is the fresh home). Injections into a replaced document
// reject like Chrome does. No provider, credential or password is used.
async function fixture(options:{read?:(count:number,context:Context)=>IhgAccountInspection;header?:(context:Context)=>Partial<Header>;login?:'opened'|'reject'|'no-result'|IhgAccountPageResult;afterLogin?:(set:(document:string)=>void)=>void}={}){
 const identity='synthetic-ihg-uid',expected=await hotelAccountProof('a'.repeat(64),identity);
 const anchorRecord={version:2,kind:'session-anchor',profile:'synthetic',root:9,owned:[9],documentId:'anchor-document'};
 const local:Record<string,unknown>={[ihgHumanOwnershipKey]:{synthetic:anchorRecord}},session:Record<string,unknown>={},storageWrites:unknown[]=[];
 const area=(data:Record<string,unknown>)=>({get:async(key:string)=>structuredClone({[key]:data[key]}),set:async(value:Record<string,unknown>)=>{storageWrites.push(value);Object.assign(data,structuredClone(value));}});
 const tabs=new Map<number,HotelTab>([[1,{id:1,windowId:1,url:'https://unrelated.example/'}],[9,{id:9,windowId:1,url:ihgHomeURL}]]);
 const removed:number[]=[],logins:{documentId:string;world:string}[]=[],navigations:string[]=[];
 let next=20,reads=0,headers=0,document='document-a',clicked=false,home=false;
 const context=(count:number):Context=>({document,clicked,home,count});
 const read=options.read??(():IhgAccountInspection=>({state:'authenticated',identity}));
 const header=options.header??sessionAfter;
 const api:HotelBrowserApi={
  storage:{local:area(local),session:area(session)},
  permissions:{contains:async()=>true},windows:{getAll:async()=>[{id:1,type:'normal'}],update:async()=>({})},
  tabs:{onCreated:{addListener(){},removeListener(){}},create:async tabOptions=>{assert.equal(tabOptions.active,false);const tab={...tabOptions,id:next++};tabs.set(tab.id,tab);return {...tab};},
   update:async(id,update)=>{assert.notEqual(id,9,'never navigate the anchor');assert.equal(update.active,undefined,'never shown');if(update.url){assert.equal(update.url,ihgHomeURL,'only the fixed home');navigations.push(update.url);if(navigations.length>1){document=`document-home-${navigations.length}`;home=true;}}Object.assign(tabs.get(id)!,update);return {...tabs.get(id)!};},
   get:async id=>{const tab=tabs.get(id);if(!tab)throw Error(`No tab with id: ${id}.`);return {...tab};},query:async()=>{throw Error('must not enumerate user tabs');},
   remove:async id=>{assert.ok(id!==9&&id!==1,'never close the anchor or a user tab');removed.push(id);tabs.delete(id);}},
  scripting:{executeScript:async<T>(injection:Parameters<HotelBrowserApi['scripting']['executeScript']>[0])=>{
   assert.notEqual(injection.target.tabId,9,'never read the anchor');assert.notEqual(injection.target.tabId,1);
   if(injection.target.documentIds&&injection.target.documentIds[0]!==document)throw Error('No document with id');
   const executed=document;let result:unknown;
   if(injection.func===ihgAccountDocument)result='ready';
   else if(injection.func===ihgActivationHeader){assert.equal(injection.world,'ISOLATED');assert.equal(injection.args[0],ihgHomeURL);result={state:'read',...plain,...header(context(++headers))};}
   else{
    assert.equal(injection.func,ihgAccountPage);
    if(injection.args[1]==='inspect')result=read(++reads,context(reads));
    else{
     assert.equal(injection.args[1],'login');logins.push({documentId:executed,world:injection.world});
     const login=options.login??'opened';
     if(login==='reject')throw Error('outcome unknown');
     if(login==='no-result')return [{documentId:executed}];
     result=login==='opened'?{state:'login-opened'}:login;
     if(login==='opened'){clicked=true;options.afterLogin?.(value=>{document=value;});}
    }
   }
   return [{documentId:executed,result:result as T}];
  }},
  runtime:{id:'extension',getURL:path=>'chrome-extension://extension/'+path,onMessage:{addListener(){},removeListener(){}}},
 };
 const request:IhgActivationRequest={source:'ihg',profile:'synthetic',action:'activate-sign-in-v1',expected};
 const run=(timing:{verifyMs?:number;settleMs?:number;gapMs?:number;sdkMs?:number}={})=>performIhgSignInActivation(request,api,new AbortController().signal,{settleMs:600,gapMs:200,sdkMs:400,...timing});
 const anchorUntouched=()=>{assert.ok(tabs.has(9),'anchor tab stays');assert.deepEqual((local[ihgHumanOwnershipKey] as any).synthetic,anchorRecord,'anchor record unchanged');assert.equal(storageWrites.length,0,'no ownership write');};
 return {api,request,run,removed,logins,navigations,anchorUntouched,identity};
}
const result=(status:string,action='none',stage:string|null=null,header:unknown=null)=>({status,action,stage,header});

test('a site session is confirmed only by two fresh-home reads with the bound SDK identity, visible sign-out and no Sign In',async()=>{
 assert.equal(ihgActivationVersion,3);
 const f=await fixture(),answer=await f.run();
 assert.deepEqual(answer,{result:result('site-session-confirmed','clicked',null,{signIn:'none',signOut:'visible'}),cleanupComplete:true});
 assert.deepEqual(f.logins,[{documentId:'document-a',world:'ISOLATED'}],'one native Sign In injection on the proved document');
 assert.deepEqual(f.navigations,[ihgHomeURL,ihgHomeURL],'the opening load and one fresh home');assert.deepEqual(f.removed,[20]);f.anchorUntouched();
});

test('a Sign In still visible, or one of two confirmation reads without sign-out, stays unverified',async()=>{
 const still=await fixture({header:stillSignIn});
 assert.deepEqual((await still.run()).result,result('unverified','clicked',null,{signIn:'visible',signOut:'none'}));
 let homeReads=0;
 const once=await fixture({header:context=>context.home?(++homeReads===1?{signOut:true}:{signIn:true}):{signIn:true}});
 assert.deepEqual((await once.run()).result,result('unverified','clicked',null,{signIn:'visible',signOut:'none'}));
 // A pending SDK on the fresh home is unverified with its stage, never confirmed.
 const pending=await fixture({read:(_count,context)=>context.home?{state:'pending',stage:'ihg-sdk-missing-loading'}:{state:'authenticated',identity:'synthetic-ihg-uid'}});
 const answer=(await pending.run()).result;assert.equal(answer.status,'unverified');assert.equal(answer.action,'clicked');assert.equal(answer.stage,'ihg-sdk-missing-loading');
});

test('a different SDK identity after the click is identity-mismatch with the click kept',async()=>{
 const f=await fixture({read:(_count,context)=>({state:'authenticated',identity:context.home?'another-uid':'synthetic-ihg-uid'})});
 assert.deepEqual((await f.run()).result,result('identity-mismatch','clicked'));
});

test('form-shown needs a visible password on two reads of one document 1.5s apart; a transient field does not count',async()=>{
 const form=await fixture({header:context=>context.clicked?{signIn:true,password:true}:{signIn:true}});
 assert.deepEqual((await form.run()).result,result('form-shown','clicked'));assert.deepEqual(form.navigations,[ihgHomeURL],'the form document is not replaced');
 let shown=0;
 const transient=await fixture({header:context=>context.home?{signIn:true}:context.clicked&&++shown===1?{signIn:true,password:true}:{signIn:true}});
 assert.deepEqual((await transient.run()).result,result('unverified','clicked',null,{signIn:'visible',signOut:'none'}));
 // A password on a replacement document restarts the persistence window.
 const moved=await fixture({header:context=>context.clicked&&!context.home?{password:true}:{signIn:true},afterLogin:set=>set('document-login')});
 assert.deepEqual((await moved.run()).result,result('form-shown','clicked'));
});

test('a challenge is its own status, before or after the click, and never form-shown',async()=>{
 const after=await fixture({header:context=>context.clicked?{password:true,challenge:true}:{signIn:true}});
 assert.deepEqual((await after.run()).result,result('challenge','clicked'));
 const before=await fixture({header:()=>({signIn:true,challenge:true})});
 assert.deepEqual((await before.run()).result,result('challenge'));assert.deepEqual(before.logins,[]);
 const page=await fixture({login:{state:'access-denied',stage:'ihg-human-verification'}});
 assert.deepEqual((await page.run()).result,result('challenge','none','ihg-human-verification'));
});

test('a lost reply or a rejected click injection is possible, never none',async()=>{
 for(const login of ['reject','no-result'] as const){
  const f=await fixture({login}),answer=(await f.run()).result;
  assert.equal(answer.action,'possible',login);assert.ok(['site-changed','network-error'].includes(answer.status),answer.status);assert.equal(f.logins.length,1);assert.deepEqual(f.navigations,[ihgHomeURL]);assert.deepEqual(f.removed,[20]);
 }
});

test('nothing is clicked unless the proved document shows Sign In and no sign-out',async()=>{
 const out=await fixture({header:()=>({signIn:true,signOut:true})});
 assert.deepEqual((await out.run()).result,result('sign-out-visible-before','none',null,{signIn:'visible',signOut:'visible'}));assert.deepEqual(out.logins,[]);
 const absent=await fixture({header:()=>({})});
 assert.deepEqual((await absent.run()).result,result('sign-in-unavailable','none',null,{signIn:'none',signOut:'none'}));assert.deepEqual(absent.logins,[]);
 // The existing reader's own refusal to click is a proven `none`.
 for(const login of [{state:'site-changed',stage:'ihg-login-control-unavailable'},{state:'login-ready'}] as const){
  const f=await fixture({login});
  assert.deepEqual((await f.run()).result,result('sign-in-unavailable','none',null,{signIn:'visible',signOut:'none'}));assert.equal(f.logins.length,1);
 }
 const mismatch=await fixture({read:()=>({state:'authenticated',identity:'another-uid'})});
 assert.deepEqual((await mismatch.run()).result,result('identity-mismatch'));assert.deepEqual(mismatch.logins,[]);
});

test('only a confirmed signed-out answer is not-sdk-authenticated; a pending SDK times out with its stage',async()=>{
 const out=await fixture({read:()=>({state:'signed-out',stage:'ihg-sdk-unregistered'})});
 assert.deepEqual((await out.run()).result,result('not-sdk-authenticated','none','ihg-sdk-unregistered'));assert.deepEqual(out.logins,[]);
 const pending=await fixture({read:()=>({state:'pending',stage:'ihg-sdk-missing-loading'})});
 assert.deepEqual((await pending.run({verifyMs:700})).result,result('timeout','none','ihg-sdk-missing-loading'));assert.deepEqual(pending.logins,[]);
});

test('the activation request and result validators are exact and bind actions to statuses',()=>{
 const proof={salt:'a'.repeat(64),identityDigest:'b'.repeat(64)},request:IhgActivationRequest={source:'ihg',profile:'synthetic',action:'activate-sign-in-v1',expected:proof};
 assert.equal(validIhgActivationRequest(request),true);
 for(const value of [{...request,mode:'inspect'},{...request,selector:'a'},{...request,url:ihgHomeURL},{...request,action:'prepare-recovery-v1'},{...request,source:'hilton'}])assert.equal(validIhgActivationRequest(value),false,JSON.stringify(value));
 const header={signIn:'none',signOut:'visible'};
 for(const value of [result('site-session-confirmed','clicked',null,header),result('site-session-confirmed','possible',null,header),result('unverified','clicked'),result('form-shown','clicked'),result('challenge'),result('challenge','clicked'),
  result('not-sdk-authenticated','none','ihg-sdk-unregistered'),result('sign-out-visible-before','none',null,{signIn:'visible',signOut:'visible'}),result('site-changed','possible'),emptyIhgActivationResult('cleanup-failed','possible'),emptyIhgActivationResult('browser-required')])
  assert.equal(validIhgActivationResult(value,request),true,JSON.stringify(value));
 for(const value of [result('site-session-confirmed','none',null,header),result('site-session-confirmed','clicked'),result('site-session-confirmed','clicked',null,{signIn:'visible',signOut:'visible'}),result('form-shown','none'),result('unverified','none'),
  result('sign-in-unavailable','clicked'),result('not-sdk-authenticated','possible'),result('browser-required','possible'),result('timeout','none',null,header),result('form-shown','clicked','ihg-password-visible'),result('unverified','clicked','PRIVATE'),
  {...result('unverified','clicked'),extra:1},result('unverified','clicked',null,{signIn:'visible'}),result('unverified','clicked',null,{signIn:'visible',signOut:'none',text:'x'})])
  assert.equal(validIhgActivationResult(value,request),false,JSON.stringify(value));
});

test('activation header results contain only the fixed boolean evidence',()=>{
 assert.equal(validIhgActivationPageResult({state:'read',...plain}),true);
 for(const value of [{state:'read',...plain,text:'Hi'},{state:'read',...plain,signIn:'yes'},{state:'site-changed',stage:'x'},{state:'read'}])assert.equal(validIhgActivationPageResult(value),false,JSON.stringify(value));
});
