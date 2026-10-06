import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {buildSync} from 'esbuild';
import {JSDOM} from 'jsdom';
import {fileURLToPath} from 'node:url';
import {buildMarriottPointsObservationUrl,matchesMarriottPointsObservationUrl,marriottPointsObservationApi,performMarriottPointsObservation,classifyMarriottTransitionUrl,marriottSemanticPointsUrl,marriottPointsQueryEvidence} from './marriott-points-observation-flow.js';
import {validMarriottPointsObservationRequest,validMarriottPointsObservationResult,validMarriottPointsReadiness,validMarriottPointsQueryEvidence,validMarriottPointsRenderedEvidence,marriottTransitionManagedKeys,type MarriottPointsObservationRequest} from './marriott-points-observation-protocol.js';
import {buildMarriottDirectResultsUrl} from '../../packages/browser-extension/src/hotel/marriott-public-query.js';
import {HotelTabs,HotelFlowError,hotelEntryDocument,type HotelBrowserApi,type HotelTab} from '../../packages/browser-extension/src/hotel/tabs.js';
import {hotelDiscoveryPage} from '../../packages/browser-extension/src/hotel/discovery-page.js';
import {marriottPublicPricePage} from '../../packages/browser-extension/src/hotel/marriott-public-price-page.js';

const request:MarriottPointsObservationRequest={source:'marriott',profile:'probe_test',query:{destination:'Miami, FL, USA',checkIn:'2026-11-23',checkOut:'2026-11-26',adults:2,payment:'points'},nonce:'a'.repeat(32)};
import {marriottNativePointsPage} from './marriott-points-native-page.js';
import {marriottPointsRenderedPage,validMarriottPointsRenderedPageResult} from './marriott-points-rendered-page.js';
import {marriottPublicPriceUrlsEquivalent} from '../../packages/browser-extension/src/hotel/marriott-price-url-change.js';
const cash=buildMarriottDirectResultsUrl(request.query)!,points=buildMarriottPointsObservationUrl(request.query)!;
const plain=(value:unknown)=>JSON.parse(JSON.stringify(value));
const contextPage=()=>({state:'ready' as const,evidence:{readyState:'complete' as const,controls:[],links:[],scripts:[],config:{nextData:false,nextRoot:false,envKeys:[]},pageText:[{kind:'heading' as const,text:'JW Marriott Miami'},{kind:'leaf' as const,text:'From 120000 Points / Stay'}]}});
const renderedEvidence=()=>({destination:'equal' as const,checkIn:'equal' as const,checkOut:'equal' as const,guests:'equal' as const,candidateCount:1,noNumberCount:0,truncated:false,candidates:[{name:'Test Marriott',tokens:[60000,'points','/','night'] as any[]}],
 region:'main' as const,anchorFamilies:{availabilityCalendar:1,property:0,search:0,other:0},unanchored:{count:0,truncated:false,labels:[] as any[][]},messages:{noResults:0,unavailable:0}});
const cashPage=()=>({status:'ready',destinationProof:'verified',ratesParsed:true,readiness:{destination:'visible',destinationHint:null,rateHint:null,wait:'not-needed',waitMs:0,passes:1,hintSamples:0,pauseOvershootClass:'none'},properties:[{name:'Test Marriott',amount:120,reference:'https://www.marriott.com/search/availabilityCalendar.mi'}],failures:[],candidateCount:1,propertyCount:1,truncated:false,observedAt:Date.now()});
function fixture(){
 const calls:string[]=[],targets:{tabId:number;documentIds?:string[]}[]=[],updates:{id:number;url?:string}[]=[],owned=new Map<number,HotelTab>();
 const user={id:91,url:'https://example.invalid/private'};let falsySnapshotCount=0;let doc='original',listener:((tab:HotelTab)=>void)|undefined;
 const hooks={
  permission:async()=>true,windows:async()=>[{id:3,type:'normal'}],
  create:async()=>{const value={id:37,url:'about:blank'};owned.set(37,value);return value;},
  update:async(url:string)=>{const value={id:37,url,status:'complete'};owned.set(37,value);return value;},
  get:async(id:number):Promise<HotelTab>=>({...owned.get(id)!}),
  pin:async():Promise<any[]>=>[{documentId:doc,result:'ready'}],
  hints:async():Promise<any[]>=>[{documentId:doc,result:{state:'sampled',destinationHint:true,rateHint:true}}],
  snapshot:async():Promise<any[]>=>[{documentId:doc,result:cashPage()}],
  native:async(mode:string):Promise<any[]>=>{if(mode==='submit')owned.set(37,{id:37,url:points,status:'complete'});return [{documentId:doc,result:{outcome:mode==='confirm-points'?'confirmed':'issued'}}];},
  page:async():Promise<any[]>=>[{documentId:doc,result:contextPage()}],
  rendered:async():Promise<any[]>=>[{documentId:doc,result:{state:'read',evidence:renderedEvidence()}}],
  pointsHints:async():Promise<any[]>=>[{documentId:doc,result:{state:'sampled',destinationHint:true,rateHint:true}}],
  query:async()=>[user,...owned.values()],remove:async(id:number)=>{assert.notEqual(id,user.id);owned.delete(id);},
 };
 const api:HotelBrowserApi={
  permissions:{contains:async options=>{calls.push('permission');assert.deepEqual(plain(options),{permissions:['scripting'],origins:['https://www.marriott.com/*']});return hooks.permission();}},
  windows:{getAll:async()=>{calls.push('windows');return hooks.windows();},update:async()=>{throw Error('No window focus');}},
  tabs:{onCreated:{addListener:fn=>{calls.push('listen');listener=fn;},removeListener:fn=>{assert.equal(fn,listener);calls.push('unlisten');}},create:async options=>{assert.deepEqual(plain(options),{windowId:3,url:'about:blank',active:false});calls.push('create');return hooks.create();},update:async(id,options)=>{assert.equal(id,37);assert.deepEqual(plain(options),{url:cash});updates.push({id,...options});calls.push('navigate');return hooks.update(options.url!);},get:async id=>{assert.equal(id,37);calls.push('get');return hooks.get(id);},query:async()=>{calls.push('query');return hooks.query();},remove:async id=>{calls.push('remove-'+id);return hooks.remove(id);}},
  scripting:{executeScript:async(options:any)=>{
   assert.equal(options.world,'ISOLATED');assert.equal(options.injectImmediately,true);assert.equal(options.target.tabId,37);targets.push(options.target);
   if(options.func===marriottPublicPricePage||/^marriottPublicPricePage\d*$/.test(options.func.name)){assert.equal(options.args[0],owned.get(37)?.url);assert.deepEqual(plain(options.args.slice(1)),[request.query,request.query.destination,40,options.args[4],options.args[4]==='snapshot'&&falsySnapshotCount++===0]);assert.deepEqual(plain(options.target.documentIds),[doc]);const mode=options.args[4];assert.ok(['hints','snapshot'].includes(mode));calls.push(mode);return (mode==='hints'?hooks.hints():hooks.snapshot()) as any;}
   if(options.func===marriottNativePointsPage||/^marriottNativePointsPage\d*$/.test(options.func.name)){assert.equal(options.args[0],cash);assert.ok(options.args[1]>Date.now());assert.deepEqual(plain(options.target.documentIds),['original']);calls.push(options.args[2]);return hooks.native(options.args[2]) as any;}
   if(options.func===marriottPointsRenderedPage||/^marriottPointsRenderedPage\d*$/.test(options.func.name)){assert.equal(options.args[0],owned.get(37)?.url);assert.deepEqual(plain(options.args[1]),request.query);assert.ok(['hints','evidence'].includes(options.args[2]));assert.equal(options.args.length,3);assert.deepEqual(plain(options.target.documentIds),[doc]);if(options.args[2]==='hints'){calls.push('points-hints');return hooks.pointsHints() as any;}calls.push('rendered');return hooks.rendered() as any;}
   assert.deepEqual(plain(options.args),['marriott']);
   if(options.func===hotelEntryDocument||options.func.name==='hotelEntryDocument'){calls.push('pin');return hooks.pin() as any;}
   assert.ok(options.func===hotelDiscoveryPage||/^hotelDiscoveryPage\d*$/.test(options.func.name));assert.deepEqual(plain(options.target.documentIds),[doc]);calls.push('context');return hooks.page() as any;
  }},
  runtime:{id:'extension',getURL:()=>{throw Error('No UI');},onMessage:{addListener:()=>{},removeListener:()=>{}}},
 };
 return {api,hooks,calls,targets,updates,owned,replace:(next='replacement')=>{doc=next;},changeURL:(url:string)=>{owned.set(37,{id:37,url,status:'complete'});},child:()=>{owned.set(38,{id:38,openerTabId:37});listener?.({id:38,openerTabId:37});},run:(signal=new AbortController().signal)=>performMarriottPointsObservation(request,api,signal)};
}
async function flush(){for(let i=0;i<1000;i++)await Promise.resolve();}
async function drive(t:any,f:ReturnType<typeof fixture>,signal?:AbortSignal){let done=false;const pending=f.run(signal).finally(()=>{done=true;});for(let i=0;i<750&&!done;i++){await flush();if(!done)t.mock.timers.tick(250);}assert.ok(done,'bounded observation must finish');const result=await pending;assert.ok(validMarriottPointsObservationResult(result,request),JSON.stringify(result));return result;}

