import test from 'node:test';
import assert from 'node:assert/strict';
import {ihgHumanOwnershipKey} from '../src/hotel/ihg-human-ownership.js';
import {ihgAccountPage,ihgAccountDocument,ihgHomeURL,type IhgAccountInspection} from '../src/hotel/ihg-account-page.js';
import {ihgSignOutPage,type IhgSignOutPageMode,type IhgSignOutPageResult} from '../src/hotel/ihg-prepare-page.js';
import {performIhgPrepareRecovery} from '../src/hotel/ihg-prepare-flow.js';
import {validIhgPrepareRequest,validIhgPrepareResult,ihgPrepareVersion,type IhgPrepareRequest} from '../src/hotel/ihg-prepare-protocol.js';
import {hotelAccountProof} from '../src/hotel/proof.js';
import type {HotelBrowserApi,HotelTab} from '../src/hotel/tabs.js';

// v3: an inspect-mode `inspected` reply carries a topology; every other reply has none.
const topology:NonNullable<IhgSignOutPageResult['topology']>={eligibleHidden:'one',truncated:false,targets:[{reason:'hidden-attr',ancestor:{depth:'2',cause:'display-none',role:'menu',header:true,nav:false},relations:{ariaControls:'one',ariaOwns:'none',menuLabelledby:'one',details:'none',sibling:'none'},candidate:{kind:'button',expanded:'false',haspopup:'absent',safeExpander:true}}]};
const page=(state:IhgSignOutPageResult['state'],control:IhgSignOutPageResult['control'],menu:IhgSignOutPageResult['menu']='none',mode?:IhgSignOutPageMode):IhgSignOutPageResult=>({state,control,menu,hiddenReason:control==='hidden-only'?'hidden-attr':null,topology:state==='inspected'&&mode==='inspect'?structuredClone(topology):null});
const visibleOne=(mode:IhgSignOutPageMode)=>mode==='click'?page('clicked','one'):page('inspected','one','none',mode);
const inMenu=(mode:IhgSignOutPageMode)=>mode==='inspect'?page('inspected','hidden-only','one',mode):mode==='expand'?page('expanded','one','one'):page('clicked','one');

