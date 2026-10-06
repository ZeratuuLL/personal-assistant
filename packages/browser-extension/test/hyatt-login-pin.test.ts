import test from 'node:test';
import assert from 'node:assert/strict';
import {HotelTabs,HotelFlowError,type HotelBrowserApi,type HotelTab} from '../src/hotel/tabs.js';
import {hyattNativeResultDocument} from '../src/hotel/hyatt-native-result-document.js';
import {hyattTraditionalLoginUrl,hyattLoginPinReasons,type HyattLoginPinReason} from '../src/hotel/hyatt-recovery-protocol.js';
import {hyattLoginPinStages,hyattFormProbeStage} from '../src/hotel/hyatt-bootstrap-protocol.js';

// Synthetic owned Hyatt tab: tab state and the document read are scripted.
type Script={tab?:Partial<HotelTab>;after?:Partial<HotelTab>;rows?:unknown[];reject?:unknown};
async function pinWith(script:Script,expected?:{documentId:string;href:typeof hyattTraditionalLoginUrl},callback?:(reason:HyattLoginPinReason)=>void){
 const owned=new Map<number,HotelTab>();let gets=0,scripts=0;
 const api={
  permissions:{contains:async()=>true},windows:{getAll:async()=>[{id:3,type:'normal'}],update:async()=>{throw Error('must not focus');}},
  tabs:{onCreated:{addListener(){},removeListener(){}},create:async()=>{const tab={id:37,url:'about:blank',status:'complete',windowId:3};owned.set(37,tab);return {...tab};},
   update:async(id:number,options:any)=>{Object.assign(owned.get(id)!,options,{status:'complete'});return {...owned.get(id)!};},
   get:async(id:number)=>{const tab=owned.get(id);if(!tab)throw Error(`No tab with id: ${id}.`);gets++;
    // After the account navigation, the first read sees `tab`, a later read sees `after`.
    if(gets>=2&&script.after)return {...tab,...script.after};return {...tab,...(script.tab??{})};},
   query:async()=>[...owned.values()],remove:async(id:number)=>{owned.delete(id);}},
  scripting:{executeScript:async(options:any)=>{scripts++;assert.equal(options.func,hyattNativeResultDocument);assert.deepEqual(options.args,[hyattTraditionalLoginUrl]);if(script.reject)throw script.reject;return script.rows??[{documentId:'login',result:'ready'}];}},
  runtime:{id:'extension',getURL:()=>{throw Error('no extension page');},onMessage:{addListener(){},removeListener(){}}},
 } as unknown as HotelBrowserApi;
 const tabs=new HotelTabs(api,new AbortController().signal,'hyatt');await tabs.initialize();const id=await tabs.openHyattAccount();gets=0;
 const reasons:HyattLoginPinReason[]=[];
 try{
  const outcome=await tabs.hyattRecoveryPin(id,expected,callback??(reason=>{reasons.push(reason);})).then(value=>({value}),error=>({value:undefined,error}));
  return {...outcome,reasons,scripts};
 }finally{await tabs.close(2000);}
}
const canonical={url:hyattTraditionalLoginUrl,status:'complete' as const};

test('the canonical ready login document pins exactly as before and reports nothing',async()=>{
 const result=await pinWith({tab:canonical});assert.deepEqual(result.value,{documentId:'login',href:hyattTraditionalLoginUrl});assert.deepEqual(result.reasons,[]);
});