test('points URL changes exactly one cash field and rejects cash, duplicates, foreign paths and unobserved parameters',()=>{
 const before=new URL(cash),after=new URL(points);assert.equal(after.searchParams.get('useRewardsPoints'),'true');after.searchParams.set('useRewardsPoints','false');assert.equal(after.href,before.href);
 for(const href of [points,points+'&deviceType=desktop-web&view=list#/0/',points+'#/0/'])assert.equal(matchesMarriottPointsObservationUrl(href,request.query),true,href);
 for(const href of [cash,points+'&useRewardsPoints=true',points.replace('useRewardsPoints=true','useRewardsPoints=True'),points.replace('www.marriott.com','foreign.invalid'),points.replace('/search/findHotels.mi','/account'),points.replace('roomCount=1','roomCount=2'),points.replace('childrenCount=0','childrenCount=1'),points.replace('numAdultsPerRoom=2','numAdultsPerRoom=1'),points.replace('11%2F23','11%2F24'),points+'&extra=1',points+'&view=grid',points+'#bad'])assert.equal(matchesMarriottPointsObservationUrl(href,request.query),false,href);
 assert.equal(buildMarriottPointsObservationUrl({...request.query,payment:'cash'} as any),null);
});
test('adapter rejects wrong target, unexpected URL, activation and duplicate navigation before forwarding, with bound receivers',async()=>{
 const f=fixture(),original=f.api.tabs;let navigations=0;
 original.create=async function(options){assert.equal(this,original);assert.equal(options.url,'about:blank');return {id:37,url:'about:blank'};};
 original.update=async function(id,options){assert.equal(this,original);navigations++;assert.deepEqual(options,{url:cash});return {id,url:cash};};
 original.get=async function(id){assert.equal(this,original);return {id};};original.query=async function(){assert.equal(this,original);return [];};original.remove=async function(){assert.equal(this,original);};
 const api=marriottPointsObservationApi(f.api,request.query);
 await assert.rejects(api.tabs.update(37,{url:cash}),HotelFlowError);assert.equal(navigations,0);
 await api.tabs.create({windowId:3,url:'about:blank',active:false});
 for(const [id,options] of [[91,{url:cash}],[37,{url:points}],[37,{url:cash+'&extra=1'}],[37,{url:'https://www.marriott.com/'}],[37,{active:true}],[37,{url:cash,active:true}]] as const){await assert.rejects(api.tabs.update(id,options),HotelFlowError);assert.equal(navigations,0);}
 await api.tabs.update(37,{url:cash});assert.equal(navigations,1);
 await assert.rejects(api.tabs.update(37,{url:cash}),HotelFlowError);await assert.rejects(api.tabs.create({windowId:3,url:'about:blank',active:false}),HotelFlowError);assert.equal(navigations,1);
 await api.tabs.get(37);await api.tabs.query({});await api.tabs.remove(37);
});
// Native control and bounded flow cases.
test('cash proof precedes one selection, separate confirmation and submission; capture uses the website points pin',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});const f=fixture(),native=f.hooks.native,page=f.hooks.page;
 f.hooks.native=async mode=>{const rows=await native(mode);if(mode==='submit')f.replace('points-document');return rows;};
 f.hooks.page=async()=>{f.child();return page();};
 const value=await drive(t,f);assert.equal(value.outcome,'observed');assert.equal(value.cashQueryVerified,true);assert.equal(value.managedUrlVerified,true);assert.deepEqual(value.nativeActions,{selection:'confirmed',submission:'attempted',transition:'verified'});
 assert.deepEqual(f.calls.filter(v=>['navigate','snapshot','select-points','confirm-points','submit','context'].includes(v)),['navigate','snapshot','select-points','confirm-points','submit','context']);assert.equal(f.updates.length,1);assert.equal(f.updates[0]!.url,cash);assert.equal(f.owned.size,0);assert.ok(f.calls.includes('remove-38'));assert.doesNotMatch(JSON.stringify(value),/documentId|properties|currency|amount|PRIVATE/);
});
test('selection navigation or lost acknowledgement only inspects the transition and never repeats an action',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});
 for(const mode of ['new-document','same-document','lost-ack','page-unverified']){
  const f=fixture();f.hooks.native=async action=>{assert.equal(action,'select-points');f.changeURL(points);if(mode==='new-document')f.replace('points-document');if(mode==='lost-ack')throw Error('PRIVATE');return [{documentId:'original',result:{outcome:mode==='page-unverified'?'unverified':'issued'}}];};
  const value=await drive(t,f);assert.equal(value.outcome,'observed',mode);assert.deepEqual(value.nativeActions,{selection:'attempted',submission:'not-attempted',transition:'verified'});assert.equal(f.calls.filter(v=>v==='select-points').length,1);assert.equal(f.calls.includes('confirm-points'),false);assert.equal(f.calls.includes('submit'),false);
 }
});
test('ordinary cash reader is reused exactly once, without a hint prerequisite, and discards prices',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});const original=HotelTabs.prototype.marriottPublicPrices,calls:any[]=[];
 t.mock.method(HotelTabs.prototype,'marriottPublicPrices',function(this:HotelTabs,...args:any[]){calls.push(args);return original.apply(this,args as any);});
 const f=fixture();const value=await drive(t,f);assert.equal(value.outcome,'observed');assert.equal(value.cashStatus,'ready');assert.equal(calls.length,1);assert.equal(calls[0][0],37);assert.deepEqual(calls[0][1],{href:cash,documentId:'original'});assert.equal(calls[0][2],request.query.destination);assert.deepEqual(calls[0][3],request.query);assert.equal(calls[0][4],40);assert.equal(calls[0][5],65000);assert.equal(calls[0].length,6);
 assert.equal(f.calls.indexOf('snapshot')<f.calls.indexOf('hints'),true);assert.doesNotMatch(JSON.stringify(value),/properties|amount|currency/);
});
test('a proven query with zero cash prices proceeds to the one native points flow',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});
 const f=fixture();f.hooks.snapshot=async()=>[{documentId:'original',result:{...cashPage(),status:'pricing-unavailable',properties:[],failures:[],candidateCount:0,propertyCount:0}}];
 const value=await drive(t,f);assert.equal(value.outcome,'observed');assert.equal(value.cashStatus,'pricing-unavailable');assert.equal(value.cashQueryVerified,true);assert.deepEqual(value.nativeActions,{selection:'confirmed',submission:'attempted',transition:'verified'});
 for(const action of ['select-points','confirm-points','submit'])assert.equal(f.calls.filter(v=>v===action).length,1,action);
 assert.equal(f.updates.length,1);assert.equal(f.owned.size,0);assert.doesNotMatch(JSON.stringify(value),/properties|amount|currency|PRIVATE/);
 // The flag means query proof: it must agree with the proving statuses only.
 for(const patch of [{cashQueryVerified:false},{cashStatus:'query-unverified'},{cashStatus:'access-denied'},{cashStatus:null}])assert.equal(validMarriottPointsObservationResult({...value,...patch},request),false,JSON.stringify(patch));
 assert.ok(validMarriottPointsObservationResult({...value,cashStatus:'ready'},request));
 // Zero prices without the proof never reach native controls.
 for(const unproven of [{destinationProof:'mismatch'},{ratesParsed:false},{readiness:{...cashPage().readiness,destination:'absent'}}]){
  const g=fixture();g.hooks.snapshot=async()=>[{documentId:'original',result:{...cashPage(),status:'pricing-unavailable',properties:[],failures:[],candidateCount:0,propertyCount:0,...unproven}}];
  const stopped=await drive(t,g);assert.equal(stopped.cashQueryVerified,false,JSON.stringify(unproven));assert.deepEqual(stopped.nativeActions,{selection:'not-attempted',submission:'not-attempted',transition:'not-attempted'});assert.equal(g.calls.includes('select-points'),false);assert.equal(g.calls.includes('context'),false);assert.equal(g.owned.size,0);
 }
});
test('unproven cash queries and invalid snapshots cannot actuate or capture points',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});
 for(const status of ['query-unverified','site-changed','access-denied','challenge','rate-limited','malformed','document']){
  const f=fixture();f.hooks.snapshot=async()=>[{documentId:status==='document'?'other':'original',result:['malformed','document'].includes(status)?{...cashPage(),...(status==='malformed'?{secret:'PRIVATE'}:{})}:status==='pricing-unavailable'?{...cashPage(),status,properties:[],propertyCount:0}:status==='query-unverified'?{...cashPage(),status,ratesParsed:false,destinationProof:'mismatch',properties:[],failures:[],candidateCount:0,propertyCount:0}: {...cashPage(),status,ratesParsed:false,destinationProof:null,readiness:{...cashPage().readiness,destination:'not-evaluated'},properties:[],failures:[],candidateCount:0,propertyCount:0}}];
  const value=await drive(t,f);assert.equal(value.outcome,['malformed','document'].includes(status)?'context-changed':'cash-query-unverified',status);assert.equal(value.cashStatus,['malformed','document'].includes(status)?null:status);assert.equal(value.cashQueryVerified,false);assert.equal(f.calls.includes('select-points'),false);assert.equal(f.calls.includes('context'),false);assert.equal(f.owned.size,0);
 }
});
test('reader throws leave cash status unknown and never dispatch native selection',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});
 for(const reason of ['timeout','cancelled','site-changed'] as const){const mock=t.mock.method(HotelTabs.prototype,'marriottPublicPrices',async()=>{throw new HotelFlowError(reason);});const f=fixture(),value=await drive(t,f);assert.equal(value.cashStatus,null);assert.equal(value.outcome,reason==='site-changed'?'context-changed':reason);assert.equal(f.calls.includes('select-points'),false);mock.mock.restore();}
});
test('controls unverified at each native step stops, and acknowledgement is not inferred from click issuance',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});
 for(const fail of ['select-points','confirm-points','submit']){const f=fixture(),native=f.hooks.native;f.hooks.native=async mode=>mode===fail?[{documentId:'original',result:{outcome:'controls-unverified'}}]:native(mode);const value=await drive(t,f);assert.equal(value.outcome,'controls-unverified');assert.equal(value.failureContext,null);assert.equal(value.managedUrlVerified,false);assert.equal(f.calls.includes('context'),false);if(fail!=='submit')assert.equal(f.calls.includes('submit'),false);}
 const f=fixture(),native=f.hooks.native;f.hooks.native=async mode=>mode==='confirm-points'?[{documentId:'original',result:{outcome:'unverified'}}]:native(mode);const value=await drive(t,f);assert.equal(value.outcome,'actuation-unverified');assert.equal(f.calls.includes('submit'),false);
});
test('lost submit acknowledgement accepts only verified website transition; unchanged cash times out honestly',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});
 for(const moved of [true,false]){const f=fixture(),native=f.hooks.native;f.hooks.native=async mode=>{if(mode==='submit'){if(moved)f.changeURL(points);throw Error('PRIVATE');}return native(mode);};const value=await drive(t,f);assert.equal(value.outcome,moved?'observed':'transition-unverified');assert.equal(value.nativeActions.submission,'attempted');assert.equal(f.calls.filter(v=>v==='submit').length,1);assert.equal(f.calls.filter(v=>v==='context').length,moved?1:0);assert.equal(f.updates.length,1);}
});
test('cash document replacement, untrusted transition or changed query fails without forced navigation',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});
 for(const mode of ['new-cash','query','foreign','parameter']){const f=fixture(),native=f.hooks.native;f.hooks.native=async action=>{const rows=await native(action);if(action==='submit'){if(mode==='new-cash'){f.changeURL(cash);f.replace();}else f.changeURL(mode==='query'?points.replace('roomCount=1','roomCount=2'):mode==='foreign'?'https://foreign.invalid/':points.replace('useRewardsPoints=true','useRewardsPoints=maybe')+'&extra=1');}return rows;};const value=await drive(t,f);assert.equal(value.outcome,'context-changed');assert.equal(value.managedUrlVerified,false);assert.equal(f.calls.includes('context'),false);assert.equal(f.updates.length,1);}
});
// R4 transition evidence: the first failed transition read, as finite classes only.
const afterSubmit=(f:ReturnType<typeof fixture>,change:()=>void)=>{const native=f.hooks.native;f.hooks.native=async action=>{const rows=await native(action);if(action==='submit')change();return rows;};};
test('transition evidence names each failed transition read without changing the outcome, actions or cleanup',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});
 const cases:[string,(f:ReturnType<typeof fixture>)=>void,string,unknown][]=[
  ['new-cash',f=>afterSubmit(f,()=>{f.changeURL(cash);f.replace();}),'context-changed',{reason:'cash-document-replaced',url:null,flowReason:null}],
  ['query',f=>afterSubmit(f,()=>f.changeURL(points.replace('roomCount=1','roomCount=2'))),'context-changed',{reason:'url-mismatch',url:{status:'classified',origin:'same',path:'cash',rewardsParam:'true',added:'0',removed:'0',changed:'2-4',knownChanged:['roomCount','useRewardsPoints'],presentation:{deviceType:'absent',view:'absent'}},flowReason:null}],
  ['parameter',f=>afterSubmit(f,()=>f.changeURL(points.replace('useRewardsPoints=true','useRewardsPoints=maybe')+'&sessionTokenPRIVATE=secret')),'context-changed',{reason:'url-mismatch',url:{status:'classified',origin:'same',path:'cash',rewardsParam:'other',added:'1',removed:'0',changed:'1',knownChanged:['useRewardsPoints'],presentation:{deviceType:'absent',view:'absent'}},flowReason:null}],
  ['sign-in',f=>afterSubmit(f,()=>f.changeURL('https://www.marriott.com/sign-in.mi?returnTo=PRIVATE')),'context-changed',{reason:'url-mismatch',url:{status:'classified',origin:'same',path:'sign-in',rewardsParam:'absent',added:'1',removed:'5+',changed:'0',knownChanged:[...marriottTransitionManagedKeys],presentation:{deviceType:'absent',view:'absent'}},flowReason:null}],
  ['foreign',f=>afterSubmit(f,()=>f.changeURL('https://foreign.invalid/PRIVATE')),'context-changed',{reason:'flow-error',url:null,flowReason:'origin-mismatch'}],
 ];
 for(const [name,setup,outcome,evidence] of cases){
  const f=fixture();setup(f);const value=await drive(t,f);
  assert.equal(value.outcome,outcome,name);assert.equal(value.stage,'transition',name);assert.deepEqual(value.transitionEvidence,evidence,name);
  assert.deepEqual(value.nativeActions,{selection:'confirmed',submission:'attempted',transition:'unverified'},name);assert.equal(value.managedUrlVerified,false);assert.equal(value.failureContext,null);
  assert.equal(f.calls.filter(v=>v==='submit').length,1);assert.equal(f.calls.includes('context'),false);assert.equal(f.updates.length,1);assert.equal(f.owned.size,0);assert.equal(value.cleanupComplete,true);
  assert.ok(validMarriottPointsObservationResult(value,request),name);assert.doesNotMatch(JSON.stringify(value),/PRIVATE|secret|sessionToken|foreign|returnTo|documentId|replacement|https?:/,name);
 }
 // An unidentified document and an unknown thrown read are named without detail.
 const original=HotelTabs.prototype.marriottDestinationDocument;
 for(const [mode,expected,expectedOutcome] of [['unidentified',{reason:'document-unidentified',url:null,flowReason:null},'context-changed'],['thrown',{reason:'flow-error',url:null,flowReason:'unknown'},'network-error']] as const){
  const f=fixture();const mock=t.mock.method(HotelTabs.prototype,'marriottDestinationDocument',function(this:HotelTabs,...args:any[]){
   if(!f.calls.includes('submit'))return original.apply(this,args as any);
   if(mode==='unidentified')return Promise.resolve({documentId:'',href:points});
   return Promise.reject(Error('PRIVATE failure text'));
  });
  const value=await drive(t,f);mock.mock.restore();
  assert.equal(value.outcome,expectedOutcome,mode);assert.deepEqual(value.transitionEvidence,expected,mode);assert.ok(validMarriottPointsObservationResult(value,request),mode);assert.doesNotMatch(JSON.stringify(value),/PRIVATE/);
 }
 // Outcomes that never failed a transition read keep the evidence null.
 for(const value of [await drive(t,fixture())])assert.equal(value.transitionEvidence,null);
 const unchanged=fixture(),native=unchanged.hooks.native;unchanged.hooks.native=async mode=>{if(mode==='submit')throw Error('PRIVATE');return native(mode);};
 const timedOut=await drive(t,unchanged);assert.equal(timedOut.outcome,'transition-unverified');assert.equal(timedOut.transitionEvidence,null);
 // Failed cleanup clears the evidence like the captured context.
 const broken=fixture();afterSubmit(broken,()=>broken.changeURL(points.replace('roomCount=1','roomCount=2')));broken.hooks.remove=async()=>{throw Error('PRIVATE');};
 const failed=await drive(t,broken);assert.equal(failed.outcome,'cleanup-failed');assert.equal(failed.transitionEvidence,null);assert.ok(validMarriottPointsObservationResult(failed,request));
});
// Cash-settle evidence: the first failed initial cash-settle read, from data already read.
const landing=(f:ReturnType<typeof fixture>,url:string)=>{f.hooks.update=async()=>{const value={id:37,url,status:'complete'};f.owned.set(37,value);return value;};};
const notAttempted={selection:'not-attempted',submission:'not-attempted',transition:'not-attempted'};
test('cash-settle evidence names the failed initial cash read without changing guards, reads or outcome',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});
 const absent={deviceType:'absent',view:'absent'};
 const cases:[string,string,string,unknown][]=[
  // The site's remembered points state rewrites the requested cash URL.
  ['rewards',points,'context-changed',{reason:'url-mismatch',url:{status:'classified',origin:'same',path:'cash',rewardsParam:'true',added:'0',removed:'0',changed:'1',knownChanged:['useRewardsPoints'],presentation:absent},flowReason:null}],
  // Managed values intact; only the cash comparator's presentation normalization refuses it.
  ['presentation',cash+'&deviceType=mobile-webPRIVATE','context-changed',{reason:'url-mismatch',url:{status:'classified',origin:'same',path:'cash',rewardsParam:'false',added:'1',removed:'0',changed:'0',knownChanged:[],presentation:{deviceType:'other',view:'absent'}},flowReason:null}],
  ['view',cash+'&view=gridPRIVATE','context-changed',{reason:'url-mismatch',url:{status:'classified',origin:'same',path:'cash',rewardsParam:'false',added:'1',removed:'0',changed:'0',knownChanged:[],presentation:{deviceType:'absent',view:'other'}},flowReason:null}],
  ['sign-in','https://www.marriott.com/sign-in.mi?returnTo=PRIVATE','context-changed',{reason:'url-mismatch',url:{status:'classified',origin:'same',path:'sign-in',rewardsParam:'absent',added:'1',removed:'5+',changed:'0',knownChanged:[...marriottTransitionManagedKeys],presentation:absent},flowReason:null}],
  ['foreign','https://foreign.invalid/PRIVATE','context-changed',{reason:'flow-error',url:null,flowReason:'origin-mismatch'}],
 ];
 for(const [name,url,outcome,evidence] of cases){
  const f=fixture();landing(f,url);const value=await drive(t,f);
  assert.equal(value.outcome,outcome,name);assert.equal(value.stage,'cash-settle',name);assert.deepEqual(value.cashSettleEvidence,evidence,name);assert.equal(value.transitionEvidence,null,name);
  assert.equal(value.cashStatus,null,name);assert.equal(value.cashQueryVerified,false,name);assert.deepEqual(value.nativeActions,notAttempted,name);assert.equal(value.pointsQuery,null,name);
  // No extra reads: one navigation, no cash snapshot, native action, hints or capture.
  assert.equal(f.updates.length,1,name);for(const call of ['snapshot','select-points','hints','points-hints','rendered','context'])assert.equal(f.calls.includes(call),false,name+call);
  assert.equal(f.owned.size,0,name);assert.equal(value.cleanupComplete,true,name);assert.ok(validMarriottPointsObservationResult(value,request),name);
  assert.doesNotMatch(JSON.stringify(value),/PRIVATE|mobile|grid|foreign|returnTo|documentId|https?:/,name);
 }
 // Default presentation values are normalized by the cash comparator: no failure, no evidence.
 // (The cash gate then stops on an unverified snapshot, so no native action is reached.)
 const defaults=fixture();landing(defaults,cash+'&deviceType=desktop-web&view=list');
 defaults.hooks.snapshot=async()=>[{documentId:'original',result:{...cashPage(),status:'query-unverified',ratesParsed:false,destinationProof:'mismatch',properties:[],failures:[],candidateCount:0,propertyCount:0}}];
 const passed=await drive(t,defaults);
 assert.equal(passed.cashSettleEvidence,null);assert.equal(passed.stage,'cash-gate');assert.equal(passed.outcome,'cash-query-unverified');
 // An unidentified document and an unknown thrown cash read are named without detail.
 const original=HotelTabs.prototype.marriottDestinationDocument;
 for(const [mode,expected,expectedOutcome] of [['unidentified',{reason:'document-unidentified',url:null,flowReason:null},'context-changed'],['thrown',{reason:'flow-error',url:null,flowReason:'unknown'},'network-error']] as const){
  const f=fixture();const mock=t.mock.method(HotelTabs.prototype,'marriottDestinationDocument',function(this:HotelTabs,...args:any[]){
   if(args[2]!=='initial-pin')return original.apply(this,args as any);
   if(mode==='unidentified')return Promise.resolve({documentId:'',href:cash});
   return Promise.reject(Error('PRIVATE failure text'));
  });
  const value=await drive(t,f);mock.mock.restore();
  assert.equal(value.outcome,expectedOutcome,mode);assert.equal(value.stage,'cash-settle',mode);assert.deepEqual(value.cashSettleEvidence,expected,mode);assert.equal(value.transitionEvidence,null,mode);
  assert.ok(validMarriottPointsObservationResult(value,request),mode);assert.doesNotMatch(JSON.stringify(value),/PRIVATE/);
 }
 // A successful cash settle, and a later transition failure, never record cash evidence.
 assert.equal((await drive(t,fixture())).cashSettleEvidence,null);
 const later=fixture();afterSubmit(later,()=>later.changeURL(points.replace('roomCount=1','roomCount=2')));const transition=await drive(t,later);
 assert.equal(transition.stage,'transition');assert.equal(transition.cashSettleEvidence,null);assert.notEqual(transition.transitionEvidence,null);
 // Failed cleanup and cancellation clear it.
 const broken=fixture();landing(broken,points);broken.hooks.remove=async()=>{throw Error('PRIVATE');};
 const failed=await drive(t,broken);assert.equal(failed.outcome,'cleanup-failed');assert.equal(failed.cashSettleEvidence,null);assert.ok(validMarriottPointsObservationResult(failed,request));
});
test('closed cash-settle evidence is refused outside a failed cash settle',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});
 const f=fixture();landing(f,points);const good=await drive(t,f);assert.ok(validMarriottPointsObservationResult(good,request));
 const evidence=good.cashSettleEvidence!,url=(evidence as any).url;
 for(const patch of [{outcome:'cancelled',stage:'cleanup'},{outcome:'cleanup-failed',stage:'cleanup',cleanupComplete:false},{stage:'navigation'},{stage:'cash-gate'},{outcome:'timeout'},{outcome:'network-error'},
  {cashStatus:'ready',cashQueryVerified:true},{transitionEvidence:evidence},{nativeActions:{...notAttempted,selection:'attempted'}},
  {cashSettleEvidence:{reason:'cash-document-replaced',url:null,flowReason:null}},{cashSettleEvidence:{...evidence,url:points}},{cashSettleEvidence:{...evidence,url:{...url,href:points}}},
  {cashSettleEvidence:{reason:'flow-error',url:null,flowReason:'PRIVATE message'}},{cashSettleEvidence:{...evidence,message:'PRIVATE'}}])
  assert.equal(validMarriottPointsObservationResult({...good,...patch},request),false,JSON.stringify(patch));
 assert.ok(validMarriottPointsObservationResult({...good,cashSettleEvidence:{reason:'url-mismatch',url:{status:'unavailable'},flowReason:null}},request));
 assert.ok(validMarriottPointsObservationResult({...good,outcome:'network-error',cashSettleEvidence:{reason:'flow-error',url:null,flowReason:'unknown'}},request));
});
test('transition URL classes are bounded and never export URLs, values or unknown key names',()=>{
 const same=classifyMarriottTransitionUrl(cash,cash);
 assert.deepEqual(same,{status:'classified',origin:'same',path:'cash',rewardsParam:'false',added:'0',removed:'0',changed:'0',knownChanged:[],presentation:{deviceType:'absent',view:'absent'}});
 // Presentation keys: only absent, the comparator's fixed default, or `other`; never the value.
 for(const [suffix,deviceType,view] of [['&deviceType=desktop-web&view=list','desktop-web','list'],['&deviceType=mobile-webPRIVATE&view=gridPRIVATE','other','other'],['&deviceType=desktop-web&deviceType=desktop-web','other','absent'],['&view=','absent','other']] as const){
  const value=classifyMarriottTransitionUrl(cash+suffix,cash) as any;assert.deepEqual(value.presentation,{deviceType,view},suffix);assert.doesNotMatch(JSON.stringify(value),/PRIVATE|mobile|grid/,suffix);
 }
 const many=new URL(cash);for(const key of ['aPRIVATE','bPRIVATE','cPRIVATE','dPRIVATE','ePRIVATE'])many.searchParams.set(key,'secret');
 assert.equal((classifyMarriottTransitionUrl(many.href,cash) as any).added,'5+');
 const four=new URL(cash);for(const key of ['aPRIVATE','bPRIVATE','cPRIVATE','dPRIVATE'])four.searchParams.set(key,'1');assert.equal((classifyMarriottTransitionUrl(four.href,cash) as any).added,'2-4');
 const repeated=new URL(cash);repeated.searchParams.append('useRewardsPoints','true');assert.equal((classifyMarriottTransitionUrl(repeated.href,cash) as any).rewardsParam,'repeated');
 const other=new URL(cash);other.searchParams.set('useRewardsPoints','maybe');assert.equal((classifyMarriottTransitionUrl(other.href,cash) as any).rewardsParam,'other');
 const absent=new URL(cash);absent.searchParams.delete('useRewardsPoints');assert.deepEqual([(classifyMarriottTransitionUrl(absent.href,cash) as any).rewardsParam,(classifyMarriottTransitionUrl(absent.href,cash) as any).removed],['absent','1']);
 assert.equal((classifyMarriottTransitionUrl('https://www.marriott.com/search/availabilityCalendar.mi?x=1',cash) as any).path,'other-search');
 assert.deepEqual([(classifyMarriottTransitionUrl('https://evil.example/search/findHotels.mi',cash) as any).origin,(classifyMarriottTransitionUrl('https://www.marriott.com/account',cash) as any).path],['other','other']);
 for(const href of ['not a url','https://www.marriott.com/search/findHotels.mi?'+'x'.repeat(8200),'https://www.marriott.com/?'+Array.from({length:201},(_,i)=>`k${i}=1`).join('&')])assert.deepEqual(classifyMarriottTransitionUrl(href,cash),{status:'unavailable'});
 assert.doesNotMatch(JSON.stringify([classifyMarriottTransitionUrl(many.href,cash),classifyMarriottTransitionUrl(four.href,cash)]),/PRIVATE|secret|https?:/);
});
test('closed transition evidence refuses old, free-text or inconsistent shapes',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});
 const f=fixture();afterSubmit(f,()=>f.changeURL(points.replace('roomCount=1','roomCount=2')));const good=await drive(t,f);assert.ok(validMarriottPointsObservationResult(good,request));
 const {transitionEvidence:_,...old}=good;assert.equal(validMarriottPointsObservationResult(old,request),false,'pre-evidence schema');
 const {cashSettleEvidence:_c,...beforeCash}=good;assert.equal(validMarriottPointsObservationResult(beforeCash,request),false,'pre-cash-evidence schema');
 const url=(good.transitionEvidence as any).url;
 const {presentation:_p,...noPresentation}=url;
 for(const evidence of [{reason:'url-mismatch',url:noPresentation,flowReason:null},{reason:'url-mismatch',url:{...url,presentation:{deviceType:'mobile-web',view:'absent'}},flowReason:null},{reason:'url-mismatch',url:{...url,presentation:{deviceType:'absent',view:'absent',value:'PRIVATE'}},flowReason:null},
  {reason:'url-mismatch',url:points,flowReason:null},{reason:'url-mismatch',url:{...url,href:points},flowReason:null},{reason:'url-mismatch',url:{...url,knownChanged:['sessionToken']},flowReason:null},
  {reason:'url-mismatch',url:{...url,knownChanged:['useRewardsPoints','roomCount']},flowReason:null},{reason:'url-mismatch',url:{...url,added:'3'},flowReason:null},{reason:'url-mismatch',url:null,flowReason:null},
  {reason:'cash-document-replaced',url,flowReason:null},{reason:'flow-error',url:null,flowReason:'PRIVATE message'},{reason:'flow-error',url:null,flowReason:null},{reason:'document-unidentified',url:null,flowReason:'unknown'},
  {reason:'PRIVATE',url:null,flowReason:null},{reason:'url-mismatch',url:{status:'unavailable',detail:'PRIVATE'},flowReason:null},{reason:'url-mismatch',url,flowReason:null,message:'PRIVATE'}])
  assert.equal(validMarriottPointsObservationResult({...good,transitionEvidence:evidence},request),false,JSON.stringify(evidence));
 assert.ok(validMarriottPointsObservationResult({...good,transitionEvidence:{reason:'url-mismatch',url:{status:'unavailable'},flowReason:null}},request));
 // Evidence only beside a failed, unverified transition, never after cleanup or with a non-matching outcome.
 for(const patch of [{outcome:'cancelled',stage:'cleanup'},{outcome:'cleanup-failed',stage:'cleanup',cleanupComplete:false},{stage:'submission'},{outcome:'timeout'},{outcome:'transition-unverified'},{nativeActions:{...good.nativeActions,transition:'not-attempted'}}])
  assert.equal(validMarriottPointsObservationResult({...good,...patch},request),false,JSON.stringify(patch));
 const observed=await drive(t,fixture());assert.equal(validMarriottPointsObservationResult({...observed,transitionEvidence:good.transitionEvidence},request),false,'never beside a verified transition');
});
test('malformed, multiple, missing or wrong-document actuation acknowledgements terminate without another action',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});
 for(const mode of ['missing','multiple','document','unknown','extra']){const f=fixture();f.hooks.native=async()=>{const row={documentId:mode==='document'?'other':'original',result:mode==='unknown'?{outcome:'confirmed'}:mode==='extra'?{outcome:'issued',secret:'PRIVATE'}:{outcome:'issued'}};return mode==='missing'?[]:mode==='multiple'?[row,row]:[row];};const value=await drive(t,f);assert.equal(value.outcome,'invalid-response');assert.equal(f.calls.includes('confirm-points'),false);assert.equal(f.calls.includes('context'),false);assert.equal(f.owned.size,0);}
});
test('settling confirms two immediate pins, never carries a candidate across pauses, and bounds pending navigation',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});const f=fixture();let n=0;const times:number[]=[];f.hooks.pin=async()=>{times.push(Date.now());return [{documentId:++n===1?'earlier':'original',result:'ready'}];};assert.equal((await drive(t,f)).outcome,'observed');assert.deepEqual(times.slice(0,4),[10000,10000,10250,10250]);
 for(const mode of ['changing','pending','loading','hung']){const f=fixture();let version=0;if(mode==='changing')f.hooks.pin=async()=>[{documentId:'different-'+(++version),result:'ready'}];else if(mode==='pending')f.hooks.get=async id=>({id,url:cash,pendingUrl:cash});else if(mode==='loading')f.hooks.pin=async()=>[{documentId:'original',result:'loading'}];else f.hooks.pin=()=>new Promise(()=>{});const value=await drive(t,f);assert.equal(value.outcome,'timeout');assert.equal(value.stage,'cash-settle');assert.ok(value.elapsedMs<=8000);assert.equal(f.calls.includes('select-points'),false);}
});
test('expired points hints end the run at readiness with an honest timeout, without evidence or capture',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});const f=fixture();f.hooks.hints=async()=>[{documentId:'original',result:{state:'sampled',destinationHint:false,rateHint:true}}];const value=await drive(t,f);assert.equal(value.outcome,'timeout');assert.equal(value.stage,'readiness');assert.equal(value.cashStatus,'ready');assert.equal(value.readiness!.state,'expired');assert.equal(value.readiness!.elapsedMs,15000);assert.ok(value.readiness!.samples<=30);assert.equal(value.readiness!.stop,null);assert.equal(f.calls.includes('rendered'),false);assert.equal(f.calls.includes('context'),false);assert.equal(value.failureContext,null);assert.equal(value.pointsRendered,null);
});
test('a post-hint document replacement is reacquired passively, but its stale samples can never commit readiness',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});const f=fixture();let pointsSamples=0;f.hooks.hints=async()=>{if(!f.calls.includes('submit'))return [{documentId:'original',result:{state:'sampled',destinationHint:true,rateHint:true}}];if(++pointsSamples===2)f.replace();return [{documentId:'original',result:{state:'sampled',destinationHint:pointsSamples===2,rateHint:true}}];};
 // The replaced document is re-pinned once; the reader keeps answering for the old
 // document, so the unchanged new pin is an unconfirmed change, never ready.
 const value=await drive(t,f);assert.equal(value.outcome,'context-changed');assert.equal(value.stage,'readiness');
 assert.deepEqual({...value.readiness,elapsedMs:0},{state:'waiting',destinationHint:false,rateHint:true,elapsedMs:0,samples:1,reacquired:1,lastRestart:'document-replaced',stop:'unconfirmed-change'});
 assert.equal(f.calls.includes('context'),false);assert.equal(f.calls.includes('rendered'),false);assert.equal(f.calls.filter(v=>v==='submit').length,1);assert.equal(f.updates.length,1);
});
test('late hint results cannot bypass individual or global deadlines',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});let now=10000;t.mock.method(Date,'now',()=>now);
 for(const delay of [2500,2501,15000,150000]){now=10000;const f=fixture();f.hooks.hints=async()=>{now+=delay;return [{documentId:'original',result:{state:'sampled',destinationHint:true,rateHint:true}}];};const value=await f.run();assert.ok(validMarriottPointsObservationResult(value,request),JSON.stringify(value));assert.equal(value.outcome,'timeout');assert.equal(value.stage,'readiness');assert.equal(f.calls.includes('context'),false);assert.equal(value.readiness!.samples,0);assert.equal(value.readiness!.destinationHint,null);assert.equal(f.calls.filter(v=>v==='select-points').length,1);}
});
test('a late action acknowledgement cannot confirm selection or repeat it, and global expiry wins',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});let now=10000;t.mock.method(Date,'now',()=>now);
 for(const delay of [2500,2501,150000]){now=10000;const f=fixture();f.hooks.native=async()=>{now+=delay;f.changeURL(points);return [{documentId:'original',result:{outcome:'issued'}}];};const value=await f.run();assert.ok(validMarriottPointsObservationResult(value,request),JSON.stringify(value));assert.equal(value.outcome,delay===150000?'timeout':'observed');assert.equal(value.nativeActions.selection,'attempted');assert.equal(f.calls.includes('confirm-points'),false);assert.equal(f.calls.includes('submit'),false);}
});
test('cancellation retains finite progress and clears URL proof; no late result can resume the flow',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});const f=fixture(),abort=new AbortController();let resolve!:(rows:any[])=>void;f.hooks.hints=async()=>f.calls.includes('submit')?new Promise(yes=>{resolve=yes;}):[{documentId:'original',result:{state:'sampled',destinationHint:true,rateHint:true}}];const pending=f.run(abort.signal);await flush();abort.abort();await flush();const value=await pending;assert.equal(value.outcome,'cancelled');assert.equal(value.nativeActions.transition,'verified');assert.equal(value.cashQueryVerified,true);assert.equal(value.managedUrlVerified,false);assert.equal(value.failureContext,null);assert.ok(validMarriottPointsObservationResult(value,request));assert.equal(f.owned.size,0);const saved=JSON.stringify(value),n=f.calls.length;resolve([{documentId:'original',result:{state:'sampled',destinationHint:true,rateHint:true}}]);await flush();assert.equal(JSON.stringify(value),saved);assert.equal(f.calls.length,n);
});
test('closed readiness and native-action chain reject false claims while allowing retained cleanup history',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});const zero={state:'waiting',destinationHint:null,rateHint:null,elapsedMs:0,samples:0,reacquired:0,lastRestart:null,stop:null},sample={state:'waiting',destinationHint:false,rateHint:true,elapsedMs:1000,samples:1,reacquired:0,lastRestart:null,stop:null};
 assert.ok(validMarriottPointsReadiness(zero));assert.ok(validMarriottPointsReadiness({...sample,reacquired:3,lastRestart:'href-changed',stop:'restart-limit'}));
 for(const patch of [{reacquired:4,lastRestart:'href-changed'},{reacquired:1},{lastRestart:'href-changed'},{reacquired:1,lastRestart:'PRIVATE'},{reacquired:1.5,lastRestart:'href-changed'},{stop:'PRIVATE'},{stop:'flow-error',state:'expired'},{stop:'flow-error',state:'ready',destinationHint:true},{reacquired:undefined}])assert.equal(validMarriottPointsReadiness({...sample,...patch}),false,JSON.stringify(patch));
 for(const patch of [{extra:1},{state:'unknown'},{elapsedMs:Infinity},{elapsedMs:30001},{samples:31},{samples:0},{destinationHint:null},{state:'ready'},{destinationHint:true,state:'expired'}])assert.equal(validMarriottPointsReadiness({...sample,...patch}),false,JSON.stringify(patch));
 const good=await drive(t,fixture());for(const patch of [{cashQueryVerified:false},{cashStatus:null},{readiness:undefined},{readiness:{...good.readiness,extra:1}},{nativeActions:{selection:'attempted',submission:'attempted',transition:'verified'}},{nativeActions:{...good.nativeActions,transition:'not-attempted'}},{nativeActions:{...good.nativeActions,extra:1}},{stage:'initialize'},{stage:'settle'}])assert.equal(validMarriottPointsObservationResult({...good,...patch},request),false,JSON.stringify(patch));
 assert.ok(validMarriottPointsObservationResult({...good,outcome:'cleanup-failed',stage:'cleanup',cleanupComplete:false,managedUrlVerified:false,failureContext:null},request));
});