// Synthetic browser: one unrelated user tab, one live anchor tab with its stored
// record, and the owned tab this flow opens. No provider or credential is used.
// `respond` is the synthetic page's answer per injection mode; a reply comes from
// the document the injection was executed in.
async function fixture(options:{read?:(count:number,state:{clicked:boolean;expanded:boolean})=>IhgAccountInspection;respond?:(mode:IhgSignOutPageMode)=>IhgSignOutPageResult;afterRead?:(count:number,set:(document:string)=>void)=>void;afterPage?:(mode:IhgSignOutPageMode,set:(document:string)=>void)=>void;click?:'reject'|'hang'|'no-result';removeFails?:boolean;signal?:AbortController}={}){
 const identity='synthetic-ihg-uid',expected=await hotelAccountProof('a'.repeat(64),identity);
 const anchorRecord={version:2,kind:'session-anchor',profile:'synthetic',root:9,owned:[9],documentId:'anchor-document'};
 const local:Record<string,unknown>={[ihgHumanOwnershipKey]:{synthetic:anchorRecord}},session:Record<string,unknown>={},storageWrites:unknown[]=[];
 const area=(data:Record<string,unknown>)=>({get:async(key:string)=>structuredClone({[key]:data[key]}),set:async(value:Record<string,unknown>)=>{storageWrites.push(value);Object.assign(data,structuredClone(value));}});
 const tabs=new Map<number,HotelTab>([[1,{id:1,windowId:1,url:'https://unrelated.example/'}],[9,{id:9,windowId:1,url:ihgHomeURL}]]);
 const removed:number[]=[],pageCalls:{mode:string;documentId:string}[]=[],state={clicked:false,expanded:false};let next=20,reads=0,document='document-a';
 const read=options.read??((_count:number,current:{clicked:boolean}):IhgAccountInspection=>current.clicked?{state:'signed-out',stage:'ihg-sdk-unauthorized'}:{state:'authenticated',identity});
 const respond=options.respond??((mode:IhgSignOutPageMode):IhgSignOutPageResult=>page('inspected','hidden-only','none',mode));
 const api:HotelBrowserApi={
  storage:{local:area(local),session:area(session)},
  permissions:{contains:async()=>true},windows:{getAll:async()=>[{id:1,type:'normal'}],update:async()=>({})},
  tabs:{onCreated:{addListener(){},removeListener(){}},create:async tabOptions=>{assert.equal(tabOptions.active,false);const tab={...tabOptions,id:next++};tabs.set(tab.id,tab);return {...tab};},
   update:async(id,update)=>{assert.notEqual(id,9,'never navigate the anchor');Object.assign(tabs.get(id)!,update);return {...tabs.get(id)!};},
   get:async id=>{const tab=tabs.get(id);if(!tab)throw Error(`No tab with id: ${id}.`);return {...tab};},query:async()=>{throw Error('must not enumerate user tabs');},
   remove:async id=>{assert.ok(id!==9&&id!==1,'never close the anchor or a user tab');if(options.removeFails)throw Error('synthetic removal failure');removed.push(id);tabs.delete(id);}},
  scripting:{executeScript:async<T>(injection:Parameters<HotelBrowserApi['scripting']['executeScript']>[0])=>{
   assert.notEqual(injection.target.tabId,9,'never read the anchor');assert.notEqual(injection.target.tabId,1);
   const executedDocument=document;let result:unknown;
   if(injection.func===ihgAccountDocument)result='ready';
   else if(injection.func===ihgAccountPage){assert.deepEqual(injection.target.documentIds,[document]);const count=++reads;result=read(count,{...state});options.afterRead?.(count,value=>{document=value;});}
   else{
    assert.equal(injection.func,ihgSignOutPage);assert.equal(injection.world,'ISOLATED');assert.deepEqual(injection.target.documentIds,[document]);assert.equal(injection.args[0],tabs.get(injection.target.tabId)!.url);
    const mode=injection.args[1] as IhgSignOutPageMode;pageCalls.push({mode,documentId:document});
    // The page's fixed rejection after a native click may surface as a rejected
    // injection or as a row without a result: either way the effect may have happened.
    if(mode==='click'&&options.click==='reject')throw Error('ihg-sign-out-outcome-unknown');
    if(mode==='click'&&options.click==='no-result')return [{documentId:executedDocument}];
    if(mode==='click'&&options.click==='hang'){setTimeout(()=>options.signal?.abort(),20);return new Promise<never>(()=>{});}
    result=respond(mode);
    if((result as IhgSignOutPageResult).state==='expanded')state.expanded=true;
    if((result as IhgSignOutPageResult).state==='clicked'){state.clicked=true;document='document-signed-out';}
    options.afterPage?.(mode,value=>{document=value;});
   }
   return [{documentId:executedDocument,result:result as T}];
  }},
  runtime:{id:'extension',getURL:path=>'chrome-extension://extension/'+path,onMessage:{addListener(){},removeListener(){}}},
 };
 const request=(mode:'inspect'|'sign-out'):IhgPrepareRequest=>({source:'ihg',profile:'synthetic',action:'prepare-recovery-v1',expected,mode});
 const anchorUntouched=()=>{assert.ok(tabs.has(9),'anchor tab stays');assert.deepEqual((local[ihgHumanOwnershipKey] as any).synthetic,anchorRecord,'anchor record unchanged');assert.equal(storageWrites.length,0,'no ownership write');};
 const run=(mode:'inspect'|'sign-out',timing?:{confirmMs?:number})=>performIhgPrepareRecovery(request(mode),api,(options.signal??new AbortController()).signal,timing);
 return {api,request,run,removed,pageCalls,modes:()=>pageCalls.map(call=>call.mode),anchorUntouched,reads:()=>reads,tabs};
}
const empty=(status:string,action='none',stage:string|null=null)=>({status,control:null,menu:null,hiddenReason:null,action,stage,topology:null});

