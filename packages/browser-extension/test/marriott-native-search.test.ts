import test from 'node:test';
import assert from 'node:assert/strict';
import {marriottNativeSearchAction,marriottNativeSearchVersion,emptyMarriottNativeSearch,validMarriottNativeSearchRequest,validMarriottNativeSearchResult,marriottNativeSearchMatchesRequest,type MarriottNativeSearchRequest,type MarriottNativeSearchPageResult} from '../src/hotel/marriott-native-search-protocol.js';
import {projectMarriottUrl,validMarriottUrlContract} from '../src/hotel/marriott-native-search-url.js';
import {performMarriottNativeSearch} from '../src/hotel/marriott-native-search-flow.js';
import {marriottDestinationPage} from '../src/hotel/marriott-destination-page.js';
import {hotelDiscoveryPage,type HotelEntryPageResult} from '../src/hotel/discovery-page.js';
import {hotelEntryDocument,type HotelBrowserApi,type HotelTab} from '../src/hotel/tabs.js';
const label='MiamiFL, USA',request:MarriottNativeSearchRequest={source:'marriott',profile:'synthetic',action:marriottNativeSearchAction,destination:'Miami',optionLabel:label};
const page=():HotelEntryPageResult=>({state:'ready',evidence:{readyState:'complete',controls:[{tag:'input',type:'text',name:null,id:null,role:null,testId:null,label:'date-picker',relevance:'search'}],links:[],scripts:[],config:{nextData:false,nextRoot:false,envKeys:[]},pageText:[{kind:'heading',text:'Public hotel prices'}]}});
function fixture(){
 const tabs=new Map<number,HotelTab>([[1,{id:1,url:'https://unrelated.example/'}]]),injections:any[]=[],updates:unknown[]=[],created=new Set<any>();
 const hooks={allowed:true,doc:'original',pending:false,pin:()=>{},select:async():Promise<any>=>({outcome:'selection-verified',diagnostic:null}),submit:async():Promise<any>=>{hooks.doc='results';tabs.get(2)!.url='https://www.marriott.com/search/findHotels.mi?fromDate=2027-01-02&toDate=01%2F04%2F2027&destination='+encodeURIComponent(label)+'&token=never-export&opaque=eyJprivate';return {outcome:'submission-acknowledged',diagnostic:null};},read:async():Promise<any>=>page(),remove:async(id:number)=>{tabs.delete(id);}};
 const api:HotelBrowserApi={permissions:{contains:async()=>hooks.allowed},windows:{getAll:async()=>[{id:2,type:'normal'}],update:async()=>{throw Error('No focus');}},tabs:{onCreated:{addListener:fn=>created.add(fn),removeListener:fn=>created.delete(fn)},create:async options=>{assert.equal(options.active,false);const tab={id:2,...options};tabs.set(2,tab);return tab;},update:async(id,options)=>{assert.equal(options.active,undefined);updates.push(options);Object.assign(tabs.get(id)!,options);return {...tabs.get(id)!};},get:async id=>({...tabs.get(id)!,...(hooks.pending?{pendingUrl:'https://www.marriott.com/search'}:{})}),query:async()=>[...tabs.values()],remove:id=>hooks.remove(id)},scripting:{executeScript:async options=>{
  injections.push(options);assert.equal(options.world,'ISOLATED');
  if(options.func===hotelEntryDocument){hooks.pin();return [{documentId:hooks.doc,result:'ready' as any}];}
  if(options.func===hotelDiscoveryPage){assert.deepEqual(options.target.documentIds,[hooks.doc]);return [{documentId:hooks.doc,result:await hooks.read()}];}
  assert.equal(options.func,marriottDestinationPage);assert.deepEqual(options.target,{tabId:2,documentIds:['original']});assert.equal(options.args[4],label);
  const mode=options.args[3];const value=await (mode==='select'?hooks.select():hooks.submit());return value===undefined?[]:[{documentId:'original',result:value}];
 }},runtime:{id:'synthetic',getURL:name=>'chrome-extension://synthetic/'+name,onMessage:{addListener(){},removeListener(){}}}};
 return {api,hooks,tabs,injections,updates,created,run:(signal=new AbortController().signal)=>performMarriottNativeSearch(request,api,signal),actions:()=>injections.filter(call=>call.func===marriottDestinationPage).map(call=>call.args[3])};
}
test('fixed native contract rejects extra capabilities, unsafe input and forged result context',()=>{
 assert.equal(marriottNativeSearchVersion,1);assert.ok(validMarriottNativeSearchRequest(request));
 for(const extra of ['url','script','selector','tabId','account','proof','step'])assert.equal(validMarriottNativeSearchRequest({...request,[extra]:'untrusted'}),false);
 for(const optionLabel of ['',null,42,'person@example.com','account Miami','password=private','Bearer private','x'.repeat(161)])assert.equal(validMarriottNativeSearchRequest({...request,optionLabel}),false);
 const result=emptyMarriottNativeSearch(request,'permission-required');assert.ok(marriottNativeSearchMatchesRequest(result,request));
 for(const bad of [{...result,context:'authenticated'},{...result,profile:'other'},{...result,optionLabel:'Orlando'},{...result,proof:{}},{...result,selectionVerified:false,submission:'acknowledged'},{...result,navigation:'observed'},{...result,contract:{}}])assert.equal(marriottNativeSearchMatchesRequest(bad,request),false);
});
test('bounded URL exports recognized date formats and values only, never tokens, credentials or opaque strings',()=>{
 const contract=projectMarriottUrl('https://www.marriott.com/search?iso=2024-02-29&compact=20270203&slash=02%2F04%2F2027&badDate=2025-02-29&rooms=2&flag=true&lat=25.761681&lng=-80.191788&place='+encodeURIComponent(label)+'&opaque=private-token&password=secret&bad%20name=secret&duplicate=1&duplicate=2',label)!;
 assert.ok(validMarriottUrlContract(contract,label));assert.equal(contract.unsafeNamesOmitted,2);assert.equal(contract.dateValues,'observed');
 assert.deepEqual(contract.parameters.map(row=>row.kind),['date','date','date','integer','boolean','coordinate','coordinate','submitted-label','omitted','omitted','omitted']);assert.doesNotMatch(JSON.stringify(contract),/secret|private-token|password|bad name/);assert.equal(contract.parameters.find(row=>row.name==='duplicate')?.value,null);
 for(const href of ['https://www.marriott.com/account/search?date=2027-01-01','https://foreign.example/search','https://user:pass@www.marriott.com/search','https://www.marriott.com/%61ccount/search','https://www.marriott.com/search?x='+('a'.repeat(16385)),'https://www.marriott.com/search?'+Array.from({length:257},()=> 'a=1').join('&')])assert.equal(projectMarriottUrl(href,label),null);
 assert.equal(projectMarriottUrl('https://www.marriott.com/search?x=opaque',label)?.dateValues,'unavailable');
});
test('URL valued rows get caps first; oversized valued rows fail rather than truncate and malformed projection is rejected',()=>{
 const href='https://www.marriott.com/search?'+Array.from({length:40},(_,i)=>'unknown'+i+'=opaque').join('&')+'&stay=2027-01-02';const c=projectMarriottUrl(href,label)!;assert.equal(c.parameters[0]!.name,'stay');assert.equal(c.parameters.length,32);assert.equal(c.rowsOmitted,9);assert.ok(validMarriottUrlContract(c,label));
 assert.equal(projectMarriottUrl('https://www.marriott.com/search?'+Array.from({length:33},(_,i)=>'safe'+i+'=1').join('&'),label),null);
 assert.equal(projectMarriottUrl('https://www.marriott.com/search?'+Array.from({length:25},(_,i)=>'x'.repeat(62)+i+'=2027-01-01').join('&'),label),null);
 for(const bad of [{...c,extra:1},{...c,dateValues:'unavailable'},{...c,parameters:[{name:'token',kind:'integer',value:'1'}]},{...c,parameters:[{name:'x',kind:'submitted-label',value:'other'}]},{...c,parameters:[{name:'x',kind:'omitted',value:'private'}]}])assert.equal(validMarriottUrlContract(bad,label),false);
});
test('native same-origin full navigation submits once, pins result and returns no collector evidence',async()=>{
 const f=fixture(),outcome=await f.run();assert.equal(outcome.cleanupComplete,true);assert.equal(outcome.result.outcome,'url-contract');assert.equal(outcome.result.submission,'acknowledged');assert.equal(outcome.result.navigation,'observed');assert.ok(validMarriottNativeSearchResult(outcome.result));assert.equal(outcome.result.controls,null);assert.doesNotMatch(JSON.stringify(outcome.result),/Public hotel prices|never-export|eyJprivate|pageText|scripts|links/);assert.deepEqual(f.actions(),['select','submit']);assert.deepEqual([...f.tabs.keys()],[1]);assert.equal(f.created.size,0);assert.deepEqual(f.updates,[{url:'https://www.marriott.com/'}]);
});
test('same-document SPA navigation and missing/lost submit acknowledgement are observed independently without retry',async()=>{
 for(const missing of ['none','missing','throw']){
  const f=fixture();f.hooks.submit=async()=>{f.tabs.get(2)!.url='https://www.marriott.com/search?destination='+encodeURIComponent(label);if(missing==='throw')throw Error('Lost response after zero or one click');return missing==='missing'?undefined:{outcome:'submission-acknowledged',diagnostic:null};};
  const result=(await f.run()).result;assert.equal(result.outcome,'url-contract');assert.equal(result.submission,missing==='none'?'acknowledged':'unconfirmed');assert.equal(result.navigation,'observed');assert.deepEqual(f.actions(),['select','submit']);assert.equal(result.contract?.dateValues,'unavailable');
 }
});
test('unverified selection projects only current collector control descriptors and forbids submission',async()=>{
 const f=fixture();f.hooks.select=async()=>({outcome:'selection-unverified',diagnostic:null});const result=(await f.run()).result;assert.equal(result.outcome,'selection-unverified');assert.equal(result.selectionVerified,false);assert.equal(result.submission,'not-attempted');assert.equal(result.controls?.[0]?.label,'date-picker');assert.deepEqual(f.actions(),['select']);assert.doesNotMatch(JSON.stringify(result),/Public hotel prices|pageText|scripts|links/);assert.ok(validMarriottNativeSearchResult(result));
});
test('retained original form waits its bounded observation window then projects controls; acknowledgement loss never causes a retry',async t=>{
 let now=1000;t.mock.method(Date,'now',()=>now);
 for(const loss of [false,true]){const f=fixture();let submitted=false;f.hooks.submit=async()=>{submitted=true;return loss?undefined:{outcome:'submission-acknowledged',diagnostic:null};};f.hooks.pin=()=>{if(submitted)now+=2500;};const result=(await f.run()).result;assert.equal(result.outcome,'retained-form');assert.equal(result.navigation,'retained-form');assert.equal(result.submission,loss?'unconfirmed':'acknowledged');assert.equal(result.controls?.[0]?.label,'date-picker');assert.deepEqual(f.actions(),['select','submit']);}
});
test('privacy/refusal and off-origin/private outcomes fail finitely after one attempted submission',async()=>{
 for(const kind of ['off-origin','private','challenge','rate-limited','access-denied']){
  const f=fixture();if(kind==='off-origin'||kind==='private')f.hooks.submit=async()=>{f.tabs.get(2)!.url=kind==='off-origin'?'https://foreign.example/search':'https://www.marriott.com/reservation';return {outcome:'submission-acknowledged',diagnostic:null};};else f.hooks.read=async()=>({state:kind,evidence:null});
  const result=(await f.run()).result;assert.equal(result.outcome,['off-origin','private'].includes(kind)?'site-changed':kind);assert.equal(result.contract,null);assert.equal(result.controls,null);assert.equal(result.submission,'acknowledged');assert.deepEqual(f.actions(),['select','submit']);
 }
});
test('original URL/document races, malformed replies and expired total budget never submit twice',async t=>{
 for(const kind of ['url','doc','malformed-select','malformed-submit','changed-again','collector-malformed','collector-race']){
  const f=fixture();const original=f.hooks.submit;
  if(kind==='url'||kind==='doc')f.hooks.select=async()=>{if(kind==='url')f.tabs.get(2)!.url='https://www.marriott.com/changed';else f.hooks.doc='different';return {outcome:'selection-verified',diagnostic:null};};
  if(kind==='malformed-select')f.hooks.select=async()=>({outcome:'selection-verified',value:'private',diagnostic:null});
  if(kind==='malformed-submit')f.hooks.submit=async()=>({outcome:'submission-acknowledged',diagnostic:null,value:'private'});
  if(kind==='changed-again'){let pins=0;f.hooks.submit=async()=>{await original();f.hooks.pin=()=>{if(++pins>=2)f.tabs.get(2)!.url='https://www.marriott.com/changed-again';};return {outcome:'submission-acknowledged',diagnostic:null};};}
  if(kind==='collector-malformed')f.hooks.read=async()=>({...page(),value:'private'});
  if(kind==='collector-race')f.hooks.read=async()=>{f.hooks.doc='raced';return page();};
  const result=(await f.run()).result;assert.equal(result.outcome,'site-changed',kind);assert.equal(result.contract,null);assert.ok(f.actions().filter(mode=>mode==='submit').length<=1);
 }
 let now=1000;t.mock.method(Date,'now',()=>now);const f=fixture();f.hooks.select=async()=>{now+=60000;return {outcome:'selection-verified',diagnostic:null};};assert.equal((await f.run()).result.outcome,'timeout');assert.deepEqual(f.actions(),['select']);
});
test('permission, cancellation, pending navigation and owned cleanup preserve finite outcomes',async t=>{
 const denied=fixture();denied.hooks.allowed=false;assert.equal((await denied.run()).result.outcome,'permission-required');assert.deepEqual(denied.actions(),[]);
 const abort=new AbortController();abort.abort();const cancelled=fixture();assert.equal((await cancelled.run(abort.signal)).result.outcome,'cancelled');assert.deepEqual(cancelled.updates,[]);
 const during=fixture(),stop=new AbortController();during.hooks.select=async()=>{stop.abort();return {outcome:'selection-verified',diagnostic:null};};assert.equal((await during.run(stop.signal)).result.outcome,'cancelled');assert.deepEqual(during.actions(),['select']);assert.deepEqual([...during.tabs.keys()],[1]);
 const cleanup=fixture();cleanup.hooks.select=async()=>({outcome:'selection-unverified',diagnostic:null});cleanup.hooks.remove=async()=>{throw Error('remove failed');};assert.equal((await cleanup.run()).result.outcome,'cleanup-failed');
 let now=1000;t.mock.method(Date,'now',()=>now);const pending=fixture();pending.hooks.submit=async()=>{pending.hooks.pending=true;return {outcome:'submission-acknowledged',diagnostic:null};};const get=pending.api.tabs.get;pending.api.tabs.get=async id=>{now+=2500;return get(id);};assert.equal((await pending.run()).result.outcome,'site-changed');assert.deepEqual(pending.actions(),['select','submit']);
});

test('navigation arriving only at the observation boundary fails finitely with no result read or repeat',async t=>{
 let now=1000;t.mock.method(Date,'now',()=>now);const f=fixture();let submitted=false,reads=0;
 f.hooks.submit=async()=>{submitted=true;return {outcome:'submission-acknowledged',diagnostic:null};};
 f.hooks.pin=()=>{if(submitted){now+=2500;if(++reads===4)f.tabs.get(2)!.url='https://www.marriott.com/late-search?stay=2027-01-02';}};
 const result=(await f.run()).result;assert.equal(result.outcome,'site-changed');assert.equal(result.submission,'acknowledged');assert.equal(result.navigation,'not-observed');assert.equal(result.contract,null);assert.deepEqual(f.actions(),['select','submit']);assert.equal(f.injections.filter(call=>call.func===hotelDiscoveryPage).length,0);
});