test('final context reserve is never renewed and readiness needs a window beyond it',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});let now=10000;t.mock.method(Date,'now',()=>now);
 // Readiness is required before evidence or capture; with no window above the 19s
 // reserve the run stops at readiness instead of capturing an unready page.
 for(const remaining of [17000,18000,18500,19000,19500]){now=10000;const f=fixture(),native=f.hooks.native;f.hooks.native=async mode=>{const rows=await native(mode);if(mode==='submit')now=160000-remaining;return rows;};const value=await f.run();assert.ok(validMarriottPointsObservationResult(value,request),JSON.stringify(value));assert.equal(value.outcome,remaining<=19000?'insufficient-reserve':'observed');assert.equal(f.calls.filter(v=>v==='context').length,remaining<=19000?0:1);assert.equal(value.readiness===null,remaining<=19000);assert.equal(value.nativeActions.transition,'verified');}
});
test('reused cash snapshot deadline rejects delayed data and never starts selection',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});let now=10000;t.mock.method(Date,'now',()=>now);const f=fixture();f.hooks.snapshot=async()=>{now+=32000;return [{documentId:'original',result:cashPage()}];};const value=await f.run();assert.equal(value.outcome,'timeout');assert.equal(value.cashQueryVerified,false);assert.equal(f.calls.includes('select-points'),false);assert.ok(validMarriottPointsObservationResult(value,request));
});