test('inspect verifies the bound account and classifies control, menu and hidden reason with zero clicks',async()=>{
 assert.equal(ihgPrepareVersion,11);
 const f=await fixture({respond:inMenu}),answer=await f.run('inspect');
 assert.deepEqual(answer,{result:{status:'inspected',control:'hidden-only',menu:'one',hiddenReason:'hidden-attr',action:'none',stage:null,topology},cleanupComplete:true});
 assert.deepEqual(f.pageCalls,[{mode:'inspect',documentId:'document-a'}]);assert.deepEqual(f.removed,[20],'only the fresh owned tab is closed');f.anchorUntouched();
});

// v4: the developer structure flag is inspect-only and passed to the page as a fixed boolean.
const structureShape:NonNullable<IhgSignOutPageResult['structure']>={version:6,unsafeSources:'none',signinLabels:[],signinTruncated:false,target:'none',header:'none',chain:[],chainTruncated:false,controls:[],controlsTruncated:false,exactControls:[],exactTruncated:false,css:{readable:0,unreadable:0,selectors:[],truncated:false},truncated:false};
test('a structure request adds the page structure to the inspected result and nothing else',async()=>{
 let args:unknown[]=[];
 const f=await fixture({respond:mode=>({...inMenu(mode),structure:structuredClone(structureShape)})});
 const execute=f.api.scripting.executeScript;f.api.scripting.executeScript=(async(injection:any)=>{if(injection.func===ihgSignOutPage)args=injection.args;return execute(injection);}) as typeof execute;
 const request={...f.request('inspect'),structure:true as const},answer=await performIhgPrepareRecovery(request,f.api,new AbortController().signal);
 assert.deepEqual(answer.result,{status:'inspected',control:'hidden-only',menu:'one',hiddenReason:'hidden-attr',action:'none',stage:null,topology,structure:structureShape});
 assert.equal(args[2],true);assert.equal(validIhgPrepareResult(answer.result,request),true);
 // A page reply without the structure key is refused for a structure request.
 const missing=await fixture({respond:inMenu}),refused=await performIhgPrepareRecovery({...missing.request('inspect'),structure:true},missing.api,new AbortController().signal);
 assert.equal(refused.result.status,'site-changed');assert.equal(refused.result.stage,'document-discovery');
 // The flag is inspect-only and exactly `true`; results carry structure only when requested.
 for(const value of [{...f.request('sign-out'),structure:true},{...f.request('inspect'),structure:false},{...f.request('inspect'),structure:'PRIVATE'}])assert.equal(validIhgPrepareRequest(value),false,JSON.stringify(value));
 assert.equal(validIhgPrepareResult({...answer.result},f.request('inspect')),false,'no structure without the flag');
 const {structure:_,...withoutStructure}=answer.result;assert.equal(validIhgPrepareResult(withoutStructure,request),false,'required on inspected');
 assert.equal(validIhgPrepareResult(empty('timeout'),request),true,'a worker-built failure may omit it');assert.equal(validIhgPrepareResult({...empty('timeout'),structure:null},request),true);
});