test('each non-pinning branch reports one fixed reason and keeps its null result',async()=>{
 const cases:[string,Script,HyattLoginPinReason,boolean][]=[
  ['pending navigation',{tab:{...canonical,pendingUrl:hyattTraditionalLoginUrl}},'navigation-pending',false],
  ['blank',{tab:{url:'about:blank',status:'complete'}},'blank',false],
  ['no URL while loading',{tab:{url:undefined,status:'loading'}},'url-missing',false],
  ['no URL when complete',{tab:{url:undefined,status:'complete'}},'url-missing',false],
  ['other origin',{tab:{url:'https://example.invalid/en-US/member/sign-in/traditional?returnUrl=https%3A%2F%2Fwww.hyatt.com',status:'complete'}},'origin-mismatch',false],
  ['other path',{tab:{url:'https://www.hyatt.com/en-US/member/sign-in?PRIVATE=1',status:'complete'}},'path-mismatch',false],
  ['other query',{tab:{url:'https://www.hyatt.com/en-US/member/sign-in/traditional?returnUrl=PRIVATE',status:'complete'}},'query-mismatch',false],
  ['fragment',{tab:{url:hyattTraditionalLoginUrl+'#PRIVATE',status:'complete'}},'fragment-present',false],
  ['non-canonical spelling',{tab:{url:'https://WWW.hyatt.com/en-US/member/sign-in/traditional?returnUrl=https%3A%2F%2Fwww.hyatt.com',status:'complete'}},'route-noncanonical',false],
  ['unparseable URL',{tab:{url:'not a url PRIVATE',status:'complete'}},'url-invalid',false],
  ['document still loading',{tab:canonical,rows:[{documentId:'login',result:'loading'}]},'document-loading',true],
  ['URL changed after the read',{tab:canonical,after:{url:'https://www.hyatt.com/en-US/home'}},'context-changed',true],
 ];
 for(const [name,script,reason,read] of cases){
  const result=await pinWith(script);assert.equal(result.value,null,name);assert.deepEqual(result.reasons,[reason],name);
  // A rejected route never runs the document reader.
  assert.equal(result.scripts>0,read,name);
 }
 const changed=await pinWith({tab:canonical,rows:[{documentId:'other',result:'ready'}]},{documentId:'login',href:hyattTraditionalLoginUrl});
 assert.equal(changed.value,null);assert.deepEqual(changed.reasons,['document-changed']);
});

test('throwing branches report their reason and rethrow the original error; timeouts report none',async()=>{
 for(const rows of [[],[{documentId:'login',result:'untrusted'}],[{result:'ready'}]]){
  const result=await pinWith({tab:canonical,rows});assert.ok((result as {error?:unknown}).error instanceof HotelFlowError);assert.equal(((result as {error:HotelFlowError}).error).reason,'site-changed');assert.deepEqual(result.reasons,['document-unavailable']);
 }
 const original=Error('PRIVATE script failure'),failed=await pinWith({tab:canonical,reject:original});
 assert.equal((failed as {error?:unknown}).error,original,'the original error is rethrown unchanged');assert.deepEqual(failed.reasons,['script-failed']);
 const timeout=await pinWith({tab:canonical,reject:new HotelFlowError('timeout')});
 assert.equal(((timeout as {error:HotelFlowError}).error).reason,'timeout');assert.deepEqual(timeout.reasons,[]);
});

test('a throwing diagnostic callback never changes the pin outcome or masks an error',async()=>{
 const throwing=()=>{throw Error('callback failure');};
 const blank=await pinWith({tab:{url:'about:blank',status:'complete'}},undefined,throwing);
 assert.equal((blank as {value?:unknown}).value,null);assert.equal('error' in blank,false);
 const original=Error('PRIVATE script failure'),failed=await pinWith({tab:canonical,reject:original},undefined,throwing);
 assert.equal((failed as {error?:unknown}).error,original);
 const unavailable=await pinWith({tab:canonical,rows:[]},undefined,throwing);
 assert.equal(((unavailable as {error:HotelFlowError}).error).reason,'site-changed');
 // The canonical pin is unchanged after these cases.
 assert.deepEqual((await pinWith({tab:canonical})).value,{documentId:'login',href:hyattTraditionalLoginUrl});
});

test('every pin reason has a fixed probe stage and the lists stay in step',()=>{
 assert.deepEqual(hyattLoginPinStages.map(stage=>stage.slice('login-pin-'.length)),[...hyattLoginPinReasons]);
 for(const stage of hyattLoginPinStages)assert.equal(hyattFormProbeStage(stage),stage);
});