test('r2 unchanged serialized hints work on a points URL without reading values, prices or snapshot query fields',()=>{
 const bundle=buildSync({entryPoints:[fileURLToPath(new URL('../../packages/browser-extension/src/hotel/marriott-public-price-page.ts',import.meta.url))],bundle:true,write:false,platform:'browser',format:'iife',target:'chrome120',globalName:'kernel',logLevel:'silent'}),outer=vm.createContext({});vm.runInContext(bundle.outputFiles[0]!.text,outer);const source=vm.runInContext('kernel.marriottPublicPricePage.toString()',outer) as string;
 const dom=new JSDOM('<input id="search-destination" name="destinationAddress.destination" type="text"><article><a href="/search/availabilityCalendar.mi">PRIVATE PRICE</a></article>',{url:points,runScripts:'outside-only',pretendToBeVisual:true}),w=dom.window;
 try{Object.defineProperty(w.document,'readyState',{get:()=> 'complete'});Object.defineProperty(w.Element.prototype,'getClientRects',{value:()=>[{width:100,height:20}]});Object.defineProperty(w.HTMLInputElement.prototype,'value',{get:()=>{throw Error('Input value accessed');}});Object.defineProperty(w.document.querySelector('a')!,'textContent',{get:()=>{throw Error('Price text accessed');}});Object.defineProperty(w.performance,'getEntriesByType',{value:()=>{throw Error('Navigation metadata accessed');}});
  const fn=vm.runInContext('('+source+')',dom.getInternalVMContext()),query=new Proxy({},{get:()=>{throw Error('Snapshot query accessed');}});const value=plain(fn(points,query,request.query.destination,40,'hints',false));assert.deepEqual(value,{state:'sampled',destinationHint:true,rateHint:true});assert.doesNotMatch(JSON.stringify(value),/PRIVATE|amount|properties|currency|status/);
  w.document.querySelector('input')!.setAttribute('hidden','');assert.deepEqual(plain(fn(points,query,'ignored',40,'hints',false)),{state:'sampled',destinationHint:false,rateHint:true});
 }finally{w.close();}
});
test('pre/post original document and URL guards discard changed context without re-pinning or retry',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});for(const mode of ['before-document','after-document','after-url','wrong-row','malformed-page']){const f=fixture(),pin=f.hooks.pin,page=f.hooks.page;let reads=0;f.hooks.pin=async()=>{if(f.calls.includes('rendered')&&++reads===2&&mode==='before-document')f.replace();return pin();};f.hooks.page=async()=>{if(mode==='after-document')f.replace();if(mode==='after-url')f.changeURL(points+'&view=list');if(mode==='wrong-row')return [{documentId:'PRIVATE_OTHER_DOCUMENT',result:contextPage()}];if(mode==='malformed-page')return [{documentId:'original',result:{state:'ready',evidence:{secret:'PRIVATE'}}}];return page();};const value=await drive(t,f);assert.equal(value.outcome,mode==='malformed-page'?'context-unavailable':'context-changed');assert.equal(value.failureContext?.status,mode==='malformed-page'?'read-failed':'pin-changed');assert.equal(f.calls.filter(v=>v==='context').length,mode==='before-document'?0:1);assert.equal(f.updates.length,1);assert.equal(f.owned.size,0);assert.doesNotMatch(JSON.stringify(value),/PRIVATE|replacement/);}
});
test('a public refusal or empty structure is an observation, without any accepted normalized quote',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});for(const page of [{state:'access-denied',evidence:null},{state:'challenge',evidence:null},{state:'ready',evidence:{readyState:'complete',controls:[],links:[],scripts:[],config:{nextData:false,nextRoot:false,envKeys:[]}}}]){const f=fixture();f.hooks.page=async()=>[{documentId:'original',result:page}];const value=await drive(t,f);assert.equal(value.outcome,'observed');assert.deepEqual(value.failureContext,{status:'captured',page});assert.equal(Object.hasOwn(value,'properties'),false);}
});
test('hung or rejected capture is attempted once and late results cannot mutate final output',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});for(const hung of [true,false]){const f=fixture();let resolve!:(rows:any[])=>void;f.hooks.page=()=>hung?new Promise(yes=>{resolve=yes;}):Promise.reject(Error('PRIVATE MESSAGE'));const value=await drive(t,f);assert.equal(value.outcome,hung?'timeout':'context-unavailable');assert.equal(value.failureContext?.status,hung?'timeout':'read-failed');assert.equal(f.calls.filter(v=>v==='context').length,1);assert.equal(f.owned.size,0);assert.doesNotMatch(JSON.stringify(value),/PRIVATE/);if(hung){const saved=JSON.stringify(value),count=f.calls.length;resolve([{documentId:'original',result:contextPage()}]);await flush();assert.equal(JSON.stringify(value),saved);assert.equal(f.calls.length,count);}}
});
test('cancellation in capture and failed cleanup clear evidence; a late blank creation is removed without navigation',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});const f=fixture(),controller=new AbortController();f.hooks.page=()=>new Promise(()=>{});const pending=f.run(controller.signal);await flush();assert.equal(f.calls.includes('context'),true);controller.abort();await flush();const value=await pending;assert.equal(value.outcome,'cancelled');assert.equal(value.failureContext,null);assert.equal(value.managedUrlVerified,false);assert.equal(f.owned.size,0);assert.ok(validMarriottPointsObservationResult(value,request));
 const broken=fixture();broken.hooks.remove=async()=>{throw Error('PRIVATE');};const failure=await drive(t,broken);assert.equal(failure.outcome,'cleanup-failed');assert.equal(failure.failureContext,null);assert.equal(failure.managedUrlVerified,false);assert.equal(failure.cleanupComplete,false);
 const late=fixture(),abort=new AbortController(),create=late.hooks.create;let resolve!:(tab:HotelTab)=>void;late.hooks.create=()=>new Promise(yes=>{resolve=yes as typeof resolve;});const run=late.run(abort.signal);await flush();abort.abort();await flush();resolve(await create());await flush();const cancelled=await run;assert.equal(cancelled.outcome,'cancelled');assert.equal(cancelled.cleanupComplete,true);assert.equal(late.owned.size,0);assert.equal(late.calls.includes('navigate'),false);
});
test('invalid requests and missing browser or permission cannot navigate a provider tab',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});for(const mode of ['permission','browser']){const f=fixture();if(mode==='permission')f.hooks.permission=async()=>false;else f.hooks.windows=async()=>[];const value=await drive(t,f);assert.equal(value.outcome,mode==='permission'?'permission-required':'browser-required');assert.equal(f.updates.length,0);assert.equal(f.calls.includes('create'),false);}
 const f=fixture();for(const value of [{...request,url:points},{...request,nonce:'bad'},{...request,query:{...request.query,payment:'cash'}},{...request,query:{...request.query,adults:0}},{...request,query:{...request.query,children:1}},{...request,query:{...request.query,checkIn:undefined}}]){assert.equal(validMarriottPointsObservationRequest(value),false);await assert.rejects(performMarriottPointsObservation(value as any,f.api,new AbortController().signal));}assert.deepEqual(f.calls,[]);
});
test('closed result rejects query mismatch, false evidence claims, unsafe context, unknown fields and nonfinite bounds',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});const good=await drive(t,fixture());
 for(const patch of [{url:points},{amount:120000},{elapsedMs:Infinity},{elapsedMs:160001},{elapsedMs:-1},{query:{...request.query,adults:3}},{query:{...request.query,payment:'cash'}},{failureContext:null},{failureContext:{status:'captured',page:{state:'ready',evidence:{secret:'PRIVATE'}}}},{managedUrlVerified:false},{cleanupComplete:false},{outcome:'ready'},{outcome:'cancelled',stage:'cleanup'},{stage:'capture'},{profile:'other'}])assert.equal(validMarriottPointsObservationResult({...good,...patch},request),false,JSON.stringify(patch));
 const failed={...good,outcome:'timeout',stage:'capture',failureContext:{status:'timeout',page:null}};assert.ok(validMarriottPointsObservationResult(failed,request));assert.equal(validMarriottPointsObservationResult({...failed,failureContext:{status:'read-failed',page:null}},request),false);assert.equal(validMarriottPointsObservationResult({...failed,managedUrlVerified:false},request),false);
});
test('separate bundled worker authenticates its version and accepts one strict points request only',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout','setInterval'],now:10000});const f=fixture(),instances:any[]=[];
 class Socket {static OPEN=1;readyState=1;sent:any[]=[];onopen?:()=>void;onclose?:()=>void;onmessage?:(event:{data:string})=>void;onerror?:()=>void;constructor(readonly url:string){instances.push(this);}send(value:string){this.sent.push(JSON.parse(value));}}
 const bundle=buildSync({entryPoints:[fileURLToPath(new URL('./marriott-points-observation-worker.ts',import.meta.url))],bundle:true,write:false,platform:'browser',format:'iife',target:'chrome120',logLevel:'silent'});
 const context=vm.createContext({chrome:f.api,WebSocket:Socket,BRIDGE:{url:'ws://127.0.0.1:8123/browser',token:'a'.repeat(64)},importScripts:(name:string)=>assert.equal(name,'config.js'),URL,URLSearchParams,TextEncoder,AbortController,Date,setTimeout,clearTimeout,setInterval,clearInterval,console});vm.runInContext(bundle.outputFiles[0]!.text,context);
 const ws=instances[0] as Socket;assert.equal(instances.length,1);ws.onopen!();assert.deepEqual([...ws.sent],[{type:'marriott-points-observation-hello',version:1,token:'a'.repeat(64)}]);
 const send=(value:unknown)=>ws.onmessage!({data:JSON.stringify(value)}),run={type:'probe-run',id:request.nonce,source:request.source,profile:request.profile,query:request.query};
 send(run);await flush();assert.equal(f.updates.length,0);send({type:'probe-ready'});
 send({...run,query:{...request.query,payment:'cash'}});send({...run,url:points});send({...run,id:'bad'});await flush();assert.equal(f.updates.length,0);
 send(run);send(run);await flush();assert.equal(f.updates.length,1,JSON.stringify({calls:f.calls,sent:ws.sent}));assert.equal(f.calls.filter(v=>v==='context').length,1);const message=ws.sent.find(value=>value.type==='probe-result');assert.ok(message);assert.equal(message.id,request.nonce);assert.ok(validMarriottPointsObservationResult(message.result,request));assert.equal(message.result.outcome,'observed');assert.equal(f.owned.size,0);
});