// v5: the structure diagnostic needs no site session; it records the reader's stage.
test('a structure inspection reads the header without a site session and records the account stage, with zero clicks',async()=>{
 const withStructure=(mode:IhgSignOutPageMode)=>({...inMenu(mode),structure:structuredClone(structureShape)});
 for(const [read,stage] of [
  [{state:'pending',stage:'ihg-signin-signout-conflict'},'ihg-signin-signout-conflict'],
  [{state:'signed-out',stage:'ihg-sdk-site-inactive',identity:'synthetic-ihg-uid'},'ihg-sdk-site-inactive'],
  [{state:'pending',stage:'ihg-site-session-unverified'},'ihg-site-session-unverified'],
  [{state:'authenticated',identity:'synthetic-ihg-uid'},null],
  // v8: an unknown SDK identity is recorded as the stage, never a proof.
  [{state:'site-changed',stage:'member-identity-invalid'},'member-identity-invalid'],
 ] as const){
  const f=await fixture({respond:withStructure,read:()=>structuredClone(read) as IhgAccountInspection}),request={...f.request('inspect'),structure:true as const};
  const answer=await performIhgPrepareRecovery(request,f.api,new AbortController().signal);
  assert.deepEqual(answer.result,{status:'inspected',control:'hidden-only',menu:'one',hiddenReason:'hidden-attr',action:'none',stage,topology,structure:structureShape},JSON.stringify(read));
  assert.deepEqual(f.modes(),['inspect']);assert.equal(validIhgPrepareResult(answer.result,request),true);f.anchorUntouched();
 }
 // The recorded stage is never allowed outside a structure request.
 assert.equal(validIhgPrepareResult({status:'inspected',control:'hidden-only',menu:'one',hiddenReason:'hidden-attr',action:'none',stage:'ihg-signin-signout-conflict',topology},{source:'ihg',profile:'synthetic',action:'prepare-recovery-v1',expected:{salt:'a'.repeat(64),identityDigest:'b'.repeat(64)},mode:'inspect'}),false);
});
test('a structure inspection stops on a different available SDK identity, a refusal or a changed document',async()=>{
 const withStructure=(mode:IhgSignOutPageMode)=>({...inMenu(mode),structure:structuredClone(structureShape)});
 for(const read of [{state:'authenticated',identity:'other-PRIVATE_UID'},{state:'signed-out',stage:'ihg-sdk-site-inactive',identity:'other-PRIVATE_UID'}] as const){
  const f=await fixture({respond:withStructure,read:()=>structuredClone(read) as IhgAccountInspection});
  const answer=await performIhgPrepareRecovery({...f.request('inspect'),structure:true},f.api,new AbortController().signal);
  assert.deepEqual(answer.result,empty('identity-mismatch'));assert.deepEqual(f.pageCalls,[]);assert.doesNotMatch(JSON.stringify(answer),/PRIVATE/);
 }
 const challenge=await fixture({respond:withStructure,read:()=>({state:'access-denied',stage:'ihg-human-verification'})});
 const stopped=await performIhgPrepareRecovery({...challenge.request('inspect'),structure:true},challenge.api,new AbortController().signal);
 assert.equal(stopped.result.status,'challenge');assert.deepEqual(challenge.pageCalls,[]);
 for(const read of [{state:'pending',stage:'ihg-signin-signout-conflict'},{state:'site-changed',stage:'member-identity-invalid'}] as const){
  const moved=await fixture({respond:withStructure,read:()=>structuredClone(read) as IhgAccountInspection,afterPage:(_mode,set)=>set('document-b')});
  const changed=await performIhgPrepareRecovery({...moved.request('inspect'),structure:true},moved.api,new AbortController().signal);
  assert.equal(changed.result.status,'site-changed');assert.equal(changed.result.stage,'document-changing');
 }
 // Only exactly `member-identity-invalid` passes; every other site-changed or network answer stops before any page call.
 for(const [read,status,stage] of [[{state:'site-changed',stage:'origin-mismatch'},'site-changed','origin-mismatch'],[{state:'site-changed',stage:'ihg-sdk-error'},'site-changed','ihg-sdk-error'],[{state:'network-error',stage:'ihg-identity-timeout'},'network-error','ihg-identity-timeout']] as const){
  const f=await fixture({respond:withStructure,read:()=>structuredClone(read) as IhgAccountInspection});
  const answer=await performIhgPrepareRecovery({...f.request('inspect'),structure:true},f.api,new AbortController().signal);
  assert.deepEqual(answer.result,empty(status,'none',stage),JSON.stringify(read));assert.deepEqual(f.pageCalls,[]);
 }
});
test('plain inspect and sign-out still require a proved site session',async()=>{
 const f=await fixture({respond:inMenu,read:()=>({state:'pending',stage:'ihg-signin-signout-conflict'})});
 const inspect=await performIhgPrepareRecovery(f.request('inspect'),f.api,new AbortController().signal,{verifyMs:600});
 assert.deepEqual(inspect.result,empty('timeout','none','ihg-signin-signout-conflict'));assert.deepEqual(f.pageCalls,[]);
 const g=await fixture({respond:inMenu,read:()=>({state:'signed-out',stage:'ihg-sdk-site-inactive',identity:'synthetic-ihg-uid'})});
 assert.deepEqual((await g.run('sign-out')).result,empty('signed-out-before'));assert.deepEqual(g.pageCalls,[]);
 // v8: an unknown SDK identity still stops plain inspect and sign-out before any page call.
 for(const mode of ['inspect','sign-out'] as const){
  const h=await fixture({respond:inMenu,read:()=>({state:'site-changed',stage:'member-identity-invalid'})});
  assert.deepEqual((await h.run(mode)).result,empty('site-changed','none','member-identity-invalid'),mode);assert.deepEqual(h.pageCalls,[]);
 }
});

test('a visible control is re-verified on the same document and clicked once; signed-out needs the confirmed negative',async()=>{
 const f=await fixture({respond:visibleOne}),answer=await f.run('sign-out');
 assert.deepEqual(answer,{result:empty('signed-out','clicked'),cleanupComplete:true});
 assert.deepEqual(f.pageCalls,[{mode:'expand',documentId:'document-a'},{mode:'click',documentId:'document-a'}],'one zero-click read, one click, never repeated');
 assert.ok(f.reads()>=2,'the account is proved again after the expand read');assert.deepEqual(f.removed,[20]);f.anchorUntouched();
});

test('a hidden control opens one linked menu, the same account is proved again, then one click',async()=>{
 const f=await fixture({respond:inMenu}),answer=await f.run('sign-out');
 assert.deepEqual(answer.result,empty('signed-out','clicked'));assert.deepEqual(f.modes(),['expand','click']);f.anchorUntouched();
});

test('unavailable controls and menus are reported without a sign-out click',async()=>{
 for(const [control,menu] of [['none','none'],['hidden-only','none'],['hidden-only','many'],['hidden-only','unsafe'],['many','none'],['unsafe','none']] as const){
  const f=await fixture({respond:()=>page('inspected',control,menu)}),answer=await f.run('sign-out');
  assert.deepEqual(answer.result,{status:'control-unavailable',control,menu,hiddenReason:control==='hidden-only'?'hidden-attr':null,action:'none',stage:null,topology:null},control+menu);assert.deepEqual(f.modes(),['expand']);f.anchorUntouched();
 }
 // Expanded, but never exactly one visible control: no click.
 const still=await fixture({respond:mode=>mode==='expand'?page('expanded','hidden-only','one'):page('clicked','one')}),stillAnswer=await still.run('sign-out');
 assert.deepEqual(stillAnswer.result,{status:'expanded-control-unavailable',control:'hidden-only',menu:'one',hiddenReason:'hidden-attr',action:'none',stage:null,topology:null});assert.deepEqual(still.modes(),['expand']);
 // The menu closed before the click injection: the click mode never reopens it.
 const closed=await fixture({respond:mode=>mode==='expand'?page('expanded','one','one'):page('inspected','hidden-only','one')}),closedAnswer=await closed.run('sign-out');
 assert.deepEqual(closedAnswer.result,{status:'expanded-control-unavailable',control:'hidden-only',menu:'one',hiddenReason:'hidden-attr',action:'none',stage:null,topology:null});assert.deepEqual(closed.modes(),['expand','click']);
});