test('ordinary final snapshot can prove cash after false hints, then native points proceeds',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});const f=fixture();let snapshots=0;
 f.hooks.snapshot=async()=>[{documentId:'original',result:++snapshots===1?{...cashPage(),status:'query-unverified',destinationProof:'missing',ratesParsed:false,readiness:{...cashPage().readiness,destination:'absent'},properties:[],candidateCount:0,propertyCount:0}:cashPage()}];
 f.hooks.hints=async()=>[{documentId:'original',result:{state:'sampled',destinationHint:f.calls.includes('submit'),rateHint:f.calls.includes('submit')}}];
 const value=await drive(t,f);assert.equal(value.outcome,'observed');assert.equal(value.cashStatus,'ready');assert.equal(snapshots,2);assert.equal(f.calls.filter(v=>v==='select-points').length,1);assert.ok(value.elapsedMs>=30000);assert.equal(f.updates.length,1);
});
test('full initial32s budget remains usable and55s parent cash deadline rejects late returns',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});let now=10000;t.mock.method(Date,'now',()=>now);const f=fixture();f.hooks.snapshot=async()=>{now+=31000;return [{documentId:'original',result:cashPage()}];};const value=await f.run();assert.equal(value.outcome,'observed');assert.equal(value.cashStatus,'ready');assert.equal(f.calls.filter(v=>v==='select-points').length,1);assert.ok(validMarriottPointsObservationResult(value,request));
 now=10000;t.mock.method(HotelTabs.prototype,'marriottPublicPrices',async()=>{now+=55000;return {page:cashPage(),pin:{documentId:'original',href:cash}} as any;});const late=fixture(),failure=await late.run();assert.equal(failure.outcome,'timeout');assert.equal(failure.cashStatus,null);assert.equal(late.calls.includes('select-points'),false);assert.ok(validMarriottPointsObservationResult(failure,request));
});