test('an account change or document replacement after expansion stops before the click',async()=>{
 const other=await fixture({respond:inMenu,read:(_count,state)=>({state:'authenticated',identity:state.expanded?'other-ihg-uid':'synthetic-ihg-uid'})}),mismatch=await other.run('sign-out');
 assert.deepEqual(mismatch.result,empty('identity-mismatch'));assert.deepEqual(other.modes(),['expand']);other.anchorUntouched();
 const out=await fixture({respond:inMenu,read:(_count,state)=>state.expanded?{state:'signed-out',stage:'ihg-sdk-unauthorized'}:{state:'authenticated',identity:'synthetic-ihg-uid'}}),outAnswer=await out.run('sign-out');
 assert.deepEqual(outAnswer.result,empty('signed-out-before'));assert.deepEqual(out.modes(),['expand']);
 const replaced=await fixture({respond:inMenu,afterPage:(mode,set)=>{if(mode==='expand')set('document-b');}}),replacedAnswer=await replaced.run('sign-out');
 assert.deepEqual(replacedAnswer.result,empty('site-changed','none','document-changing'));assert.deepEqual(replaced.modes(),['expand'],'the replacement is never adopted');
});

test('a different account or an already signed-out session never reaches the page',async()=>{
 const other=await fixture({read:()=>({state:'authenticated',identity:'other-ihg-uid'})}),mismatch=await other.run('sign-out');
 assert.deepEqual(mismatch,{result:empty('identity-mismatch'),cleanupComplete:true});assert.deepEqual(other.pageCalls,[]);other.anchorUntouched();
 const out=await fixture({read:()=>({state:'signed-out',stage:'ihg-sdk-unauthorized'})}),before=await out.run('sign-out');
 assert.deepEqual(before.result,empty('signed-out-before'));assert.deepEqual(out.pageCalls,[]);out.anchorUntouched();
 const challenge=await fixture({read:()=>({state:'access-denied',stage:'ihg-human-verification'})}),stopped=await challenge.run('sign-out');
 assert.equal(stopped.result.status,'challenge');assert.equal(stopped.result.action,'none');assert.deepEqual(challenge.pageCalls,[]);
});

test('a document replaced during the first verification is verified again before any injection',async()=>{
 const f=await fixture({respond:visibleOne,afterRead:(count,set)=>{if(count===1)set('document-b');}});
 const answer=await f.run('sign-out');
 assert.equal(answer.result.status,'signed-out');assert.deepEqual(f.pageCalls,[{mode:'expand',documentId:'document-b'},{mode:'click',documentId:'document-b'}],'acted only on the re-verified document');
});

test('a click that the reader never confirms is sign-out-unconfirmed with no second click',async()=>{
 const f=await fixture({respond:visibleOne,read:()=>({state:'authenticated',identity:'synthetic-ihg-uid'})});
 const answer=await f.run('sign-out',{confirmMs:1200});
 assert.deepEqual(answer.result,empty('sign-out-unconfirmed','clicked'));assert.equal(answer.cleanupComplete,true);assert.deepEqual(f.modes(),['expand','click']);f.anchorUntouched();
});

test('the action stays possible or clicked through lost replies, cancellation and cleanup failure',async()=>{
 const lost=await fixture({respond:visibleOne,click:'reject'}),lostAnswer=await lost.run('sign-out');
 assert.deepEqual(lostAnswer,{result:empty('site-changed','possible'),cleanupComplete:true});assert.deepEqual(lost.modes(),['expand','click']);
 const blank=await fixture({respond:visibleOne,click:'no-result'}),blankAnswer=await blank.run('sign-out');
 assert.deepEqual(blankAnswer,{result:empty('site-changed','possible','document-discovery'),cleanupComplete:true});
 const controller=new AbortController(),hung=await fixture({respond:visibleOne,click:'hang',signal:controller}),hungAnswer=await hung.run('sign-out');
 assert.deepEqual(hungAnswer,{result:empty('cancelled','possible'),cleanupComplete:true});
 const stuck=await fixture({respond:visibleOne,removeFails:true}),stuckAnswer=await stuck.run('sign-out');
 assert.deepEqual(stuckAnswer,{result:empty('cleanup-failed','clicked'),cleanupComplete:false});
 const inspectStuck=await fixture({removeFails:true}),inspectAnswer=await inspectStuck.run('inspect');
 assert.deepEqual(inspectAnswer,{result:empty('cleanup-failed'),cleanupComplete:false});
});