// Combined native points evidence: semantic acceptance, query classes and rendered labels.
const semanticHref=(()=>{const u=new URL(points);u.searchParams.set('t-start','2026-11-23');u.searchParams.set('t-end','2026-11-26');for(const name of ['searchType','sessionIdPRIVATE','x'.repeat(41),'ref12345678'])u.searchParams.append(name,name==='searchType'?'InCity':'secret');return u.href;})();
const managed=(value:any,key:string)=>value.pointsQuery.managed.find((entry:any)=>entry.key===key);
test('semantic points transition is accepted by query fields only, stays distinct from verified and never claims the managed URL',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});
 const f=fixture();afterSubmit(f,()=>f.changeURL(semanticHref));const value=await drive(t,f);
 assert.equal(value.outcome,'observed-semantic');assert.equal(value.stage,'complete');assert.equal(value.managedUrlVerified,false);assert.deepEqual(value.nativeActions,{selection:'confirmed',submission:'attempted',transition:'semantic'});assert.equal(value.transitionEvidence,null);
 assert.deepEqual(managed(value,'t-start'),{key:'t-start',valueClass:'date-like',value:'2026-11-23',formats:['YYYY-MM-DD']});assert.deepEqual(managed(value,'fromDate'),{key:'fromDate',valueClass:'date-like',value:'11/23/2026',formats:['MM/DD/YYYY','M/D/YYYY']});
 assert.deepEqual(managed(value,'useRewardsPoints'),{key:'useRewardsPoints',valueClass:'boolean',value:'true',formats:null});assert.deepEqual(value.pointsQuery!.added,{named:[{name:'searchType',valueClass:'other'}],unnamed:3});
 assert.deepEqual(value.pointsRendered,renderedEvidence());assert.equal(f.calls.filter(v=>v==='rendered').length,1);assert.ok(f.calls.indexOf('rendered')>f.calls.lastIndexOf('hints')&&f.calls.indexOf('rendered')<f.calls.indexOf('context'));
 assert.equal(f.calls.filter(v=>v==='submit').length,1);assert.equal(f.updates.length,1);assert.equal(f.owned.size,0);assert.doesNotMatch(JSON.stringify(value),/PRIVATE|secret|xxxxx|12345678|InCity|https?:/);
 // The strict managed URL still yields `observed`, now with its own query evidence.
 const strict=await drive(t,fixture());assert.equal(strict.outcome,'observed');assert.equal(strict.nativeActions.transition,'verified');assert.equal(strict.managedUrlVerified,true);assert.deepEqual(strict.pointsQuery!.added,{named:[],unnamed:0});assert.deepEqual(managed(strict,'t-start').formats,['MM/DD/YYYY','M/D/YYYY']);assert.deepEqual(strict.pointsRendered,renderedEvidence());
 // Semantic fields that differ from the cash URL, a repeated rewards flag, another path or hash still fail as url-mismatch.
 for(const href of [semanticHref.replace('numAdultsPerRoom=2','numAdultsPerRoom=1'),semanticHref.replace('roomCount=1','roomCount=2'),semanticHref.replace('lengthOfStay=3','lengthOfStay=4'),semanticHref.replace('Miami','Tampa'),semanticHref+'&useRewardsPoints=true',semanticHref.replace('useRewardsPoints=true','useRewardsPoints=false&x=1')]){
  assert.equal(marriottSemanticPointsUrl(href,cash,request.query),false,href);
  const g=fixture();afterSubmit(g,()=>g.changeURL(href));const failed=await drive(t,g);assert.equal(failed.outcome,'context-changed',href);assert.equal(failed.nativeActions.transition,'unverified');assert.equal(failed.pointsQuery,null);assert.equal(failed.pointsRendered,null);assert.equal(g.calls.includes('rendered'),false);
 }
 for(const href of [semanticHref.replace('/search/findHotels.mi','/search/other.mi'),semanticHref.replace('www.marriott.com','foreign.invalid'),semanticHref+'#bad',semanticHref.replace('?','?a=%20 b&'),semanticHref+'&k=1'.repeat(120),'not a url'])assert.equal(marriottSemanticPointsUrl(href,cash,request.query),false,href);
 assert.equal(marriottSemanticPointsUrl(semanticHref,cash,request.query),true);assert.equal(marriottSemanticPointsUrl(semanticHref+'#/0/',cash,request.query),true);
 // Later samples must keep satisfying the accepted rule.
 const later=fixture();const hints=later.hooks.pointsHints;afterSubmit(later,()=>later.changeURL(semanticHref));later.hooks.pointsHints=async()=>{later.changeURL(semanticHref.replace('roomCount=1','roomCount=2'));return hints();};
 const moved=await drive(t,later);assert.equal(moved.outcome,'context-changed');assert.equal(moved.stage,'readiness');assert.equal(moved.nativeActions.transition,'semantic');
});
test('query evidence keeps values only within grammar and names only when safe, capped and sorted',()=>{
 const u=new URL(points);u.searchParams.set('lengthOfStay','100');u.searchParams.set('roomCount','PRIVATE');u.searchParams.append('childrenCount','0');u.searchParams.set('fromDate','');u.searchParams.set('toDate','26/11/2026');u.searchParams.set('t-end','2026/11/26PRIVATE');
 for(let i=12;i>=0;i--)u.searchParams.append('k'+String(i).padStart(2,'0'),'1');
 for(const name of ['accessToken','userEmail','x-auth','nonceValue','signatureV2','pass word','a'.repeat(41),'n12345678'])u.searchParams.append(name,'PRIVATE');
 const value=marriottPointsQueryEvidence(u.href,cash,request.query);assert.ok(validMarriottPointsQueryEvidence(value));
 const get=(key:string)=>value.managed.find(entry=>entry.key===key);
 assert.deepEqual(get('lengthOfStay'),{key:'lengthOfStay',valueClass:'integer',value:null,formats:null});assert.deepEqual(get('roomCount'),{key:'roomCount',valueClass:'other',value:null,formats:null});assert.deepEqual(get('childrenCount'),{key:'childrenCount',valueClass:'repeated',value:null,formats:null});
 assert.deepEqual(get('fromDate'),{key:'fromDate',valueClass:'empty',value:null,formats:[]});assert.deepEqual(get('toDate'),{key:'toDate',valueClass:'date-like',value:'26/11/2026',formats:['DD/MM/YYYY']});assert.deepEqual(get('t-end'),{key:'t-end',valueClass:'other',value:null,formats:[]});
 assert.deepEqual(value.managed.map(entry=>entry.key),[...marriottTransitionManagedKeys]);
 assert.deepEqual(value.added.named.map(entry=>entry.name),Array.from({length:12},(_,i)=>'k'+String(i).padStart(2,'0')));assert.equal(value.added.unnamed,1+8);
 assert.doesNotMatch(JSON.stringify(value),/PRIVATE|Token|Email|auth|nonce|signature|aaaa|12345678/);
 for(const patch of [{added:{...value.added,named:[...value.added.named,{name:'k99',valueClass:'integer'}]}},{added:{named:[{name:'sessionId',valueClass:'other'}],unnamed:0}},{added:{named:[{name:'b',valueClass:'other'},{name:'a',valueClass:'other'}],unnamed:0}},{added:{named:[],unnamed:201}},
  {managed:value.managed.map(entry=>entry.key==='roomCount'?{...entry,value:'PRIVATE'}:entry)},{managed:value.managed.map(entry=>entry.key==='lengthOfStay'?{...entry,value:'100'}:entry)},{managed:value.managed.slice(1)},{managed:value.managed.map(entry=>entry.key==='toDate'?{...entry,formats:['MM/DD/YYYY','MM/DD/YYYY']}:entry)},{extra:1}])
  assert.equal(validMarriottPointsQueryEvidence({...value,...patch}),false,JSON.stringify(patch));
});
test('serialized rendered reader returns finite checks, public names and tokenized labels only',()=>{
 const bundle=buildSync({entryPoints:[fileURLToPath(new URL('./marriott-points-rendered-page.ts',import.meta.url))],bundle:true,write:false,platform:'browser',format:'iife',target:'chrome120',globalName:'kernel',logLevel:'silent'}),outer=vm.createContext({});vm.runInContext(bundle.outputFiles[0]!.text,outer);const source=vm.runInContext('kernel.marriottPointsRenderedPage.toString()',outer) as string;
 const html=`<input id="search-destination" name="destinationAddress.destination" type="text" aria-label="Destination" value="Miami, FL, USA">
  <button type="button">CHECK IN Mon, Nov 23</button><button type="button">CHECK OUT Fri, Nov 27</button><button id="rooms_and_guests_section" type="button">1 Room, 2 Guests</button>
  <main><article><button>JW Marriott Miami</button><a href="/search/availabilityCalendar.mi?propertyCode=MIAJW">From 60,000 Points / Night</a></article>
  <article><button>Member PRIVATE Hotel</button><a href="/search/availabilityCalendar.mi?propertyCode=B">Cash + Points 30,000 + $150 Ritzy</a></article>
  <article><a href="/search/availabilityCalendar.mi?propertyCode=C">Sold out</a></article></main>
  <div class="account"><a href="/search/availabilityCalendar.mi">PRIVATE 99,999 Points</a></div><footer>PRIVATE 1234567</footer>`;
 const dom=new JSDOM(html,{url:semanticHref,runScripts:'outside-only',pretendToBeVisual:true}),w=dom.window;
 try{Object.defineProperty(w.document,'readyState',{get:()=>'complete'});Object.defineProperty(w.Element.prototype,'getClientRects',{value:()=>[{width:100,height:20}]});
  const fn=vm.runInContext('('+source+')',dom.getInternalVMContext()),value=plain(fn(semanticHref,request.query,'evidence'));
  assert.deepEqual(value,{state:'read',evidence:{destination:'equal',checkIn:'equal',checkOut:'not-equal',guests:'equal',candidateCount:3,noNumberCount:1,truncated:false,candidates:[
   {name:'JW Marriott Miami',tokens:['from',60000,'points','/','night']},{name:null,tokens:['cash','+','points',30000,'+','$',150,'W']},{name:null,tokens:['W','W']}],
   // The account anchor lies outside <main>; anchor text never counts as a label or message.
   region:'main',anchorFamilies:{availabilityCalendar:3,property:0,search:0,other:0},unanchored:{count:0,truncated:false,labels:[]},messages:{noResults:0,unavailable:0}}});
  assert.ok(validMarriottPointsRenderedEvidence(value.evidence));assert.doesNotMatch(JSON.stringify(value),/PRIVATE|Member|Ritzy|99999|1234567|MIAJW|https?:/);
  // Continuity tolerates only the cash presentation pairs and #/0/; any other URL is a change.
  assert.equal(plain(fn(semanticHref+'#/0/',request.query,'evidence')).state,'read');
  for(const other of [points,semanticHref+'&view=map'])for(const mode of ['evidence','hints'])assert.deepEqual(plain(fn(other,request.query,mode)),{state:'context-changed'},other+mode);
  assert.deepEqual(plain(fn(semanticHref,request.query,'other')),{state:'context-changed'});
  assert.equal(plain(fn(semanticHref,{...request.query,destination:'Tampa, FL, USA',adults:1},'evidence')).evidence.destination,'not-equal');
 }finally{w.close();}
 const good=renderedEvidence();
 for(const patch of [{candidates:Array.from({length:11},()=>good.candidates[0])},{candidates:[{name:'Hotel',tokens:['PRIVATE']}]},{candidates:[{name:'Call 1234567',tokens:[]}]},{candidates:[{name:'Hotel',tokens:Array(25).fill(1)}]},{candidates:[{name:'Hotel',tokens:[Infinity]}]},{noNumberCount:2},{candidateCount:0},{destination:'maybe'},{extra:1}])
  assert.equal(validMarriottPointsRenderedEvidence({...good,...patch}),false,JSON.stringify(patch));
});
test('rendered evidence is optional within the reserve, guarded by the same pin and never an accepted quote',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});
 for(const [mode,outcome] of [['context-changed','context-changed'],['malformed','invalid-response'],['document','invalid-response'],['after-url','context-changed']] as const){
  const f=fixture();f.hooks.rendered=async()=>{if(mode==='after-url'){f.changeURL(points.replace('roomCount=1','roomCount=2'));return [{documentId:'original',result:{state:'read',evidence:renderedEvidence()}}];}return [{documentId:mode==='document'?'other':'original',result:mode==='context-changed'?{state:'context-changed'}:mode==='malformed'?{state:'read',evidence:{...renderedEvidence(),secret:'PRIVATE'}}:{state:'read',evidence:renderedEvidence()}}];};
  const value=await drive(t,f);assert.equal(value.outcome,outcome,mode);assert.equal(value.stage,'evidence',mode);assert.equal(value.pointsRendered,null);assert.notEqual(value.pointsQuery,null);assert.equal(f.calls.includes('context'),false);assert.equal(f.calls.filter(v=>v==='rendered').length,1);assert.equal(f.owned.size,0);assert.doesNotMatch(JSON.stringify(value),/PRIVATE|secret/);
 }
});
test('rendered evidence is skipped when the capture reserve plus one injection does not remain',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});let now=10000;t.mock.method(Date,'now',()=>now);
 for(const remaining of [20000,20500,21000]){now=10000;const f=fixture(),native=f.hooks.native;f.hooks.native=async mode=>{const rows=await native(mode);if(mode==='submit')now=160000-remaining;return rows;};const value=await f.run();assert.ok(validMarriottPointsObservationResult(value,request),JSON.stringify(value));assert.equal(value.outcome,'observed');assert.equal(f.calls.includes('rendered'),remaining>=20500);assert.equal(value.pointsRendered===null,remaining<20500);assert.equal(f.calls.filter(v=>v==='context').length,1);}
});
test('closed result keeps semantic, verified and evidence fields consistent',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});
 const f=fixture();afterSubmit(f,()=>f.changeURL(semanticHref));const semantic=await drive(t,f),verified=await drive(t,fixture());
 for(const patch of [{managedUrlVerified:true},{outcome:'observed'},{pointsQuery:null},{stage:'readiness'},{nativeActions:{...semantic.nativeActions,transition:'verified'}},{pointsQuery:{...semantic.pointsQuery,added:{named:[{name:'sessionId',valueClass:'other'}],unnamed:0}}},{pointsRendered:{...semantic.pointsRendered,candidates:[{name:'PRIVATE 1234567',tokens:[]}]}}])
  assert.equal(validMarriottPointsObservationResult({...semantic,...patch},request),false,JSON.stringify(patch));
 for(const patch of [{outcome:'observed-semantic'},{pointsQuery:null},{managedUrlVerified:false}])assert.equal(validMarriottPointsObservationResult({...verified,...patch},request),false,JSON.stringify(patch));
 const {pointsQuery:_q,...noQuery}=verified,{pointsRendered:_r,...noRendered}=verified;for(const old of [noQuery,noRendered])assert.equal(validMarriottPointsObservationResult(old,request),false);
 assert.ok(validMarriottPointsObservationResult({...verified,pointsRendered:null},request));
 assert.ok(validMarriottPointsObservationResult({...semantic,outcome:'cleanup-failed',stage:'cleanup',cleanupComplete:false,managedUrlVerified:false,failureContext:null},request));
});

test('near-limit context yields to query evidence within the total byte cap',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});
 const f=fixture(),large:any=contextPage();
 large.evidence.scripts=[];
 const bytes=(value:unknown)=>new TextEncoder().encode(JSON.stringify(value)).byteLength;
 for(let i=0;i<24;i++){
  const base='https://www.marriott.com/assets/'+i+'-';
  const remaining=23*1024-bytes({status:'captured',page:large})-3;
  if(remaining<base.length+3)break;
  const length=Math.min(1024,remaining);
  large.evidence.scripts.push(base+'x'.repeat(length-base.length-3)+'.js');
 }
 assert.ok(bytes({status:'captured',page:large})<=23*1024);
 assert.ok(bytes({status:'captured',page:large})>23*1024-20);
 f.hooks.page=async()=>[{documentId:'original',result:large}];
 const native=f.hooks.native;
 f.hooks.native=async mode=>{const rows=await native(mode);if(mode==='submit')f.changeURL(semanticHref+Array.from({length:12},(_,i)=>'&public'+String.fromCharCode(65+i)+'x'.repeat(30)+'=true').join(''));return rows;};
 f.hooks.rendered=async()=>[{documentId:'original',result:{state:'read',evidence:{destination:'equal',checkIn:'equal',checkOut:'equal',guests:'equal',candidateCount:10,noNumberCount:0,truncated:false,candidates:Array.from({length:10},()=>({name:'Hotel '+'x'.repeat(150),tokens:Array(24).fill('points')})),region:'main',anchorFamilies:{availabilityCalendar:10,property:0,search:0,other:0},unanchored:{count:0,truncated:false,labels:[]},messages:{noResults:0,unavailable:0}}}}];
 const value=await drive(t,f);
 assert.ok(['captured','omitted-size'].includes(value.failureContext?.status??''));assert.equal(value.outcome,value.failureContext?.status==='captured'?'observed-semantic':'context-unavailable');
 assert.equal(value.nativeActions.transition,'semantic');assert.ok(value.pointsQuery);assert.equal(value.pointsQuery.added.named.length,12);
 assert.equal(value.pointsRendered?.candidates.length,10);assert.ok(bytes(value)<=26*1024);assert.equal(value.cleanupComplete,true);
});

// Semantic pin continuity: exact href/document and read-only points hints.
const mobileHref=semanticHref+'&deviceType=mobile-web';
const afterSubmitPins=(t:any)=>{const original=HotelTabs.prototype.marriottDestinationDocument,comparators:unknown[]=[];let submitted=false;
 t.mock.method(HotelTabs.prototype,'marriottDestinationDocument',function(this:HotelTabs,...args:any[]){if(submitted&&args[2]==='final-pin')comparators.push(args[4]);return original.apply(this,args as any);});
 return {comparators,submit:()=>{submitted=true;}};};