test('invalid requests and results are refused before any tab work',async()=>{
 const f=await fixture(),bad={...f.request('inspect'),mode:'click'} as unknown as IhgPrepareRequest;
 assert.deepEqual(await performIhgPrepareRecovery(bad,f.api,new AbortController().signal),{result:empty('site-changed'),cleanupComplete:true});assert.equal(f.tabs.size,2);
 for(const value of [{...f.request('inspect'),selector:'a'},{...f.request('inspect'),url:'https://www.ihg.com/'},{...f.request('inspect'),source:'hilton'}])assert.equal(validIhgPrepareRequest(value),false);
 const inspect=f.request('inspect'),signOut=f.request('sign-out'),shown=(control:string,menu='none',hiddenReason:string|null=null)=>({control,menu,hiddenReason,topology:null});
 // v3: `topology` exactly on `inspected`.
 assert.equal(validIhgPrepareResult({status:'inspected',...shown('hidden-only','one','hidden-attr'),topology,action:'none',stage:null},inspect),true);
 for(const bad of [{status:'inspected',...shown('hidden-only','one','hidden-attr'),action:'none',stage:null},{status:'inspected',...shown('hidden-only','one','hidden-attr'),topology:{...topology,eligibleHidden:'none'},action:'none',stage:null}])
  assert.equal(validIhgPrepareResult(bad,inspect),false,JSON.stringify(bad));
 assert.equal(validIhgPrepareResult({status:'expanded-control-unavailable',...shown('many','one'),topology,action:'none',stage:null},signOut),false,'never outside inspected');
 for(const [result,request] of [
  [empty('signed-out','clicked'),inspect],[{status:'inspected',...shown('one'),action:'none',stage:null},signOut],[{status:'inspected',...shown('one'),action:'possible',stage:null},inspect],
  [{status:'inspected',control:null,menu:null,hiddenReason:null,action:'none',stage:null},inspect],[{status:'inspected',...shown('hidden-only'),action:'none',stage:null},inspect],[{status:'inspected',...shown('one','none','style'),action:'none',stage:null},inspect],
  [{status:'control-unavailable',...shown('one'),action:'none',stage:null},signOut],[{status:'expanded-control-unavailable',...shown('one','one'),action:'none',stage:null},signOut],[{status:'control-unavailable',...shown('many'),action:'possible',stage:null},signOut],
  [empty('signed-out'),signOut],[empty('signed-out','possible'),signOut],[empty('sign-out-unconfirmed'),signOut],[empty('identity-mismatch','possible'),signOut],[empty('signed-out-before','clicked'),signOut],
  [{...empty('signed-out','clicked'),control:'one'},signOut],[{status:'inspected',...shown('PRIVATE'),action:'none',stage:null},inspect],[{status:'inspected',...shown('none'),action:'none',stage:null,extra:1},inspect],[empty('timeout','maybe'),signOut]] as const)
  assert.equal(validIhgPrepareResult(result,request),false,JSON.stringify(result));
 for(const [result,request] of [[empty('cleanup-failed','clicked'),signOut],[empty('timeout','possible'),signOut],[empty('sign-out-unconfirmed','possible'),signOut],[{status:'expanded-control-unavailable',...shown('many','one'),action:'none',stage:null},signOut]] as const)
  assert.equal(validIhgPrepareResult(result,request),true,JSON.stringify(result));
});