test('semantic deviceType=mobile-web passes readiness, evidence and exact capture with read-only points hints',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});
 // The cash presentation comparator refuses this unchanged URL; the semantic path must not use it.
 assert.equal(marriottPublicPriceUrlsEquivalent(mobileHref,mobileHref),false);assert.equal(marriottSemanticPointsUrl(mobileHref,cash,request.query),true);
 const pins=afterSubmitPins(t),f=fixture();afterSubmit(f,()=>{pins.submit();f.changeURL(mobileHref);});const value=await drive(t,f);
 assert.equal(value.outcome,'observed-semantic');assert.equal(value.stage,'complete');assert.equal(value.managedUrlVerified,false);assert.equal(value.nativeActions.transition,'semantic');
 assert.deepEqual({...value.readiness,elapsedMs:0},{state:'ready',destinationHint:true,rateHint:true,elapsedMs:0,samples:1,reacquired:0,lastRestart:null,stop:null});assert.deepEqual(value.pointsRendered,renderedEvidence());assert.equal(value.failureContext?.status,'captured');
 assert.deepEqual(value.pointsQuery!.added.named,[{name:'deviceType',valueClass:'other'},{name:'searchType',valueClass:'other'}]);
 const after=f.calls.slice(f.calls.indexOf('submit'));assert.equal(after.includes('hints'),false);assert.deepEqual(after.filter(v=>['points-hints','rendered','context'].includes(v)),['points-hints','rendered','context']);
 assert.ok(pins.comparators.length>=3);assert.ok(pins.comparators.every(c=>c===undefined),'semantic pins use the exact default comparator');
 assert.equal(f.calls.filter(v=>v==='submit').length,1);assert.equal(f.calls.filter(v=>v==='select-points').length,1);assert.equal(f.updates.length,1);assert.equal(f.owned.size,0);assert.doesNotMatch(JSON.stringify(value),/mobile-web|PRIVATE|https?:/);
});
test('semantic evidence ends on any exact URL or document change; readiness re-pins the same settle passively',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});
 // `#/0/` is equivalent for the cash comparator and still semantically accepted; only exact continuity refuses it.
 assert.equal(marriottPublicPriceUrlsEquivalent(semanticHref,semanticHref+'#/0/'),true);assert.equal(marriottSemanticPointsUrl(semanticHref+'#/0/',cash,request.query),true);
 for(const [stage,change] of [['readiness','url'],['readiness','document'],['evidence','url'],['evidence','document']] as const){
  const f=fixture();afterSubmit(f,()=>f.changeURL(semanticHref));
  const mutate=()=>{if(change==='url')f.changeURL(semanticHref+'#/0/');else f.replace();};
  if(stage==='readiness'){const hints=f.hooks.pointsHints;f.hooks.pointsHints=async()=>{const rows=await hints();mutate();return rows;};}
  else{const rendered=f.hooks.rendered;f.hooks.rendered=async()=>{const rows=await rendered();mutate();return rows;};}
  const value=await drive(t,f);const name=stage+'-'+change;
  assert.equal(value.nativeActions.transition,'semantic',name);assert.equal(f.calls.filter(v=>v==='submit').length,1,name);assert.equal(f.calls.filter(v=>v==='select-points').length,1,name);assert.equal(f.updates.length,1,name);assert.equal(f.owned.size,0,name);
  if(stage==='evidence'){
   assert.equal(value.outcome,'context-changed',name);assert.equal(value.stage,'evidence',name);assert.equal(value.pointsRendered,null,name);assert.equal(value.failureContext,null,name);assert.equal(f.calls.includes('context'),false,name);assert.equal(f.calls.filter(v=>v==='rendered').length,1,name);
  }else{
   // The first sample is discarded; the re-pinned document gives one coherent ready observation.
   assert.equal(value.outcome,'observed-semantic',name);assert.equal(value.readiness!.state,'ready',name);assert.equal(value.readiness!.samples,1,name);assert.equal(value.readiness!.reacquired,1,name);
   assert.equal(value.readiness!.lastRestart,change==='url'?'href-changed':'document-replaced',name);assert.equal(value.readiness!.stop,null,name);
   assert.equal(f.calls.filter(v=>v==='points-hints').length,2,name);assert.equal(f.calls.filter(v=>v==='rendered').length,1,name);assert.equal(f.calls.filter(v=>v==='context').length,1,name);
  }
  assert.doesNotMatch(JSON.stringify(value),/replacement|https?:|PRIVATE/,name);
 }
 // Unready samples keep the same 15s window and 30-sample bound; expiry is an honest
 // timeout at readiness with no evidence or capture of the unready page (no
 // destination shown, so no expired diagnostic either).
 const slow=fixture();afterSubmit(slow,()=>slow.changeURL(semanticHref));slow.hooks.pointsHints=async()=>[{documentId:'original',result:{state:'sampled',destinationHint:false,rateHint:false}}];
 const expired=await drive(t,slow);assert.equal(expired.outcome,'timeout');assert.equal(expired.stage,'readiness');assert.equal(expired.readiness!.state,'expired');assert.equal(expired.readiness!.elapsedMs,15000);assert.ok(expired.readiness!.samples<=30);assert.equal(expired.readiness!.reacquired,0);
 assert.equal(slow.calls.includes('rendered'),false);assert.equal(slow.calls.includes('context'),false);assert.equal(expired.pointsRendered,null);assert.equal(expired.failureContext,null);assert.equal(expired.expiredDiagnostic,null);
});
test('every redundant date field must carry the requested date in its observed format',()=>{
 assert.equal(marriottSemanticPointsUrl(semanticHref,cash,request.query),true);
 const dates:[string,string,string][]=[['fromDate','11/23/2026','2026-11-23'],['fromDateDefaultFormat','11/23/2026','11/24/2026'],['t-start','2026-11-23','11/23/2026'],['toDate','11/26/2026','11/27/2026'],['toDateDefaultFormat','11/26/2026','2026-11-26'],['fromToDate_submit','11/26/2026','11/25/2026'],['t-end','2026-11-26','2026-11-27']];
 for(const [key,good,wrong] of dates){
  const at=(mutate:(u:URL)=>void)=>{const u=new URL(semanticHref);mutate(u);return u.href;};
  assert.equal(new URL(semanticHref).searchParams.get(key),good,key);
  for(const href of [at(u=>u.searchParams.set(key,wrong)),at(u=>u.searchParams.delete(key)),at(u=>u.searchParams.append(key,good)),at(u=>u.searchParams.set(key,''))])assert.equal(marriottSemanticPointsUrl(href,cash,request.query),false,key+' '+href);
 }
 // The old managed points URL keeps its own strict matcher; the semantic rule needs ISO t-start/t-end.
 assert.equal(marriottSemanticPointsUrl(points,cash,request.query),false);assert.equal(matchesMarriottPointsObservationUrl(points,request.query),true);
 assert.equal(marriottSemanticPointsUrl(semanticHref,cash,{...request.query,checkIn:'2026-11-24'}),false);assert.equal(marriottSemanticPointsUrl(semanticHref,cash,{...request.query,payment:'cash'} as any),false);
});
test('a stale contradictory date field fails the transition before readiness',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});
 const f=fixture();afterSubmit(f,()=>f.changeURL(semanticHref.replace('fromDateDefaultFormat=11%2F23%2F2026','fromDateDefaultFormat=11%2F20%2F2026')));const value=await drive(t,f);
 assert.equal(value.outcome,'context-changed');assert.equal(value.stage,'transition');assert.equal(value.nativeActions.transition,'unverified');assert.equal(value.readiness,null);assert.equal(f.calls.includes('points-hints'),false);
});
test('readiness reacquisition recovers only observed settles and stops on everything else',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});
 const run=async(setup:(f:ReturnType<typeof fixture>)=>void)=>{const f=fixture();afterSubmit(f,()=>f.changeURL(semanticHref));setup(f);const value=await drive(t,f);
  assert.equal(f.calls.filter(v=>v==='submit').length,1);assert.equal(f.calls.filter(v=>v==='select-points').length,1);assert.equal(f.calls.filter(v=>v==='confirm-points').length,1);assert.equal(f.updates.length,1);assert.equal(f.owned.size,0);
  assert.doesNotMatch(JSON.stringify(value),/PRIVATE|replacement|https?:|sign-in|foreign/);return {f,value};};
 const once=(f:ReturnType<typeof fixture>,effect:()=>void)=>{const hints=f.hooks.pointsHints;let n=0;f.hooks.pointsHints=async()=>{const rows=await hints();if(++n===1)effect();return rows;};};
 // Query evidence is recomputed for the final ready pin only.
 {const {value}=await run(f=>once(f,()=>f.changeURL(semanticHref+'&reacquiredView=list')));
  assert.equal(value.outcome,'observed-semantic');assert.equal(value.readiness!.lastRestart,'href-changed');assert.ok(value.pointsQuery!.added.named.some(entry=>entry.name==='reacquiredView'));}
 {const {value}=await run(f=>once(f,()=>{}));assert.equal(value.readiness!.reacquired,0);assert.equal(value.pointsQuery!.added.named.some(entry=>entry.name==='reacquiredView'),false);}
 // A pending navigation (no document yet) is waited for, then re-pinned.
 {const {value}=await run(f=>{const get=f.hooks.get;let pending=0;once(f,()=>{pending=2;});f.hooks.get=async id=>{const tab=await get(id);return pending>0&&pending--?{...tab,pendingUrl:semanticHref}:tab;};});
  assert.equal(value.outcome,'observed-semantic');assert.equal(value.readiness!.lastRestart,'document-absent');assert.equal(value.readiness!.reacquired,1);}
 // An injection failure recovers only on a demonstrably different document.
 {const {value}=await run(f=>{let n=0;const hints=f.hooks.pointsHints;f.hooks.pointsHints=async()=>{if(++n===1){f.replace();throw Error('PRIVATE');}return hints();};});
  assert.equal(value.outcome,'observed-semantic');assert.equal(value.readiness!.lastRestart,'document-replaced');}
 for(const moved of [false,true]){const {f,value}=await run(f=>{let n=0;const hints=f.hooks.pointsHints;f.hooks.pointsHints=async()=>{if(++n===1){if(moved)f.changeURL(semanticHref+'#/0/');throw Error('PRIVATE');}return hints();};});
  assert.equal(value.outcome,'network-error');assert.equal(value.stage,'readiness');assert.equal(value.readiness!.stop,'script-failure');assert.equal(value.readiness!.reacquired,0);assert.equal(f.calls.filter(v=>v==='points-hints').length,1);assert.equal(f.calls.includes('rendered'),false);assert.equal(f.calls.includes('context'),false);}
 // A page signal on an unchanged pin is not a settle.
 {const {f,value}=await run(f=>{f.hooks.pointsHints=async()=>[{documentId:'original',result:{state:'context-changed'}}];});
  assert.equal(value.outcome,'context-changed');assert.equal(value.readiness!.stop,'unconfirmed-change');assert.equal(value.readiness!.reacquired,0);assert.equal(f.calls.filter(v=>v==='points-hints').length,1);}
 // Reversion to cash, a sign-in page, wrong dates or occupancy stop immediately; another origin is a fatal pin reason.
 for(const [href,stop] of [[cash,'cash-reverted'],['https://www.marriott.com/sign-in.mi?returnTo=PRIVATE','acceptor-rejected'],[semanticHref.replace('t-end=2026-11-26','t-end=2026-11-27'),'acceptor-rejected'],[semanticHref.replace('numAdultsPerRoom=2','numAdultsPerRoom=1'),'acceptor-rejected'],['https://foreign.invalid/PRIVATE','flow-error']] as const){
  const {f,value}=await run(f=>once(f,()=>f.changeURL(href)));
  assert.equal(value.outcome,'context-changed',stop);assert.equal(value.stage,'readiness',stop);assert.equal(value.readiness!.stop,stop,stop);assert.equal(value.readiness!.reacquired,0,stop);assert.equal(f.calls.includes('rendered'),false,stop);assert.equal(f.calls.includes('context'),false,stop);
 }
 // A settle that never ends is cut off after three reacquisitions.
 {const {f,value}=await run(f=>{const hints=f.hooks.pointsHints;let n=0;f.hooks.pointsHints=async()=>{const rows=await hints();f.changeURL(semanticHref+'&settle='+(++n));return rows;};});
  assert.equal(value.outcome,'context-changed');assert.equal(value.readiness!.stop,'restart-limit');assert.equal(value.readiness!.reacquired,3);assert.equal(f.calls.filter(v=>v==='points-hints').length,4);assert.equal(f.calls.includes('rendered'),false);}
});
test('verified readiness cannot switch to a semantic-only document',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});
 const f=fixture();let n=0;const hints=f.hooks.hints;f.hooks.hints=async()=>{const rows=await hints();if(f.calls.includes('submit')&&++n===1)f.changeURL(semanticHref);return rows;};
 const value=await drive(t,f);assert.equal(value.outcome,'context-changed');assert.equal(value.stage,'readiness');assert.equal(value.nativeActions.transition,'verified');assert.equal(value.readiness!.stop,'acceptor-rejected');assert.equal(f.calls.includes('context'),false);
});
test('strict points hints schema exports two booleans only and refuses any other shape',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});
 for(const value of [{state:'sampled',destinationHint:true,rateHint:false},{state:'context-changed'}])assert.ok(validMarriottPointsRenderedPageResult(value,'hints'),JSON.stringify(value));
 for(const value of [{state:'sampled',destinationHint:true,rateHint:true,label:'PRIVATE'},{state:'sampled',destinationHint:'yes',rateHint:true},{state:'sampled',destinationHint:true},{state:'read',evidence:renderedEvidence()},{state:'context-changed',detail:'PRIVATE'},{state:'ready'},null,[],'sampled'])
  assert.equal(validMarriottPointsRenderedPageResult(value,'hints'),false,JSON.stringify(value));
 assert.equal(validMarriottPointsRenderedPageResult({state:'sampled',destinationHint:true,rateHint:true},'evidence'),false);assert.ok(validMarriottPointsRenderedPageResult({state:'read',evidence:renderedEvidence()},'evidence'));
 for(const [result,outcome] of [[{state:'sampled',destinationHint:true,rateHint:true,label:'PRIVATE'},'invalid-response'],[{state:'sampled',destinationHint:1,rateHint:true},'invalid-response'],[{state:'read',evidence:renderedEvidence()},'invalid-response'],[{state:'context-changed'},'context-changed']] as const){
  const f=fixture();afterSubmit(f,()=>f.changeURL(semanticHref));f.hooks.pointsHints=async()=>[{documentId:'original',result}];const value=await drive(t,f);
  assert.equal(value.outcome,outcome);assert.equal(value.stage,'readiness');assert.equal(f.calls.includes('rendered'),false);assert.equal(f.calls.includes('context'),false);assert.doesNotMatch(JSON.stringify(value),/PRIVATE/);
 }
 // The serialized hints mode never reads the destination value or any label text.
 const bundle=buildSync({entryPoints:[fileURLToPath(new URL('./marriott-points-rendered-page.ts',import.meta.url))],bundle:true,write:false,platform:'browser',format:'iife',target:'chrome120',globalName:'kernel',logLevel:'silent'}),outer=vm.createContext({});vm.runInContext(bundle.outputFiles[0]!.text,outer);const source=vm.runInContext('kernel.marriottPointsRenderedPage.toString()',outer) as string;
 const dom=new JSDOM('<input id="search-destination" name="destinationAddress.destination" type="text" aria-label="Destination" value="PRIVATE"><article><button>PRIVATE Hotel</button><a href="/search/availabilityCalendar.mi">PRIVATE 60,000 Points</a></article>',{url:mobileHref,runScripts:'outside-only',pretendToBeVisual:true}),w=dom.window;
 try{Object.defineProperty(w.document,'readyState',{get:()=>'complete'});Object.defineProperty(w.Element.prototype,'getClientRects',{value:()=>[{width:100,height:20}]});Object.defineProperty(w.HTMLInputElement.prototype,'value',{get:()=>{throw Error('Input value accessed');}});Object.defineProperty(w.Node.prototype,'nodeValue',{get:()=>{throw Error('Text accessed');}});
  const fn=vm.runInContext('('+source+')',dom.getInternalVMContext()),value=plain(fn(mobileHref,request.query,'hints'));
  assert.deepEqual(value,{state:'sampled',destinationHint:true,rateHint:true});assert.ok(validMarriottPointsRenderedPageResult(value,'hints'));
  w.document.querySelector('a')!.setAttribute('href','/account/rates');w.document.querySelector('input')!.setAttribute('hidden','');assert.deepEqual(plain(fn(mobileHref,request.query,'hints')),{state:'sampled',destinationHint:false,rateHint:false});
 }finally{w.close();}
});
test('verified points path keeps the ordinary cash hints and cash comparator, unchanged',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});
 const pins=afterSubmitPins(t),f=fixture(),native=f.hooks.native;f.hooks.native=async mode=>{const rows=await native(mode);if(mode==='submit')pins.submit();return rows;};const value=await drive(t,f);
 assert.equal(value.outcome,'observed');assert.equal(value.managedUrlVerified,true);assert.equal(value.nativeActions.transition,'verified');
 const after=f.calls.slice(f.calls.indexOf('submit'));assert.equal(after.includes('points-hints'),false);assert.deepEqual(after.filter(v=>['hints','rendered','context'].includes(v)),['hints','rendered','context']);
 assert.ok(pins.comparators.length>=3);assert.ok(pins.comparators.every(c=>c===marriottPublicPriceUrlsEquivalent),'verified pins keep the cash comparator');
});

// Expired-readiness diagnostic: destination shown, no rate anchor, exact last coherent pin.
const layoutEvidence=()=>({...renderedEvidence(),candidateCount:0,candidates:[],anchorFamilies:{availabilityCalendar:0,property:2,search:0,other:1},unanchored:{count:1,truncated:false,labels:[[60000,'points','/','night']] as any[][]},messages:{noResults:0,unavailable:0}});
const expiring=(f:ReturnType<typeof fixture>)=>{afterSubmit(f,()=>f.changeURL(semanticHref));f.hooks.pointsHints=async()=>[{documentId:'original',result:{state:'sampled',destinationHint:true,rateHint:false}}];f.hooks.rendered=async()=>[{documentId:'original',result:{state:'read',evidence:layoutEvidence()}}];};
test('a coherent expiry with the destination shown captures layout evidence beside an honest readiness timeout',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});
 const f=fixture();expiring(f);const value=await drive(t,f);
 assert.equal(value.outcome,'timeout');assert.equal(value.stage,'readiness');assert.equal(value.readiness!.state,'expired');assert.equal(value.readiness!.stop,null);assert.ok(value.readiness!.samples>=1);
 assert.equal(value.pointsRendered,null);assert.equal(value.failureContext,null);assert.equal(value.nativeActions.transition,'semantic');
 assert.equal(value.expiredDiagnostic!.status,'captured');assert.deepEqual(value.expiredDiagnostic!.rendered,layoutEvidence());assert.equal(value.expiredDiagnostic!.context!.status,'captured');
 assert.equal(f.calls.filter(v=>v==='rendered').length,1);assert.equal(f.calls.filter(v=>v==='context').length,1);assert.ok(f.calls.lastIndexOf('points-hints')<f.calls.indexOf('rendered'));
 for(const action of ['select-points','confirm-points','submit'])assert.equal(f.calls.filter(v=>v===action).length,1,action);assert.equal(f.updates.length,1);assert.equal(f.owned.size,0);
 assert.doesNotMatch(JSON.stringify(value),/PRIVATE|https?:|documentId/);
 // It never stands beside success fields or other states, and stays closed.
 const d=value.expiredDiagnostic!;
 for(const patch of [{outcome:'observed-semantic'},{outcome:'context-changed'},{stage:'evidence'},{stage:'capture'},{pointsRendered:d.rendered},{failureContext:d.context},{readiness:{...value.readiness,stop:'flow-error',state:'waiting'}},{readiness:{...value.readiness,destinationHint:false}},
  {expiredDiagnostic:{...d,context:null}},{expiredDiagnostic:{...d,status:'pin-changed'}},{expiredDiagnostic:{status:'skipped-pin',rendered:d.rendered,context:null}},{expiredDiagnostic:{...d,extra:1}},{expiredDiagnostic:{...d,status:'PRIVATE'}},{expiredDiagnostic:{...d,context:{status:'read-failed',page:null}}},
  {outcome:'cleanup-failed',stage:'cleanup',cleanupComplete:false}])
  assert.equal(validMarriottPointsObservationResult({...value,...patch},request),false,JSON.stringify(patch).slice(0,120));
 for(const ok of [{status:'omitted-size',rendered:d.rendered,context:null},{status:'skipped-reserve',rendered:null,context:null},{status:'timeout',rendered:null,context:null}])assert.ok(validMarriottPointsObservationResult({...value,expiredDiagnostic:ok},request),ok.status);
});
test('the expired diagnostic keeps nothing partial and never re-pins',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});
 const check=(f:ReturnType<typeof fixture>,value:any,status:string)=>{assert.equal(value.outcome,'timeout',status);assert.equal(value.stage,'readiness',status);assert.deepEqual(value.expiredDiagnostic,{status,rendered:null,context:null},status);assert.equal(value.readiness!.reacquired,0,status);assert.equal(f.calls.filter(v=>v==='submit').length,1,status);assert.equal(f.updates.length,1,status);assert.doesNotMatch(JSON.stringify(value),/PRIVATE|replacement/,status);};
 // The document changes after the last coherent sample: no read at all.
 {const f=fixture();expiring(f);let first:number|undefined;const hints=f.hooks.pointsHints;f.hooks.pointsHints=async()=>{first??=Date.now();return hints();};const pin=f.hooks.pin;
  f.hooks.pin=async()=>{if(first!==undefined&&Date.now()>=first+15000)f.replace();return pin();};
  const value=await drive(t,f);check(f,value,'skipped-pin');assert.equal(f.calls.includes('rendered'),false);assert.equal(f.calls.includes('context'),false);}
 // A changed rendered read or a malformed one drops everything before the context.
 for(const [result,status] of [[{state:'context-changed'},'pin-changed'],[{state:'read',evidence:{...layoutEvidence(),secret:'PRIVATE'}},'read-failed'],[{state:'read',evidence:{...layoutEvidence(),region:'absent'}},'read-failed']] as const){
  const f=fixture();expiring(f);f.hooks.rendered=async()=>[{documentId:'original',result}];const value=await drive(t,f);check(f,value,status);assert.equal(f.calls.includes('context'),false,status);}
 // A context capture that sees the pin change also discards the rendered read.
 {const f=fixture();expiring(f);const page=f.hooks.page;f.hooks.page=async()=>{f.changeURL(semanticHref+'#/0/');return page();};const value=await drive(t,f);check(f,value,'pin-changed');assert.equal(f.calls.filter(v=>v==='context').length,1);}
 {const f=fixture();expiring(f);f.hooks.page=()=>Promise.reject(Error('PRIVATE'));const value=await drive(t,f);check(f,value,'read-failed');}
});
test('the expired diagnostic needs a coherent unstopped expiry with the destination shown',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});
 for(const [name,hint] of [['no-destination',{state:'sampled',destinationHint:false,rateHint:false}],['changed',{state:'context-changed'}]] as const){
  const f=fixture();expiring(f);f.hooks.pointsHints=async()=>[{documentId:'original',result:hint}];const value=await drive(t,f);
  assert.equal(value.expiredDiagnostic,null,name);assert.equal(f.calls.includes('rendered'),false,name);assert.equal(f.calls.includes('context'),false,name);
 }
 // Cancellation during the capture clears it.
 const f=fixture(),abort=new AbortController();expiring(f);f.hooks.page=()=>new Promise(()=>{});
 let done=false;const pending=f.run(abort.signal).finally(()=>{done=true;});for(let i=0;i<750&&!f.calls.includes('context');i++){await flush();t.mock.timers.tick(250);}
 assert.ok(f.calls.includes('context'));abort.abort();await flush();const value=await pending;assert.ok(done);assert.equal(value.outcome,'cancelled');assert.equal(value.expiredDiagnostic,null);assert.ok(validMarriottPointsObservationResult(value,request));assert.equal(f.owned.size,0);
});
test('near-limit expired context is dropped first, keeping layout evidence within the cap',async t=>{
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});
 const f=fixture(),large:any=contextPage();large.evidence.scripts=[];const bytes=(value:unknown)=>new TextEncoder().encode(JSON.stringify(value)).byteLength;
 for(let i=0;i<24;i++){const base='https://www.marriott.com/assets/'+i+'-',remaining=23*1024-bytes({status:'captured',page:large})-3;if(remaining<base.length+3)break;large.evidence.scripts.push(base+'x'.repeat(Math.min(1024,remaining)-base.length-3)+'.js');}
 expiring(f);f.hooks.page=async()=>[{documentId:'original',result:large}];
 const wide={...layoutEvidence(),unanchored:{count:10,truncated:false,labels:Array.from({length:10},()=>Array(24).fill('points'))}};f.hooks.rendered=async()=>[{documentId:'original',result:{state:'read',evidence:wide}}];
 const value=await drive(t,f);assert.ok(['captured','omitted-size'].includes(value.expiredDiagnostic!.status));assert.ok(bytes(value)<=26*1024);
 if(value.expiredDiagnostic!.status==='omitted-size'){assert.equal(value.expiredDiagnostic!.context,null);assert.ok(value.expiredDiagnostic!.rendered);}
 assert.equal(value.outcome,'timeout');
});
test('rendered layout evidence reads only the main region, fixed families and tokens, never navigation or account text',()=>{
 const bundle=buildSync({entryPoints:[fileURLToPath(new URL('./marriott-points-rendered-page.ts',import.meta.url))],bundle:true,write:false,platform:'browser',format:'iife',target:'chrome120',globalName:'kernel',logLevel:'silent'}),outer=vm.createContext({});vm.runInContext(bundle.outputFiles[0]!.text,outer);const source=vm.runInContext('kernel.marriottPointsRenderedPage.toString()',outer) as string;
 const body=`<header><div>77,777 Points</div></header><input id="search-destination" name="destinationAddress.destination" type="text" aria-label="Destination" value="Miami, FL, USA">
  <section><nav><a href="/offers/PRIVATE">Offers</a><div>99,999 Points</div></nav>
  <article><div>60,000 <span>Points / Night</span></div><button>Cash + Points 30,000 + $150</button><a href="/en-us/hotels/miajw-PRIVATE/overview/">View hotel</a><span>Sold out</span></article>
  <article><a href="/search/findHotels.mi?PRIVATE=1">Search</a><a href="/offers/PRIVATE">Deals</a><a href="https://foreign.invalid/hotels/x">Foreign</a></article>
  <div role="status">No hotels found</div><div class="account">88,888 Points</div></section><footer>66,666 Points</footer>`;
 const run=(html:string)=>{const dom=new JSDOM(html,{url:semanticHref,runScripts:'outside-only',pretendToBeVisual:true}),w=dom.window;
  try{Object.defineProperty(w.document,'readyState',{get:()=>'complete'});Object.defineProperty(w.Element.prototype,'getClientRects',{value:()=>[{width:100,height:20}]});
   const fn=vm.runInContext('('+source+')',dom.getInternalVMContext());return plain(fn(semanticHref,request.query,'evidence'));}finally{w.close();}};
 const withMain=run(body.replace('<section>','<main><section>').replace('</section><footer>','</section></main><footer>'));
 assert.equal(withMain.state,'read');const e=withMain.evidence;assert.ok(validMarriottPointsRenderedEvidence(e));
 assert.equal(e.region,'main');assert.deepEqual(e.anchorFamilies,{availabilityCalendar:0,property:1,search:1,other:1});
 assert.deepEqual(e.unanchored,{count:2,truncated:false,labels:[[60000,'points','/','night'],['cash','+','points',30000,'+','$',150]]});
 assert.deepEqual(e.messages,{noResults:1,unavailable:1});assert.equal(e.candidateCount,0);
 assert.doesNotMatch(JSON.stringify(withMain),/PRIVATE|hotels\/|offers|foreign|Sold|found|77777|88888|99999|66666|https?:/i);
 // Without one concrete <main> region nothing counts as results: unverified zeros.
 for(const html of [body,body.replace('<section>','<main><section>').replace('</section><footer>','</section></main><main></main><footer>')]){
  const absent=run(html).evidence;assert.equal(absent.region,'absent');assert.deepEqual(absent.anchorFamilies,{availabilityCalendar:0,property:0,search:0,other:0});assert.deepEqual(absent.unanchored,{count:0,truncated:false,labels:[]});assert.deepEqual(absent.messages,{noResults:0,unavailable:0});
 }
 const split=run('<main><div><span>60,000</span><span>Points / Night</span></div><article><a href="/hotels/example">50,000 Points</a>Sold out</article><div><nav>44,444 Points</nav></div></main>').evidence;
 assert.deepEqual(split.unanchored,{count:1,truncated:false,labels:[[60000,'points','/','night']]});assert.deepEqual(split.messages,{noResults:0,unavailable:0});
 const good=layoutEvidence();
 for(const patch of [{region:'absent'},{region:'other'},{anchorFamilies:{...good.anchorFamilies,account:1}},{anchorFamilies:{...good.anchorFamilies,other:2049}},{unanchored:{...good.unanchored,labels:Array(11).fill([1])}},{unanchored:{count:0,truncated:false,labels:[[1]]}},
  {unanchored:{...good.unanchored,labels:[['PRIVATE']]}},{unanchored:{...good.unanchored,extra:1}},{messages:{noResults:51,unavailable:0}},{messages:{noResults:0}},{unanchored:undefined}])
  assert.equal(validMarriottPointsRenderedEvidence({...good,...patch}),false,JSON.stringify(patch));
});
